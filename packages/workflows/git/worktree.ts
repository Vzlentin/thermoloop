// The Git worktree of a run, next to its repository, and the name of its branch.
import { randomUUID } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { type Env, isThere, realFolder, valueOf } from "../machine/machine.ts";
import { exec, failure } from "../machine/machine.ts";
import { branchLine } from "../outcome.ts";
import { git, gitFinds, gitSucceeds } from "./git.ts";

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
	 * Says what is of this run until it has its worktree: the claim of the folder, the branch by its reflog, and the
	 * worktree by the reason of its lock. The key of a run does not, because it is unique only in one store, and two
	 * stores can have a run in one repository.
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

/** The top level of the Git repository or worktree that holds `cwd`, or undefined outside one. */
export function topLevel(at: Env, cwd: string): Promise<string | undefined> {
	return gitFinds(at, cwd, "rev-parse", "--show-toplevel");
}

/** The top level of the Git repository at `path` itself, or undefined when `path` is not one. */
export async function repositoryAt(at: Env, path: string): Promise<string | undefined> {
	const real = await realFolder(at, path);

	if (real === undefined) return undefined;
	const root = await topLevel(at, path);

	return root !== undefined && (await realFolder(at, root)) === real ? real : undefined;
}

/** A worktree on a new branch from `base`. It makes nothing but the clone of a repository that is not on the machine. */
export async function newWorktree(at: Env, request: WorktreeRequest): Promise<Worktree> {
	const { workflow, folder, base, branch } = request;
	const { repository, cloned } = await sourceOf(at, request);

	try {
		const name = branch ?? `${prefixOf(workflow)}/${folder}`;
		const path = await freePath(at, repository, folder);
		const start = await commitOf(at, repository, cloned ? `refs/remotes/origin/${base}` : base);

		if (!(await gitSucceeds(at, repository, "check-ref-format", "--branch", name)))
			throw new Error(`${name} is not a valid branch name`);

		if (await hasBranch(at, repository, name)) throw new Error(`branch ${name} exists`);

		return { ...claim(repository, path), cloned, start, branch: name, makes: true, renames: branch === undefined };
	} catch (error) {
		await discardClone(at, { repository, cloned });
		throw error;
	}
}

/** The first part of a default branch: the name of the workflow, or of its file when a path starts it. */
function prefixOf(workflow: string): string {
	const name = basename(workflow).replace(/\.js$/, "");

	return name.replace(/[^\p{L}\p{M}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "") || "run";
}

/** The repository of `cwd`, or the one that `repo` names: a local path, or a GitHub repository to clone. */
async function sourceOf(
	at: Env,
	{ cwd, repo, runDir }: WorktreeRequest,
): Promise<Pick<Worktree, "repository" | "cloned">> {
	if (repo === undefined) return { repository: await repositoryOf(at, cwd), cloned: false };
	const local = await repositoryAt(at, resolve(cwd, repo));

	if (local !== undefined) return { repository: local, cloned: false };
	// Each start has a folder of its own, so it never meets the clone of another one, or a half of one.
	const folder = join(runDir, `repository-${randomUUID()}`);

	valueOf(await at.env.createDir(folder, { recursive: true }, at.context));
	const clone = { repository: valueOf(await at.env.canonicalPath(folder, at.context)), cloned: true };

	try {
		const ran = await exec(at, ["gh", "repo", "clone", repo, clone.repository], cwd);

		if (ran.code !== 0) throw new Error(failure(["gh repo clone", repo], ran));

		return clone;
	} catch (error) {
		await discardClone(at, clone);
		throw error;
	}
}

/** Removes the clone of a run that does not start. */
export async function discardClone(
	{ env, context }: Env,
	{ repository, cloned }: Pick<Worktree, "repository" | "cloned">,
): Promise<void> {
	if (cloned) valueOf(await env.remove(repository, { recursive: true, force: true }, context));
}

/** A worktree on the branch `branch`, which exists, of the repository of `cwd`. */
export async function checkoutWorktree(
	at: Env,
	cwd: string,
	folder: string,
	branch: string,
	start: string,
): Promise<Worktree> {
	const repository = await repositoryOf(at, cwd);
	const path = await freePath(at, repository, folder);

	if (!(await hasBranch(at, repository, branch))) throw new Error(`no branch ${branch}`);

	return { ...claim(repository, path), cloned: false, start, branch, makes: false, renames: false };
}

function claim(repository: string, path: string): Pick<Worktree, "repository" | "path" | "owner" | "ready"> {
	return { repository, path, owner: randomUUID(), ready: false };
}

/**
 * Makes the worktree, locked with the owner of the run as the reason. What a kill left of it is made again. On a
 * failure nothing of it stays, and what is of another run is not touched.
 */
export async function ensureWorktree(at: Env, worktree: Worktree): Promise<void> {
	const { path, owner } = worktree;
	const claimed = `${path}.claim`;

	valueOf(await at.env.createDir(dirname(path), { recursive: true }, at.context));
	const resumed = await claimFolder(at, claimed, owner);

	try {
		// The Git of a host that was killed can still run and make the worktree in between. Its next try is alone.
		for (let tries = resumed ? 2 : 1; ; tries--) {
			try {
				await discardWorktree(at, worktree);

				return await addWorktree(at, worktree);
			} catch (error) {
				await discardWorktree(at, worktree);

				if (tries === 1) throw error;
			}
		}
	} finally {
		valueOf(await at.env.remove(claimed, { force: true }, at.context));
	}
}

/**
 * Claims the folder for the time that Git makes it, and says whether the run had the claim before a kill. Git looks at
 * the folder first and writes the owner later, so without a claim two runs can both pass. A symlink because it is made
 * together with its content, so a kill leaves no claim without an owner. An `ExecutionEnv` has no call that makes or
 * reads one.
 */
async function claimFolder(at: Env, claimed: string, owner: string): Promise<boolean> {
	const folder = dirname(claimed);
	const made = await exec(at, ["ln", "-s", owner, claimed], folder);

	if (made.code === 0) return false;
	const holder = await exec(at, ["readlink", claimed], folder);

	if (holder.stdout.trim() === owner) return true;

	// The run that had the claim can drop it before it is read.
	if (holder.code === 0 || made.stderr.includes("File exists")) throw taken(claimed);

	throw new Error(failure(["ln", "-s"], made));
}

async function addWorktree(at: Env, { repository, path, branch, start, makes, owner }: Worktree): Promise<void> {
	if (await isThere(at, join(path, ".git"))) throw taken(path);

	if (makes) {
		if (await hasBranch(at, repository, branch)) throw new Error(`branch ${branch} exists`);
		// The empty old value makes Git refuse a branch that another run makes at the same time.
		await git(
			at,
			repository,
			"update-ref",
			"--create-reflog",
			"-m",
			createdBy(owner),
			`refs/heads/${branch}`,
			start,
			"",
		);
	}

	await git(at, repository, "worktree", "add", "--lock", "--reason", owner, path, branch);
}

/** Removes the worktree that has the lock of the run, and the branch that the run made when it did not move since. */
async function discardWorktree(at: Env, worktree: Worktree): Promise<void> {
	const { repository, path, branch, start, makes, owner } = worktree;

	if (await isHeld(at, worktree)) await git(at, repository, "worktree", "remove", "-f", "-f", path);

	if (!makes || !(await hasBranch(at, repository, branch))) return;

	const last = await git(
		at,
		repository,
		"log",
		"-g",
		"-1",
		"--no-show-signature",
		"--format=%gs",
		`refs/heads/${branch}`,
		"--",
	);

	if (last === createdBy(owner)) await gitSucceeds(at, repository, "update-ref", "-d", `refs/heads/${branch}`, start);
}

function createdBy(owner: string): string {
	return `branch: Created by run ${owner}`;
}

/** Takes the lock off the worktree, so a person can remove it as any other. */
export async function unlockWorktree(at: Env, worktree: Worktree): Promise<void> {
	if (await isHeld(at, worktree)) await git(at, worktree.repository, "worktree", "unlock", worktree.path);
}

async function isHeld(at: Env, { repository, path, owner }: Worktree): Promise<boolean> {
	const folder = dirname(path);
	// Git lists real paths. The worktree itself can be gone, so only its folder is resolved.
	const real = join((await realFolder(at, folder)) ?? folder, basename(path));

	return (await worktreesOf(at, repository)).some((entry) => entry.path === real && entry.lock === owner);
}

/**
 * Removes the worktree as Git does for a person, and says whether it is gone. Git keeps one with changes that are not
 * committed, or that is locked. The clone of a run goes with it, so this refuses while work is only there.
 */
export async function removeWorktree(at: Env, { repository, path, cloned, branch }: Worktree): Promise<boolean> {
	if (cloned) {
		const only = await git(at, path, "log", "--format=%h", "--branches", "--not", "--remotes");

		if (only !== "" || (await git(at, path, "status", "--porcelain")) !== "") {
			throw new Error(`the work on ${branch} is only in ${path}: push it first`);
		}
	}

	return gitSucceeds(at, repository, "worktree", "remove", path);
}

/** The main checkout of the repository and the branch that the run leaves, and the line of a report for a named one. */
export type LeftBranch = {
	readonly change: { readonly repository: string; readonly branch: string };
	readonly line?: string;
};

/** What a run leaves in its worktree. `subject` names a branch that still has its default name. */
export async function leaveBranch(at: Env, worktree: Worktree, subject: string | undefined): Promise<LeftBranch> {
	const repository = (await worktreesOf(at, worktree.repository))[0]?.path ?? worktree.repository;

	if (subject === undefined) return { change: { repository, branch: worktree.branch } };
	const { branch, line } = await nameBranch(at, worktree, subject);

	return { change: { repository, branch }, line };
}

/** The branch that the worktree ends on, and the line that reports it. */
async function nameBranch(at: Env, { path, branch, renames }: Worktree, subject: string) {
	const current = await git(at, path, "branch", "--show-current");
	const wanted = branchOf(subject);

	if (current === "") return { branch, line: `the worktree is on a detached HEAD; kept ${branch}` };

	if (!renames || wanted === "" || current !== branch) return { branch: current, line: branchLine(current) };
	let name = wanted;

	for (let n = 2; await hasBranch(at, path, name); n++) name = `${wanted}-${n}`;

	if (await gitSucceeds(at, path, "branch", "-m", name)) return { branch: name, line: branchLine(name) };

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
async function worktreesOf(at: Env, repository: string): Promise<Entry[]> {
	const entries: Entry[] = [];

	for (const line of (await git(at, repository, "worktree", "list", "--porcelain")).split("\n")) {
		const last = entries.at(-1);

		if (line.startsWith("worktree ")) entries.push({ path: line.slice("worktree ".length) });
		else if (line.startsWith("locked ") && last !== undefined) last.lock = line.slice("locked ".length);
	}

	return entries;
}

async function repositoryOf(at: Env, cwd: string): Promise<string> {
	const repository = await topLevel(at, cwd);

	if (repository === undefined) throw new Error(`${cwd} is not in a Git repository`);

	return repository;
}

function hasBranch(at: Env, cwd: string, branch: string): Promise<boolean> {
	return gitSucceeds(at, cwd, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`);
}

async function commitOf(at: Env, repository: string, ref: string): Promise<string> {
	const ran = await exec(
		at,
		["git", "rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`],
		repository,
	);

	if (ran.code !== 0) throw new Error(`no commit ${ref} in ${repository}`);

	return ran.stdout.trim();
}

/** The path of the worktree `folder`, which must not exist yet. */
async function freePath(at: Env, repository: string, folder: string): Promise<string> {
	const path = join(dirname(repository), ".worktrees", basename(repository), folder);

	if (await isThere(at, path)) throw taken(path);

	return path;
}

function taken(path: string): Error {
	return new Error(`${path} exists and is not of this run: start it with another key`);
}
