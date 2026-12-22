import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createModels } from "@earendil-works/pi-ai/models";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import * as durable from "@earendil-works/pi-durable";
import { Harness } from "@earendil-works/pi-durable";
import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { connect, request, requestEntry } from "../client/client.ts";
import { type Host, runHost } from "../host/run.ts";
import { entriesPath, readEntries, setEntry } from "../protocol/entries.ts";
import { MAIN_HOST, hostDir } from "../protocol/hosts.ts";
import type { EntryRequestLine, WatchLine } from "../protocol/requests.ts";
import {
	aborted,
	called,
	calls,
	cli,
	createHost,
	gates,
	models,
	root,
	setSettings,
	setUp,
	startHost,
	startHostProcess,
	tearDown,
	until,
} from "./helpers.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "tasks.ts");

/** The host of a request of the tests. */
type HostName = string | undefined;

let host: Host | undefined;

/** Sends `line` to the entry of the fixture in the running host `name`. */
function fixture<T extends TSchema>(reply: T, line: EntryRequestLine, name?: HostName): Promise<Static<T>> {
	return requestEntry(line, { start: false, host: name }).then((value) => Value.Parse(reply, value));
}

/** Starts a task that asks a child of its own `prompt`, and gives the ID of the task. */
function start(prompt: string, options: { readonly noModel?: true; readonly host?: string } = {}): Promise<number> {
	const { host, ...input } = options;

	return fixture(Type.Number(), { type: "fixture.ask", input: { cwd: root, prompt, ...input } }, host);
}

/** The outcome of the task `id`, once it ended. */
function outcomeOf(id: number, name?: HostName) {
	const Outcome = Type.Object({ status: Type.String(), result: Type.Optional(Type.String()) });

	return fixture(Outcome, { type: "fixture.outcome", id }, name);
}

/** The status of the task `id`. */
async function statusOf(id: number, name?: HostName): Promise<string> {
	return (await fixture(Type.Object({ status: Type.String() }), { type: "fixture.state", id }, name)).status;
}

/** Starts a gated task with `prompt`, and gives its ID, the conversation ID of its child and that of the root. */
async function startGated(prompt: string): Promise<{ id: number; child: string; root: string }> {
	gates.set(prompt, Promise.withResolvers());
	const id = await start(prompt);
	await until(() => called(prompt) === 1);
	const ids = await fixture(Type.Object({ child: Type.String(), root: Type.String() }), { type: "fixture.child", id });

	return { id, ...ids };
}

beforeAll(async () => {
	await setUp();
	setEntry("fixture", FIXTURE);
});

// Each test starts with a new host, because some tests close the host or let it exit on idle.
beforeEach(async () => {
	await host?.close();
	host = await startHost();
});

afterAll(async () => {
	await host?.close();
	await tearDown();
});

describe("the tasks of an entry", () => {
	it("gives a child without a model Pi's default model, with the settings of a trusted project only", async () => {
		const defaults = { defaultProvider: "faux", defaultModel: "faux-2", defaultThinkingLevel: "low" };

		for (const [name, model, thinking] of [
			["trusted", "faux-2", "low"],
			["untrusted", "faux-1", "medium"],
		] as const) {
			const cwd = await createHost(name);
			await mkdir(join(cwd, ".pi"));
			await writeFile(join(cwd, ".pi", "settings.json"), JSON.stringify(defaults));

			if (name === "trusted") new ProjectTrustStore(join(root, "agent")).set(cwd, true);
			const own = await startHost(name);
			const prompt = `Default ${name}`;

			try {
				const id = await start(prompt, { noModel: true, host: name });
				expect(await outcomeOf(id, name)).toMatchObject({ status: "completed" });
			} finally {
				await own.close();
			}

			expect(calls.find((call) => call.prompt === prompt)).toMatchObject({ model, thinking });
		}
	});

	it("fails a child without a model when no model has a login", async () => {
		const cwd = await createHost("bare");
		const bare = await runHost({ host: "bare", cwd, models: createModels() });

		try {
			const id = await start("Bare", { noModel: true, host: "bare" });
			expect(JSON.stringify(await outcomeOf(id, "bare"))).toContain("No model: set a default model in Pi");
		} finally {
			await bare?.close();
		}
	});

	it("sets an entry in entries.json once", () => {
		expect(setEntry("fixture", FIXTURE)).toBe(false);
		expect(readEntries()).toEqual({ fixture: FIXTURE });
	});

	it("opens a library child with its own model and the caller's level, whatever the subagent settings give", async () => {
		await setSettings({ subagentModel: "faux/faux-2", subagentThinkingLevel: "low" });

		try {
			expect(await outcomeOf(await start("Fixture settings"))).toMatchObject({ status: "completed" });
		} finally {
			await setSettings();
		}

		expect(calls.find((call) => call.prompt === "Fixture settings")).toEqual({
			provider: "faux",
			model: "faux-1",
			thinking: "medium",
			prompt: "Fixture settings",
		});
	});

	it("watches a task's child by conversation and steers it only while it works", async () => {
		const ids = await startGated("Fixture watched");
		const client = await connect({ start: false });

		if (client === undefined) throw new Error("no host");

		try {
			const watched = await client.watch({ kind: "conversation", id: ids.child });
			const lines: WatchLine[] = [];

			void (async () => {
				for await (const line of watched.lines) lines.push(line);
			})();

			expect(watched.child).toMatchObject({
				handle: ids.child,
				conversation: ids.child,
				name: `fixture:${ids.id}`,
				state: "busy",
			});

			const input = { type: "input", requestId: "steer-1", message: "Fixture steer", followUp: true } as const;
			expect(await request({ ...input, conversation: ids.child }, { start: false })).toMatchObject({
				verb: "Steered",
				child: { conversation: ids.child, state: "busy" },
			});
			await until(() => lines.length > 0);
			gates.get("Fixture watched")?.resolve();
			expect(await outcomeOf(ids.id)).toEqual({ status: "completed", result: "Answer to Fixture watched" });
			await until(() => lines.some((line) => line.child.state === "idle"));
			// The steer went into the gated turn, after the answer to the task's question.
			expect(called("Fixture steer")).toBe(1);
			await expect(
				request({ ...input, requestId: "steer-2", conversation: ids.child }, { start: false }),
			).rejects.toThrow(`fixture:${ids.id} takes input only while it works`);
		} finally {
			client.close();
			gates.delete("Fixture watched");
		}
	});

	it("sends to a task's child by conversation only while it works, after the line of the sender", async () => {
		const ids = await startGated("Fixture sent");

		const line = {
			type: "send",
			requestId: "conversation-send-1",
			caller: "conversation-sender",
			handle: `conversation:${ids.child}`,
			message: "Fixture send",
			followUp: true,
			notify: true,
		} as const;

		try {
			expect(await request(line, { start: false })).toMatchObject({
				verb: "Steered",
				child: { conversation: ids.child, state: "busy" },
			});
			gates.get("Fixture sent")?.resolve();
			await outcomeOf(ids.id);
			expect(called("[from Pi session (session:conversation-sender)]\nFixture send")).toBe(1);
			await expect(request({ ...line, requestId: "conversation-send-2" }, { start: false })).rejects.toThrow(
				`fixture:${ids.id} takes input only while it works`,
			);
		} finally {
			gates.delete("Fixture sent");
		}
	});

	it("refuses an input to a task's child whose turn ends before the input is admitted", async () => {
		await host?.close();
		const open = Harness.open.bind(Harness);
		const text = "Fixture late steer";
		let target = "";

		const opened = vi.spyOn(Harness, "open").mockImplementationOnce(async (...args) => {
			const harness = await open(...args);
			const lookup = harness.conversation.bind(harness);

			// The submit of the input waits until the turn of the child ended: the window after a check of its state.
			vi.spyOn(harness, "conversation").mockImplementation(async (id, lookupContext) => {
				const conversation = await lookup(id, lookupContext);

				if (conversation === undefined || String(id) !== target) return conversation;
				const submit = conversation.submit.bind(conversation);

				vi.spyOn(conversation, "submit").mockImplementation(async (draft, submitContext) => {
					if (JSON.stringify(draft).includes(text)) {
						gates.get("Fixture late")?.resolve();

						while ((await harness.snapshot(durable.LiveDoc, id, submitContext))?.run !== undefined) {
							await new Promise((resolve) => setTimeout(resolve, 20));
						}
					}

					return submit(draft, submitContext);
				});

				return conversation;
			});

			return harness;
		});

		try {
			host = await startHost();
			const ids = await startGated("Fixture late");
			target = ids.child;
			const input = { type: "input", requestId: "late-1", message: text, followUp: true } as const;
			await expect(request({ ...input, conversation: ids.child }, { start: false })).rejects.toThrow(
				`fixture:${ids.id} takes input only while it works`,
			);
			await outcomeOf(ids.id);
			expect(called(text)).toBe(0);
		} finally {
			gates.delete("Fixture late");
			opened.mockRestore();
		}
	});

	it("aborts a busy task's child by stop, which stays, and refuses other targets", async () => {
		const ids = await startGated("Fixture stopped");
		const stop = { type: "stop", caller: "cli" } as const;

		expect(await request({ ...stop, conversation: ids.child }, { start: false })).toEqual({ handle: ids.child });
		expect(aborted.has("Fixture stopped")).toBe(true);
		expect(await outcomeOf(ids.id)).toMatchObject({ status: "failed" });
		gates.delete("Fixture stopped");

		await expect(request({ ...stop, conversation: ids.root }, { start: false })).rejects.toThrow(
			`Unknown conversation: ${ids.root}`,
		);
		await expect(request({ type: "stop", caller: "pi-1", conversation: ids.child }, { start: false })).rejects.toThrow(
			`The conversation ${ids.child} is not a child of this caller`,
		);
	});

	it("aborts a task's child by conversation, and refuses other conversation IDs", async () => {
		const ids = await startGated("Fixture aborted");
		expect(await request({ type: "abort", conversation: ids.child }, { start: false })).toMatchObject({
			conversation: ids.child,
			state: "idle",
		});
		expect(aborted.has("Fixture aborted")).toBe(true);
		expect(await outcomeOf(ids.id)).toMatchObject({ status: "failed" });
		gates.delete("Fixture aborted");

		for (const conversation of [ids.root, "999999", "abc"]) {
			await expect(request({ type: "watch", conversation }, { start: false })).rejects.toThrow(
				`Unknown conversation: ${conversation}`,
			);
		}

		// Both targets at once: the type refuses it, so the line goes through JSON.
		const both = JSON.parse(JSON.stringify({ type: "watch", handle: "abc123", conversation: ids.child }));
		await expect(request(both, { start: false })).rejects.toThrow("Invalid watch request: conversation: not allowed");
	});

	it("resumes a task after a host restart", async () => {
		const { id } = await startGated("Fixture restart");
		await host?.close();
		gates.delete("Fixture restart");
		host = await startHost();
		expect(await outcomeOf(id)).toEqual({ status: "completed", result: "Answer to Fixture restart" });
	});

	it("keeps the host running while a started task is live", async () => {
		await host?.close();

		const idle = await runHost({
			host: MAIN_HOST,
			cwd: hostDir(MAIN_HOST),
			models,
			idleExitMs: 1000,
		});

		if (idle === undefined) throw new Error("no host");
		host = idle;
		let closed = false;
		void idle.closed.then(() => {
			closed = true;
		});
		await startGated("Fixture idle");
		// No connection is open now; several idle checks pass while the task is live.
		await new Promise((resolve) => setTimeout(resolve, 2500));
		expect(closed).toBe(false);
		gates.get("Fixture idle")?.resolve();
		await idle.closed;
		gates.delete("Fixture idle");
	});

	it("exits on idle while a task waits for a signal, and stays while a sleep ends at a time", async () => {
		const cwd = await createHost("parked");
		const park = (input: { readonly ms?: number }) => fixture(Type.Number(), { type: "fixture.park", input }, "parked");
		const run = () => runHost({ host: "parked", cwd, models, idleExitMs: 1000 });

		const timed = await run();
		let closed = false;
		void timed?.closed.then(() => (closed = true));
		const timedId = await park({ ms: 4000 });
		await new Promise((resolve) => setTimeout(resolve, 2500));
		expect(closed).toBe(false);
		await until(() => closed);

		const parked = await run();
		const parkedId = await park({});
		await parked?.closed;

		const again = await startHost("parked");
		expect(await statusOf(timedId, "parked")).toBe("terminal");
		expect(await statusOf(parkedId, "parked")).toBe("sleeping");
		await again.close();
	});

	it("exits on idle when the only live task is blocked, such as one of an entry that is no longer installed", async () => {
		const entries = await readFile(entriesPath(), "utf8");
		await startGated("Fixture blocked");
		await host?.close();
		// The child's turn resumes in the next host; it must end, so only the blocked task is left.
		gates.delete("Fixture blocked");
		await writeFile(entriesPath(), "{}");

		const idle = await runHost({
			host: MAIN_HOST,
			cwd: hostDir(MAIN_HOST),
			models,
			idleExitMs: 1000,
		});

		if (idle === undefined) throw new Error("no host");
		let closed = false;
		void idle.closed.then(() => {
			closed = true;
		});

		try {
			await until(() => closed);
		} finally {
			await idle.close();
			await writeFile(entriesPath(), entries);
		}
	});

	it("loads a TypeScript entry under node_modules, where Node does not strip types", async () => {
		const dir = join(root, "node_modules", "typed-entry");
		await mkdir(dir, { recursive: true });
		await writeFile(
			join(dir, "index.ts"),
			`import type { EntryHandles } from "@vzlentin/harness";
export default function typedEntry({ cwd }: Pick<EntryHandles, "cwd">) {
	const handle = async (): Promise<string> => cwd;
	return {
		extensions: [],
		requests: [{ type: "fixture.typed", schema: {}, passive: () => true, handle }],
		close: async () => {},
	};
}
`,
		);
		const entries = await readFile(entriesPath(), "utf8");
		setEntry("typed", join(dir, "index.ts"));
		// A host process of its own, as installed: the host of the tests runs under Vite, which strips types anywhere.
		const saved = process.env.XDG_STATE_HOME;
		process.env.XDG_STATE_HOME = join(root, "typed-state");
		let pid: number | undefined;

		try {
			const client = await startHostProcess();
			pid = client.pid;
			client.close();
			expect(await cli(["list"])).toMatchObject({ code: 0, stdout: "No subagents\n" });
			expect(await fixture(Type.String(), { type: "fixture.typed" })).toBe(join(root, "home"));
		} finally {
			if (pid !== undefined) process.kill(pid);
			process.env.XDG_STATE_HOME = saved;
			await writeFile(entriesPath(), entries);
		}
	});
});
