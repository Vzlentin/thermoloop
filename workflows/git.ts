import { exec, failure } from "./process.ts";

export async function git(cwd: string, ...args: string[]): Promise<string> {
	const ran = await exec("git", args, cwd);

	if (ran.code !== 0) throw new Error(failure(["git", ...args], ran));

	return ran.stdout.replace(/\n$/, "");
}

export async function gitSucceeds(cwd: string, ...args: string[]): Promise<boolean> {
	return (await exec("git", args, cwd)).code === 0;
}

/** The top level of the Git repository or worktree that holds `cwd`, or undefined outside one. */
export async function topLevel(cwd: string): Promise<string | undefined> {
	const ran = await exec("git", ["rev-parse", "--show-toplevel"], cwd);

	return ran.code === 0 ? ran.stdout.replace(/\n$/, "") : undefined;
}
