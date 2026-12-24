import { join } from "node:path";
import { describe, expect, vi } from "vite-plus/test";
import { textOf } from "../../../packages/harness/test/helpers.ts";
import { write } from "../../../packages/workflows/test/support.ts";
import { COMMAND, PLAIN, rowsOf, WAIT, project, start, starts, about, pause, inChat } from "./chat-runs.ts";
import { onHarness } from "./harness-host.ts";

describe("the messages of a run", () => {
	onHarness("start no turn while the person types, and come once the editor is empty", async (host) => {
		await project(host);

		await inChat(host, async (chat) => {
			starts(chat, host);
			chat.type("a draft");
			await chat.session.prompt("start k-draft-end gated");
			await chat.session.prompt("start k-draft-asks asksLate");
			// A message that comes while the chat works goes into its turn, so the runs go on once the chat is idle.
			await write(join(host.cwd, "go"), "");
			await vi.waitFor(async () => {
				expect((await host.show("k-draft-end")).run.state).toBe("completed");
				expect((await host.show("k-draft-asks")).run.state).toBe("waiting");
			}, WAIT);
			const turns = chat.turns.length;

			await pause(6000);
			expect([...about(chat, "k-draft-end"), ...about(chat, "k-draft-asks")]).toEqual([]);
			expect(chat.turns.length).toBe(turns);

			chat.type("");
			await vi.waitFor(() => {
				expect(about(chat, "k-draft-end")).toHaveLength(1);
				expect(about(chat, "k-draft-asks")).toHaveLength(1);
			}, WAIT);
			await vi.waitFor(() => {
				for (const message of [...about(chat, "k-draft-end"), ...about(chat, "k-draft-asks")]) {
					expect(chat.turns).toContainEqual({ role: "user", text: message });
				}
			}, WAIT);
			await pause(1000);
			expect([about(chat, "k-draft-end").length, about(chat, "k-draft-asks").length]).toEqual([1, 1]);
		});
	});

	onHarness("show the person only the question, and give the agent the instructions too", async (host) => {
		await project(host);

		await inChat(host, async (chat) => {
			starts(chat, host);
			await chat.session.prompt("start k-shown asks");
			await vi.waitFor(() => expect(about(chat, "k-shown")).toHaveLength(1), WAIT);
			const [content = ""] = about(chat, "k-shown");

			const message = chat.session.messages.findLast(
				(each) => each.role === "custom" && each.customType === "workflow",
			);

			if (message?.role !== "custom") throw new Error("no message of the run");
			const renderer = chat.session.extensionRunner.getMessageRenderer("workflow");
			const shown = rowsOf(renderer?.(message, { expanded: false, outputPad: 0 } as never, PLAIN)).join("\n");

			expect(shown).toContain("Which color?");

			for (const line of content.split("\n").filter((each) => each.trim() !== "" && !each.includes("Which color?"))) {
				expect(shown).not.toContain(line.trim());
			}

			expect(content).toContain("Which color?");
			expect(content).toMatch(/\banswer\b/i);
		});
	});

	onHarness("say how a run ended: its state, then its report or its error, not its title", async (host) => {
		await project(host);

		await inChat(host, async (chat) => {
			starts(chat, host);
			await chat.session.prompt("start k-judged judged");
			await chat.session.prompt("start k-failing failing");
			await vi.waitFor(() => {
				expect(about(chat, "k-judged")).toHaveLength(1);
				expect(about(chat, "k-failing")).toHaveLength(1);
			}, WAIT);
			const [judged = ""] = about(chat, "k-judged");
			const [failing = ""] = about(chat, "k-failing");

			expect(judged.split("\n").slice(1)).toEqual(["Not ready.", "  the test is missing"]);
			expect(judged).not.toContain("Build the long goal text");
			expect(failing).toMatch(/failed/i);
			expect(failing).toContain("broken badly");
			expect(failing).not.toContain("Broken goal text");
		});
	});

	onHarness(
		"name no workflows command, and show one short line for the call and the result of the tool",
		async (host) => {
			await project(host);

			await inChat(host, async (chat) => {
				const args = start(host, "k-words", "asks");

				chat.act(({ role, text }) => (role === "user" && text === "ask me" ? args : undefined));
				await chat.session.prompt("ask me");
				await vi.waitFor(() => expect(about(chat, "k-words")).toHaveLength(1), WAIT);
				chat.choose(({ options }) => options.find((option) => option.includes("k-words")));
				await chat.session.prompt("/workflows");

				const result = chat.session.messages.find((each) => each.role === "toolResult" && each.toolName === "workflow");

				if (result?.role !== "toolResult") throw new Error("no result of the workflow tool");
				expect(JSON.parse(textOf(result))).toMatchObject({ key: "k-words" });
				const tool = chat.session.getToolDefinition("workflow");

				const context = {
					args,
					toolCallId: "call-1",
					invalidate: () => {},
					lastComponent: undefined,
					state: {},
					cwd: host.cwd,
					executionStarted: true,
					argsComplete: true,
					isPartial: false,
					expanded: false,
					showImages: false,
					isError: false,
				} as never;

				const call = rowsOf(tool?.renderCall?.(args, PLAIN, context));

				const shown = rowsOf(
					tool?.renderResult?.(
						{ content: result.content, details: result.details },
						{ expanded: false, isPartial: false },
						PLAIN,
						context,
					),
				);

				for (const rows of [call, shown]) {
					expect(rows).toHaveLength(1);
					expect(rows[0]).not.toContain("{");
				}

				for (const text of [...chat.messages(), ...chat.shown, ...chat.turns.map(({ text }) => text)]) {
					expect(text).not.toMatch(COMMAND);
				}
			});
		},
	);
});
