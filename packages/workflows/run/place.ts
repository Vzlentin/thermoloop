// The arguments of a run, checked against the `meta` of its script, and the folder that it works in.
import { resolve } from "node:path";
import type { JsonValue } from "@earendil-works/chord/json";
import type { JsonObject } from "@earendil-works/pi-durable";
import { compile, map, str } from "@earendil-works/pi-schema";
import { checkoutWorktree, newWorktree, repositoryAt, type Worktree } from "../git/worktree.ts";
import { type Env, valueOf } from "../machine/machine.ts";
import { ARG_VALUES, argsLine, type Meta, PLACEMENT_ARGS } from "../meta.ts";
import { type Bundle, instructionsOf } from "../script/bundle.ts";
import { digest, subjectOf } from "../text.ts";

/** A run to place: its script, the arguments as given, and the folder of its caller. */
export type Unplaced = {
	readonly workflow: string;
	readonly meta: Meta;
	readonly args: JsonObject;
	readonly cwd: string;
	readonly key: string;
	/** The folder of the run. */
	readonly runDir: string;
};

export type Placed = {
	readonly args: JsonObject;
	readonly cwd: string;
	readonly title: string;
	readonly worktree?: Worktree;
};

const prompts = compile(map(str()));

/** The name of the folder of a run, which is also safe in the name of a branch. */
export function folderOf(key: string): string {
	if (/^[a-z0-9][a-z0-9_-]{0,63}$/.test(key)) return key;
	const words = key.toLowerCase().match(/[a-z0-9]+/g) ?? ["run"];

	return `${words.join("-").slice(0, 40)}-${digest(key).slice(0, 8)}`;
}

/**
 * Places a run that a person or an agent starts. An argument that `meta` does not declare is refused, a boolean is false
 * by default, and a text that is the name of a `.md` file is the content of that file.
 */
export async function placeRoot(at: Env, run: Unplaced): Promise<Placed> {
	const { workflow, meta, cwd } = run;
	const { placement, rest } = split(run);
	const specs = Object.entries(meta.args ?? {});
	const unknown = Object.keys(rest).find((arg) => meta.args !== undefined && !Object.hasOwn(meta.args, arg));

	if (unknown !== undefined) throw misfit(workflow, `no argument ${unknown}`, meta);
	const flags = specs.flatMap(([arg, spec]) => (spec.type === "boolean" ? [[arg, false] as const] : []));
	const args = checkArgs(workflow, meta, { ...Object.fromEntries(flags), ...defaultsOf(meta), ...rest });

	for (const [arg, spec] of specs) {
		const value = rest[arg];

		if (spec.type !== "text" || typeof value !== "string") continue;
		const text = await textOf(at, value, cwd);

		if (text.trim() === "") throw new Error(`${workflow}: the ${spec.label ?? arg} is empty`);
		args[arg] = text;
	}

	return finish(run, args, await locate(at, run, placement, meta.placement === "worktree"));
}

/** Places a run that a script starts with `run()`, and gives the prompts that the call replaces. */
export async function placeChild(
	at: Env,
	run: Unplaced,
	bundle: Pick<Bundle, "prompts">,
): Promise<Placed & { readonly prompts: { [name: string]: string } }> {
	const { workflow, meta } = run;
	const { prompts: given = {}, checkout, ...others } = run.args;
	const name = `run ${workflow}`;

	for (const arg of ["overlay", "from"]) {
		if (Object.hasOwn(others, arg)) throw new Error(`${name}: ${arg} is not available`);
	}

	if (!prompts.check(given)) throw new Error(`${name}: prompts is not an object of prompt texts`);
	const lost = Object.keys(given).find((prompt) => !Object.hasOwn(bundle.prompts, prompt));

	if (lost !== undefined) throw new Error(`${name}: no prompt ${lost}`);
	const { placement, rest } = split({ ...run, args: others });
	const args = checkArgs(name, meta, { ...defaultsOf(meta), ...rest });
	const place = await locate(at, run, placement, placement.repo !== undefined && meta.placement === "worktree");
	const replaced = Object.fromEntries(Object.entries(given).map(([prompt, text]) => [prompt, instructionsOf(text)]));

	if (checkout === undefined) return { ...finish(run, args, place), prompts: replaced };

	if (typeof checkout !== "string") throw new Error(`${name}: checkout is not a branch name`);

	if (meta.placement === "worktree") throw new Error(`${name}: checkout is for a script without meta.worktree`);

	if (typeof args.start !== "string") throw new Error(`${name}: checkout needs start as a string`);
	const worktree = await checkoutWorktree(at, place.cwd, folderOf(run.key), checkout, args.start);

	return { ...finish(run, args, { cwd: worktree.path, worktree }), prompts: replaced };
}

/** The arguments that place the run apart from those that the script gets. */
function split({ workflow, meta, args }: Unplaced) {
	const names: readonly string[] = PLACEMENT_ARGS[meta.placement];
	const placement: { [name: string]: string } = {};

	for (const name of names) {
		const value = args[name];

		if (value === undefined) continue;

		if (typeof value !== "string") throw new Error(`${workflow}: ${name} must be a string`);
		placement[name] = value;
	}

	return { placement, rest: Object.fromEntries(Object.entries(args).filter(([name]) => !names.includes(name))) };
}

function defaultsOf({ args = {} }: Meta): JsonObject {
	return Object.fromEntries(
		Object.entries(args).flatMap(([arg, spec]) => (spec.default === undefined ? [] : [[arg, spec.default] as const])),
	);
}

function checkArgs(name: string, meta: Meta, args: JsonObject): JsonObject {
	for (const [arg, spec] of Object.entries(meta.args ?? {})) {
		const value: JsonValue | undefined = args[arg];
		const { check, expected } = ARG_VALUES[spec.type];

		if (value === undefined && spec.required) throw misfit(name, `${spec.label ?? arg} is missing`, meta);

		if (value !== undefined && !check(value)) throw misfit(name, `${arg} must be ${expected}`, meta);
	}

	return args;
}

function misfit(name: string, problem: string, meta: Meta): Error {
	return new Error(`${name}: ${problem}. Its args: ${argsLine(meta)}`);
}

/** The text that `value` names: a file when it is one word that ends in `.md`, else itself. */
async function textOf({ env, context }: Env, value: string, cwd: string): Promise<string> {
	if (/\s/.test(value) || !value.endsWith(".md")) return value;
	const file = resolve(cwd, value);

	try {
		return valueOf(await env.readTextFile(file, context));
	} catch (error) {
		throw new Error(`cannot read ${file}`, { cause: error });
	}
}

type Place = Pick<Placed, "cwd" | "worktree">;

async function locate(
	at: Env,
	{ workflow, cwd, key, runDir }: Unplaced,
	{ repo, base = "main", branch }: { readonly [name: string]: string },
	needsWorktree: boolean,
): Promise<Place> {
	if (needsWorktree) {
		const worktree = await newWorktree(at, { workflow, folder: folderOf(key), runDir, cwd, repo, base, branch });

		return { cwd: worktree.path, worktree };
	}

	if (repo === undefined) return { cwd };
	const top = await repositoryAt(at, resolve(cwd, repo));

	if (top === undefined) throw new Error(`${workflow}: ${repo} is not the top level of a Git repository`);

	return { cwd: top };
}

/** With a new worktree, the script gets its start commit. The title is the subject of the first text. */
function finish({ workflow, meta }: Unplaced, given: JsonObject, place: Place): Placed {
	const args = place.worktree === undefined ? given : { ...given, start: place.worktree.start };
	const text = Object.entries(meta.args ?? {}).find(([, spec]) => spec.type === "text")?.[0];
	const value = text === undefined ? undefined : args[text];

	return { ...place, args, title: typeof value === "string" ? subjectOf(value) : workflow };
}
