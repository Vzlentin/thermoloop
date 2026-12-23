import type { Env } from "./machine.ts";
import { exec, failure } from "./process.ts";

export async function git(at: Env, cwd: string, ...args: string[]): Promise<string> {
	const ran = await exec(at, ["git", ...args], cwd);

	if (ran.code !== 0) throw new Error(failure(["git", ...args], ran));

	return ran.stdout.replace(/\n$/, "");
}

export async function gitSucceeds(at: Env, cwd: string, ...args: string[]): Promise<boolean> {
	return (await exec(at, ["git", ...args], cwd)).code === 0;
}

/** The top level of the Git repository or worktree that holds `cwd`, or undefined outside one. */
export async function topLevel(at: Env, cwd: string): Promise<string | undefined> {
	const ran = await exec(at, ["git", "rev-parse", "--show-toplevel"], cwd);

	return ran.code === 0 ? ran.stdout.replace(/\n$/, "") : undefined;
}
