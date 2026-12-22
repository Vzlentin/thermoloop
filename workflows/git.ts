import { execFile } from "node:child_process";
import { tailOf } from "./text.ts";

export type Ran = { readonly code: number; readonly stdout: string; readonly stderr: string };

/** Runs a program without a shell and with a closed stdin. Rejects only when the program does not start. */
export function exec(program: string, args: readonly string[], cwd: string): Promise<Ran> {
	return new Promise((resolve, reject) => {
		const child = execFile(program, args, { cwd, maxBuffer: 1 << 30 }, (error, stdout, stderr) => {
			if (error === null) resolve({ code: 0, stdout, stderr });
			else if (typeof error.code === "number") resolve({ code: error.code, stdout, stderr });
			else reject(error);
		});

		child.stdin?.end();
	});
}

/** The error text of a program that ran and failed: its first two words and its output. */
export function failure(argv: readonly string[], { stdout, stderr }: Pick<Ran, "stdout" | "stderr">): string {
	return `${argv.slice(0, 2).join(" ")} failed: ${tailOf(`${stdout}${stderr}`.trimEnd())}`.trim();
}

export async function git(cwd: string, ...args: string[]): Promise<string> {
	const ran = await exec("git", args, cwd);

	if (ran.code !== 0) throw new Error(failure(["git", ...args], ran));

	return ran.stdout.replace(/\n$/, "");
}

export async function gitSucceeds(cwd: string, ...args: string[]): Promise<boolean> {
	return (await exec("git", args, cwd)).code === 0;
}
