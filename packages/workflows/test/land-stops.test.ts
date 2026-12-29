import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vite-plus/test";
import {
	GITHUB,
	SUBJECT,
	GREEN,
	RED,
	RUNNING,
	landTest,
	reportOf,
	expectStopped,
	expectUntouched,
	expectLanded,
	expectRebasedOnto,
	REFUSE_MAIN,
	poll,
} from "./landing.ts";
import { git, until, write } from "./support.ts";

describe("land, its stops and a second start", () => {
	landTest("stops on a conflict, and lands after the branch is rebased by hand", "github", async (t) => {
		const moved = t.commitOnBare("feature.txt", "theirs\n");

		expectStopped(await t.land("conflict"), /conflict/i);
		expectUntouched(t, moved);
		expect(git(t.tree, "status", "--porcelain")).toBe("");

		for (const name of ["rebase-merge", "rebase-apply"])
			expect(existsSync(git(t.tree, "rev-parse", "--path-format=absolute", "--git-path", name))).toBe(false);

		git(t.clone, "fetch", "-q", "origin");
		git(t.tree, "rebase", "-q", "-X", "theirs", "origin/main");
		expectLanded(t, await t.land("conflict-again"), expectRebasedOnto(t, moved));
	});

	landTest("lands a branch that origin has after a rebase by hand", "github", async (t) => {
		git(t.clone, "push", "-q", "origin", "feature");
		const moved = t.commitOnBare("feature.txt", "theirs\n");

		expectStopped(await t.land("pushed-conflict"), /conflict/i);
		git(t.tree, "rebase", "-q", "-X", "theirs", "origin/main");
		expectLanded(t, await t.land("pushed-conflict-again"), expectRebasedOnto(t, moved));
	});

	landTest(
		"stops on a red check before any push, and lands once the check passes",
		"github",
		async (t) => {
			expectStopped(await t.land("red-check"), /test -f ok/);
			expectUntouched(t);
			expect(git(t.bare, "branch", "--list", "feature")).toBe("");
			t.commitOnBranch("ok", "");
			expectLanded(t, await t.land("red-check-again"));
		},
		{ ok: false },
	);

	landTest(
		"records a check that failed as a failed step, and one that passed with much output as done",
		"none",
		async (t) => {
			t.checks = ["head -c 8000000 /dev/zero | tr '\\0' x", "echo 'one test is red' >&2; exit 3"];
			expectStopped(await t.land("checks"), /exit 3` failed on feature/);
			const { steps } = await t.host.show("checks");
			const [passed, failed] = steps.filter(({ kind, label }) => kind === "sh" && t.checks.includes(label));

			expect(passed).toMatchObject({ state: "done" });
			expect(failed).toMatchObject({
				state: "failed",
				error: expect.stringMatching(/^sh exited with 3: [^]*one test is red$/),
			});
		},
	);

	landTest("stops on checks that leave the checkout dirty, and lands once they do not", "github", async (t) => {
		t.checks = ["test -f ok", "touch junk"];
		expectStopped(await t.land("dirty"), /The checks left changes in .*: remove them/);
		expect(git(t.bare, "branch", "--list", "feature")).toBe("");
		rmSync(join(t.tree, "junk"), { force: true });
		t.checks = ["test -f ok"];
		expectLanded(t, await t.land("dirty-again"));
	});

	landTest(
		"stops on red CI of the branch, and lands after a rebase that pushes the branch with a lease",
		"github",
		async (t) => {
			t.gh((state) => {
				state.ci[`${t.head} feature`] = RED;
			});
			expectStopped(await t.land("red-ci"), /CI/);
			expectUntouched(t);
			expect(git(t.bare, "rev-parse", "feature")).toBe(t.head);
			const moved = t.commitOnBare("moved.txt", "moved\n");

			t.gh((state) => {
				state.ci = {};
			});
			expectLanded(t, await t.land("red-ci-again"), expectRebasedOnto(t, moved));
		},
	);

	landTest("stops when the push of the branch is refused, and lands once it is not", "github", async (t) => {
		t.hook(
			"pre-receive",
			`while read old new ref; do
	if [ "$ref" = refs/heads/feature ]; then echo "push declined" >&2; exit 1; fi
done
`,
		);
		expectStopped(await t.land("refused"), /push/i);
		expectUntouched(t);
		rmSync(join(t.bare, "hooks", "pre-receive"));
		expectLanded(t, await t.land("refused-again"));
	});

	landTest("stops with no login to GitHub before any push, and lands after the login", "github", async (t) => {
		t.gh((state) => {
			state.login = false;
		});
		expectStopped(await t.land("login"), /gh auth login/);
		expectUntouched(t);
		expect(git(t.bare, "branch", "--list", "feature")).toBe("");
		t.gh((state) => {
			state.login = true;
		});
		expectLanded(t, await t.land("login-again"));
	});

	landTest("stops when the CI of the branch does not end in time, and lands once it is green", "github", async (t) => {
		t.gh((state) => {
			state.ci[`${t.head} feature`] = RUNNING;
		});
		expectStopped(await t.land("slow"), /CI of feature .* did not end in 2 s/);
		expectUntouched(t);
		expect(existsSync(t.tree)).toBe(true);
		t.gh((state) => {
			state.ci[`${t.head} feature`] = GREEN;
		});
		expectLanded(t, await t.land("slow-again"));
	});

	landTest(
		"stops before the push of main while the main checkout has changes, and lands after",
		"github",
		async (t) => {
			writeFileSync(join(t.clone, "README.md"), "changed\n");
			expectStopped(await t.land("dirty-main"), /commit or remove/);
			expectUntouched(t);
			git(t.clone, "checkout", "-q", "README.md");
			expectLanded(t, await t.land("dirty-main-again"));
		},
	);

	landTest("stops when GitHub does not merge the pull request, and lands once it does", "github", async (t) => {
		t.gh((state) => {
			state.rules = [{ type: "pull_request" }];
			state.mergeError = "Pull request is not mergeable";
		});
		expectStopped(await t.land("no-merge"), new RegExp(`${GITHUB}/pull/1`));
		expectUntouched(t);
		t.gh((state) => {
			delete state.mergeError;
		});
		expectLanded(t, await t.land("no-merge-again"), git(t.bare, "rev-parse", "main"));
		expect(t.gh().merges).toEqual([{ number: 1, method: "merge", head: t.head }]);
	});

	landTest(
		"stops when a remote that is not on GitHub refuses the push of main, and lands once it does not",
		"bare",
		async (t) => {
			t.hook("pre-receive", REFUSE_MAIN);
			expectStopped(await t.land("plain-refused"), /refused the push .* to main \(.*GH006/);
			expectUntouched(t);
			rmSync(join(t.bare, "hooks", "pre-receive"));
			expectLanded(t, await t.land("plain-refused-again"));
		},
	);

	landTest("stops on a stale lease, and leaves the branch that another pushed", "github", async (t) => {
		git(t.clone, "push", "-q", "origin", "feature");
		const moved = t.commitOnBare("moved.txt", "moved\n");
		let foreign = "";

		t.beforeChecks = () => {
			if (foreign === "") foreign = t.commitOnBare("foreign.txt", "foreign\n", "feature");
		};

		const run = await t.land("stale");

		expect(run).toMatchObject({ state: "completed", exit: 1, result: { status: "refused" } });
		expect(reportOf(run)).toHaveLength(1);
		expect(git(t.bare, "rev-parse", "feature")).toBe(foreign);
		expect(git(t.bare, "rev-parse", "main")).toBe(moved);
	});

	landTest(
		"stops when the branch on origin has commits that it does not have, and lands after a pull",
		"github",
		async (t) => {
			git(t.clone, "push", "-q", "origin", "feature");
			const foreign = t.commitOnBare("foreign.txt", "foreign\n", "feature");

			expectStopped(await t.land("behind"), /^feature on origin has commits that feature here never had: pull them/);
			expectUntouched(t);
			expect(git(t.bare, "rev-parse", "feature")).toBe(foreign);
			git(t.tree, "merge", "-q", "--ff-only", foreign);
			t.head = foreign;
			expectLanded(t, await t.land("behind-again"));
		},
	);
});

describe("land, the branch and its worktree", () => {
	landTest("stops on a name that is main or no branch, and changes nothing", "github", async (t) => {
		expectStopped(await t.land("main", t.clone, "main"), /^There is no branch to land here/);
		expectStopped(await t.land("nope", t.clone, "nope"), /^nope is no branch of /);
		expectUntouched(t);
		expect(t.gh().calls).toEqual([]);
	});

	landTest("rebases a branch that has no worktree in a temporary one, and removes it", "github", async (t) => {
		git(t.clone, "worktree", "remove", t.tree);
		const moved = t.commitOnBare("moved.txt", "moved\n");
		const run = await t.land("no-tree");

		expectLanded(t, run, expectRebasedOnto(t, moved));
		expect(git(t.clone, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
	});

	landTest(
		"installs the dependencies in a temporary worktree only, and stops when that fails",
		"bare",
		async (t) => {
			t.checks = ["test -f deps/lib"];
			t.install = "mkdir -p deps && touch deps/lib";
			expectStopped(await t.land("own-tree"), /^The check `test -f deps\/lib` failed on feature/);

			git(t.clone, "worktree", "remove", t.tree);
			t.install = "exit 1";
			expectStopped(await t.land("no-install"), /^`exit 1` did not install the dependencies of feature/);
			expect(git(t.clone, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);

			t.install = "mkdir -p deps && touch deps/lib";
			expectLanded(t, await t.land("installed"));
		},
		{ files: { ".gitignore": "deps/\n" } },
	);

	landTest("runs the checks of config.json, and then asks no agent for them", "bare", async (t) => {
		const config = (checks: string[]) =>
			write(join(t.clone, ".workflows/config.json"), JSON.stringify({ land: { checks } }));

		t.host.turns(() => ({ fail: "no agent has to read the checks" }));
		await config(["true", "test -f none"]);
		expectStopped(await t.land("given-red"), /^The check `test -f none` failed on feature/);
		await config(["test -f ok"]);
		expectLanded(t, await t.land("given"));
	});

	landTest("stops while the worktree of the branch has changes, and lands after", "github", async (t) => {
		writeFileSync(join(t.tree, "wip.txt"), "wip\n");
		expectStopped(await t.land("dirty-tree"), new RegExp(`^The worktree ${t.tree} of feature has changes`));
		expectUntouched(t);
		expect(git(t.bare, "branch", "--list", "feature")).toBe("");
		rmSync(join(t.tree, "wip.txt"));
		expectLanded(t, await t.land("dirty-tree-again"));
	});

	landTest("stops while a rebase of the branch is in progress, and lands after", "github", async (t) => {
		const moved = t.commitOnBare("moved.txt", "moved\n");

		execFileSync("git", ["-C", t.tree, "rebase", "-q", "-i", "HEAD~1"], {
			env: { ...process.env, GIT_SEQUENCE_EDITOR: "sed -i.bak 1s/^pick/edit/" },
			stdio: "pipe",
		});
		expectStopped(await t.land("rebasing"), new RegExp(`^${t.tree} has a rebase of feature in progress`));
		expectUntouched(t, moved);
		git(t.tree, "rebase", "--abort");
		expectLanded(t, await t.land("rebasing-again"), expectRebasedOnto(t, moved));
	});
});

describe("land, after main", () => {
	landTest("lands from the worktree of the branch, and removes that worktree", "github", async (t) => {
		const run = await t.land("from-tree", t.tree);

		expectLanded(t, run);
		expect(run.result).toMatchObject({ status: "landed" });
	});

	landTest("says that the CI of main is red, reverts nothing and still cleans up", "github", async (t) => {
		t.gh((state) => {
			state.ci[`${t.head} main`] = RED;
		});
		const run = await t.land("red-main");

		expect(run).toMatchObject({ state: "completed", exit: 1, result: { status: "landed-red" } });
		expect(reportOf(run)[1]).toMatch(/^The CI of main at \w+ is red \(.*actions\/runs\/1\): fix main/);
		expect(git(t.bare, "rev-parse", "main")).toBe(t.head);
		expect(git(t.clone, "branch", "--list", "feature")).toBe("");
		expect(git(t.bare, "branch", "--list", "feature")).toBe("");
		expect(existsSync(t.tree)).toBe(false);
	});

	landTest("says when the CI of main does not end in time, and still lands", "github", async (t) => {
		t.gh((state) => {
			state.ci[`${t.head} main`] = RUNNING;
		});
		const run = await t.land("slow-main");

		expectLanded(t, run);
		expect(run.result).toMatchObject({ status: "landed" });
		expect(reportOf(run)[1]).toMatch(/^The CI of main at \w+ did not end in 2 s/);
	});

	landTest(
		"after ready, finds the pull request that a colleague merged, and keeps the branch on origin that moved since",
		"github",
		async (t) => {
			expect(await t.land("ready")).toMatchObject({ result: { status: "ready" } });
			t.ghRun("pr", "merge", "1", "--squash");
			const squashed = git(t.bare, "rev-parse", "main");
			const late = t.commitOnBare("late.txt", "late\n", "feature");
			const run = await t.land("merged");

			expect(run).toMatchObject({ state: "completed", exit: 0, result: { status: "landed" } });
			expect(git(t.clone, "rev-parse", "main")).toBe(squashed);
			expect(run).toMatchObject({ phase: "cleanup", phaseNumber: 3, next: [] });
			expect(git(t.bare, "rev-parse", "main")).toBe(squashed);
			expect(git(t.bare, "rev-parse", "feature")).toBe(late);
			expect(reportOf(run)).toContainEqual(expect.stringMatching(/feature on origin moved past .*, so land kept it/));
			expect(git(t.clone, "branch", "--list", "feature")).toBe("");
			expect(existsSync(t.tree)).toBe(false);
			expect(t.gh().merges).toHaveLength(1);
		},
		{ files: { ".workflows/config.json": JSON.stringify({ land: { end: "ready", merge: "squash" } }) } },
	);

	landTest("keeps the branch and its worktree when the branch moves during the land", "github", async (t) => {
		const landed = t.head;

		t.beforeChecks = () => {
			if (t.head === landed) t.commitOnBranch("more.txt", "more\n");
		};

		const run = await t.land("moved-branch");

		expect(run).toMatchObject({ state: "completed", exit: 0, result: { status: "landed" } });
		expect(git(t.bare, "rev-parse", "main")).toBe(landed);
		expect(git(t.clone, "rev-parse", "feature")).toBe(t.head);
		expect(git(t.tree, "rev-parse", "HEAD")).toBe(t.head);
		expect(reportOf(run)).toContainEqual(
			expect.stringMatching(/^feature moved past .*, so land kept it and its worktree/),
		);
	});

	landTest("stops and keeps the branch when main does not have the merge of its pull request", "github", async (t) => {
		t.gh((state) => {
			const url = `${GITHUB}/pull/1`;

			state.pulls = [
				{
					number: 1,
					url,
					title: SUBJECT,
					headRefName: "feature",
					headRefOid: t.head,
					baseRefName: "main",
					state: "MERGED",
					mergeCommit: { oid: t.other },
				},
			];
		});
		expectStopped(await t.land("lost"), /^main does not have \w+, so land kept feature/);
		expectUntouched(t);
		expect(existsSync(t.tree)).toBe(true);
	});

	landTest(
		"lands after a kill in the wait for CI and one right after the merge, with no second push or merge",
		"github",
		async (t) => {
			const { host, root } = t;
			const pushes = join(root, "pushes");

			t.hook(
				"post-receive",
				`while read old new ref; do
	echo "$ref $new" >> "${pushes}"
	if [ "$ref" = refs/heads/main ]; then
		touch "${root}/main-pushed"
		i=0
		while [ ! -e "${root}/gate" ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i + 1)); done
		touch "${root}/main-done"
	fi
done
`,
			);
			t.gh((state) => {
				state.ci[`${t.head} feature`] = RUNNING;
			});
			await host.start({ key: "kill", workflow: "land", args: { branch: "feature", wait: 20 }, cwd: t.clone });
			await poll(() => t.gh().calls.some((call) => call.startsWith("run list")));
			await host.kill();
			// A gh call that the kill left running ends first.
			await new Promise((resolve) => setTimeout(resolve, 500));
			t.gh((state) => {
				state.ci[`${t.head} feature`] = GREEN;
			});
			await host.restart();
			await poll(() => existsSync(join(root, "main-pushed")));
			await host.kill();
			writeFileSync(join(root, "gate"), "");
			await poll(() => existsSync(join(root, "main-done")));
			await host.restart();
			const { run } = await until(host, "kill", ({ run: { state } }) => state !== "running");

			expectLanded(t, run);

			const updates = readFileSync(pushes, "utf8")
				.split("\n")
				.filter((line) => line !== "" && !line.endsWith(" 0000000000000000000000000000000000000000"));

			expect(updates).toEqual([`refs/heads/feature ${t.head}`, `refs/heads/main ${t.head}`]);
			expect(t.gh().merges).toEqual([]);
		},
	);
});
