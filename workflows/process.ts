import { execFile } from "node:child_process";
import { int, obj, type Static, str } from "@earendil-works/pi-schema";
import { tailOf } from "./text.ts";

/** What a program that ran gave. */
export const Ran = obj({ code: int(), stdout: str(), stderr: str() });
export type Ran = Static<typeof Ran>;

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
export function failure(argv: readonly string[], { stdout, stderr }: Ran): string {
	return `${argv.slice(0, 2).join(" ")} failed: ${tailOf(`${stdout}${stderr}`.trimEnd())}`.trim();
}
