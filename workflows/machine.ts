// The machine that a run works on, as one call uses it. All that the workflows do with the project, the worktrees, the
// config and the run folder goes through it.
import type { Context } from "@earendil-works/chord/context";
import type { FileError, Result } from "@earendil-works/pi-durable/env";
import { withSignal } from "./context.ts";
import type { Host, Machine } from "./host.ts";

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
