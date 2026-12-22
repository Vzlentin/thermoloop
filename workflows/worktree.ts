// The Git worktree of a run, next to its repository, and the name of its branch.
import { existsSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { JsonValue } from "@earendil-works/chord/json";
import { arr, compile, obj, opt, type Static, str } from "@earendil-works/pi-schema";
import { exec, git, gitSucceeds } from "./git.ts";

export type Worktree = {
	repository: string;
	/** The commit that the change of the run starts from. */
	start: string;
	branch: string;
	path: string;
	/** Whether the branch has its default name, which the subject of the result replaces. */
	renames: boolean;
};

/** Where a run that asks for a worktree gets it. `folder` names the worktree and the default branch. */
export type WorktreeRequest = {
	readonly workflow: string;
	readonly folder: string;
	readonly runDir: string;
	readonly cwd: string;
	readonly repo: string | undefined;
	readonly base: string;
	readonly branch: string | undefined;
};

/** The top level of the Git repository at `path` itself, or undefined when `path` is not one. */
export async function repositoryAt(path: string): Promise<string | undefined> {
	const found = await stat(path).catch(() => undefined);

	if (!found?.isDirectory()) return undefined;
	const top = await exec("git", ["rev-parse", "--show-toplevel"], path);

	if (top.code !== 0) return undefined;
	const root = await realpath(top.stdout.trim());

	return root === (await realpath(path)) ? root : undefined;
}

/** A worktree on a new branch from `base`. It makes nothing but the clone of a repository that is not on the machine. */
export async function newWorktree(request: WorktreeRequest): Promise<Worktree> {
	const { workflow, folder, base, branch } = request;
	const { repository, start } = await sourceOf(request, base);
	const name = branch ?? `${workflow}/${folder}`;

	if (!(await gitSucceeds(repository, "check-ref-format", "--branch", name)))
		throw new Error(`${name} is not a valid branch name`);

	if (await hasBranch(repository, name)) throw new Error(`branch ${name} exists`);

	return { repository, start, branch: name, path: pathOf(repository, folder), renames: branch === undefined };
}

/** The repository of `cwd`, or the one that `repo` names: a local path, or a GitHub repository to clone. */
async function sourceOf(
	{ cwd, repo, runDir }: WorktreeRequest,
	base: string,
): Promise<{ readonly repository: string; readonly start: string }> {
	if (repo === undefined) {
		const top = await exec("git", ["rev-parse", "--show-toplevel"], cwd);

		if (top.code !== 0) throw new Error(`${cwd} is not in a Git repository`);
		const repository = top.stdout.trim();

		return { repository, start: await commitOf(repository, base) };
	}

	const local = await repositoryAt(resolve(cwd, repo));

	if (local !== undefined) return { repository: local, start: await commitOf(local, base) };
	const clone = join(runDir, "repository");
	const cloned = await exec("gh", ["repo", "clone", repo, clone], cwd);

	if (cloned.code !== 0) throw new Error(`gh repo clone ${repo} failed: ${cloned.stdout}${cloned.stderr}`.trim());

	return { repository: clone, start: await commitOf(clone, `refs/remotes/origin/${base}`) };
}

/** A worktree on the branch `branch`, which exists, of the repository of `cwd`. */
export async function checkoutWorktree(cwd: string, folder: string, branch: string, start: string): Promise<Worktree> {
	const repository = await git(cwd, "rev-parse", "--show-toplevel");

	if (!(await hasBranch(repository, branch))) throw new Error(`no branch ${branch}`);

	return { repository, start, branch, path: pathOf(repository, folder), renames: false };
}

/** Makes the worktree when its folder does not exist yet, so a repeat is safe. */
export async function ensureWorktree({ repository, path, branch, start }: Worktree): Promise<void> {
	if (existsSync(path)) return;
	const holder = (await worktreesOf(repository)).find((entry) => entry.branch === branch);

	if (holder !== undefined) throw new Error(`branch ${branch} is checked out at ${holder.path}`);
	const exists = await hasBranch(repository, branch);

	await git(repository, "worktree", "add", ...(exists ? [path, branch] : ["-b", branch, path, start]));
}

const Result = obj({ subject: opt(str()), report: opt(arr(str())) }, { open: true });
const result = compile(Result);

/**
 * The result of a run with a worktree, with its `change`: the main checkout of the repository and the branch. The
 * `subject` of the result names a branch that still has its default name. A result that is not an object stays as it is.
 */
export async function withChange(value: JsonValue, worktree: Worktree): Promise<JsonValue> {
	if (!isResult(value)) return value;
	const repository = (await worktreesOf(worktree.repository))[0]?.path ?? worktree.repository;

	if (value.subject === undefined) return { ...value, change: { repository, branch: worktree.branch } };
	const { branch, line } = await nameBranch(worktree, value.subject);

	return { ...value, change: { repository, branch }, report: [...(value.report ?? []), line] };
}

function isResult(value: JsonValue): value is { [key: string]: JsonValue } & Static<typeof Result> {
	return result.check(value);
}

/** The branch that the worktree ends on, and the line that reports it. */
async function nameBranch({ path, branch, renames }: Worktree, subject: string) {
	const current = await git(path, "branch", "--show-current");
	const wanted = branchOf(subject);

	if (current === "") return { branch, line: `the worktree is on a detached HEAD; kept ${branch}` };

	if (!renames || wanted === "" || current !== branch) return { branch: current, line: `branch ${current}` };
	let name = wanted;

	for (let n = 2; await hasBranch(path, name); n++) name = `${wanted}-${n}`;

	if (await gitSucceeds(path, "branch", "-m", name)) return { branch: name, line: `branch ${name}` };

	return { branch, line: `branch ${name} is in conflict with an existing branch; kept ${branch}` };
}

/** `feat(pi): Show the runs` gives `feat/show-the-runs`, at most 48 characters after the type. */
export function branchOf(subject: string): string {
	const conventional = /^([a-z]+)(?:\([^)]*\))?!?:(.*)$/i.exec(subject.trim());
	const words = (conventional?.[2] ?? subject).toLowerCase().match(/[a-z0-9]+/g) ?? [];
	let slug = "";

	for (const word of words) {
		const next = slug === "" ? word : `${slug}-${word}`;

		if (next.length > 48 && slug !== "") break;
		slug = next.slice(0, 48);
	}

	return slug === "" || conventional?.[1] === undefined ? slug : `${conventional[1].toLowerCase()}/${slug}`;
}

/** The worktrees of a repository, the main checkout first. */
async function worktreesOf(repository: string): Promise<{ path: string; branch?: string }[]> {
	const entries: { path: string; branch?: string }[] = [];

	for (const line of (await git(repository, "worktree", "list", "--porcelain")).split("\n")) {
		const last = entries.at(-1);

		if (line.startsWith("worktree ")) entries.push({ path: line.slice("worktree ".length) });
		else if (line.startsWith("branch refs/heads/") && last !== undefined)
			last.branch = line.slice("branch refs/heads/".length);
	}

	return entries;
}

function hasBranch(cwd: string, branch: string): Promise<boolean> {
	return gitSucceeds(cwd, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`);
}

function commitOf(repository: string, ref: string): Promise<string> {
	return git(repository, "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`);
}

function pathOf(repository: string, folder: string): string {
	return join(dirname(repository), ".worktrees", basename(repository), folder);
}
