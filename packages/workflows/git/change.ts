// What the branch of a run changes, read with Git on the machine of the run. The worktree of the run can be gone, so all
// commands run in the main checkout of its repository.
import { arr, bool, compile, obj, str } from "@earendil-works/pi-schema";
import { within } from "../machine/context.ts";
import { type Env, isThere } from "../machine/machine.ts";
import { exec } from "../machine/machine.ts";
import type { ChangedFile, FilePatch, LandFacts, RunChange } from "../verbs.ts";
import { git, gitFinds } from "./git.ts";

/** Where a run left its change. */
export type Change = {
	readonly repository: string;
	readonly branch: string;
	/** The commit that its worktree started from. After a rebase of the branch, it is not where the change begins. */
	readonly start: string | undefined;
};

/** What `gh pr list` gives. */
const Pulls = compile(arr(obj({ url: str(), state: str(), headRefOid: str(), isCrossRepository: bool() })));

/** The commits after `from`, up to `to`. */
type Range = { readonly from: string; readonly to: string };

/** Where main can be: here, and on origin at the last fetch. */
const MAINS = ["refs/heads/main", "refs/remotes/origin/main"];

/** The most characters of the diff of one file. */
const PATCH_CHARS = 200_000;

/** How long a change waits for the link of its pull request. */
const PULL_MS = 3_000;

/** The trees of two commits, compared without the settings and the programs that a person has for his own diffs. */
const DIFF = ["diff-tree", "-r", "-M", "--no-ext-diff", "--no-textconv"];

/** What `change` is now: `landed` of its lands, else its branch since it left main. */
export async function readChange(at: Env, change: Change, { landed, pull }: LandFacts): Promise<RunChange> {
	const range = await rangeOf(at, change, landed);

	if (range === undefined) return { kind: "gone" };
	const { repository, branch } = change;

	const [message, files, url] = await Promise.all([
		git(at, repository, "log", "-1", "--no-merges", "--no-show-signature", "--format=%B", `${range.from}..${range.to}`),
		filesOf(at, repository, range),
		pull ?? pullOf(at, repository, branch, range.to),
	]);

	const [title = "", ...rest] = message.split("\n");

	return {
		kind: "change",
		title,
		text: rest.join("\n").trim(),
		files,
		...(url === undefined ? {} : { pull: url }),
	};
}

/** The diff of the file `path` of the change, or undefined when the change does not have that file. */
export async function readPatch(
	at: Env,
	change: Change,
	{ landed }: LandFacts,
	path: string,
): Promise<FilePatch | undefined> {
	const range = await rangeOf(at, change, landed);

	if (range === undefined) return undefined;
	const { repository } = change;
	const file = (await filesOf(at, repository, range)).find((each) => each.path === path);

	if (file === undefined) return undefined;
	const paths = file.previous === undefined ? [path] : [file.previous, path];
	const command = ["-c", "core.quotePath=false", ...DIFF, "-p", range.from, range.to, "--", ...paths.map(onlyFile)];
	const text = await git(at, repository, ...command);

	if (text.length > PATCH_CHARS) return { text: text.slice(0, text.lastIndexOf("\n", PATCH_CHARS)), cut: true };

	return { text, cut: false, ...(file.binary === true ? { binary: true } : {}) };
}

/**
 * The pathspec of the file `path` alone. A literal one also matches all below a folder `path`. A glob matches whole paths,
 * and Git reads it as a glob only when it has a special character, so the first character always has its backslash.
 */
function onlyFile(path: string): string {
	return `:(glob)${path.replace(/^.|[*?[\\]/gsu, "\\$&")}`;
}

/** The commits of the change, or undefined when the repository does not have them. */
async function rangeOf(
	at: Env,
	{ repository, branch, start }: Change,
	landed: LandFacts["landed"],
): Promise<Range | undefined> {
	if (!(await isThere(at, repository))) return undefined;

	const to = await commitOf(at, repository, landed?.to ?? `refs/heads/${branch}`);

	if (to === undefined) return undefined;

	if (landed?.from !== undefined) {
		const from = await commitOf(at, repository, landed.from);

		return from === undefined ? undefined : { from, to };
	}

	// The branch has no commit of its own, and the last one is the work of others.
	if (to === start) return { from: to, to };
	const left = await leftMain(at, repository, to);

	// Without a main, the start is the best that is known, else the last commit alone.
	const from =
		left === to ? await leftBefore(at, repository, to) : (left ?? start ?? (await commitOf(at, repository, `${to}^`)));

	return from === undefined ? undefined : { from, to };
}

/** Where the commit `to` left main: the local one or that of origin, whichever has more of its history. */
async function leftMain(at: Env, repository: string, to: string): Promise<string | undefined> {
	let nearest: { readonly base: string; readonly commits: number } | undefined;

	for (const main of MAINS) {
		const base = await gitFinds(at, repository, "merge-base", main, to);

		if (base === undefined) continue;
		const commits = Number(await git(at, repository, "rev-list", "--count", `${base}..${to}`));

		if (nearest === undefined || commits < nearest.commits) nearest = { base, commits };
	}

	return nearest?.base;
}

/**
 * Where the commit `to`, which main has, left main before that. The merge that brought it says so. After a fast-forward,
 * the reflogs of main do. Without them, only the last commit is surely of the branch.
 */
async function leftBefore(at: Env, repository: string, to: string): Promise<string | undefined> {
	for (const main of MAINS) {
		const having = new Set(await commitsOf(at, repository, "--ancestry-path", `${to}..${main}`));
		const line = await commitsOf(at, repository, "--first-parent", `${to}..${main}`);
		const merge = line.findLast((commit) => having.has(commit));

		if (merge === undefined) continue;
		const base = await gitFinds(at, repository, "merge-base", `${merge}^1`, to);

		// After a fast-forward, `to` is itself a commit of the line of main.
		if (base !== undefined && base !== to) return base;
	}

	const logs = await Promise.all(MAINS.map((main) => commitsOf(at, repository, "--walk-reflogs", main)));
	const heads = [...new Set(logs.flat())];
	const having = new Set([to, ...(await commitsOf(at, repository, "--ancestry-path", ...heads, `^${to}`))]);
	const before = heads.filter((head) => !having.has(head));
	const base = before.length === 0 ? undefined : await gitFinds(at, repository, "merge-base", to, ...before);

	return base ?? commitOf(at, repository, `${to}^`);
}

/** The commits that `git rev-list` gives, or none when it fails, as for a main that is not there. */
async function commitsOf(at: Env, repository: string, ...args: string[]): Promise<string[]> {
	const found = await gitFinds(at, repository, "rev-list", ...args);

	return found === undefined || found === "" ? [] : found.split("\n");
}

function commitOf(at: Env, repository: string, name: string): Promise<string | undefined> {
	return gitFinds(at, repository, "rev-parse", "--verify", "--quiet", `${name}^{commit}`);
}

async function filesOf(at: Env, repository: string, { from, to }: Range): Promise<ChangedFile[]> {
	const parts = (await git(at, repository, ...DIFF, "--numstat", "-z", from, to)).split("\0");
	const files: ChangedFile[] = [];

	// `added TAB removed TAB path NUL`. A rename has no path there, and then `previous NUL path NUL`.
	for (let part = parts.shift(); part !== undefined && part !== ""; part = parts.shift()) {
		const [added = "", removed = "", ...names] = part.split("\t");
		const path = names.join("\t");
		const renamed = path === "" ? { previous: parts.shift() ?? "", path: parts.shift() ?? "" } : { path };

		files.push(
			added === "-"
				? { ...renamed, added: 0, removed: 0, binary: true }
				: { ...renamed, added: Number(added), removed: Number(removed) },
		);
	}

	return files;
}

/**
 * The URL of the pull request of `branch`, whose head is or was `head`, when origin is on GitHub. It is an extra: with no
 * `gh`, no login or no answer in time, there is none.
 */
async function pullOf(at: Env, repository: string, branch: string, head: string): Promise<string | undefined> {
	try {
		const origin = await gitFinds(at, repository, "config", "--get", "remote.origin.url");

		if (origin === undefined || !/github\.com/.test(origin)) return undefined;
		const fields = "url,state,headRefOid,isCrossRepository";
		const asked = ["gh", "pr", "list", "--head", branch, "--state", "all", "--json", fields];

		const { stdout } = await within(at.context, PULL_MS, (context) =>
			exec({ env: at.env, context }, asked, repository),
		);

		const pulls: unknown = JSON.parse(stdout);

		if (!Pulls.check(pulls)) return undefined;
		const own = pulls.filter(({ isCrossRepository }) => !isCrossRepository);
		const pull = own.find(({ state }) => state === "OPEN") ?? own.find(({ headRefOid }) => headRefOid === head);

		return pull?.url;
	} catch {
		return undefined;
	}
}
