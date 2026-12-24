import { join } from "node:path";
import { describe, expect } from "vite-plus/test";
import type { FakeTurn } from "./conformance.ts";
import { git, onHost, repository, until, write } from "./support.ts";

describe("the thermoloop of the kit", () => {
	onHost("fixes the findings of a review, commits each round, and ends when a fresh reviewer ships", async (host) => {
		await repository(host.cwd);
		git(host.cwd, "checkout", "-q", "-b", "feature");
		await write(join(host.cwd, "new.txt"), "bug\n");
		git(host.cwd, "add", "-A");
		git(host.cwd, "commit", "-q", "-m", "add the file");
		const reviews: string[] = [];

		host.turns(async ({ prompt }: FakeTurn) => {
			if (prompt.includes("text is the findings"))
				return { result: { text: "F1 new.txt:1 is a bug", notes: ["read it"] } };

			if (prompt.includes("text is your report")) {
				expect(prompt).toContain("F1 new.txt:1 is a bug");
				await write(join(host.cwd, "new.txt"), "fixed\n");

				return { result: { text: "fixed F1", subject: "fix: mend the file", body: "", notes: [] } };
			}

			reviews.push(prompt);

			return { result: reviews.length === 1 ? "FIX" : "SHIP" };
		});
		await host.start({ key: "loop", workflow: "thermoloop", args: { item: "Add a file" }, cwd: host.cwd });
		const { run, steps } = await until(host, "loop", ({ run: { state } }) => state !== "running");

		expect(run).toMatchObject({ state: "completed", exit: 0, result: { status: "approved", rounds: 2 } });
		expect(run.result).toMatchObject({ report: ["The review found nothing more to fix, after 1 round of fixes."] });
		// The first round has the review and its findings, and the second one the fix and its review.
		expect(
			steps.filter(({ kind }) => kind === "agent" || kind === "run").map(({ kind, phase }) => [kind, phase]),
		).toEqual([
			["agent", "review, round 1"],
			["agent", "review, round 1"],
			["run", "review, round 2"],
			["agent", "review, round 2"],
		]);
		expect(reviews).toHaveLength(2);
		expect(reviews[1]).toContain("fixed F1");
		expect(git(host.cwd, "log", "-1", "--format=%s")).toBe("fix: mend the file");
		expect(git(host.cwd, "status", "--porcelain")).toBe("");
	});

	onHost("says what the last review still finds, with no number of the review", async (host) => {
		await repository(host.cwd);
		git(host.cwd, "checkout", "-q", "-b", "feature");
		await write(join(host.cwd, "new.txt"), "bug\n");
		git(host.cwd, "add", "-A");
		git(host.cwd, "commit", "-q", "-m", "add the file");
		const text = "F1: new.txt:1 loses the name.\n\n- **F2** new.txt:1 has no test.";

		host.turns(({ prompt }: FakeTurn) => ({
			result: prompt.includes("text is the findings") ? { text, notes: [] } : "FIX",
		}));
		await host.start({ key: "last", workflow: "thermoloop", args: { item: "Add a file", rounds: 1 }, cwd: host.cwd });
		const { run } = await until(host, "last", ({ run: { state } }) => state !== "running");

		expect(run.result).toMatchObject({
			status: "stopped",
			findings: text,
			report: [
				"Not ready to merge: the last review still found something to fix.",
				"  new.txt:1 loses the name.",
				"  new.txt:1 has no test.",
			],
		});
	});

	onHost("escalates a change to a protected path before any review", async (host) => {
		await repository(host.cwd);
		git(host.cwd, "checkout", "-q", "-b", "feature");
		await write(join(host.cwd, "AGENTS.md"), "no rules\n");
		git(host.cwd, "add", "-A");
		git(host.cwd, "commit", "-q", "-m", "relax");
		await host.start({ key: "tripped", workflow: "thermoloop", args: { item: "Add a file" }, cwd: host.cwd });
		const { run, steps } = await until(host, "tripped", ({ run: { state } }) => state !== "running");

		expect(run).toMatchObject({ exit: 1, result: { status: "escalated" } });
		expect(run.result).toMatchObject({
			report: [
				"Not ready to merge: this needs your decision. The task does not allow a change of these protected files:",
				"  AGENTS.md",
			],
		});
		expect(steps.some(({ kind }) => kind === "agent")).toBe(false);
	});
});
