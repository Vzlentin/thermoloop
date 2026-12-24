import { join } from "node:path";
import { describe, expect, vi } from "vite-plus/test";
import { write } from "../../../packages/workflows/test/support.ts";
import { VERBS } from "../../../packages/workflows/verbs.ts";
import { WAIT, project, start, starts, about, heldTurn, pause, inChat } from "./chat-runs.ts";
import type { ChatModel } from "./chat.ts";
import { type HarnessHost, onHarness, type Turn } from "./harness-host.ts";

describe("the workflow tool", () => {
	onHarness("takes the verbs, starts a run at once, and gives its end to the chat once", async (host) => {
		await project(host);
		const turn = heldTurn(host);

		await inChat(host, async (chat) => {
			const tool = chat.session.getAllTools().find(({ name }) => name === "workflow");
			const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

			expect(plain(tool?.parameters).properties).toEqual(
				plain(Object.fromEntries(Object.entries(VERBS).map(([verb, { input }]) => [verb, input]))),
			);
			starts(chat, host);
			await chat.session.prompt("start k-built built");
			await turn.asked;
			const result = chat.turns.find(({ role }) => role === "toolResult");

			expect(result?.text).toContain("k-built");
			expect(result?.text).toContain("running");
			expect((await host.show("k-built")).run.state).toBe("running");
			expect(about(chat, "k-built")).toEqual([]);

			turn.answer({ text: "BUILT" });
			await chat.session.prompt("start k-broken broken");
			await vi.waitFor(() => {
				for (const [key, end] of [
					["k-built", "BUILT"],
					["k-broken", "broken badly"],
				] as const) {
					const [message] = about(chat, key);

					expect(message).toContain(end);
					expect(chat.turns).toContainEqual({ role: "user", text: message });
				}
			}, WAIT);
			await pause(1000);
			expect([about(chat, "k-built").length, about(chat, "k-broken").length]).toEqual([1, 1]);
		});
	});

	onHarness("gives a question of a run to the chat once, and takes the answer of the tool", async (host) => {
		await project(host);

		await inChat(host, async (chat) => {
			chat.act(async ({ role, text }) => {
				if (role === "user" && text === "ask me") return start(host, "k-asks", "asks");

				if (role !== "user" || !text.includes("Which color?")) return undefined;
				const { question } = (await host.show("k-asks")).run;

				return { answer: { key: "k-asks", question: question?.id, text: "blue" } };
			});
			await chat.session.prompt("ask me");
			await vi.waitFor(() => expect(about(chat, "took blue")).toHaveLength(1), WAIT);
			const [asked, ended] = about(chat, "k-asks");
			const { steps } = await host.show("k-asks");
			const id = steps.find(({ kind }) => kind === "input")?.id;

			expect(asked).toContain("Which color?");
			expect(asked).toContain(String(id));
			expect(ended).toContain("took blue");
			expect((await host.show("k-asks")).run).toMatchObject({ state: "completed", result: "took blue" });
			await pause(1000);
			expect(about(chat, "k-asks")).toHaveLength(2);
		});
	});

	onHarness(
		"gives nothing twice after a reload, and the end of a run that ended while no Pi was open",
		async (host) => {
			await project(host);
			let file = "";

			await inChat(host, async (chat) => {
				starts(chat, host);
				await chat.session.prompt("start k-early quick");
				await vi.waitFor(() => expect(about(chat, "k-early")).toHaveLength(1), WAIT);
				await chat.session.prompt("start k-late gated");
				file = chat.file;
			});
			await write(join(host.cwd, "go"), "");
			expect((await host.show("k-late", 30_000)).run.state).toBe("completed");

			await inChat(
				host,
				async (chat) => {
					await vi.waitFor(() => expect(about(chat, "k-late")).toHaveLength(1), WAIT);
					expect(about(chat, "k-late")[0]).toContain("late result");
					await pause(1000);
					expect([about(chat, "k-early").length, about(chat, "k-late").length]).toEqual([1, 1]);
				},
				file,
			);
		},
	);

	onHarness("gives nothing of a run that another chat or the command started", async (host) => {
		await project(host);

		await inChat(host, async (mine) => {
			starts(mine, host);
			await inChat(host, async (theirs) => {
				starts(theirs, host);
				await host.start({ key: "k-command", workflow: "quick", cwd: host.cwd });
				await theirs.session.prompt("start k-theirs quick");
				await vi.waitFor(() => expect(about(theirs, "k-theirs")).toHaveLength(1), WAIT);
				expect((await host.show("k-command", 30_000)).run.state).toBe("completed");
			});
			await mine.session.prompt("start k-mine quick");
			await vi.waitFor(() => expect(about(mine, "k-mine")).toHaveLength(1), WAIT);
			await pause(1000);
			expect(mine.messages()).toEqual(about(mine, "k-mine"));
		});
	});
});

/** A model of the host that is not its default, at a thinking level that is not the host's default. */
const CHAT_MODEL: ChatModel = { provider: "fake", id: "other", thinking: "high" };

/** Answers each turn of an agent with "ok", and keeps the turns. */
function keptTurns(host: HarnessHost): Turn[] {
	const turns: Turn[] = [];

	host.turns((turn) => {
		turns.push(turn);

		return { text: "ok" };
	});

	return turns;
}

/** The model and the thinking level of the turn whose prompt has `text`. */
function modelOf(turns: readonly Turn[], text: string) {
	const turn = turns.find(({ prompt }) => prompt.includes(text));

	return { model: turn?.model, thinking: turn?.thinking };
}

describe("the model of a run that a chat starts", () => {
	onHarness("is the model and the thinking level of the chat, without a config", async (host) => {
		await write(join(host.cwd, ".workflows/scripts/solo.js"), `return agent("solo turn");`);
		const turns = keptTurns(host);

		await inChat(
			host,
			async (chat) => {
				starts(chat, host);
				await chat.session.prompt("start k-solo solo");
				expect((await host.show("k-solo", 30_000)).run.state).toBe("completed");
			},
			undefined,
			{ model: CHAT_MODEL },
		);
		expect(modelOf(turns, "solo turn")).toEqual({ model: host.otherModel, thinking: "high" });
	});

	onHarness("stays after a restart of the host, and goes to a child run", async (host) => {
		await write(
			join(host.cwd, ".workflows/scripts/long.js"),
			`await agent("early turn"); await sleep(1500); await agent("late turn"); return run("child");`,
		);
		await write(join(host.cwd, ".workflows/scripts/child.js"), `return agent("child turn");`);
		const turns = keptTurns(host);

		await inChat(
			host,
			async (chat) => {
				starts(chat, host);
				await chat.session.prompt("start k-long long");
				await vi.waitFor(async () => {
					const { steps } = await host.show("k-long");

					expect(steps.some(({ kind }) => kind === "sleep")).toBe(true);
				}, WAIT);
				await host.restart();
				expect((await host.show("k-long", 30_000)).run.state).toBe("completed");
			},
			undefined,
			{ model: CHAT_MODEL },
		);

		for (const text of ["early turn", "late turn", "child turn"]) {
			expect(modelOf(turns, text)).toEqual({ model: host.otherModel, thinking: "high" });
		}
	});

	onHarness("gives way to a role of the config, for that role only", async (host) => {
		await write(
			join(host.cwd, ".workflows/scripts/roles.js"),
			`await agent("judge turn", { as: "judge" }); return agent("fixer turn", { as: "fixer" });`,
		);
		await write(
			join(host.cwd, ".workflows/config.json"),
			JSON.stringify({ roles: { judge: { model: host.defaultModel } } }),
		);
		const turns = keptTurns(host);

		await inChat(
			host,
			async (chat) => {
				starts(chat, host);
				await chat.session.prompt("start k-roles roles");
				expect((await host.show("k-roles", 30_000)).run.state).toBe("completed");
			},
			undefined,
			{ model: CHAT_MODEL },
		);
		const judge = modelOf(turns, "judge turn");

		expect(judge.model).toBe(host.defaultModel);
		expect(judge.thinking).not.toBe("high");
		expect(modelOf(turns, "fixer turn")).toEqual({ model: host.otherModel, thinking: "high" });
	});
});
