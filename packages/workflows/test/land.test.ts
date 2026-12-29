import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vite-plus/test";
import type { RunView } from "../verbs.ts";
import {
	FAKE_GH,
	GITHUB,
	SUBJECT,
	GREEN,
	RED,
	type Land,
	landTest,
	commitIn,
	reportOf,
	expectStopped,
	expectUntouched,
	expectLanded,
	expectRebasedOnto,
	ON_PUSH,
	REFUSE_MAIN,
	PR_ONLY,
} from "./landing.ts";
import { git, onHost, repository, until, write } from "./support.ts";

describe("the pre-land hooks of a project", () => {
	const hook = (t: Land, file: string, text: string) => write(join(t.clone, ".workflows", file), text);

	landTest("run on the main checkout before the push, with the branch and its head", "github", async (t) => {
		const seen = join(t.root, "seen");

		await hook(
			t,
			"pre-land.mjs",
			`import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(seen)}, ["mjs", process.cwd(), ...process.argv.slice(2)].join(" ") + "\\n");`,
		);
		await hook(
			t,
			"pre-land.sh",
			`echo sh "$PWD" "$@" $(git -C "${t.bare}" rev-parse -q --verify feature) >> "${seen}"`,
		);
		expectLanded(t, await t.land("hooks"));
		expect(readFileSync(seen, "utf8")).toBe(
			["mjs", "sh"].map((kind) => `${kind} ${t.clone} feature ${t.head}\n`).join(""),
		);
	});

	landTest("refuse the land, which then pushes nothing", "github", async (t) => {
		await hook(t, "pre-land.sh", "echo no release on Friday >&2; exit 3");
		expectStopped(
			await t.land("hook-refuses"),
			/^The hook \.workflows\/pre-land\.sh refused feature \(.*no release on Friday\)/,
		);
		expectUntouched(t);
	});
});

describe("the change that land takes", () => {
	landTest("can be the number of a pull request, as `change`", "github", async (t) => {
		git(t.tree, "push", "-q", t.bare, "feature");
		t.ghRun("pr", "create", "--head", "feature", "--base", "main", "--title", "x", "--body", "");
		await t.host.start({ key: "pull", workflow: "land", args: { change: "1", wait: 2 }, cwd: t.clone });
		const { run } = await until(t.host, "pull", ({ run: { state } }) => state !== "running");

		expectLanded(t, run);
	});

	landTest("is refused when GitHub has no pull request of that number", "github", async (t) => {
		expectStopped(
			await t.land("no-pull", t.clone, "7"),
			/^gh found no pull request 7 \(no pull request 7\): name a local branch/,
		);
	});
});

describe("land, the direct route", () => {
	landTest(
		"fast-forwards main on GitHub to the exact commit whose CI is green, with no pull request",
		"github",
		async (t) => {
			const run = await t.land("direct");

			expectLanded(t, run);
			expect(t.gh().pulls).toEqual([]);
			expect(t.gh().merges).toEqual([]);
		},
	);

	landTest(
		"lands in a private repository whose plan has no rules, and refuses any other error of them",
		"github",
		async (t) => {
			t.gh((state) => {
				state.rulesError = "HTTP 502: Bad Gateway";
			});
			expectStopped(await t.land("rules-down"), /HTTP 502/);
			expectUntouched(t);
			t.gh((state) => {
				state.rulesError = "Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)";
			});
			expectLanded(t, await t.land("no-rules"));
			expect(t.gh().pulls).toEqual([]);
		},
	);

	landTest("lands on the checks alone with no workflow file and no CI run", "github", async (t) => {
		t.gh((state) => {
			state.anyCi = null;
		});
		expectLanded(t, await t.land("no-ci"));
		expect(t.gh().pulls).toEqual([]);
	});

	landTest(
		"lands on the checks alone, with no question, when no workflow file has the word of an event",
		"github",
		async (t) => {
			t.gh((state) => {
				state.anyCi = null;
			});
			expectLanded(t, await t.land("other-events"));
			expect(t.gh().pulls).toEqual([]);
		},
		{ files: { ".github/workflows/ci.yml": "on:\n  pull_request_target:\n  workflow_dispatch:\njobs: {}\n" } },
	);

	landTest(
		"asks when no CI started and a workflow file has push, also over a restart, and lands on a yes",
		"github",
		async (t) => {
			t.gh((state) => {
				state.anyCi = null;
			});
			// From the worktree of the branch, where a chat about it starts.
			const asked = await t.land("ask", t.tree);

			expect(asked).toMatchObject({ state: "waiting" });
			expect(asked.question?.text).toMatch(/^No CI started for feature\. The checks of the repository passed: /);
			expectUntouched(t);
			await t.host.restart();
			expectLanded(t, await t.answer(asked, " Yes\n"));
			expect(t.gh().pulls).toEqual([]);
		},
		{ files: { ".github/workflows/ci.yml": ON_PUSH } },
	);

	landTest(
		"stops on another answer than yes, and lands once the CI starts",
		"github",
		async (t) => {
			t.checks = [];
			t.gh((state) => {
				state.anyCi = null;
			});
			const asked = await t.land("no");

			expect(asked.question?.text).toMatch(/^No CI started for feature, and AGENTS\.md names no checks: /);
			expectStopped(
				await t.answer(asked, "yes, but not today"),
				/^No CI started for feature .* the answer was not yes/,
			);
			expectUntouched(t);
			t.gh((state) => {
				state.anyCi = GREEN;
			});
			expectLanded(t, await t.land("no-again"));
		},
		{ files: { ".github/workflows/ci.yml": ON_PUSH } },
	);

	landTest("takes the pull request route when a hook refuses the push to main", "github", async (t) => {
		t.hook("pre-receive", REFUSE_MAIN);
		const run = await t.land("refused-main");

		// Rebase, checks, push, CI, the refused merge, then push, CI, merge, CI of main and cleanup.
		expect(run).toMatchObject({ phase: "cleanup", phaseNumber: 10, next: [] });
		expectLanded(t, run, git(t.bare, "rev-parse", "main"));
		expect(git(t.bare, "rev-parse", "main^{tree}")).toBe(git(t.clone, "rev-parse", `${t.head}^{tree}`));
		expect(t.gh().merges).toEqual([{ number: 1, method: expect.any(String), head: t.head }]);
	});

	landTest("rebases again when main moved before its push, and lands", "github", async (t) => {
		const next = t.commitOnBare("next.txt", "next\n", "refs/test/next");

		t.hook(
			"post-receive",
			`while read old new ref; do
	if [ "$ref" = refs/heads/feature ] && [ ! -e "${t.root}/moved" ]; then
		touch "${t.root}/moved"
		git update-ref refs/heads/main refs/test/next
	fi
done
`,
		);
		const run = await t.land("moved");

		// Rebase to merge, again from the rebase, then CI of main and cleanup.
		expect(run).toMatchObject({ phase: "cleanup", phaseNumber: 12, next: [] });
		expectLanded(t, run, expectRebasedOnto(t, next));
		expect(t.gh().pulls).toEqual([]);
	});

	landTest("lands on the local main with no remote", "none", async (t) => {
		expectLanded(t, await t.land("local"));
		expect(t.gh().calls).toEqual([]);
	});

	landTest("says its phases to come from the rebase on, with no push and no CI of a branch", "none", async (t) => {
		// It stops in the rebase, where the run keeps its phase and those to come.
		writeFileSync(join(t.tree, "wip.txt"), "wip\n");
		const stopped = await t.land("phases-rebase");

		expect(stopped).toMatchObject({ phase: "rebase", phaseNumber: 1 });
		// Whether a land with no remote names the CI of main is open: it has that phase, which waits for nothing.
		expect(stopped.next?.filter((title) => title !== "CI of main")).toEqual(["checks", "merge", "cleanup"]);

		rmSync(join(t.tree, "wip.txt"));
		const checking = Promise.withResolvers<RunView>();

		t.host.turns(async () => {
			checking.resolve((await t.host.show("phases-end")).run);

			return { result: { commands: t.checks, install: "" } };
		});
		const run = await t.land("phases-end");

		expect(await checking.promise).toMatchObject({ phase: "checks", phaseNumber: 2, next: stopped.next?.slice(1) });
		expectLanded(t, run);
		expect(run).toMatchObject({ phase: "cleanup", next: [] });
	});

	landTest(
		"lands on the local main in another worktree, and stops while that worktree has changes",
		"none",
		async (t) => {
			const mainTree = join(t.root, "main-tree");

			git(t.clone, "checkout", "-q", "other");
			git(t.clone, "worktree", "add", "-q", mainTree, "main");
			writeFileSync(join(mainTree, "README.md"), "changed\n");
			expectStopped(await t.land("main-tree"), new RegExp(`${mainTree}.*commit or remove`));
			expectUntouched(t);
			git(mainTree, "checkout", "-q", "README.md");
			expectLanded(t, await t.land("main-tree-again"));
			expect(git(mainTree, "rev-parse", "HEAD")).toBe(t.head);
		},
	);

	landTest("lands by a direct push to a remote that is not on GitHub, with no call of gh", "bare", async (t) => {
		expectLanded(t, await t.land("plain"));
		expect(t.gh().calls).toEqual([]);
	});
});

describe("land, the pull request route", () => {
	landTest(
		"ends at ready from config.json: after the CI, with the URL of the pull request and nothing merged",
		"github",
		async (t) => {
			const run = await t.land("ready");

			expect(run).toMatchObject({ state: "completed", exit: 0 });
			expect(run).toMatchObject({ phase: "CI of feature", phaseNumber: 4, next: [] });
			expect(reportOf(run).join("\n")).toContain(`${GITHUB}/pull/1`);
			expect(t.gh().pulls).toMatchObject([{ number: 1, headRefName: "feature", state: "OPEN" }]);
			expect(t.gh().merges).toEqual([]);
			expect(t.gh().calls.some((call) => call.startsWith("run list"))).toBe(true);
			expectUntouched(t);
			expect(git(t.bare, "rev-parse", "feature")).toBe(t.head);
			expect(existsSync(t.tree)).toBe(true);
		},
		{ files: { ".workflows/config.json": JSON.stringify({ land: { end: "ready" } }) } },
	);

	for (const method of ["merge", "squash", "rebase"])
		landTest(
			`merges with --${method} from config.json when a rule of main asks for a pull request`,
			"github",
			async (t) => {
				t.gh((state) => {
					state.rules = [{ type: "pull_request" }];
				});
				const run = await t.land(method);
				const main = git(t.bare, "rev-parse", "main");

				expectLanded(t, run, main);
				expect(t.gh().merges).toEqual([{ number: 1, method, head: t.head }]);
				expect(git(t.bare, "rev-parse", "main^{tree}")).toBe(git(t.clone, "rev-parse", `${t.head}^{tree}`));
				const parents = git(t.bare, "rev-list", "--parents", "-n", "1", "main").split(" ").slice(1);

				expect(parents).toEqual(method === "merge" ? [t.base, t.head] : [t.base]);

				if (method === "rebase") expect(main).toBe(t.head);
			},
			{ files: { ".workflows/config.json": JSON.stringify({ land: { merge: method } }) } },
		);

	landTest("takes a pull request when main is protected", "github", async (t) => {
		t.gh((state) => {
			state.protected = true;
		});
		const run = await t.land("protected");

		expectLanded(t, run, git(t.bare, "rev-parse", "main"));
		expect(t.gh().merges).toEqual([{ number: 1, method: expect.any(String), head: t.head }]);
	});

	landTest(
		"takes a pull request when the push gets no CI and a workflow runs on pull requests",
		"github",
		async (t) => {
			t.gh((state) => {
				state.anyCi = null;
				state.prCi = GREEN;
			});
			const run = await t.land("pr-ci");

			expectLanded(t, run, git(t.bare, "rev-parse", "main"));
			expect(t.gh().pulls).toMatchObject([{ number: 1, headRefName: "feature" }]);
			expect(t.gh().merges).toEqual([{ number: 1, method: expect.any(String), head: t.head }]);
		},
		{ files: { ".github/workflows/ci.yml": PR_ONLY } },
	);

	landTest(
		"asks when the pull request gets no CI either, and merges it on a yes",
		"github",
		async (t) => {
			t.gh((state) => {
				state.anyCi = null;
			});
			const asked = await t.land("pr-no-ci");

			expect(asked).toMatchObject({ state: "waiting", question: { text: expect.stringMatching(/^No CI started/) } });
			expect(t.gh().merges).toEqual([]);
			const run = await t.answer(asked, "yes");

			expectLanded(t, run, git(t.bare, "rev-parse", "main"));
			expect(t.gh().merges).toEqual([{ number: 1, method: "merge", head: t.head }]);
		},
		{ files: { ".github/workflows/ci.yml": PR_ONLY } },
	);

	landTest("leaves an open pull request of the branch into another branch alone", "github", async (t) => {
		git(t.clone, "push", "-q", "origin", "feature");
		t.ghRun("pr", "create", "--head", "feature", "--base", "other", "--title", "into other", "--body", "");
		t.gh((state) => {
			state.rules = [{ type: "pull_request" }];
		});
		const run = await t.land("other-base");

		expectLanded(t, run, git(t.bare, "rev-parse", "main"));
		expect(t.gh().pulls).toMatchObject([
			{ number: 1, baseRefName: "other", state: "OPEN" },
			{ number: 2, baseRefName: "main", state: "MERGED" },
		]);
	});
});

/** `landed` of `run` has the change of the branch and nothing else, and is on `main`. */
function expectChange(t: Land, run: RunView): void {
	const { landed } = run.result as { landed?: { from: string; to: string } };

	expect(landed).toEqual({
		from: expect.stringMatching(/^[0-9a-f]{40}$/),
		to: expect.stringMatching(/^[0-9a-f]{40}$/),
	});
	expect(git(t.clone, "diff", landed!.from, landed!.to)).toBe(git(t.clone, "diff", t.base, t.head));
	expect(git(t.clone, "merge-base", "--is-ancestor", landed!.to, "main")).toBe("");
}

/** Gives the branch a second commit, and `main` a commit that the branch does not have. */
function moveBoth(t: Land): void {
	t.commitOnBranch("more.txt", "more\n");

	if (existsSync(t.bare)) t.commitOnBare("moved.txt", "moved\n");
	else commitIn(t.clone, "moved.txt", "moved\n", "feat: moved");
}

describe("land, what it says that it landed", () => {
	for (const remote of ["none", "bare", "github"] as const)
		landTest(`gives the commits of the change after a land with the remote ${remote}`, remote, async (t) => {
			moveBoth(t);
			const run = await t.land("range");

			expect(run).toMatchObject({ state: "completed", exit: 0, result: { status: "landed" } });
			expectChange(t, run);
			expect(run.result).not.toHaveProperty("pull");
		});

	for (const method of ["merge", "squash", "rebase"])
		landTest(
			`gives the commits of the change and the pull request after a merge with --${method}`,
			"github",
			async (t) => {
				t.gh((state) => {
					state.rules = [{ type: "pull_request" }];
				});
				moveBoth(t);
				const run = await t.land("range");

				expect(run).toMatchObject({ exit: 0, result: { status: "landed", pull: `${GITHUB}/pull/1` } });
				expectChange(t, run);
			},
			{ files: { ".workflows/config.json": JSON.stringify({ land: { merge: method } }) } },
		);

	landTest(
		"gives the pull request that is ready, and what a colleague then merged",
		"github",
		async (t) => {
			const ready = await t.land("ready");

			expect(ready).toMatchObject({ result: { status: "ready", pull: `${GITHUB}/pull/1` } });
			expect(ready.result).not.toHaveProperty("landed");
			t.ghRun("pr", "merge", "1", "--squash");
			const run = await t.land("merged");

			expect(run).toMatchObject({ result: { status: "landed", pull: `${GITHUB}/pull/1` } });
			expectChange(t, run);
		},
		{ files: { ".workflows/config.json": JSON.stringify({ land: { end: "ready", merge: "squash" } }) } },
	);

	landTest(
		"gives each commit of the change that a colleague merged by a rebase, which copies them",
		"github",
		async (t) => {
			t.commitOnBranch("more.txt", "more\n");
			expect(await t.land("ready")).toMatchObject({ result: { status: "ready" } });
			const moved = t.commitOnBare("moved.txt", "moved\n");
			const scratch = join(t.root, "colleague");

			git(t.root, "clone", "-q", "-b", "feature", t.bare, scratch);
			git(scratch, "-c", "user.name=C", "-c", "user.email=c@example.com", "rebase", "-q", "origin/main");
			git(scratch, "push", "-q", "origin", "HEAD:main");
			const oid = git(scratch, "rev-parse", "HEAD");

			t.gh((state) => {
				Object.assign(state.pulls[0]!, { state: "MERGED", mergeCommit: { oid } });
			});
			const run = await t.land("merged");

			expect(run.result).toMatchObject({ status: "landed", landed: { from: moved, to: oid } });
			expectChange(t, run);
		},
		{ files: { ".workflows/config.json": JSON.stringify({ land: { end: "ready" } }) } },
	);

	landTest("finds the merge commit of a branch that main has already", "github", async (t) => {
		moveBoth(t);
		git(t.clone, "push", "-q", "origin", "feature");
		t.ghRun("pr", "create", "--head", "feature", "--base", "main", "--title", SUBJECT, "--body", "");
		t.ghRun("pr", "merge", "1", "--merge");
		t.commitOnBare("later.txt", "later\n");
		const run = await t.land("already");

		expect(run).toMatchObject({ result: { status: "landed", pull: `${GITHUB}/pull/1` } });
		expectChange(t, run);
	});

	landTest("gives only the last commit of a branch that main has already without a pull request", "bare", async (t) => {
		t.commitOnBranch("more.txt", "more\n");
		git(t.clone, "push", "-q", "origin", "feature:main");
		t.commitOnBare("later.txt", "later\n");
		const run = await t.land("already");

		expect(run.result).toMatchObject({ status: "landed" });
		expect(run.result).toHaveProperty("landed", { to: t.head });
	});

	landTest(
		"gives the commits of the change when it stops after the merge, and guesses no start later",
		"github",
		async (t) => {
			t.commitOnBranch("more.txt", "more\n");
			// Only the push of main moves it, and then the main checkout takes no merge.
			t.hook(
				"post-receive",
				`while read old new ref; do
	if [ "$ref" = refs/heads/main ]; then echo changed > "${t.clone}/README.md"; fi
done
`,
			);
			const run = await t.land("late-stop");

			expectStopped(run, /commit or remove/);
			expect(run.result).toMatchObject({ onMain: true, landed: { from: t.base, to: t.head } });
			// The next land finds the branch on main, and does not know where the change begins.
			const stuck = await t.land("late-stop-stuck");

			expectStopped(stuck, /commit or remove/);
			expect(stuck.result).toMatchObject({ onMain: true });
			expect(stuck.result).toHaveProperty("landed", { to: t.head });
			git(t.clone, "checkout", "-q", "README.md");
			const again = await t.land("late-stop-again");

			expectLanded(t, again);
			expect(again.result).toHaveProperty("landed", { to: t.head });
		},
	);

	landTest("gives the commits of the change when the CI of main is red", "github", async (t) => {
		t.gh((state) => {
			state.ci[`${t.head} main`] = RED;
		});
		const run = await t.land("range-red");

		expect(run).toMatchObject({ result: { status: "landed-red" } });
		expectChange(t, run);
		const { failed } = run.result as { failed?: { phase: string; why: string } };
		const { steps } = await t.host.show("range-red");

		expect(steps.filter(({ phase }) => phase === failed?.phase).map(({ label }) => label)).toContainEqual(
			expect.stringMatching(/^gh run list .* --branch main /),
		);
		expect(reportOf(run)).toContain(failed?.why);
	});

	landTest("says that main is red and why the cleanup stopped, when both happen", "github", async (t) => {
		t.gh((state) => {
			state.ci[`${t.head} main`] = RED;
		});
		// Origin goes away with the read of the CI of main, so the cleanup cannot ask it for the branch.
		writeFileSync(
			join(t.root, "bin", "gh"),
			`#!/bin/sh
case "$*" in "run list "*" --branch main "*) mv "${t.bare}" "${t.bare}.away";; esac
exec node "${FAKE_GH}" "$@"
`,
		);
		const run = await t.land("red-and-stopped");
		const failed = { phase: "CI of main", why: expect.stringMatching(/^The CI of main at \w+ is red/) };

		expect(run).toMatchObject({ phase: "cleanup", exit: 1, result: { status: "refused", onMain: true, failed } });
		expect(reportOf(run)).toEqual([expect.stringMatching(/^land failed at cleanup: git ls-remote/), failed.why]);
		expect(git(t.clone, "rev-parse", "main", "feature")).toBe(`${t.head}\n${t.head}`);
	});

	landTest("gives no commits when it stops before the merge, or in it", "github", async (t) => {
		t.checks = ["false"];
		const checked = await t.land("no-range");

		expectStopped(checked, /`false` failed/);
		expect(checked.result).not.toHaveProperty("landed");
		expect(checked.result).not.toHaveProperty("onMain");
		t.checks = [];
		t.gh((state) => {
			state.rules = [{ type: "pull_request" }];
			state.mergeError = "Pull request is not mergeable";
		});
		const refused = await t.land("no-range-merge");

		expectStopped(refused, /did not merge/);
		expect(refused.result).not.toHaveProperty("landed");
	});
});

describe("the config of a script", () => {
	onHost("gives the land settings of the global and the project config.json, merged", async (host) => {
		await repository(host.cwd);
		await write(join(host.configDir, "config.json"), JSON.stringify({ land: { end: "merge", merge: "squash" } }));
		await write(join(host.cwd, ".workflows/config.json"), JSON.stringify({ land: { end: "ready" } }));
		await host.start({ key: "config", workflow: "config", script: "return config", cwd: host.cwd });
		const { run } = await until(host, "config", ({ run: { state } }) => state !== "running");

		expect(run).toMatchObject({ state: "completed", result: { land: { end: "ready", merge: "squash" } } });
	});
});
