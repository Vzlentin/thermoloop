import { int, obj, type Static, str } from "@earendil-works/pi-schema";
import { type Env, valueOf } from "./machine.ts";
import { tailOf } from "./text.ts";

/** What a program that ran gave. */
export const Ran = obj({ code: int(), stdout: str(), stderr: str() });

export type Ran = Static<typeof Ran>;

/**
 * Runs a program without a shell and with a closed stdin. Rejects only when the program does not start or is cut off.
 * `onOutput` gets each piece of its output.
 */
export async function exec(
	{ env, context }: Env,
	argv: readonly string[],
	cwd: string,
	onOutput?: (text: string) => void,
): Promise<Ran> {
	const ran = { stdout: "", stderr: "" };

	const result = await env.exec(
		argv,
		{
			cwd,
			onOutput: (text, _context, { stream }) => {
				ran[stream] += text;
				onOutput?.(text);
			},
		},
		context,
	);

	return { code: valueOf(result).exitCode, ...ran };
}

/** The error text of a program that ran and failed: its first two words and its output. */
export function failure(argv: readonly string[], { stdout, stderr }: Ran): string {
	return `${argv.slice(0, 2).join(" ")} failed: ${tailOf(`${stdout}${stderr}`.trimEnd())}`.trim();
}
