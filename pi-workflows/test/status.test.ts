import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, vi } from "vite-plus/test";
import { WAIT, project, starts, heldTurn, inChat } from "./chat-runs.ts";
import { onHarness } from "./harness-host.ts";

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

describe("the phases above the editor", () => {
	onHarness("are in the order that they came, also one that comes again", async (host) => {
		await project(host);
		const turn = heldTurn(host);

		await inChat(host, async (chat) => {
			starts(chat, host);
			await chat.session.prompt("start k-again again");
			await turn.asked;
			await vi.waitFor(() => expect([...chat.statuses.values()].join("\n")).toMatch(/✓ judge\s+✓ fix\s+◉ judge/), WAIT);
			turn.answer({ text: "BUILT" });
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
