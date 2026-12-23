import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { describe, expect, vi } from "vite-plus/test";
import { textOf } from "../../harness/test/helpers.ts";
import type { FakeAnswer } from "../../workflows/test/conformance.ts";
import { write } from "../../workflows/test/support.ts";
import { VERBS } from "../../workflows/verbs.ts";
import { type Chat, type ChatModel, type ChatOptions, openChat } from "./chat.ts";
import { type HarnessHost, onHarness, type Turn } from "./harness-host.ts";

const SCRIPTS = {
	built: `phase("building"); return agent("build it");`,
	staged: `phase("plan", ["build", "review", "judge"]); phase("build"); return agent("build it");`,
	broken: `throw new Error("broken badly");`,
	quick: `return "quick result";`,
	asks: `await sh("echo ready"); const color = await input("Which color?"); return "took " + color;`,
	gated: `phase("waiting"); while (!(await ok("test -e go"))) await sleep(200); return "late result";`,
	staffed: `await agent("review it", { as: "reviewer" }); return run("inner");`,
	inner: `return agent("build it", { as: "implementer" });`,
	judged: `title("Build the long goal text");
return { status: "rejected", score: 0.5, findings: ["2 FAIL a.js:1 the test is missing"], report: ["Not ready.", "  the test is missing"] };`,
	failing: `title("Broken goal text"); throw new Error("broken badly");`,
};

/** A shell command of the \`workflows\` CLI, which an install does not put on the PATH. */
const COMMAND = /(?<![/\w-])workflows (?:answer|show|list|log|wait|stop|resume|attach)\b/;

/** A theme that colours nothing: each method gives its text. */
const PLAIN = new Proxy(
	{},
	{
		get:
			() =>
			(...args: unknown[]) =>
				args.findLast((arg) => typeof arg === "string") ?? "",
	},
) as Theme;

/** The rows of `component` at 120 columns that are not blank, without colours. */
function rowsOf(component: Component | undefined): string[] {
	return (
		component
			?.render(120)
			// oxlint-disable-next-line no-control-regex -- the colours of the terminal.
			.map((row) => row.replace(/\x1b\[[0-9;]*m/g, "").trim())
			.filter((row) => row !== "") ?? []
	);
}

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
	options?: ChatOptions,
): Promise<void> {
	const chat = await openChat(host.cwd, file, options);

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

describe("the messages of a run", () => {
	onHarness("start no turn while the person types, and come once the editor is empty", async (host) => {
		await project(host);

		await inChat(host, async (chat) => {
			starts(chat, host);
			chat.type("a draft");
			await chat.session.prompt("start k-draft-end quick");
			await chat.session.prompt("start k-draft-asks asks");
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
				expect(status(), "the rest is unknown").not.toMatch(/Step \d/);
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

	onHarness("says which step of how many a run is at, when the rest is known", async (host) => {
		await project(host);
		const turn = heldTurn(host);

		await inChat(host, async (chat) => {
			starts(chat, host);
			await chat.session.prompt("start k-staged staged");
			await turn.asked;
			await vi.waitFor(() => expect([...chat.statuses.values()].join("\n")).toContain("Step 2 of 4"), WAIT);
			turn.answer({ text: "BUILT" });
			await vi.waitFor(() => expect(chat.statuses.size).toBe(0), WAIT);
		});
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
			expect(shown, "the rest is unknown").not.toMatch(/Step \d/);
		});
	});

	onHarness("says the step of a run that goes on, and lists the phases to come", async (host) => {
		await project(host);
		const turn = heldTurn(host);

		await host.start({ key: "k-staged", workflow: "staged", cwd: host.cwd });
		await turn.asked;

		await inChat(host, async (chat) => {
			chat.choose(({ options }) => options.find((option) => option.includes("k-staged")));
			await chat.session.prompt("/workflows");
			const shown = chat.shown.find((text) => text.startsWith("run k-staged")) ?? "";

			expect(shown).toContain("Step 2 of 4");
			expect(shown).toMatch(/\bbuild\b[^]*\breview\b[^]*\bjudge\b/);
		});
		turn.answer({ text: "BUILT" });
	});

	onHarness("lists only the runs that started in the folder of the chat", async (host) => {
		await project(host);
		const other = join(host.cwd, "..", "other");

		await mkdir(other);
		await host.start({ key: "k-here", workflow: "quick", cwd: host.cwd });
		await host.start({ key: "k-other", workflow: "other", script: "return 1;", cwd: other });
		expect((await host.show("k-other", 30_000)).run.state).toBe("completed");

		await inChat(host, async (chat) => {
			await chat.session.prompt("/workflows");
			const [list] = chat.selects;

			expect(list?.options.some((option) => option.includes("k-here"))).toBe(true);
			expect(list?.options.some((option) => option.includes("k-other"))).toBe(false);
		});
	});

	onHarness("opens an agent of the chosen run or of its child runs, the working one first", async (host) => {
		await project(host);
		const asked = Promise.withResolvers<void>();
		const held = Promise.withResolvers<void>();

		host.turns(async ({ prompt }) => {
			if (!prompt.includes("build it")) return { text: "reviewed" };
			asked.resolve();
			await held.promise;

			return { text: "BUILT" };
		});
		await host.start({ key: "k-staffed", workflow: "staffed", cwd: host.cwd });
		await asked.promise;

		try {
			await inChat(
				host,
				async (chat) => {
					chat.choose(({ options }) =>
						chat.selects.length === 1 ? options.find((option) => option.includes("k-staffed")) : options[0],
					);
					await chat.session.prompt("/workflows");
					const agents = chat.selects[1];

					expect(agents?.options).toHaveLength(2);
					expect(agents?.options[0]).toContain("implementer");
					expect(agents?.options[1]).toContain("reviewer");
					const run = chat.shown.findIndex((text) => text.startsWith("run k-staffed"));

					expect(run).toBeGreaterThan(chat.shown.indexOf(chat.selects[0]?.options.at(-1) ?? ""));
					expect(run).toBeLessThan(chat.shown.indexOf("Open an agent"));
					expect(chat.customs).toBe(1);
				},
				undefined,
				{ mode: "tui" },
			);
		} finally {
			held.resolve();
		}
	});
});
