import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { request } from "../client/client.ts";
import type { Host } from "../host/run.ts";
import { todoTool } from "../host/tools.ts";
import type { Replies, Request } from "../protocol/requests.ts";
import type { Send } from "../tool.ts";
import {
	answerContent,
	scriptResults,
	cli,
	gates,
	handleOf,
	listsOf,
	openDurableHost,
	openWatch,
	reports,
	requests,
	root,
	scripts,
	sendToHost,
	setSettings,
	setUp,
	startHost,
	tearDown,
	until,
} from "./helpers.ts";

const context = BACKGROUND_CONTEXT;

let host: Host | undefined;

beforeAll(async () => {
	await setUp();
	host = await startHost();
});

afterAll(async () => {
	await host?.close();
	await tearDown();
});

/** The list of the child `handle`. */
async function listOf(handle: string): Promise<Replies["todo"]> {
	const reply = await request({ type: "todo", caller: "cli", action: "list", handle }, { start: false });

	if (reply === undefined) throw new Error("no host");

	return reply;
}

/**
 * A pi-durable host over `store` with the `todo` tool, which reaches the harness host through its socket. With
 * `reached`, an `add` reaches the host, then calls `reached`, and the call never finishes.
 */
function openTodoHost(store: string, reached?: () => void): Promise<Harness> {
	const send: Send = async (message, signal) => {
		const reply = await sendToHost(message, signal);

		if (reached === undefined) return reply;
		reached();

		return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
	};

	return openDurableHost(store, [todoTool(send)]);
}

describe("the todo tool", () => {
	it("changes the list of the child that calls it, and a watch of the child gets each change", async () => {
		const prompt = "Task:\nKeep todos";
		scripts.set(prompt, [
			{ name: "todo", arguments: { action: "add", text: "First step" } },
			{ name: "todo", arguments: { action: "set", id: 1, state: "doing" } },
		]);
		gates.set(prompt, Promise.withResolvers());
		const handle = handleOf(await cli(["spawn", "--prompt", "Keep todos"]));
		const watched = await openWatch({ kind: "child", handle });

		try {
			gates.get(prompt)?.resolve();
			expect((await cli(["wait", handle])).stdout).toBe(`${handle} finished\n\nTool said: ◉ 1 First step\n`);
			expect(scriptResults.get(prompt)).toEqual(["○ 1 First step\n", "◉ 1 First step\n"]);

			const first = { id: 1, text: "First step", state: "open" };
			expect(await listOf(handle)).toEqual({ todos: [{ ...first, state: "doing" }] });
			await until(() => listsOf(watched.lines).length >= 2);
			expect(listsOf(watched.lines)).toEqual([{ todos: [first] }, { todos: [{ ...first, state: "doing" }] }]);
		} finally {
			watched.client.close();
		}
	});

	it("gives the whole list after an add or a set, with the todos that another caller added", async () => {
		const prompt = "Task:\nSee the whole list";
		scripts.set(prompt, [
			{ name: "todo", arguments: { action: "add", text: "Mine" } },
			{ name: "todo", arguments: { action: "set", id: 1, state: "doing" } },
		]);
		gates.set(prompt, Promise.withResolvers());
		const handle = handleOf(await cli(["spawn", "--prompt", "See the whole list"]));
		await request({ type: "todo", caller: "cli", action: "add", handle, text: "From the host" }, { start: false });
		gates.get(prompt)?.resolve();
		await cli(["wait", handle]);

		expect(scriptResults.get(prompt)).toEqual(["○ 1 From the host\n○ 2 Mine\n", "◉ 1 From the host\n○ 2 Mine\n"]);
	});

	it("gives the tool to a child at the depth limit, which has no subagent tool", async () => {
		await setSettings({ agentDepthLimit: 1 });

		try {
			scripts.set("Task:\nLeaf todo", [{ name: "todo", arguments: { action: "add", text: "From a leaf" } }]);
			const handle = handleOf(await cli(["spawn", "--prompt", "Leaf todo"]));

			expect((await cli(["wait", handle])).stdout).toBe(`${handle} finished\n\nTool said: ○ 1 From a leaf\n`);
			expect(requests.get("Task:\nLeaf todo")?.tools).toContain("todo");
			expect(requests.get("Task:\nLeaf todo")?.tools).not.toContain("subagent");
		} finally {
			await setSettings();
		}
	});

	it("does not run again a call that a restart interrupts, so an add is made once", async () => {
		reports.length = 0;
		const prompt = "Durable todo";
		scripts.set(prompt, [
			{ name: "todo", arguments: { action: "add", text: "Only once" } },
			{ name: "todo", arguments: { action: "list" } },
		]);
		const store = join(root, "durable-todo.sqlite");
		const reached = Promise.withResolvers<void>();
		let harness = await openTodoHost(store, reached.resolve);

		try {
			const conversation = await harness.root(context, {
				agent: { model: { provider: "faux", modelId: "faux-1" }, cwd: root },
			});

			const caller = String(conversation.id);
			const input = { type: "input", content: prompt, requestId: "durable-todo" } as const;
			await conversation.submit(input, context);
			await reached.promise;
			await harness.close(context);
			harness = await openTodoHost(store);
			harness.resume();
			const settled = await (await (await harness.root(context)).submit(input, context)).wait(context);

			expect(await answerContent(harness, settled)).toEqual([{ type: "text", text: "Tool said: ○ 1 Only once\n" }]);
			expect(scriptResults.get(prompt)?.[0]).toContain("Tool todo was interrupted and may have partially run");
			const list: Extract<Request, { type: "todo" }> = { type: "todo", caller, action: "list" };
			expect(await request(list, { start: false })).toEqual({
				todos: [{ id: 1, text: "Only once", state: "open" }],
			});
			expect(reports).toEqual([]);
		} finally {
			await harness.close(context);
		}
	});
});
