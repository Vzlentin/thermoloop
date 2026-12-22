import { mkdtemp, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { request } from "../client/client.ts";
import { type Host, runHost } from "../host/run.ts";
import { setEntry } from "../protocol/entries.ts";
import type { Replies, Request } from "../protocol/requests.ts";
import type { ListTarget } from "../protocol/target.ts";
import type { TodoState } from "../protocol/todo.ts";
import { cli, models, requests, root, setUp, spawnAs, startHost, tearDown, until } from "./helpers.ts";

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "tasks");

/** The caller and the target of a list, as a `todo` request has them. */
type ListRef = { readonly caller: string } & ListTarget;

let host: Host | undefined;

/** Sends `line` to the host `host` through the socket. */
async function send<T extends Request["type"]>(
	line: Extract<Request, { type: T }>,
	host?: string,
): Promise<Replies[T]> {
	const reply = await request(line, { start: false, host });

	if (reply === undefined) throw new Error("no host");

	return reply;
}

function add(ref: ListRef, text: string, host?: string): Promise<Replies["todo"]> {
	return send({ type: "todo", action: "add", ...ref, text }, host);
}

function set(
	ref: ListRef,
	change: { readonly id: number; readonly state: TodoState; readonly text?: string },
): Promise<Replies["todo"]> {
	return send({ type: "todo", action: "set", ...ref, ...change });
}

function list(ref: ListRef, host?: string): Promise<Replies["todo"]> {
	return send({ type: "todo", action: "list", ...ref }, host);
}

/** Starts a `fixture.ask` task, waits for its outcome, and gives the conversation IDs of its child and its root. */
async function askTask(key: string): Promise<{ child: string; root: string }> {
	const idFile = join(root, `${key}.ids.json`);
	await send({ type: "start", kind: "fixture.ask", key, input: { cwd: root, prompt: `Todo ${key}`, idFile } });
	expect(await send({ type: "wait-task", key })).toMatchObject({ outcome: { status: "completed" } });

	return JSON.parse(await readFile(idFile, "utf8"));
}

beforeAll(async () => {
	await setUp();
	setEntry("fixture", join(FIXTURE, "ask.ts"));
	host = await startHost();
});

afterAll(async () => {
	await host?.close();
	await tearDown();
});

describe("todo lists", () => {
	it("keeps one list for a child, a library conversation and a caller, also after a host restart", async () => {
		const child = await spawnAs("session-1", "Todo child", { notify: false });
		const ids = await askTask("lists");

		// The handle of a child needs no check of the caller, as for `watch`.
		const lists = {
			child: { caller: "session-2", handle: child.handle },
			conversation: { caller: "session-1", conversation: ids.child },
			caller: { caller: "session-3" },
		} satisfies Record<string, ListRef>;

		// The adds alternate between the lists, so a shared list would give other IDs.
		for (const [index, word] of ["one", "two", "three"].entries()) {
			for (const [name, ref] of Object.entries(lists)) {
				const text = `${name} ${word}`;
				expect(await add(ref, text)).toEqual({ id: index + 1, text, state: "open" });
			}
		}

		const written = (name: string) => ({
			todos: [
				{ id: 1, text: `${name} one`, state: "open" },
				{ id: 2, text: `${name} two`, state: "doing" },
				{ id: 3, text: `${name} 3`, state: "done" },
			],
		});

		for (const [name, ref] of Object.entries(lists)) {
			const { todos } = written(name);
			expect(await set(ref, { id: 2, state: "doing" })).toEqual(todos[1]);
			expect(await set(ref, { id: 3, state: "done", text: `${name} 3` })).toEqual(todos[2]);
			expect(await list(ref)).toEqual(written(name));
		}

		await host?.close();
		host = await startHost();

		for (const [name, ref] of Object.entries(lists)) expect(await list(ref)).toEqual(written(name));
	});

	it("gives a caller that is a conversation of the host the list of its conversation", async () => {
		const ids = await askTask("caller");
		// A child that a task opens without tools gets the todo tool.
		expect(requests.get("Todo caller")?.tools).toContain("todo");
		const byConversation = { caller: "session-1", conversation: ids.child };
		const first = await add(byConversation, "Added by conversation");
		const second = await add({ caller: ids.child }, "Added by the caller");
		expect(await list(byConversation)).toEqual({ todos: [first, second] });
		expect(await list({ caller: ids.child })).toEqual(await list(byConversation));
	});

	it("refuses a bad request with a clear error, and leaves the list as it was", async () => {
		const own = { caller: "session-4" };
		await add(own, "Keep me");
		const before = await list(own);

		// The request types refuse these lines, so they go through JSON.
		const badState = JSON.parse(JSON.stringify({ type: "todo", ...own, action: "set", id: 1, state: "finished" }));
		await expect(send(badState)).rejects.toThrow(
			"Invalid todo request: state: must be equal to one of the allowed values",
		);
		await expect(send({ ...badState, handle: "abc123" })).rejects.toThrow(
			"Invalid todo request: state: must be equal to one of the allowed values",
		);
		await expect(send({ ...badState, id: 0, state: "done" })).rejects.toThrow("Invalid todo request: id: must be >= 1");
		const noText = JSON.parse(JSON.stringify({ type: "todo", ...own, action: "add" }));
		await expect(send(noText)).rejects.toThrow("Invalid todo request: text: required");
		const twoTargets = JSON.parse(
			JSON.stringify({ type: "todo", ...own, action: "list", handle: "a", conversation: "2" }),
		);
		await expect(send(twoTargets)).rejects.toThrow("Invalid todo request: conversation: not allowed");

		await expect(set(own, { id: 99, state: "done" })).rejects.toThrow("Unknown todo: 99");
		await expect(add(own, " \n")).rejects.toThrow("The text of a todo is empty");
		await expect(set(own, { id: 1, state: "dropped", text: "" })).rejects.toThrow("The text of a todo is empty");
		expect(await list(own)).toEqual(before);

		await expect(add({ ...own, handle: "nosuch" }, "No child")).rejects.toThrow("Unknown subagent: nosuch");

		// The root is not a conversation of the children library.
		for (const conversation of ["999999", "1"]) {
			await expect(add({ ...own, conversation }, "No conversation")).rejects.toThrow(
				`Unknown conversation: ${conversation}`,
			);
		}

		// A failed `set` on a list that does not exist yet leaves none.
		await expect(set({ caller: "session-5" }, { id: 1, state: "done" })).rejects.toThrow("Unknown todo: 1");
		expect(await list({ caller: "session-5" })).toEqual({ todos: [] });
	});

	it("counts a change of a list as activity for the idle exit, and a list request not", async () => {
		const dir = await mkdtemp(join(root, "idle-"));
		expect((await cli(["create", "idle", "--cwd", dir])).code).toBe(0);
		// The host exits once it had no connection and no activity for 1 s.
		const idle = await runHost({ host: "idle", cwd: dir, models, idleExitMs: 1000 });

		if (idle === undefined) throw new Error("no host");
		let closed = false;
		void idle.closed.then(() => (closed = true));
		const own = { caller: "session-idle" };

		try {
			for (const end = Date.now() + 2500; Date.now() < end;) {
				await add(own, "Keep the host up", "idle");
				await new Promise((resolve) => setTimeout(resolve, 50));
			}

			expect(closed).toBe(false);

			const polling = (async () => {
				while (!closed) {
					await list(own, "idle").catch(() => undefined);
					await new Promise((resolve) => setTimeout(resolve, 50));
				}
			})();

			await until(() => closed);
			await polling;
		} finally {
			await idle.close();
		}
	});
});
