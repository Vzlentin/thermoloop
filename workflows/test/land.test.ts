import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect } from "vite-plus/test";
import type { RunView } from "../verbs.ts";
import type { BareHost } from "./bare-host.ts";
import type { CiRun, GhState } from "./fake-gh.ts";
import { git, onHost, repository, until, write } from "./support.ts";

const FAKE_GH = fileURLToPath(new URL("fake-gh.ts", import.meta.url));
const GITHUB = "https://github.com/o/r";
const SUBJECT = "feat: add the feature";
const GREEN: CiRun = { status: "completed", conclusion: "success" };
const RED: CiRun = { status: "completed", conclusion: "failure" };
const RUNNING: CiRun = { status: "in_progress", conclusion: "" };

/** Where origin is: on GitHub, a bare repository by its path, or no remote. */
type Remote = "github" | "bare" | "none";

type Setup = {
	/** Files that a commit on `main` adds before the branch starts. */
	readonly files?: Readonly<Record<string, string>>;
	/** Whether the branch has the file `ok` that the check `test -f ok` needs. */
	readonly ok?: boolean;
};

/** A clone with the branch `feature` in its worktree `<root>/.worktrees/feature`, and its bare origin. */
interface Land {
	readonly host: BareHost;
	readonly root: string;
	readonly clone: string;
	readonly bare: string;
	readonly tree: string;
	/** `main` when the branch started. */
	readonly base: string;
	/** The head of the branch, which a commit in the worktree moves. */
	head: string;
	/** The head of the branch `other`. */
	readonly other: string;
	/** The commands that the agent gives as the checks of the repository. */
	checks: string[];
	/** Runs before the agent answers. */
	beforeChecks: () => void;
	/** The state of the fake `gh`, after `change`. */
	gh(change?: (state: GhState) => void): GhState;
	/** Starts `land` on `branch`, `feature` by default, with the key `key` in `cwd`, the clone by default, and waits for
	 * its end. */
	land(key: string, cwd?: string, branch?: string): Promise<RunView>;
	/** Answers the open question of `run`, and waits for its end. */
	answer(run: RunView, text: string): Promise<RunView>;
	/** Runs the fake `gh` with `args`, as a colleague would run `gh`. */
	ghRun(...args: string[]): void;
	/** Commits `file` with `text` on `ref` of the bare repository, from a clone of its own, and gives the commit. */
	commitOnBare(file: string, text: string, ref?: string): string;
	/** Commits `file` with `text` on the branch in its worktree. */
	commitOnBranch(file: string, text: string): void;
	/** Writes the hook `name` of the bare repository. */
	hook(name: string, body: string): void;
}

/** A test of `land` on a clone whose origin is `remote`, with a fake `gh` first in PATH. */
function landTest(name: string, remote: Remote, body: (t: Land) => Promise<void>, setup: Setup = {}): void {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "land-")));
	const bin = join(root, "bin");

	// The host fixes its environment when it opens, so the fake is there first.
	mkdirSync(bin);
	writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec node "${FAKE_GH}" "$@"\n`);
	chmodSync(join(bin, "gh"), 0o755);

	onHost(
		name,
		async (host) => {
			try {
				await body(await prepare(host, root, remote, setup));
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		},
		{ PATH: `${bin}:${process.env.PATH ?? ""}`, FAKE_GH_STATE: join(root, "gh.json") },
	);
}

function commitIn(dir: string, file: string, text: string, message: string): string {
	mkdirSync(join(dir, file, ".."), { recursive: true });
	writeFileSync(join(dir, file), text);
	git(dir, "add", "-A");
	git(dir, "-c", "user.name=Other", "-c", "user.email=other@example.com", "commit", "-q", "-m", message);

	return git(dir, "rev-parse", "HEAD");
}

async function prepare(host: BareHost, root: string, remote: Remote, setup: Setup): Promise<Land> {
	const clone = join(root, "repo");
	const bare = join(root, "origin.git");
	const tree = join(root, ".worktrees", "feature");
	const stateFile = join(root, "gh.json");
	let scratches = 0;

	await repository(clone);

	if (setup.files !== undefined) {
		for (const [file, text] of Object.entries(setup.files)) await write(join(clone, file), text);
		git(clone, "add", "-A");
		git(clone, "commit", "-q", "-m", "chore: set up");
	}

	git(clone, "checkout", "-q", "-b", "other");
	const other = commitIn(clone, "other.txt", "other\n", "feat: other");

	git(clone, "checkout", "-q", "main");

	if (remote !== "none") {
		git(root, "clone", "-q", "--bare", clone, bare);
		git(clone, "remote", "add", "origin", remote === "github" ? GITHUB : bare);

		// The configured URL names GitHub, and every fetch and push goes to the bare repository.
		if (remote === "github") git(clone, "config", `url.${bare}.insteadOf`, GITHUB);
		git(clone, "fetch", "-q", "origin");
		git(clone, "branch", "-q", "-u", "origin/main", "main");
		git(clone, "branch", "-q", "-u", "origin/other", "other");
	}

	git(clone, "worktree", "add", "-q", "-b", "feature", tree, "main");

	if (setup.ok !== false) writeFileSync(join(tree, "ok"), "");
	const head = commitIn(tree, "feature.txt", "feature\n", SUBJECT);

	const gh = (change?: (state: GhState) => void): GhState => {
		const state = existsSync(stateFile)
			? (JSON.parse(readFileSync(stateFile, "utf8")) as GhState)
			: {
					login: true,
					rules: [],
					protected: false,
					ci: {},
					anyCi: GREEN,
					prCi: null,
					pulls: [],
					merges: [],
					calls: [],
					bare,
				};

		if (change !== undefined || !existsSync(stateFile)) {
			change?.(state);
			// One rename, so that the fake never reads half a file.
			writeFileSync(`${stateFile}.test`, JSON.stringify(state));
			renameSync(`${stateFile}.test`, stateFile);
		}

		return state;
	};

	const t: Land = {
		host,
		root,
		clone,
		bare,
		tree,
		base: git(clone, "rev-parse", "main"),
		head,
		other,
		checks: ["test -f ok"],
		beforeChecks: () => {},
		gh,
		async land(key, cwd = clone, branch = "feature") {
			await host.start({ key, workflow: "land", args: { branch, wait: 2 }, cwd });

			return (await until(host, key, ({ run: { state } }) => state !== "running")).run;
		},
		async answer({ key, question }, text) {
			await host.answer(key, question?.id ?? 0, text);

			return (await until(host, key, ({ run: { state } }) => state !== "running" && state !== "waiting")).run;
		},
		ghRun(...args) {
			execFileSync("node", [FAKE_GH, ...args], { env: { ...process.env, FAKE_GH_STATE: stateFile }, stdio: "pipe" });
		},
		commitOnBare(file, text, ref = "main") {
			const scratch = join(root, `scratch-${++scratches}`);

			git(root, "clone", "-q", bare, scratch);

			if (ref !== "main" && git(scratch, "branch", "-r", "--list", `origin/${ref}`) !== "")
				git(scratch, "checkout", "-q", ref);
			const sha = commitIn(scratch, file, text, `feat: ${file}`);

			git(scratch, "push", "-q", "origin", `HEAD:${ref.startsWith("refs/") ? ref : `refs/heads/${ref}`}`);

			return sha;
		},
		commitOnBranch(file, text) {
			t.head = commitIn(tree, file, text, `fix: ${file}`);
		},
		hook(hook, text) {
			writeFileSync(join(bare, "hooks", hook), `#!/bin/sh\n${text}`);
			chmodSync(join(bare, "hooks", hook), 0o755);
		},
	};

	gh();
	host.turns(() => {
		t.beforeChecks();

		return { result: { commands: [...t.checks] } };
	});

	return t;
}

const reportOf = (run: RunView): string[] => (run.result as { report?: string[] } | undefined)?.report ?? [];

/** `run` stopped with one sentence that matches `said`. */
function expectStopped(run: RunView, said: RegExp): void {
	expect(run).toMatchObject({ state: "completed", exit: 1, result: { status: "stopped" } });
	expect(reportOf(run)).toHaveLength(1);
	expect(reportOf(run)[0]).toMatch(said);
}

/** `main` is `main` on origin and has not moved here, and the branch and its worktree are as they were. */
function expectUntouched(t: Land, main = t.base): void {
	expect([t.base, main]).toContain(git(t.clone, "rev-parse", "main"));

	if (existsSync(t.bare)) expect(git(t.bare, "rev-parse", "main")).toBe(main);
	expect(git(t.clone, "rev-parse", "feature")).toBe(t.head);
	expect(git(t.tree, "rev-parse", "HEAD")).toBe(t.head);
}

/** `run` landed with `main` at `main` here and on origin, the branch and its worktree gone, and `other` unchanged. */
function expectLanded(t: Land, run: RunView, main = t.head): void {
	expect(run).toMatchObject({ state: "completed", exit: 0 });
	expect(git(t.clone, "rev-parse", "main")).toBe(main);
	expect(git(t.clone, "branch", "--list", "feature")).toBe("");
	expect(git(t.clone, "rev-parse", "other")).toBe(t.other);
	expect(existsSync(t.tree)).toBe(false);
	expect(git(t.clone, "worktree", "list", "--porcelain")).not.toContain(t.tree);

	if (!existsSync(t.bare)) return;
	expect(git(t.bare, "rev-parse", "main")).toBe(main);
	expect(git(t.bare, "branch", "--list", "feature")).toBe("");
	expect(git(t.bare, "rev-parse", "other")).toBe(t.other);
}

/** `main` on origin is the branch rebased onto `onto`. */
function expectRebasedOnto(t: Land, onto: string): string {
	const main = git(t.bare, "rev-parse", "main");

	expect(git(t.bare, "rev-parse", "main^")).toBe(onto);
	expect(git(t.bare, "log", "--format=%s", `${onto}..main`)).toBe(SUBJECT);
	expect(git(t.bare, "show", "main:feature.txt")).toBe("feature");

	return main;
}

const ON_PUSH = "on:\n  push:\njobs: {}\n";
const REFUSE_MAIN = `while read old new ref; do
	if [ "$ref" = refs/heads/main ]; then echo "GH006: Protected branch update failed for refs/heads/main." >&2; exit 1; fi
done
`;
const PR_ONLY = "on:\n  pull_request:\njobs: {}\n";

async function poll(done: () => boolean): Promise<void> {
	const end = Date.now() + 60_000;

	while (!done()) {
		if (Date.now() > end) throw new Error("gave up");
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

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

			return { result: { commands: t.checks } };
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

		expect(run).toMatchObject({ state: "completed", exit: 1, result: { status: "stopped" } });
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
		expect(run.result).toMatchObject({ status: "merged" });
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
		expect(run.result).toMatchObject({ status: "merged" });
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

			expect(run).toMatchObject({ state: "completed", exit: 0, result: { status: "merged" } });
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

		expect(run).toMatchObject({ state: "completed", exit: 0, result: { status: "merged" } });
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

			expect(run).toMatchObject({ state: "completed", exit: 0, result: { status: "merged" } });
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

				expect(run).toMatchObject({ exit: 0, result: { status: "merged", pull: `${GITHUB}/pull/1` } });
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

			expect(run).toMatchObject({ result: { status: "merged", pull: `${GITHUB}/pull/1` } });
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

			expect(run.result).toMatchObject({ status: "merged", landed: { from: moved, to: oid } });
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

		expect(run).toMatchObject({ result: { status: "merged", pull: `${GITHUB}/pull/1` } });
		expectChange(t, run);
	});

	landTest("gives only the last commit of a branch that main has already without a pull request", "bare", async (t) => {
		t.commitOnBranch("more.txt", "more\n");
		git(t.clone, "push", "-q", "origin", "feature:main");
		t.commitOnBare("later.txt", "later\n");
		const run = await t.land("already");

		expect(run.result).toMatchObject({ status: "merged" });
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

		expect(run).toMatchObject({ phase: "cleanup", exit: 1, result: { status: "stopped", onMain: true, failed } });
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
