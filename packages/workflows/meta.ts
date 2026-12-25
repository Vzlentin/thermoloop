// The `meta` of a script, `export const meta = { ... }`: its arguments and where it runs. Only the literal is
// evaluated, in the sandbox, and never the script.
import {
	arr,
	bool,
	compile,
	int,
	lit,
	map,
	num,
	obj,
	oneOf,
	opt,
	recursive,
	type Static,
	str,
	union,
} from "@earendil-works/pi-schema";
import { Runtime } from "psychoscript";

const ArgSpec = obj({
	type: oneOf(["string", "number", "boolean", "text"]),
	default: opt(union([str(), num(), bool()])),
	required: opt(bool()),
	positional: opt(bool()),
	/** What it is, in one or two words. */
	label: opt(str()),
	/** What it does, for the help of a command. */
	description: opt(str()),
});

export type ArgSpec = Static<typeof ArgSpec>;

/** The values of each argument type. */
export const ARG_VALUES = {
	string: { check: compile(str()).check, expected: "a string" },
	number: { check: compile(int({ minimum: 1 })).check, expected: "a positive integer" },
	boolean: { check: compile(bool()).check, expected: "a boolean" },
	text: { check: compile(str()).check, expected: "a string" },
} as const;

const Line = str({ pattern: "^.+$" });

type OutlineStep =
	| { kind: "agent"; role: string; label: string }
	| { kind: "run"; workflow: string; label: string }
	| { kind: "loop"; label: string; steps: OutlineStep[] };

const OutlineStep = recursive<OutlineStep>("OutlineStep", (self) =>
	union([
		obj({ kind: lit("agent"), role: Line, label: Line }),
		obj({ kind: lit("run"), workflow: Line, label: Line }),
		obj({ kind: lit("loop"), label: Line, steps: arr(self, { minItems: 1 }) }),
	]),
);

const Literal = obj({
	description: opt(str()),
	args: opt(map(ArgSpec)),
	worktree: opt(bool()),
	repo: opt(bool()),
	exit: opt(map(int({ minimum: 0, maximum: 255 }))),
	outline: opt(arr(OutlineStep)),
});

const literal = compile(Literal);

/** `here`: the caller's folder. `repo`: the checkout of the argument `repo`. `worktree`: a new worktree. */
export type Placement = "here" | "repo" | "worktree";

export type Meta = {
	readonly description: string | undefined;
	/** Undefined for a script without `meta`, which takes any argument. */
	readonly args: Readonly<Record<string, ArgSpec>> | undefined;
	readonly placement: Placement;
	/** The exit code of each status that the script returns. */
	readonly exit: Readonly<Record<string, number>> | undefined;
};

export type PlacementArg = "repo" | "base" | "branch";

/** The arguments that place a run, which the script does not get. */
export const PLACEMENT_ARGS: Readonly<Record<Placement, readonly PlacementArg[]>> = {
	here: [],
	repo: ["repo"],
	worktree: ["repo", "base", "branch"],
};

/** `{ item (work item): text, rounds?: number = 3 }`: every argument that a start of the script can give. */
export function argsLine({ args = {}, placement }: Meta): string {
	const own = Object.entries(args).map(([arg, spec]) => {
		const label = spec.label === undefined || spec.label === arg ? "" : ` (${spec.label})`;
		const value = spec.default === undefined ? "" : ` = ${spec.default}`;

		return `${arg}${label}${spec.required ? "" : "?"}: ${spec.type}${value}`;
	});

	return `{ ${[...own, ...PLACEMENT_ARGS[placement].map((arg) => `${arg}?: string`)].join(", ")} }`;
}

/** The arguments of `run()` that no script can declare. */
const CHILD_ARGS = ["prompts", "overlay", "checkout", "from"];

/** Whitespace or one comment. */
const SPACE = /\s+|\/\/.*|\/\*[^]*?\*\//y;
const DECLARATION = /export\s+(const\s+meta\s*=\s*)/y;

/** Where `export const meta =` is after the leading comments. One token at a time, because one regex backtracks. */
function declarationOf(source: string): { start: number; end: number; text: string } | undefined {
	let start = 0;

	for (SPACE.lastIndex = 0; SPACE.test(source);) start = SPACE.lastIndex;
	DECLARATION.lastIndex = start;
	const found = DECLARATION.exec(source);

	return found?.[1] === undefined ? undefined : { start, end: start + found[0].length, text: found[1] };
}

/** `source` without the `export`, which has no meaning in the body of a function. */
export function programOf(source: string): string {
	const found = declarationOf(source);

	return found === undefined ? source : source.slice(0, found.start) + found.text + source.slice(found.end);
}

export async function readMeta(source: string, name: string): Promise<Meta> {
	const found = declarationOf(source);

	if (found === undefined) return { description: undefined, args: undefined, placement: "here", exit: undefined };
	const value = await evaluate(source.slice(found.end), name);

	if (!literal.check(value)) {
		const [problem] = literal.errors(value);

		throw new Error(`${name}: meta${problem?.path.replaceAll("/", ".")} ${problem?.message}`);
	}

	const { description, args = {}, worktree = false, repo = false, exit } = value;

	if (worktree && repo) throw new Error(`${name}: meta.repo is for a script without meta.worktree`);
	const placement = worktree ? "worktree" : repo ? "repo" : "here";

	checkSpecs(args, placement, name);

	return { description, args, placement, exit };
}

/** The value of the object literal that `text` starts with. */
async function evaluate(text: string, name: string): Promise<unknown> {
	const runtime = Runtime.make({ limits: { timeoutMs: 5_000 } });

	if (!text.startsWith("{")) throw new Error(`${name}: meta is not an object literal`);

	for (let end = text.indexOf("}"); end !== -1; end = text.indexOf("}", end + 1)) {
		const program = runtime.compile(`return (${text.slice(0, end + 1)})`);

		// The brace is inside the literal.
		if (!program.ok) continue;
		const result = await runtime.execute(program.value);

		if (!result.ok) throw new Error(`${name}: meta: ${result.error.message}`);

		return result.value;
	}

	throw new Error(`${name}: meta is not an object literal`);
}

function checkSpecs(args: Readonly<Record<string, ArgSpec>>, placement: Placement, name: string): void {
	const reserved = new Set([
		...CHILD_ARGS,
		...PLACEMENT_ARGS[placement],
		...(placement === "worktree" ? ["start"] : []),
	]);

	const specs = Object.entries(args);

	for (const [arg, spec] of specs) {
		const at = `${name}: meta.args.${arg}`;
		const { check, expected } = ARG_VALUES[spec.type];

		if (reserved.has(arg)) throw new Error(`${at} is a reserved name`);

		if (spec.default !== undefined && !check(spec.default)) throw new Error(`${at}.default is not ${expected}`);

		if (spec.positional && spec.type === "boolean") throw new Error(`${at} is a boolean and cannot be positional`);
	}

	if (specs.filter(([, spec]) => spec.positional).length > 1) {
		throw new Error(`${name}: meta.args has more than one positional argument`);
	}
}
