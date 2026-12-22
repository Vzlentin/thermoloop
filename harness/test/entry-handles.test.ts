import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { connect } from "../client/client.ts";
import type { EntryHandles } from "../host/entries.ts";
import type { Host } from "../host/run.ts";
import { setEntry } from "../protocol/entries.ts";
import { statePaths } from "../protocol/paths.ts";
import type { Delivery } from "../protocol/requests.ts";
import {
	called,
	listenAnswers,
	root,
	send,
	setUp,
	spawnWithId,
	startHost,
	tearDown,
	until,
	untilState,
} from "./helpers.ts";

/** What the entry of the tests shares with them, through `globalThis`, since it runs in this process. */
type Shared = { handles?: EntryHandles; harness?: Harness };

const shared: Shared = {};

Object.assign(globalThis, { harnessHandles: shared });

/** The entry of the tests: it keeps its handles, and the harness that its open gets. */
const HANDLES_ENTRY = `export default function handlesEntry(handles) {
	globalThis.harnessHandles.handles = handles;
	return {
		extensions: [],
		open: async ({ harness }) => {
			globalThis.harnessHandles.harness = harness;
		},
		close: async () => {},
	};
}
`;

let host: Host | undefined;

beforeAll(async () => {
	await setUp();
	const module = join(root, "handles-entry.mjs");
	await writeFile(module, HANDLES_ENTRY);
	setEntry("handles", module);
	host = await startHost();
});

afterAll(async () => {
	await host?.close();
	await tearDown();
});

function handles(): EntryHandles {
	if (shared.handles === undefined) throw new Error("the entry did not load");

	return shared.handles;
}

function store(): Harness {
	if (shared.harness === undefined) throw new Error("the entry did not open");

	return shared.harness;
}

/** Runs `write` in one commit of the store of the host, and gives its result. */
function commit<T>(write: (tx: Tx) => Promise<T>): Promise<T> {
	return store().commit(write, BACKGROUND_CONTEXT);
}

/** Stops the host, and starts it again. */
async function restart(): Promise<void> {
	await host?.close();
	host = await startHost();
}

/** Queues `text` to `to` once for `key`, in a commit that fails after the delivery when `fail` is true. */
function deliver(key: string, to: string, text: string, fail = false): Promise<boolean> {
	return commit(async (tx) => {
		const queued = await handles().deliver(tx, { key, to, text });

		if (fail) throw new Error("The commit of the entry fails");

		return queued;
	});
}

describe("the handles of an entry", () => {
	it("have the state directory, the directory and the settings of the host", () => {
		const { stateDir, cwd, settings } = handles();
		expect({ stateDir, cwd }).toEqual({ stateDir: statePaths("main").dir, cwd: join(root, "home") });
		expect(settings.getGlobalSettings()).toMatchObject({ retry: { enabled: false } });
	});
});

describe("the deliveries of an entry", () => {
	it("refuse a delivery to a conversation that the host does not have", async () => {
		await expect(deliver("unknown", "999999", "Nowhere")).rejects.toThrow(
			"999999 is not a conversation or a Pi session of the host",
		);
		await expect(deliver("unknown", "cli", "Nowhere")).rejects.toThrow(
			"cli is not a conversation or a Pi session of the host",
		);
	});

	it("queue a delivery in the commit of the entry, and nothing when that commit fails", async () => {
		const session = "pi-entry-commit";
		const delivery: Delivery = { source: "entry", key: "commit", text: "In the commit" };
		await expect(deliver("commit", session, "In the commit", true)).rejects.toThrow("The commit of the entry fails");
		expect(await deliver("commit", session, "In the commit")).toBe(true);
		expect(await deliver("commit", session, "In the commit")).toBe(false);
		expect(await answersOf(session, async () => {})).toEqual([delivery]);
	});

	it("keep a delivery to a Pi session that the host does not know, and give it when the session opens an answers request", async () => {
		const session = "pi-entry-later";
		expect(await deliver("later", session, "Waits for the session")).toBe(true);
		const delivery: Delivery = { source: "entry", key: "later", text: "Waits for the session" };
		expect(await answersOf(session, async () => {})).toEqual([delivery]);
	});

	it("wait while a Pi session works, also with a key that looks like a send", async () => {
		const session = "pi-entry-busy";
		const target = listenAnswers(session);

		try {
			await target.listener.busy(true);
			expect(await deliver("send:forged", session, "Not a steer")).toBe(true);
			await new Promise((resolve) => setTimeout(resolve, 500));
			expect(target.deliveries).toEqual([]);
			await target.listener.busy(false);
			await until(() => target.deliveries.length === 1);
			expect(target.deliveries).toEqual([{ source: "entry", key: "send:forged", text: "Not a steer" }]);
		} finally {
			target.listener.close();
		}
	});

	it("go once for each key to a child, also after a restart", async () => {
		const { id: to } = await spawnWithId("pi-deliver");
		await deliver("once", to, "Delivered to the child");
		await deliver("once", to, "Delivered to the child");
		await until(() => called("Delivered to the child") === 1);
		await restart();
		await deliver("once", to, "Delivered to the child");
		// The push sends the deliveries of a conversation in order, so the next one comes after the repeat.
		await deliver("after", to, "After the child");
		await until(() => called("After the child") === 1);
		expect(called("Delivered to the child")).toBe(1);
	});

	it("resume a child that was stopped", async () => {
		const { handle, id: to } = await spawnWithId("pi-deliver-stopped");
		await send({ type: "stop", caller: "pi-deliver-stopped", handle });
		await untilState(handle, "ended");
		await deliver("stopped", to, "Delivered after the stop");
		await until(() => called("Delivered after the stop") === 1);
		expect((await send({ type: "status", handle })).state).not.toBe("ended");
	});

	it("go once for each key to a Pi session, in the reply of its answers request, also after a restart", async () => {
		const session = "pi-entry-session";

		const first = await answersOf(session, async () => {
			await deliver("once", session, "To the session");
			await deliver("once", session, "To the session");
		});

		expect(first).toEqual([{ source: "entry", key: "once", text: "To the session" }]);

		const second = await answersOf(session, async () => {
			await deliver("once", session, "To the session");
			await deliver("after", session, "After the session");
		});

		expect(second).toEqual([{ source: "entry", key: "after", text: "After the session" }]);
		await restart();

		const third = await answersOf(session, async () => {
			await deliver("once", session, "To the session");
			await deliver("later", session, "Later to the session");
		});

		expect(third).toEqual([{ source: "entry", key: "later", text: "Later to the session" }]);
	});
});

/** Opens an `answers` request of the Pi session `caller`, runs `deliver`, and gives the reply once it acked it. */
async function answersOf(caller: string, deliver: () => Promise<void>): Promise<readonly Delivery[]> {
	const client = await connect({ start: false });

	if (client === undefined) throw new Error("no host");

	try {
		const pending = client.request({ type: "answers", caller });
		await deliver();
		const deliveries = await pending;
		// The next line on the socket acks the reply, so the host settles its deliveries.
		await client.request({ type: "busy", caller, busy: false });

		return deliveries;
	} finally {
		client.close();
	}
}
