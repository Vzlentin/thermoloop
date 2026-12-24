// The runs that the chat of a test starts, and what the extension says of them there.
import { join } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import type { FakeAnswer } from "../../../packages/workflows/test/conformance.ts";
import { write } from "../../../packages/workflows/test/support.ts";
import { type Chat, type ChatOptions, openChat } from "./chat.ts";
import type { HarnessHost } from "./harness-host.ts";

/** The workflows of the project, by their names. */
export const SCRIPTS = {
	built: `phase("building"); return agent("build it");`,
	staged: `phase("plan", ["build", "review", "judge"]); phase("build"); return agent("build it");`,
	again: `phase("judge", ["fix", "judge"]); await sh("true"); phase("fix"); await sh("true"); phase("judge"); return agent("build it");`,
	broken: `throw new Error("broken badly");`,
	quick: `return "quick result";`,
	asks: `await sh("echo ready"); const color = await input("Which color?"); return "took " + color;`,
	gated: `phase("waiting"); while (!(await ok("test -e go"))) await sleep(200); return "late result";`,
	asksLate: `while (!(await ok("test -e go"))) await sleep(200); return input("Which color?");`,
	staffed: `await agent("review it", { as: "reviewer" }); return run("inner");`,
	inner: `return agent("build it", { as: "implementer" });`,
	judged: `title("Build the long goal text");
return { status: "rejected", score: 0.5, findings: ["2 FAIL a.js:1 the test is missing"], report: ["Not ready.", "  the test is missing"] };`,
	failing: `title("Broken goal text"); throw new Error("broken badly");`,
};

/** A shell command of the \`workflows\` CLI, which an install does not put on the PATH. */
export const COMMAND = /(?<![/\w-])workflows (?:answer|show|list|log|wait|stop|resume|attach)\b/;

/** A theme that colours nothing: each method gives its text. */
export const PLAIN = new Proxy(
	{},
	{
		get:
			() =>
			(...args: unknown[]) =>
				args.findLast((arg) => typeof arg === "string") ?? "",
	},
) as Theme;

/** The rows of `component` at 120 columns that are not blank, without colours. */
export function rowsOf(component: Component | undefined): string[] {
	return (
		component
			?.render(120)
			// oxlint-disable-next-line no-control-regex -- the colours of the terminal.
			.map((row) => row.replace(/\x1b\[[0-9;]*m/g, "").trim())
			.filter((row) => row !== "") ?? []
	);
}

export const WAIT = { timeout: 30_000, interval: 50 };

export async function project(host: HarnessHost): Promise<void> {
	await Promise.all(
		Object.entries(SCRIPTS).map(([name, text]) => write(join(host.cwd, `.workflows/scripts/${name}.js`), text)),
	);
}

/** The arguments of a `workflow` call that starts `workflow` under `key`. */
export const start = (host: HarnessHost, key: string, workflow: string) => ({
	start: { key, workflow, cwd: host.cwd },
});

/** Makes the chat's model start each run whose key a user message gives as `start <key> <workflow>`. */
export function starts(chat: Chat, host: HarnessHost): void {
	chat.act(({ role, text }) => {
		const [word, key = "", workflow = ""] = text.split(" ");

		return role === "user" && word === "start" ? start(host, key, workflow) : undefined;
	});
}

/** The messages of the extension in the chat that name `key`. */
export const about = (chat: Chat, key: string) => chat.messages().filter((text) => text.includes(key));

/** A turn of an agent of a run that waits until the test lets it go. */
export function heldTurn(host: HarnessHost) {
	const asked = Promise.withResolvers<void>();
	const answer = Promise.withResolvers<FakeAnswer>();

	host.turns(() => {
		asked.resolve();

		return answer.promise;
	});

	return { asked: asked.promise, answer: answer.resolve };
}

export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `test` with a chat in the folder of `host`, and closes the chat. */
export async function inChat(
	host: HarnessHost,
	test: (chat: Chat) => Promise<void>,
	file?: string,
	options?: ChatOptions,
): Promise<void> {
	const chat = await openChat(host.cwd, file, options);

	try {
		await test(chat);
	} finally {
		await chat.close();
	}
}
