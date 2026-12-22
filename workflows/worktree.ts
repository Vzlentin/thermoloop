// The Git worktree of a run, next to its repository, and the name of its branch.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { git, gitSucceeds, topLevel } from "./git.ts";
import { exec, failure } from "./process.ts";
import type { ResultObject } from "./result.ts";

export type Worktree = {
	repository: string;
	/** Whether the repository is a clone that was made for the run. */
	cloned: boolean;
	/** The commit that the change of the run starts from. */
	start: string;
	branch: string;
	/** Whether the run makes the branch, at `start`. */
	makes: boolean;
	/** Whether the branch has its default name, which the subject of the result replaces. */
	renames: boolean;
	path: string;
	/**
	 * Says that the worktree is the one of this run: the reason of its lock until the run has it. The key of a run does
	 * not, because it is unique only in one store, and two stores can have a run in one repository.
	 */
	owner: string;
	/** Whether the worktree was made whole. */
	ready: boolean;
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
	const root = await topLevel(path);

	return root !== undefined && (await realpath(root)) === (await realpath(path)) ? realpath(root) : undefined;
}

/** A worktree on a new branch from `base`. It makes nothing but the clone of a repository that is not on the machine. */
export async function newWorktree(request: WorktreeRequest): Promise<Worktree> {
	const { workflow, folder, base, branch } = request;
	const { repository, cloned } = await sourceOf(request);

	try {
		const name = branch ?? `${workflow}/${folder}`;
		const path = freePath(repository, folder);
		const start = await commitOf(repository, cloned ? `refs/remotes/origin/${base}` : base);

		if (!(await gitSucceeds(repository, "check-ref-format", "--branch", name)))
			throw new Error(`${name} is not a valid branch name`);

		if (await hasBranch(repository, name)) throw new Error(`branch ${name} exists`);

		return { ...claim(repository, path), cloned, start, branch: name, makes: true, renames: branch === undefined };
	} catch (error) {
		await discardClone({ repository, cloned });
		throw error;
	}
}

/** The repository of `cwd`, or the one that `repo` names: a local path, or a GitHub repository to clone. */
async function sourceOf({ cwd, repo, runDir }: WorktreeRequest): Promise<Pick<Worktree, "repository" | "cloned">> {
	if (repo === undefined) return { repository: await repositoryOf(cwd), cloned: false };
	const local = await repositoryAt(resolve(cwd, repo));

	if (local !== undefined) return { repository: local, cloned: false };
	await mkdir(runDir, { recursive: true });
	// Each start has a folder of its own, so it never meets the clone of another one, or a half of one.
	const clone = { repository: await realpath(await mkdtemp(join(runDir, "repository-"))), cloned: true };

	try {
		const ran = await exec("gh", ["repo", "clone", repo, clone.repository], cwd);

		if (ran.code !== 0) throw new Error(failure(["gh repo clone", repo], ran));

		return clone;
	} catch (error) {
		await discardClone(clone);
		throw error;
	}
}

/** Removes the clone of a run that does not start. */
export async function discardClone({ repository, cloned }: Pick<Worktree, "repository" | "cloned">): Promise<void> {
	if (cloned) await rm(repository, { recursive: true, force: true });
}

/** A worktree on the branch `branch`, which exists, of the repository of `cwd`. */
export async function checkoutWorktree(cwd: string, folder: string, branch: string, start: string): Promise<Worktree> {
	const repository = await repositoryOf(cwd);
	const path = freePath(repository, folder);

	if (!(await hasBranch(repository, branch))) throw new Error(`no branch ${branch}`);

	return { ...claim(repository, path), cloned: false, start, branch, makes: false, renames: false };
}

function claim(repository: string, path: string): Pick<Worktree, "repository" | "path" | "owner" | "ready"> {
	return { repository, path, owner: randomUUID(), ready: false };
}

/**
 * Makes the worktree, locked with the owner of the run as the reason, which Git writes before anything else of it. A
 * worktree with that lock is one that a kill cut off, and is made again. Any other folder at the path is not this run's.
 */
export async function ensureWorktree({ repository, path, branch, start, makes, owner }: Worktree): Promise<void> {
	if (await isHeld(repository, path, owner)) await git(repository, "worktree", "remove", "-f", "-f", path);
	const exists = await hasBranch(repository, branch);

	if (makes && exists && (await commitOf(repository, `refs/heads/${branch}`)) !== start)
		throw new Error(`branch ${branch} exists`);
	await mkdir(dirname(path), { recursive: true });

	// Of two runs, one makes the folder. Git takes it while it is empty.
	await mkdir(path).catch((error: NodeJS.ErrnoException) => {
		throw error.code === "EEXIST" ? taken(path) : error;
	});

	try {
		const add = ["worktree", "add", "--lock", "--reason", owner];

		await git(repository, ...add, ...(exists ? [path, branch] : ["-b", branch, path, start]));
	} catch (error) {
		await rm(path, { recursive: true, force: true });
		throw error;
	}
}

/** Takes the lock off the worktree, so a person can remove it as any other. */
export async function unlockWorktree({ repository, path, owner }: Worktree): Promise<void> {
	if (await isHeld(repository, path, owner)) await git(repository, "worktree", "unlock", path);
}

async function isHeld(repository: string, path: string, owner: string): Promise<boolean> {
	return (await worktreesOf(repository)).some((entry) => entry.path === path && entry.lock === owner);
}

/**
 * The result of a run with a worktree, with its `change`: the main checkout of the repository and the branch. The
 * `subject` of the result names a branch that still has its default name.
 */
export async function withChange(result: ResultObject, worktree: Worktree): Promise<ResultObject> {
	const repository = (await worktreesOf(worktree.repository))[0]?.path ?? worktree.repository;

	if (result.subject === undefined) return { ...result, change: { repository, branch: worktree.branch } };
	const { branch, line } = await nameBranch(worktree, result.subject);

	return { ...result, change: { repository, branch }, report: [...(result.report ?? []), line] };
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

type Entry = { path: string; lock?: string };

/** The worktrees of a repository, the main checkout first. */
async function worktreesOf(repository: string): Promise<Entry[]> {
	const entries: Entry[] = [];

	for (const line of (await git(repository, "worktree", "list", "--porcelain")).split("\n")) {
		const last = entries.at(-1);

		if (line.startsWith("worktree ")) entries.push({ path: line.slice("worktree ".length) });
		else if (line.startsWith("locked ") && last !== undefined) last.lock = line.slice("locked ".length);
	}

	return entries;
}

async function repositoryOf(cwd: string): Promise<string> {
	const repository = await topLevel(cwd);

	if (repository === undefined) throw new Error(`${cwd} is not in a Git repository`);

	return repository;
}

function hasBranch(cwd: string, branch: string): Promise<boolean> {
	return gitSucceeds(cwd, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`);
}

async function commitOf(repository: string, ref: string): Promise<string> {
	const ran = await exec(
		"git",
		["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`],
		repository,
	);

	if (ran.code !== 0) throw new Error(`no commit ${ref} in ${repository}`);

	return ran.stdout.trim();
}

/** The path of the worktree `folder`, which must not exist yet. */
function freePath(repository: string, folder: string): string {
	const path = join(dirname(repository), ".worktrees", basename(repository), folder);

	if (existsSync(path)) throw taken(path);

	return path;
}

function taken(path: string): Error {
	return new Error(`${path} exists and is not of this run: start it with another key`);
}
