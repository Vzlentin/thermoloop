import { join } from "node:path";
import { describe, expect } from "vite-plus/test";
import { git, onHost, repository, until, write } from "./support.ts";

const PASS = Array.from({ length: 7 }, () => "PASS");

describe("the judge of the kit", () => {
	onHost("judges the current branch from its merge base with the fixed rubric", async (host) => {
		const base = await repository(host.cwd);

		git(host.cwd, "checkout", "-q", "-b", "feature");
		await write(join(host.cwd, "README.md"), "# Demo\n\nHello world\n");
		git(host.cwd, "commit", "-q", "-am", "fix the typo");
		const prompts: string[] = [];

		host.turns(({ prompt }) => {
			prompts.push(prompt);

			return { result: { answers: PASS, findings: [], divergence: " skips\n the docs " } };
		});
		await host.start({ key: "judge", workflow: "judge", args: { item: "# Fix the typo" }, cwd: host.cwd });
		const { run, steps, log } = await until(host, "judge", ({ run: { state } }) => state !== "running");

		expect(run).toMatchObject({
			state: "completed",
			title: "Fix the typo",
			phase: "judge",
			result: {
				status: "judged",
				score: 1,
				answers: PASS,
				divergence: "skips the docs",
				change: { repository: host.cwd, branch: "feature" },
				report: ["judge 1.00: Fix the typo", "  divergence skips the docs"],
			},
		});
		expect(steps.filter(({ kind }) => kind === "agent").map(({ label }) => label)).toEqual(["judge"]);
		expect(log).toEqual(["judge 1.00"]);
		expect(prompts).toHaveLength(1);
		expect(prompts[0]).toMatch(/^You are deciding whether to merge one change/);
		expect(prompts[0]).toContain(
			`## item\n# Fix the typo\n\n## base\n${base}\n\n## head\n${git(host.cwd, "rev-parse", "HEAD")}`,
		);
	});

	onHost("judges another branch in a worktree on it, and rejects the change on one FAIL", async (host) => {
		await repository(host.cwd);
		git(host.cwd, "checkout", "-q", "-b", "feature");
		await write(join(host.cwd, "new"), "x");
		git(host.cwd, "add", "-A");
		git(host.cwd, "commit", "-q", "-m", "add");
		git(host.cwd, "checkout", "-q", "main");
		host.turns(() => ({
			result: { answers: ["FAIL", ...PASS.slice(1)], findings: ["1 FAIL new:1"], divergence: "none" },
		}));
		await host.start({ key: "other", workflow: "judge", args: { change: "feature", item: "Add it" }, cwd: host.cwd });
		const { run, steps } = await host.show("other", 30_000);
		const child = steps.find(({ kind }) => kind === "run")?.run ?? "";
		const { cwd, parent } = (await host.show(child)).run;

		expect(parent).toBe("other");
		expect(git(cwd, "branch", "--show-current")).toBe("feature");
		expect(run.result).toMatchObject({
			status: "rejected",
			score: 6 / 7,
			change: { repository: host.cwd, branch: "feature" },
			report: ["judge 0.86: Add it", "  1 FAIL new:1", `worktree ${cwd}`],
		});
	});

	onHost("fails without a verdict that matches the rubric", async (host) => {
		await repository(host.cwd);
		git(host.cwd, "commit", "-q", "--allow-empty", "-m", "nothing");
		await write(join(host.cwd, "new"), "x");
		git(host.cwd, "checkout", "-q", "-b", "feature");
		git(host.cwd, "add", "-A");
		git(host.cwd, "commit", "-q", "-m", "add");
		host.turns(() => ({ result: { answers: [...PASS, "PASS"], findings: [], divergence: "none" } }));
		await host.start({ key: "eight", workflow: "judge", args: { item: "Add it" }, cwd: host.cwd });
		expect((await host.show("eight", 30_000)).run).toMatchObject({
			state: "failed",
			error: "the answer does not match the schema",
		});
	});
});
