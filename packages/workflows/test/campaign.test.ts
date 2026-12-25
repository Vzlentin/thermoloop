import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect } from "vite-plus/test";
import type { RunView } from "../verbs.ts";
import type { BareHost } from "./bare-host.ts";
import type { FakeAnswer, FakeTurn } from "./conformance.ts";
import { git, onHost, repository, until, write } from "./support.ts";

const PASS = Array.from({ length: 7 }, () => "PASS");

/** A phase of a run: its title, its number and the phases to come. */
type Stage = readonly [phase: string | undefined, number: number | undefined, next: readonly string[] | undefined];

const stageOf = ({ phase, phaseNumber, next }: RunView): Stage => [phase, phaseNumber, next];

/** Agents that plan with `plans`, write one file for each piece of work, ship each review, and judge with `verdicts`.
 * Gives what they did, and the phases of the run in which they did it. */
function agents(host: BareHost, key: string, plans: object[], verdicts: ("PASS" | "FAIL")[]) {
	const seen: string[] = [];
	const stages: Stage[] = [];

	host.turns(async ({ prompt }: FakeTurn): Promise<FakeAnswer> => {
		const stage = stageOf((await host.show(key)).run);

		if (stage[0] !== stages.at(-1)?.[0]) stages.push(stage);

		if (prompt.startsWith("Plan this goal") || prompt.startsWith("The answer:")) {
			seen.push("plan");

			return { result: plans.shift() };
		}

		if (prompt.includes("text is your report")) {
			seen.push(/Write only these tests|Judge says|Build the \w+/.exec(prompt)?.[0] ?? "implement");
			await write(join((await host.show(key)).run.cwd, `file-${seen.length}`), "x\n");

			return {
				result: {
					text: "done",
					subject: `feat: step ${seen.length}`,
					body: `Adds file-${seen.length}.`,
					notes: [],
				},
			};
		}

		if (prompt.startsWith("You are deciding whether to merge")) {
			seen.push("judge");
			const verdict = verdicts.shift() ?? "PASS";

			return {
				result: {
					answers: [verdict, ...PASS.slice(1)],
					findings: verdict === "PASS" ? [] : ["1 FAIL Judge says no"],
					divergence: "none",
				},
			};
		}

		seen.push("review");

		return { result: "SHIP" };
	});

	return { seen, stages };
}

const part = (name: string, shared = false) => ({
	title: name,
	text: `Build the ${name}`,
	reason: "it is needed",
	shared,
});

const plan = (fields: Readonly<Record<string, unknown>>) => ({
	subject: "feat: the goal",
	questions: [],
	tests: "",
	parts: [part("whole")],
	...fields,
});

/** The one commit that `branch` has after `base`: its message and its files. */
function commitOf(cwd: string, base: string, branch: string) {
	expect(git(cwd, "rev-parse", `${branch}^`)).toBe(base);

	return {
		message: git(cwd, "log", "-1", "--format=%B", branch),
		files: git(cwd, "diff", "--name-only", base, branch).split("\n"),
	};
}

describe("the campaign of the kit", () => {
	onHost(
		"asks once before any code, writes the tests first, and reviews only the part that others build on",
		async (host) => {
			const base = await repository(host.cwd);
			const parts = [part("schema", true), part("page")];

			const { seen, stages } = agents(
				host,
				"goal",
				[plan({ questions: ["May it edit CI?"] }), plan({ tests: "the page shows", parts })],
				["PASS"],
			);

			await host.start({ key: "goal", workflow: "campaign", args: { goal: "Show it" }, cwd: host.cwd });
			const { run: asked } = await until(host, "goal", ({ run: { state } }) => state === "waiting");

			expect(asked.question?.text).toContain("1. May it edit CI?");
			expect(asked.question?.text).toContain("1. whole: it is needed");
			expect(seen).toEqual(["plan"]);
			expect(stageOf(asked)).toEqual(["check the goal", 1, undefined]);
			expect(git(asked.cwd, "rev-parse", "HEAD")).toBe(base);
			await host.answer("goal", asked.question?.id ?? 0, "yes");
			const { run, log } = await until(host, "goal", ({ run: { state } }) => state !== "running");

			expect(run).toMatchObject({ state: "completed", exit: 0, result: { status: "done", score: 1 } });
			expect(seen).toEqual([
				"plan",
				"plan",
				"Write only these tests",
				"Build the schema",
				"review",
				"Build the page",
				"review",
				"judge",
			]);
			expect(stages).toEqual([
				["check the goal", 1, undefined],
				["tests of the goal", 2, ["schema", "page", "review the branch", "judge"]],
				["schema", 3, ["page", "review the branch", "judge"]],
				["page", 4, ["review the branch", "judge"]],
				["review the branch", 5, ["judge"]],
				["judge", 6, []],
			]);
			expect(log.join("\n")).toContain("1. schema (reviewed on its own): it is needed");
			expect(run.result).toMatchObject({ change: { branch: "feat/the-goal" } });
			expect(git(host.cwd, "status", "--porcelain")).toBe("");
			expect(commitOf(host.cwd, base, "feat/the-goal")).toEqual({
				message: "feat: the goal\n\nAdds file-3.\n\nAdds file-4.\n\nAdds file-6.",
				files: ["file-3", "file-4", "file-6"],
			});
		},
	);

	onHost("goes on with no question, and fixes once what the judge rejects", async (host) => {
		const base = await repository(host.cwd);
		const { seen, stages } = agents(host, "again", [plan({})], ["FAIL", "FAIL"]);

		await host.start({ key: "again", workflow: "campaign", args: { goal: "Show it" }, cwd: host.cwd });
		const { run } = await until(host, "again", ({ run: { state } }) => state !== "running");

		expect(run).toMatchObject({ exit: 1, result: { status: "rejected", findings: "1 FAIL Judge says no" } });
		expect(seen).toEqual(["plan", "Build the whole", "review", "judge", "Judge says", "review", "judge"]);
		expect(stages[1]).toEqual(["whole", 2, ["review the branch", "judge"]]);
		expect(run.result).toMatchObject({
			head: git(run.cwd, "rev-parse", "--short", "HEAD"),
			report: ["Not ready to merge: 6 of the 7 checks passed.", "  Judge says no", "branch feat/step-5"],
		});
		expect(commitOf(host.cwd, base, "feat/step-5")).toEqual({
			message: "feat: step 5\n\nAdds file-5.",
			files: ["file-2", "file-5"],
		});
	});

	onHost("stops before any code when the answer is stop", async (host) => {
		await repository(host.cwd);
		const { seen } = agents(host, "no", [plan({ questions: ["Sure?"] })], []);

		await host.start({ key: "no", workflow: "campaign", args: { goal: "Show it" }, cwd: host.cwd });
		const { run } = await until(host, "no", ({ run: { state } }) => state === "waiting");

		await host.answer("no", run.question?.id ?? 0, " Stop ");
		expect((await until(host, "no", ({ run: { state } }) => state !== "running")).run.result).toMatchObject({
			status: "stopped",
		});
		expect(seen).toEqual(["plan"]);
	});

	onHost("keeps all the work on the branch when the one commit fails", async (host) => {
		const base = await repository(host.cwd);
		const hook = join(host.cwd, ".git/hooks/commit-msg");

		await write(hook, '#!/bin/sh\n! grep -q refused "$1"\n');
		await chmod(hook, 0o755);

		const script = `for (const name of ["a", "b"]) { await sh("echo x > " + name); await commitAll(name); }
await squash(args.base, "refused: both");`;

		await host.start({ key: "half", workflow: "half", script, args: { base }, cwd: host.cwd });
		const { run } = await until(host, "half", ({ run: { state } }) => state !== "running");

		expect(run.state).toBe("failed");
		expect(commitOf(host.cwd, base, "HEAD").files).toEqual(["a", "b"]);
	});

	onHost("ships one piece of work with no plan", async (host) => {
		await repository(host.cwd);
		const { seen } = agents(host, "one", [], ["PASS"]);

		await host.start({ key: "one", workflow: "ship", args: { item: "Build the thing" }, cwd: host.cwd });
		const { run } = await until(host, "one", ({ run: { state } }) => state !== "running");

		expect(run).toMatchObject({ exit: 0, result: { status: "shipped", change: { branch: "feat/step-1" } } });
		expect(seen).toEqual(["Build the thing", "review", "judge"]);
	});

	for (const [workflow, text] of [
		["ship", "item"],
		["campaign", "goal"],
	] as const) {
		for (const [name, given, count] of [
			["the rounds of config.json", {}, 1],
			["the rounds of its start over those of config.json", { rounds: 2 }, 2],
		] as const) {
			onHost(`gives the review of a ${workflow} ${name}`, async (host) => {
				await repository(host.cwd);
				await write(join(host.cwd, ".workflows/config.json"), '{ "rounds": 1 }');
				let reviews = 0;
				let builds = 0;

				host.turns(async ({ prompt }: FakeTurn): Promise<FakeAnswer> => {
					if (prompt.startsWith("Plan this goal")) return { result: plan({}) };

					if (prompt.includes("text is the findings")) return { result: { text: "F1 is a bug", notes: [] } };

					if (prompt.includes("text is your report")) {
						builds += 1;
						await write(join((await host.show("few")).run.cwd, `file-${builds}`), "x\n");

						return { result: { text: "done", subject: "feat: step", body: "", notes: [] } };
					}

					reviews += 1;

					return { result: "FIX" };
				});
				await host.start({ key: "few", workflow, args: { [text]: "Build it", ...given }, cwd: host.cwd });
				const { run } = await until(host, "few", ({ run: { state } }) => state !== "running");

				expect(run).toMatchObject({ exit: 1, result: { status: "stopped" } });
				expect(reviews).toBe(count);
			});
		}
	}

	onHost("ships without a judge for a script that judges the commit itself", async (host) => {
		await repository(host.cwd);
		const { seen } = agents(host, "own", [], ["FAIL"]);
		const item = "Build the thing";

		await host.start({
			key: "own",
			workflow: "own",
			script: `const start = await sh("git rev-parse HEAD");
const shipped = await run("ship", { item: "${item}", start, judge: false, direct: true });
return { shipped: shipped.status, ...(await judgeCommit("${item}", start, shipped)) };`,
			args: {},
			cwd: host.cwd,
		});
		const { run } = await until(host, "own", ({ run: { state } }) => state !== "running");

		expect(run).toMatchObject({
			state: "completed",
			result: { shipped: "shipped", status: "rejected", subject: "feat: step 1", findings: ["1 FAIL Judge says no"] },
		});
		expect(seen).toEqual([item, "review", "judge"]);
	});

	onHost("says the phases of a ship to come from its start, and those that a rejected judge adds", async (host) => {
		await repository(host.cwd);
		const { stages } = agents(host, "phases", [], ["FAIL", "PASS"]);

		await host.start({ key: "phases", workflow: "ship", args: { item: "Build the thing" }, cwd: host.cwd });
		const { run } = await until(host, "phases", ({ run: { state } }) => state !== "running");

		expect(run).toMatchObject({ exit: 0, result: { status: "shipped" } });
		expect(stages).toEqual([
			["implement", 1, ["review the branch", "judge"]],
			["review the branch", 2, ["judge"]],
			["judge", 3, []],
			["fix what the judge found", 4, ["review the fix", "judge"]],
			["review the fix", 5, ["judge"]],
			["judge", 6, []],
		]);
	});
});
