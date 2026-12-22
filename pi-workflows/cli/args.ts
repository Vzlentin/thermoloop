// The command line of one workflow, from the `meta` of its script.
import { ARG_VALUES, type ArgSpec, type Meta, PLACEMENT_ARGS } from "../../workflows/meta.ts";
import type { Shell } from "./shell.ts";
import { parseFlags, UsageError } from "./usage.ts";

type Values = { [arg: string]: string | number | boolean };

export type StartLine = {
	/** The arguments that the command line and stdin give. The host fills the defaults and reads the files. */
	readonly args: Values;
	readonly detach: boolean;
	readonly json: boolean;
};

/** The flags of the command itself, which every workflow has. */
const OWN = { detach: { type: "boolean" }, json: { type: "boolean" } } as const;

const PLACEHOLDERS = { string: " <value>", number: " <n>", boolean: "", text: " <file.md | text>" } as const;

const PLACEMENT_USAGE: Readonly<Record<string, string>> = {
	repo: "[--repo <repository>]",
	base: "[--base <branch>]",
	branch: "[--branch <name>]",
};

export function usageOf(workflow: string, { args = {}, placement }: Meta): string {
	const words = [`workflows ${workflow}`];
	let last = "";

	for (const [arg, spec] of Object.entries(args)) {
		const value = spec.positional ? `<${spec.type === "text" ? `${arg}.md | text` : arg}>` : "";
		const word = spec.positional ? value : `--${arg}${PLACEHOLDERS[spec.type]}`;
		// A required text can come from stdin.
		const shown = spec.required && spec.type !== "text" ? word : `[${word}]`;

		if (spec.positional) last = shown;
		else words.push(shown);
	}

	words.push(...PLACEMENT_ARGS[placement].map((arg) => PLACEMENT_USAGE[arg] ?? `[--${arg} <value>]`));

	if (last !== "") words.push(last);

	return [...words, "[--detach] [--json]"].join(" ");
}

export async function parseStart(
	workflow: string,
	meta: Meta,
	argv: readonly string[],
	stdin: Shell["stdin"],
): Promise<StartLine> {
	const usage = usageOf(workflow, meta);
	const specs = Object.entries(meta.args ?? {});
	const taken = specs.find(([arg]) => Object.hasOwn(OWN, arg) || arg === "help");

	if (taken !== undefined) throw new Error(`${workflow}: meta.args.${taken[0]} is a flag of the command`);

	const { values, positionals } = parseFlags(
		argv,
		{
			...Object.fromEntries(PLACEMENT_ARGS[meta.placement].map((arg) => [arg, { type: "string" as const }])),
			...Object.fromEntries(
				specs.map(([arg, { type }]) => [
					arg,
					{ type: type === "boolean" ? ("boolean" as const) : ("string" as const) },
				]),
			),
			...OWN,
		},
		usage,
	);

	const { detach = false, json = false, ...raw } = values;
	const given = { ...raw, ...positionalOf(specs, raw, positionals, usage) };
	const args: Values = {};

	for (const [arg, value] of Object.entries(given)) {
		if (typeof value !== "string" && typeof value !== "boolean") continue;
		const isNumber = meta.args?.[arg]?.type === "number";
		const number = Number(value);

		if (isNumber && !ARG_VALUES.number.check(number)) {
			throw new UsageError(`--${arg} must be ${ARG_VALUES.number.expected}`, usage);
		}

		args[arg] = isNumber ? number : value;
	}

	const missing = specs.filter(([arg, spec]) => spec.default === undefined && args[arg] === undefined);
	const other = missing.find(([, spec]) => spec.required && spec.type !== "text" && spec.type !== "boolean");

	if (other !== undefined) throw new UsageError(`missing ${labelOf(other)}`, usage);
	const texts = missing.filter(([, spec]) => spec.type === "text");
	const required = texts.filter(([, spec]) => spec.required);
	const [piped] = [...required, ...texts];

	if (piped !== undefined) {
		const text = (await stdin()) ?? "";

		// Stdin is also blank when a program starts the command without one.
		if (text.trim() !== "") args[piped[0]] = text;
	}

	const without = required.find(([arg]) => args[arg] === undefined);

	if (without !== undefined) throw new UsageError(`missing ${labelOf(without)}`, usage);

	return { args, detach: detach === true, json: json === true };
}

type Spec = readonly [arg: string, spec: ArgSpec];

/** The word without a flag, as the value of the argument that takes it. */
function positionalOf(
	specs: readonly Spec[],
	flags: Readonly<Record<string, unknown>>,
	words: readonly string[],
	usage: string,
): Values {
	const [word, ...more] = words;

	if (word === undefined) return {};
	const spec = specs.find(([, { positional }]) => positional);

	if (spec === undefined) throw new UsageError(`unexpected argument ${word}`, usage);

	if (more.length > 0) throw new UsageError(`give the ${labelOf(spec)} as one argument`, usage);

	if (flags[spec[0]] !== undefined) throw new UsageError(`give the ${labelOf(spec)} once`, usage);

	return { [spec[0]]: word };
}

function labelOf([arg, { label }]: Spec): string {
	return label ?? arg;
}
