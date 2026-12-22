import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { CommitChange, Harness, Tx } from "@earendil-works/pi-durable";
import { Value } from "typebox/value";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { connect } from "../client/client.ts";
import type { EntryHandles } from "../host/entries.ts";
import type { Host } from "../host/run.ts";
import { type Ask, AskList } from "../protocol/asks.ts";
import { setEntry } from "../protocol/entries.ts";
import { statePaths } from "../protocol/paths.ts";
import type { Delivery } from "../protocol/requests.ts";
import { called, listenAnswers, root, send, setUp, spawnWithId, startHost, tearDown, until } from "./helpers.ts";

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

/** The ask `id`, as the `read` of the asks handle gives it. */
async function readAsk(id: number): Promise<Ask | undefined> {
	const { asks } = await handles().asks.read(store(), BACKGROUND_CONTEXT);

	return asks.find((found) => found.id === id);
}

describe("the handles of an entry", () => {
	it("have the state directory, the directory and the settings of the host", () => {
		const { stateDir, cwd, settings } = handles();
		expect({ stateDir, cwd }).toEqual({ stateDir: statePaths("main").dir, cwd: join(root, "home") });
		expect(settings.getGlobalSettings()).toMatchObject({ retry: { enabled: false } });
	});
});

describe("the asks of an entry", () => {
	it("add asks that the ask requests give, and get their answers", async () => {
		const { asks } = handles();
		const changes: CommitChange[] = [];

		const observation = store().observeCommits({
			advance: (publication) => {
				changes.push(...publication.changes);
			},
			end: () => {},
		});

		const options = [
			{ key: "a", label: "Now" },
			{ key: "b", label: "Later" },
		];

		const [added] = await commit((tx) =>
			asks.add(tx, [{ title: "Ship it?", view: "The **change**.", options }], "run:1"),
		);

		if (added === undefined) throw new Error("no ask");
		const { id } = added;
		expect(added).toMatchObject({ title: "Ship it?", view: "The **change**.", options, state: "open", asker: "run:1" });
		await until(() => changes.some((change) => asks.changed(change)));
		expect(Value.Parse(AskList, await send({ type: "ask", action: "list" })).asks).toContainEqual(added);
		changes.length = 0;

		await send({ type: "ask", action: "answer", caller: "cli", answers: [{ id, answer: "b" }] });
		await until(() => changes.some((change) => asks.changed(change)));
		observation.detach();
		expect(await readAsk(id)).toMatchObject({ state: "answered", answer: "b", asker: "run:1", by: "cli" });
	});

	it("drop an open ask once", async () => {
		const { asks } = handles();
		const [added] = await commit((tx) => asks.add(tx, [{ title: "Drop me" }], "run:1"));

		if (added === undefined) throw new Error("no ask");
		const { id } = added;
		await commit((tx) => asks.drop(tx, id, "run:1"));
		expect(await readAsk(id)).toMatchObject({ state: "dropped", by: "run:1" });
		await expect(commit((tx) => asks.drop(tx, id, "run:1"))).rejects.toThrow(
			`Ask ${id} is dropped: only an open ask drops`,
		);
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
