import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationView } from "@earendil-works/pi-durable";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import type { Host } from "../../harness/host/run.ts";
import { MAIN_HOST } from "../../harness/protocol/hosts.ts";
import {
	aborted,
	called,
	cli,
	gates,
	models,
	openWatch,
	root,
	send,
	setUp,
	spawnAs,
	startHost,
	stateOf,
	tearDown,
	textOf,
	until,
	untilState,
} from "../../harness/test/helpers.ts";
import { type FakeTerminal, fakeTerminal } from "../../tui/test/fake-terminal.ts";
import { attach } from "../attach.ts";

/** The answer to `Stream`: long enough that it streams for seconds. */
const LONG_ANSWER = Array.from({ length: 80 }, (_, index) => `word${index + 1}`).join(" ");

/** Answers `Stream` with `LONG_ANSWER`, and any other prompt with `Answer to <prompt>`, at 20 tokens a second. */
function slowAnswer(context: TranscriptContext) {
	const last = context.messages.findLast((message) => message.role === "user");
	const prompt = last === undefined ? "" : textOf(last);

	return fauxAssistantMessage(prompt === "Stream" ? LONG_ANSWER : `Answer to ${prompt}`);
}

/** The text of each user and assistant message in `view`. */
function textsOf(view: ConversationView): string[] {
	return view.entries.flatMap((entry) => {
		const message = entry.model?.[0];

		return message !== undefined && (message.role === "user" || message.role === "assistant") ? [textOf(message)] : [];
	});
}

/** The whole text that the terminal shows now, its rows joined by spaces. */
function shown(terminal: FakeTerminal): string {
	return terminal.screen().join(" ");
}

let host: Host | undefined;

/** The attached screens of the current test, which it quits at its end. */
const screens: { terminal: FakeTerminal; done: Promise<void> }[] = [];

beforeAll(async () => {
	await setUp();
	const slow = fauxProvider({
		provider: "slow",
		models: [{ id: "slow-1", reasoning: true }],
		tokensPerSecond: 20,
		tokenSize: { min: 1, max: 1 },
	});
	slow.setResponses(Array.from({ length: 20 }, () => slowAnswer));
	models.setProvider(slow.provider);
	host = await startHost();
});

afterEach(async () => {
	for (const { terminal, done } of screens.splice(0)) {
		terminal.send("\x03");
		await done;
	}
});

afterAll(async () => {
	await host?.close();
	await tearDown();
});

/** Attaches a fake terminal to the child `handle` of the main host. */
function attached(handle: string): FakeTerminal {
	const terminal = fakeTerminal();
	screens.push({ terminal, done: attach(handle, { host: MAIN_HOST, terminal: terminal.terminal }) });

	return terminal;
}

/** What the `harness` command prints for `args`, in a process where `HARNESS_HOST` is `host`. */
function harness(args: readonly string[], host: string): Promise<{ readonly stdout: string; readonly stderr: string }> {
	const script = fileURLToPath(new URL("../cli.ts", import.meta.url));
	const env = { ...process.env, HARNESS_HOST: host };

	return new Promise((resolve) => {
		execFile(process.execPath, [script, ...args], { cwd: root, env }, (_error, stdout, stderr) =>
			resolve({ stdout, stderr }),
		);
	});
}

describe("harness attach", () => {
	it("reads the host and the handle from the arguments of the command", async () => {
		for (const [args, host] of [
			[["attach", "--host", MAIN_HOST, "missing"], "nowhere"],
			[["--host", MAIN_HOST, "attach", "missing"], "nowhere"],
			[["attach", "missing"], MAIN_HOST],
		] as const) {
			expect((await harness(args, host)).stderr).toBe("Unknown subagent: missing\n");
		}

		for (const args of [[], ["--host", MAIN_HOST], ["missing", "extra"]]) {
			const { stderr } = await harness(["attach", ...args], MAIN_HOST);

			expect(stderr).toMatch(/^Usage:\n/);
			expect(stderr).toContain("harness attach [--host <name>] <handle>");
		}
	});

	it("gives every other word to the command of the harness", async () => {
		await spawnAs("cli", "Listed", { notify: false });

		expect(await cli(["list"])).toMatchObject(await harness(["list"], MAIN_HOST));
	});

	it("shows the answer of a child while it streams, and sends a message to it", async () => {
		const child = await send({
			type: "spawn",
			requestId: "attach:stream",
			caller: "attach-test",
			notify: false,
			provider: "slow",
			model: "slow-1",
			callerThinking: "medium",
			cwd: root,
			prompt: "Stream",
		});
		const terminal = attached(child.handle);

		await vi.waitFor(() => expect(shown(terminal)).toMatch(/\bword1\b/), { timeout: 30_000 });
		expect(shown(terminal)).not.toMatch(/\bword80\b/);
		expect(await stateOf(child.handle)).toBe("busy");

		await vi.waitFor(() => expect(shown(terminal)).toMatch(/\bword80\b/), { timeout: 30_000 });
		await untilState(child.handle, "idle");

		terminal.type("Next question");
		terminal.send("\r");

		await vi.waitFor(() => expect(shown(terminal)).toContain("Answer to Next question"), { timeout: 30_000 });
		const watch = await openWatch(child.handle);

		try {
			const texts = textsOf(watch.view);
			expect(texts.indexOf("Answer to Next question")).toBeGreaterThan(texts.indexOf("Next question"));
			expect(texts.indexOf("Next question")).toBeGreaterThan(texts.indexOf(LONG_ANSWER));
		} finally {
			watch.client.close();
		}
	});

	it("stops a busy child on escape", async () => {
		gates.set("Hold", Promise.withResolvers());
		const child = await spawnAs("attach-test", "Hold", { notify: false });
		await until(() => called("Hold") === 1);
		const terminal = attached(child.handle);

		await vi.waitFor(() => expect(shown(terminal)).toContain("Hold"), { timeout: 30_000 });
		terminal.send("\x1b");

		await untilState(child.handle, "idle");
		expect(aborted.has("Hold")).toBe(true);
	});
});
