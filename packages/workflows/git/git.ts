import { setTimeout as pause } from "node:timers/promises";
import type { Env } from "../machine/machine.ts";
import { exec, failure } from "../machine/machine.ts";

/** What Git says when it reads the worktrees while another Git adds or removes one. It did nothing yet. */
const BUSY = /failed to read \S*\/worktrees\/|Invalid path '\S*\/worktrees\//;

async function runGit(at: Env, cwd: string, args: readonly string[]): ReturnType<typeof exec> {
	for (let tries = 5; ; tries--) {
		const ran = await exec(at, ["git", ...args], cwd);

		if (ran.code === 0 || tries === 1 || !BUSY.test(ran.stderr)) return ran;
		await pause(50);
	}
}

export async function git(at: Env, cwd: string, ...args: string[]): Promise<string> {
	const ran = await runGit(at, cwd, args);

	if (ran.code !== 0) throw new Error(failure(["git", ...args], ran));

	return ran.stdout.replace(/\n$/, "");
}

export async function gitSucceeds(at: Env, cwd: string, ...args: string[]): Promise<boolean> {
	return (await runGit(at, cwd, args)).code === 0;
}

/** What Git says, without its last newline, or undefined when it fails. */
export async function gitFinds(at: Env, cwd: string, ...args: string[]): Promise<string | undefined> {
	const ran = await runGit(at, cwd, args);

	return ran.code === 0 ? ran.stdout.replace(/\n$/, "") : undefined;
}
