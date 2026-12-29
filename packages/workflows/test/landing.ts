// A clone with a finished branch, on which a test runs the `land` of the kit.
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
import { expect } from "vite-plus/test";
import type { RunView } from "../verbs.ts";
import type { BareHost } from "./bare-host.ts";
import type { CiRun, GhState } from "./fake-gh.ts";
import { git, onHost, repository, until, write } from "./support.ts";

export const FAKE_GH = fileURLToPath(new URL("fake-gh.ts", import.meta.url));
export const GITHUB = "https://github.com/o/r";
export const SUBJECT = "feat: add the feature";
export const GREEN: CiRun = { status: "completed", conclusion: "success" };
export const RED: CiRun = { status: "completed", conclusion: "failure" };
export const RUNNING: CiRun = { status: "in_progress", conclusion: "" };

/** Where origin is: on GitHub, a bare repository by its path, or no remote. */
export type Remote = "github" | "bare" | "none";

export type Setup = {
	/** Files that a commit on `main` adds before the branch starts. */
	readonly files?: Readonly<Record<string, string>>;
	/** Whether the branch has the file `ok` that the check `test -f ok` needs. */
	readonly ok?: boolean;
};

/** A clone with the branch `feature` in its worktree `<root>/.worktrees/feature`, and its bare origin. */
export interface Land {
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
	/** The command that it gives to install the dependencies. */
	install: string;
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
export function landTest(name: string, remote: Remote, body: (t: Land) => Promise<void>, setup: Setup = {}): void {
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

export function commitIn(dir: string, file: string, text: string, message: string): string {
	mkdirSync(join(dir, file, ".."), { recursive: true });
	writeFileSync(join(dir, file), text);
	git(dir, "add", "-A");
	git(dir, "-c", "user.name=Other", "-c", "user.email=other@example.com", "commit", "-q", "-m", message);

	return git(dir, "rev-parse", "HEAD");
}

export async function prepare(host: BareHost, root: string, remote: Remote, setup: Setup): Promise<Land> {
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
		install: "",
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

		return { result: { commands: [...t.checks], install: t.install } };
	});

	return t;
}

export const reportOf = (run: RunView): string[] => (run.result as { report?: string[] } | undefined)?.report ?? [];

/** `run` stopped with one sentence that matches `said`. */
export function expectStopped(run: RunView, said: RegExp): void {
	expect(run).toMatchObject({ state: "completed", exit: 1, result: { status: "refused" } });
	expect(reportOf(run)).toHaveLength(1);
	expect(reportOf(run)[0]).toMatch(said);
}

/** `main` is `main` on origin and has not moved here, and the branch and its worktree are as they were. */
export function expectUntouched(t: Land, main = t.base): void {
	expect([t.base, main]).toContain(git(t.clone, "rev-parse", "main"));

	if (existsSync(t.bare)) expect(git(t.bare, "rev-parse", "main")).toBe(main);
	expect(git(t.clone, "rev-parse", "feature")).toBe(t.head);
	expect(git(t.tree, "rev-parse", "HEAD")).toBe(t.head);
}

/** `run` landed with `main` at `main` here and on origin, the branch and its worktree gone, and `other` unchanged. */
export function expectLanded(t: Land, run: RunView, main = t.head): void {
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
export function expectRebasedOnto(t: Land, onto: string): string {
	const main = git(t.bare, "rev-parse", "main");

	expect(git(t.bare, "rev-parse", "main^")).toBe(onto);
	expect(git(t.bare, "log", "--format=%s", `${onto}..main`)).toBe(SUBJECT);
	expect(git(t.bare, "show", "main:feature.txt")).toBe("feature");

	return main;
}

export const ON_PUSH = "on:\n  push:\njobs: {}\n";

export const REFUSE_MAIN = `while read old new ref; do
	if [ "$ref" = refs/heads/main ]; then echo "GH006: Protected branch update failed for refs/heads/main." >&2; exit 1; fi
done
`;

export const PR_ONLY = "on:\n  pull_request:\njobs: {}\n";

export async function poll(done: () => boolean): Promise<void> {
	const end = Date.now() + 60_000;

	while (!done()) {
		if (Date.now() > end) throw new Error("gave up");
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}
