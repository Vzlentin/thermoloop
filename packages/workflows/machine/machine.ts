// The machine that a run works on, as one call uses it. All that the workflows do with the project, the worktrees, the
// config and the run folder goes through it.
import type { Context } from "@earendil-works/chord/context";
import type { FileError, Result } from "@earendil-works/pi-durable/env";
import { int, obj, type Static, str } from "@earendil-works/pi-schema";
import type { Host, Machine } from "../host.ts";
import { tailOf } from "../text.ts";
import { withSignal } from "./context.ts";

/** A machine with the context of the calls to it. */
export type Reach = Machine & { readonly context: Context };

/** What files and commands need. */
export type Env = Pick<Reach, "env" | "context">;

/**
 * The machine of `folder`, for one call of the workflows. Its files and commands do not end with `context`: a stop that
 * cut Git off would leave half a worktree or half a clone.
 */
export async function reach(host: Pick<Host, "machine">, folder: string, context: Context): Promise<Reach> {
	return { ...(await host.machine(folder, context)), context: withSignal(context, undefined) };
}

/** The value of a call of the environment, which returns its error. */
export function valueOf<T>(result: Result<T, Error>): T {
	if (!result.ok) throw result.error;

	return result.value;
}

/** `valueOf`, but undefined when nothing is at the path. */
export function found<T>(result: Result<T, FileError>): T | undefined {
	if (!result.ok && (result.error.code === "not_found" || result.error.code === "not_directory")) return undefined;

	return valueOf(result);
}

/** Whether something is at `path`, also a link that leads nowhere. */
export async function isThere({ env, context }: Env, path: string): Promise<boolean> {
	return found(await env.fileInfo(path, context)) !== undefined;
}

/** The real path of the folder `path`, or undefined when there is no folder. */
export async function realFolder({ env, context }: Env, path: string): Promise<string | undefined> {
	const real = found(await env.canonicalPath(path, context));

	if (real === undefined) return undefined;

	return found(await env.fileInfo(real, context))?.kind === "directory" ? real : undefined;
}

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
