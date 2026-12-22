import { join } from "node:path";
import { describe, expect, vi } from "vite-plus/test";
import type { FakeAnswer } from "../../workflows/test/conformance.ts";
import { write } from "../../workflows/test/support.ts";
import { VERBS } from "../../workflows/verbs.ts";
import { type Chat, type ChatModel, openChat } from "./chat.ts";
import { type HarnessHost, onHarness, type Turn } from "./harness-host.ts";

const SCRIPTS = {
	built: `phase("building"); return agent("build it");`,
	broken: `throw new Error("broken badly");`,
	quick: `return "quick result";`,
	asks: `await sh("echo ready"); const color = await input("Which color?"); return "took " + color;`,
	gated: `phase("waiting"); while (!(await ok("test -e go"))) await sleep(200); return "late result";`,
};

const WAIT = { timeout: 30_000, interval: 50 };

async function project(host: HarnessHost): Promise<void> {
	await Promise.all(
		Object.entries(SCRIPTS).map(([name, text]) => write(join(host.cwd, `.workflows/scripts/${name}.js`), text)),
	);
}

/** The arguments of a `workflow` call that starts `workflow` under `key`. */
const start = (host: HarnessHost, key: string, workflow: string) => ({ start: { key, workflow, cwd: host.cwd } });

/** Makes the chat's model start each run whose key a user message gives as `start <key> <workflow>`. */
function starts(chat: Chat, host: HarnessHost): void {
	chat.act(({ role, text }) => {
		const [word, key = "", workflow = ""] = text.split(" ");

		return role === "user" && word === "start" ? start(host, key, workflow) : undefined;
	});
}

/** The messages of the extension in the chat that name `key`. */
const about = (chat: Chat, key: string) => chat.messages().filter((text) => text.includes(key));

/** A turn of an agent of a run that waits until the test lets it go. */
function heldTurn(host: HarnessHost) {
	const asked = Promise.withResolvers<void>();
	const answer = Promise.withResolvers<FakeAnswer>();

	host.turns(() => {
		asked.resolve();

		return answer.promise;
	});

	return { asked: asked.promise, answer: answer.resolve };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `test` with a chat in the folder of `host`, and closes the chat. */
async function inChat(
	host: HarnessHost,
	test: (chat: Chat) => Promise<void>,
	file?: string,
	model?: ChatModel,
): Promise<void> {
	const chat = await openChat(host.cwd, file, model);

	try {
		await test(chat);
	} finally {
		await chat.close();
	}
}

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
			CHAT_MODEL,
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
			CHAT_MODEL,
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
			CHAT_MODEL,
		);
		const judge = modelOf(turns, "judge turn");

		expect(judge.model).toBe(host.defaultModel);
		expect(judge.thinking).not.toBe("high");
		expect(modelOf(turns, "fixer turn")).toEqual({ model: host.otherModel, thinking: "high" });
	});
});

describe("the status line", () => {
	onHarness("shows the workflow, the phase and a long step of the chat's runs, until none is open", async (host) => {
		await project(host);
		const turn = heldTurn(host);

		try {
			await inChat(host, async (chat) => {
				const status = () => [...chat.statuses.values()].join("\n");

				starts(chat, host);
				await chat.session.prompt("start k-status built");
				await turn.asked;
				await vi.waitFor(() => {
					expect(status()).toContain("built");
					expect(status()).toContain("building");
				}, WAIT);
				expect(status()).not.toContain("running for");
				vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
				vi.setSystemTime(Date.now() + 11 * 60_000 + 10_000);
				await vi.waitFor(() => expect(status()).toContain("running for 11m"), WAIT);
				expect(status()).not.toContain("quiet");
				turn.answer({ text: "BUILT" });
				await vi.waitFor(() => expect(chat.statuses.size).toBe(0), WAIT);
			});
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("/workflows", () => {
	onHarness("lists the runs of the project, and shows the steps and the question of one", async (host) => {
		await project(host);
		await host.start({ key: "k-done", workflow: "quick", cwd: host.cwd });
		await host.start({ key: "k-open", workflow: "asks", cwd: host.cwd });
		await vi.waitFor(async () => expect((await host.show("k-open")).run.state).toBe("waiting"), WAIT);
		const { steps } = await host.show("k-open");

		await inChat(host, async (chat) => {
			chat.choose(({ options }) => options.find((option) => option.includes("k-open")));
			await chat.session.prompt("/workflows");
			const [list] = chat.selects;

			expect(list?.options.some((option) => option.includes("k-done"))).toBe(true);
			expect(list?.options.some((option) => option.includes("k-open"))).toBe(true);
			const shown = chat.shown.slice(chat.shown.indexOf(list?.options.at(-1) ?? "") + 1).join("\n");

			for (const { label } of steps) expect(shown).toContain(label);
			expect(shown).toContain("Which color?");
		});
	});
});
