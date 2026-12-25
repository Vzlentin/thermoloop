import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxThinking } from "@earendil-works/pi-ai/providers/faux";
import type { JsonObject } from "@earendil-works/pi-durable";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import {
	assistant,
	bashCall,
	type Chat,
	CTRL_C,
	CTRL_O,
	ENTER,
	ESC,
	live,
	messages,
	PAGE_UP,
	showChat,
	text,
	toolResult,
	untilShown,
	user,
	view,
	WHEEL_UP,
} from "./conversation.ts";

/** A settled turn: a thought, a call of `bash` and its output, then the answer `Done.`. */
const TURN = [
	user(1, "List the files"),
	bashCall(2, "call-1", "ls", [fauxThinking("Inspecting directory")]),
	toolResult(3, "call-1", "a.ts\nb.ts"),
	assistant(4, "Done."),
];

describe("the transcript", () => {
	it("renders the Markdown of the user and of the assistant", async () => {
		const chat = showChat(
			view([user(1, "Make a **plan**"), assistant(2, "# Plan\n\nRun `vp test` now.\n\n- one\n- two")]),
		);

		await untilShown(chat, "Run vp test now.");
		const shown = text(chat);

		for (const line of ["Make a plan", "Plan", "- one", "- two"]) expect(shown).toContain(line);
		expect(shown).not.toMatch(/\*\*|`|^\s*#/m);
	});

	it("folds the thinking and the tool calls, and unfolds them on ctrl+o", async () => {
		const chat = showChat(view(TURN));

		await untilShown(chat, "Done.");
		expect(text(chat)).toMatch(/Thought/);
		expect(text(chat)).toMatch(/bash\s+ls/);
		expect(text(chat)).not.toContain("Inspecting directory");
		expect(text(chat)).not.toContain("b.ts");

		chat.send(CTRL_O);

		await untilShown(chat, "Inspecting directory");
		await untilShown(chat, "b.ts");
	});

	it("writes no control sequence of a tool output to the terminal", async () => {
		const sequences = [
			`${ESC}[1A`,
			`${ESC}[?25l`,
			`${ESC}[?1049l`,
			`${ESC}[2 q`,
			`${ESC}[31m`,
			`${ESC}c`,
			`${ESC}7`,
			`${ESC}(0`,
			`${ESC}]0;title\x07`,
			`${ESC}]0;title${ESC}\\`,
			`${ESC}P1$r${ESC}\\`,
			"\x9b1A",
			"\b",
			"\x07",
		];

		const output = [...sequences.map((sequence, index) => `<${index}${sequence}>`), "10%\r20%\r\nend", `cut${ESC}[1`];
		const chat = showChat(view([user(1, "Go"), bashCall(2, "c", "build"), toolResult(3, "c", output.join("\n"))]));

		await untilShown(chat, "build");
		chat.send(CTRL_O);
		await untilShown(chat, "cut");
		// pi-tui ends each row with a reset of its own.
		const rows = chat.styled().map((row) => row.trim().replace(`${ESC}[0m${ESC}]8;;\x07`, ""));
		const first = rows.findIndex((row) => row.startsWith("<0"));

		expect(rows.slice(first, first + output.length + 2)).toEqual([
			...sequences.map((_, index) => `<${index}>`),
			"10%",
			"20%",
			"end",
			"cut",
		]);
	});

	it("unfolds the thinking and the tool calls on /expand", async () => {
		const chat = showChat(view(TURN));

		await untilShown(chat, "Done.");
		chat.type("/expand");
		chat.send(ENTER);

		await untilShown(chat, "Inspecting directory");
		await untilShown(chat, "b.ts");
		expect(chat.sent).toEqual([]);
	});

	it("streams the partial answer of pi.live, then shows the committed answer in its place", async () => {
		const chat = showChat(view([user(1, "Tell me")], { "pi.live": live("Partial answer") }));

		await untilShown(chat, "Partial answer");
		chat.change([["a", ["docs", "pi.live", "generation", "message", "content", 0, "text"], " grows"]]);
		await untilShown(chat, "Partial answer grows");

		chat.change([["d", ["docs", "pi.live"]]]);
		chat.append(assistant(2, "Partial answer grows, then ends."));

		await untilShown(chat, "Partial answer grows, then ends.");
		expect(chat.screen().filter((row) => row.includes("Partial answer"))).toHaveLength(1);
	});

	it("shows the tool calls of pi.live as working, then as done", async () => {
		const slot = { callId: "call-1", name: "bash", status: "running", output: "a.ts\nb.ts" };
		const busy = { run: { taskId: 1, inputs: [1], turns: 0 }, tools: [slot] };
		const chat = showChat(view([user(1, "List"), bashCall(2, "call-1", "ls -la")], { "pi.live": busy }));

		await untilShown(chat, /● bash\s+ls -la/);
		expect(text(chat)).not.toContain("Working…");
		chat.send(CTRL_O);
		await untilShown(chat, "b.ts");

		chat.change([["s", ["docs", "pi.live", "tools", 0, "status"], "done"]]);

		await untilShown(chat, /✓ ▾ bash\s+ls -la/);
	});

	it("marks a failed tool, and a folded run of calls with a failed one, with the command that failed", async () => {
		const chat = showChat(
			view([
				user(1, "Check it"),
				bashCall(2, "call-1", "npm run lint"),
				toolResult(3, "call-1", "2 errors", true),
				bashCall(4, "call-2", "npm test"),
				toolResult(5, "call-2", "1 failed", true),
				bashCall(6, "call-3", "ls"),
				toolResult(7, "call-3", "a.ts"),
			]),
		);

		await untilShown(chat, /✗ bash ×3 {2}npm test$/m);
		chat.send(CTRL_O);
		await untilShown(chat, /✗ ▾ bash {2}npm run lint/);
		expect(text(chat)).toMatch(/✗ ▾ bash {2}npm test/);
		expect(text(chat)).toMatch(/✓ ▾ bash {2}ls/);

		// A call that still works hides the failure of the run.
		chat.send(CTRL_O);
		const slot = { callId: "call-4", name: "bash", status: "running" };
		chat.append(bashCall(8, "call-4", "sleep 1"));
		chat.change([["s", ["docs", "pi.live"], { ...live(), tools: [slot] }]]);

		await untilShown(chat, /● bash ×4 {2}sleep 1$/m);
	});

	it("shows that a busy agent works, and the last line of its thinking while it streams", async () => {
		const chat = showChat(view([user(1, "Work")], { "pi.live": live() }));

		await untilShown(chat, /^● Working…$/m);
		chat.change([["s", ["docs", "pi.live"], live([fauxThinking("Read the files.\nThen plan.\n")])]]);
		await untilShown(chat, /^● Thinking… {2}Then plan\.$/m);

		chat.append(assistant(2, [fauxThinking("Read the files.\nThen plan.")]));
		chat.change([["d", ["docs", "pi.live"]]]);
		await untilShown(chat, /^▸ Thought$/m);
		await vi.waitFor(() => expect(text(chat)).not.toMatch(/Working…|Thinking…/));
	});

	it("drops the line count of a tool and indents its output less on a narrow terminal", async () => {
		const chat = showChat(view(TURN));

		await untilShown(chat, "Done.");
		chat.send(CTRL_O);
		await untilShown(chat, /^✓ ▾ bash {2}ls +2 lines$/m);
		expect(chat.screen()).toContain("    a.ts");

		chat.resize(40);

		await untilShown(chat, /^✓ ▾ bash {2}ls$/m);
		expect(chat.screen()).toContain("  a.ts");
	});

	it("shows the queued inputs and the failure of the last run, and a stop as an interruption", async () => {
		const failure = { taskId: 1, inputs: [1], reason: "model_error", detail: "overloaded" };

		const chat = showChat(
			view([user(1, "Work")], {
				"pi.inbox": { items: [{ id: 2, mode: "followUp", content: "Also   check\nthe tests" }] },
				"pi.live": { runFailure: failure },
			}),
		);

		await untilShown(chat, "Queued  Also check the tests");
		await untilShown(chat, "Run failed: model_error: overloaded");

		chat.change([["s", ["docs", "pi.live", "runFailure", "reason"], "aborted"]]);

		await untilShown(chat, "Interrupted");
		expect(text(chat)).not.toContain("Run failed");
	});

	it("shows a table with one rule under its header, and code without its fences", async () => {
		const answer = "| Name | Size |\n| --- | --- |\n| a.ts | 12 |\n\n```ts\nconst x = 1;\n```\n\nThe end.";
		const chat = showChat(view([user(1, "Show it"), assistant(2, answer)]));

		await untilShown(chat, "The end.");
		const rows = chat.screen().map((row) => row.trim());
		const header = rows.findIndex((row) => /^Name\s+Size$/.test(row));

		expect(header).toBeGreaterThan(-1);
		expect(rows[header + 1]).toMatch(/^─+$/);
		expect(rows[header + 2]).toMatch(/^a\.ts\s+12$/);
		expect(rows).toContain("const x = 1;");
		expect(text(chat)).not.toMatch(/[┌┐└┘├┤│]|```|\u{E000}/u);
	});
});

describe("the composer", () => {
	it("sends the draft on enter", async () => {
		const chat = showChat(view([user(1, "Hello")]));

		await untilShown(chat, "Hello");
		chat.type("plan the change");
		await untilShown(chat, "plan the change");
		chat.send(ENTER);

		await vi.waitFor(() => expect(chat.sent).toEqual(["plan the change"]));
	});

	for (const columns of [50, 120]) {
		const terminal = { columns };

		it(`leaves the view on escape with an empty draft, and does not abort a busy agent, at ${columns} columns`, async () => {
			const chat = showChat(view([user(1, "Work")], { "pi.live": live() }), { terminal });
			let left = false;
			void chat.closed.then(() => (left = true));

			await untilShown(chat, "Work");
			chat.send(ESC);

			await vi.waitFor(() => expect(left).toBe(true), { timeout: 10_000 });
			expect(chat.aborts()).toBe(0);
		});

		it(`clears the draft on escape and keeps the view, at ${columns} columns`, async () => {
			const chat = showChat(view([user(1, "Work")], { "pi.live": live() }), { terminal });
			let left = false;
			void chat.closed.then(() => (left = true));

			await untilShown(chat, "Work");
			chat.type("my draft");
			await untilShown(chat, "my draft");
			chat.send(ESC);

			await vi.waitFor(() => expect(text(chat)).not.toContain("my draft"));
			await chat.quiet();
			expect(left).toBe(false);
			expect(chat.aborts()).toBe(0);
			expect(chat.sent).toEqual([]);
		});

		it(`aborts on /abort, and sends nothing, at ${columns} columns`, async () => {
			const chat = showChat(view([user(1, "Work")], { "pi.live": live() }), { terminal });

			await untilShown(chat, "Work");
			chat.type("/abort");
			chat.send(ENTER);

			await vi.waitFor(() => expect(chat.aborts()).toBe(1));
			expect(chat.sent).toEqual([]);
		});

		it(`shows how to leave and how to stop the agent, at ${columns} columns`, async () => {
			const chat = showChat(view([user(1, "Work")], { "pi.live": live() }), { terminal });

			await untilShown(chat, /\besc\b/);
			await untilShown(chat, /\/abort\b/);
		});
	}

	it("quits on ctrl+c in an empty composer, and ends the watch", async () => {
		const chat = showChat(view([user(1, "Hello")]));

		await untilShown(chat, "Hello");
		expect(chat.watching()).toBe(true);
		chat.send(CTRL_C);

		await chat.closed;
		await vi.waitFor(() => expect(chat.watching()).toBe(false));
	});
});

/** The last row of `chat`: the status line. */
function statusRow(chat: Chat): string {
	return chat.screen().findLast((row) => row.trim().length > 0) ?? "";
}

/** A new Git repository `project` on the branch `branch`, until the end of the test. */
function gitFolder(branch: string): string {
	const parent = mkdtempSync(join(tmpdir(), "place-"));
	onTestFinished(() => rmSync(parent, { recursive: true, force: true }));
	const folder = join(parent, "project");
	mkdirSync(folder);
	execFileSync("git", ["init", "--quiet", "--initial-branch", branch], { cwd: folder });

	return folder;
}

describe("the status line", () => {
	it("shows the folder, its branch, the title, the model, the context and the state", async () => {
		const folder = gitFolder("first-branch");
		const agent: JsonObject = { cwd: folder, model: { provider: "faux", modelId: "faux-model" } };

		const chat = showChat(
			view([user(1, "Work"), assistant(2, "On it.", 24_000)], { "pi.agent": agent, "pi.live": live() }),
		);

		const wanted = ["project", "first-branch", "fake conversation", "faux-model", "ctx 24k", "working"];

		await vi.waitFor(() => expect(statusRow(chat)).toMatch(new RegExp(wanted.join(".*"))), { timeout: 10_000 });

		// The branch is read again when the turn ends.
		execFileSync("git", ["symbolic-ref", "HEAD", "refs/heads/second-branch"], { cwd: folder });
		chat.change([["d", ["docs", "pi.live"]]]);

		await vi.waitFor(() => expect(statusRow(chat)).toMatch(/second-branch.*idle$/), { timeout: 10_000 });
	});

	it("drops one part after the other as the terminal gets narrower, and keeps the state", async () => {
		const agent: JsonObject = {
			cwd: gitFolder("main"),
			model: { provider: "faux", modelId: "faux-model" },
			thinkingLevel: "high",
		};

		const chat = showChat(
			view([user(1, "Work"), assistant(2, "On it.", 24_000)], { "pi.agent": agent, "pi.live": live() }),
			{ terminal: { columns: 84 } },
		);

		await untilShown(chat, "On it.");
		chat.send(CTRL_O);

		// Each width is one column too narrow for the line before it.
		for (const [columns, line] of [
			[84, "project · main · fake conversation  faux-model · high · ctx 24k · expanded · working"],
			[83, "project · main · fake conversation  faux-model · high · ctx 24k · working"],
			[72, "project · main · fake conversation  faux-model · ctx 24k · working"],
			[65, "project · main · fake conversation  ctx 24k · working"],
			[52, "project · main · fake conversation  working"],
			[42, "project · fake conversation  working"],
			[35, "fake conversation  working"],
			[25, "working"],
		] as const) {
			chat.resize(columns);
			await vi.waitFor(() => expect(statusRow(chat).trim().replace(/ {2,}/, "  ")).toBe(line), { timeout: 10_000 });
		}
	});
});

describe("the notices", () => {
	it("shows a refused message as an error, and puts it back into the composer", async () => {
		const chat = showChat(view([user(1, "Hello")]));

		chat.conversation.send = async () => {
			throw new Error("The agent refused the message");
		};

		await untilShown(chat, "Hello");
		chat.type("plan the change");
		chat.send(ENTER);

		await untilShown(chat, "The agent refused the message");
		expect(text(chat)).toContain("plan the change");
	});

	it("tells when the watch ends", async () => {
		const chat = showChat(view([user(1, "Hello")]));

		await untilShown(chat, "Hello");
		chat.end();

		await untilShown(chat, "The watch of the conversation ended");
	});

	it("shows the error that ends the watch", async () => {
		const chat = showChat(view([user(1, "Hello")]));

		await untilShown(chat, "Hello");
		chat.end(new Error("The host is gone"));

		await untilShown(chat, "The host is gone");
	});
});

/** The `message <n>` rows that `chat` shows now. */
function messageRows(chat: Chat): string[] {
	return chat.screen().flatMap((row) => /message \d+/.exec(row) ?? []);
}

/** A chat of 30 messages on a terminal of 20 rows, which shows its last message. */
async function longChat(): Promise<Chat> {
	const chat = showChat(view(messages(30)), { terminal: { rows: 20 } });

	await untilShown(chat, /message 30$/m);

	return chat;
}

describe("scrolling", () => {
	it("keeps the view at the bottom when new output comes", async () => {
		const chat = await longChat();

		chat.append(...messages(1, 30));

		await untilShown(chat, /message 31$/m);
	});

	for (const { name, keys } of [
		{ name: "the page key", keys: [PAGE_UP] },
		{ name: "the mouse wheel", keys: [WHEEL_UP, WHEEL_UP, WHEEL_UP] },
	]) {
		it(`moves the transcript up with ${name}, and keeps it in place when new output comes`, async () => {
			const chat = await longChat();

			for (const key of keys) chat.send(key);

			await vi.waitFor(() => expect(messageRows(chat)).not.toContain("message 30"));
			await chat.quiet();
			const before = messageRows(chat);

			chat.append(...messages(1, 30));
			await chat.quiet();

			expect(messageRows(chat)).toEqual(before);
		});
	}
});
