// A project of the owner in a Git repository, whose scripts end the way that a test wants.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { makeProject } from "./chats.ts";
import { MARK } from "./fake-machine/contract.ts";
import type { RoamHost } from "./roam-host.ts";

/** Takes the place of `ship`: it commits on a branch of its own, asks, and ends as the answer says. */
const SHIP = `export const meta = {
	description: "Build one piece of work.",
	args: { item: { type: "text", positional: true, required: true, label: "work item" } },
	worktree: true,
	exit: { done: 0, rejected: 1 },
};

await sh("echo done > work.txt && git add work.txt && git commit -q -m 'feat: do the work'");
const answer = await input("How does it " + "end?");

if (answer === "fail") throw new Error("the checks " + "fell over");

if (answer === "reject") return { status: "rejected", report: ["Not ready to merge: " + "two checks failed."] };

return { status: "done", report: ["Ready to merge."], item: args.item };
`;

/** Takes the place of `land`: it ends as the file `land-end` says, and writes where it ran and for which branch. */
const LAND = `export const meta = {
	description: "Land a branch.",
	args: { branch: { type: "string", positional: true } },
	repo: true,
	exit: { landed: 0, ready: 0, refused: 1, "landed-red": 1 },
};

const main = (await worktrees())[0].path;
const branch = args.branch ?? (await sh("git branch --show-current"));

await sh('echo "$${MARK} ' + branch + '" >> "' + main + '/landed"');
const status = await sh(["cat", main + "/land-end"]);

return { status, ...(status === "ready" ? { pull: "https://github.com/o/r/pull/7" } : {}), report: [status === "ready" ? "The pull request https://github.com/o/r/pull/7 is ready." : status === "refused" ? "The check fell over: fix the " + "branch, then land again." : "Landed."] };
`;

export interface Repository {
	readonly project: WorkspaceId;
	readonly cwd: string;
	git(...args: string[]): string;
	/** The branches, without `main`. */
	branches(): string[];
	/** How the next `land` ends. */
	landEnds(status: "landed" | "ready" | "refused"): Promise<void>;
	/** Each start of `land`: the mark of its machine and the branch. */
	lands(): Promise<string[]>;
}

/** Commits the scripts to the repository in `cwd`, which it makes when there is none. */
export async function openRepository(
	cwd: string,
	project: WorkspaceId,
	scripts: Readonly<Record<string, string>> = { ship: SHIP, land: LAND },
): Promise<Repository> {
	const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
	const folder = join(cwd, ".workflows", "scripts");

	git("init", "-q", "-b", "main");
	git("config", "user.name", "Test");
	git("config", "user.email", "test@example.com");
	await mkdir(folder, { recursive: true });
	await writeFile(join(cwd, ".gitignore"), "landed\nland-end\n");

	for (const [name, script] of Object.entries(scripts)) await writeFile(join(folder, `${name}.js`), script);
	git("add", "-A");
	git("commit", "-q", "-m", "chore: set up");

	return {
		project,
		cwd,
		git,
		branches: () =>
			git("branch", "--format=%(refname:short)")
				.split("\n")
				.filter((name) => name !== "main"),
		landEnds: (status) => writeFile(join(cwd, "land-end"), status),
		lands: async () =>
			(await readFile(join(cwd, "landed"), "utf8").catch(() => "")).split("\n").filter((line) => line !== ""),
	};
}

/** The project of the owner in the folder of the test, with a repository, and a config with a model for each agent. */
export async function repositoryOf(host: RoamHost, scripts?: Readonly<Record<string, string>>): Promise<Repository> {
	await writeFile(
		join(host.configDir, "config.json"),
		JSON.stringify({ roles: { "*": { model: host.defaultModel } } }),
	);

	return openRepository(host.cwd, await makeProject(host), scripts);
}

/** Puts a Git first on the PATH, which waits from `hold` to `release`. Call it before the first session starts. */
export async function holdGit(bin: string) {
	const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
	const gate = join(bin, "gate");
	const waits = join(bin, "waits");

	await mkdir(bin);
	await writeFile(
		join(bin, "git"),
		`#!/bin/sh\nwhile [ -e "${gate}" ]; do : > "${waits}"; sleep 0.05; done\nexec "${real}" "$@"\n`,
		{ mode: 0o755 },
	);
	process.env.PATH = `${bin}:${process.env.PATH}`;

	return { hold: () => writeFile(gate, ""), held: async () => existsSync(waits), release: () => rm(gate) };
}
