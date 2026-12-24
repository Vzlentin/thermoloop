import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect } from "vite-plus/test";
import { sendToHost, untilState } from "../../../packages/harness/test/helpers.ts";
import { runTool, TOOL_DESCRIPTION, ToolArgs, ToolOutput } from "../../../packages/harness/tool.ts";
import { MODELS, PROVIDER } from "../../../packages/workflows/test/protocol.ts";
import { callText } from "./fixtures/fake-provider.ts";
import { onPi, type PiSession, spawnedHandle } from "./pi-session.ts";

const SPAWN: ToolArgs = { action: "spawn", name: "kid", prompts: ["Work"], notify: false };

/** Spawns a child, sends it `More` once it is idle, and gives the text of its answer to it. */
async function answerToMore(pi: PiSession): Promise<string> {
	const handle = spawnedHandle(await pi.call(SPAWN));

	await untilState(handle, "idle");
	await pi.call({ action: "send", handle, message: "More", notify: false });

	return pi.call({ action: "wait", handle });
}

/** The text that `runTool` gives for `args`, as the command gives it in a shell of the session of `pi`. */
async function commandText(pi: PiSession, args: ToolArgs): Promise<string> {
	const scope = {
		caller: pi.session.sessionId,
		callKey: randomUUID(),
		provider: PROVIDER,
		model: MODELS[0],
		thinking: pi.session.thinkingLevel,
		cwd: pi.cwd,
		send: sendToHost,
		signal: undefined,
	};

	return (await runTool(args, scope)).text;
}

describe("the subagent tool", () => {
	onPi("is the tool of the harness", async ({ session }) => {
		const tool = session.getToolDefinition("subagent");

		expect(tool?.description).toBe(TOOL_DESCRIPTION);
		expect(tool?.parameters).toEqual(ToolArgs);
		expect(tool?.outputSchema).toEqual(ToolOutput);
	});

	onPi("gives the text of the command for each action", async (pi) => {
		const release = pi.holdChild("Task:\nHold");
		const spawn: ToolArgs = { action: "spawn", name: "kid", prompts: ["Hold"], notify: false };
		const spawned = await pi.call(spawn);
		const handle = spawnedHandle(spawned);
		// A twin of the child gets the same calls from the command, for the actions that change a child.
		const twinSpawned = await commandText(pi, spawn);
		const twin = spawnedHandle(twinSpawned);
		const asTwin = (text: string) => text.replaceAll(handle, twin);

		expect(asTwin(spawned)).toBe(twinSpawned);
		expect(await pi.call({ action: "status", handle })).toBe(await commandText(pi, { action: "status", handle }));
		expect(await pi.call({ action: "list" })).toBe(await commandText(pi, { action: "list" }));

		const send = { action: "send", message: "More", followUp: true, notify: false } satisfies ToolArgs;
		const sent = await pi.call({ ...send, handle });

		expect(asTwin(sent)).toBe(await commandText(pi, { ...send, handle: twin }));
		release();
		const waited = await pi.call({ action: "wait", handle });

		expect(asTwin(waited)).toBe(await commandText(pi, { action: "wait", handle: twin }));
		await untilState(handle, "idle");

		const rename: ToolArgs = { action: "rename", handle, name: "kid one" };

		expect(await pi.call(rename)).toBe(await commandText(pi, rename));

		const query: ToolArgs = { action: "query", handle, question: "What did it do?" };

		expect(await pi.call(query)).toBe(await commandText(pi, query));

		const stopped = await pi.call({ action: "stop", handle });

		expect(asTwin(stopped).replace("kid one", "kid")).toBe(await commandText(pi, { action: "stop", handle: twin }));
	});

	onPi("names the session with its first message in the line of what it sends", async (pi) => {
		const line = `[from ${callText(SPAWN).slice(0, 60)} (session:${pi.session.sessionId})]`;

		expect(await answerToMore(pi)).toContain(`${line}\nMore`);
	});

	onPi("names the session with the name that Pi gives it in the line of what it sends", async (pi) => {
		pi.session.setSessionName("Planner");

		expect(await answerToMore(pi)).toContain(`[from Planner (session:${pi.session.sessionId})]\nMore`);
	});

	onPi(
		"spawns on the model that answered for a virtual model",
		async (pi) => {
			const handle = spawnedHandle(await pi.call(SPAWN));

			await untilState(handle, "idle");
		},
		{ virtual: true },
	);

	onPi("says that a project trusted for the session only gives the child no project skills", async (pi) => {
		expect(await pi.call(SPAWN)).not.toContain("/trust");

		await mkdir(join(pi.cwd, ".agents", "skills"), { recursive: true });

		expect(await pi.call(SPAWN)).toContain("The child gets no project skills");
	});
});
