// The command line of one workflow, from the `meta` of its script.
import { compile } from "@earendil-works/pi-schema";
import { ModelName, type Role, type Roles } from "../../../packages/workflows/host.ts";
import {
	ARG_VALUES,
	type ArgSpec,
	type Meta,
	type Placement,
	PLACEMENT_ARGS,
	type PlacementArg,
} from "../../../packages/workflows/meta.ts";
import type { Shell } from "./shell.ts";
import { badUsage, type Command, type Help, JSON_ROW, parseFlags, type Row } from "./usage.ts";

type Values = { [arg: string]: string | number | boolean };

export type StartLine = {
	/** The arguments that the command line and stdin give. The host fills the defaults and reads the files. */
	readonly args: Values;
	readonly detach: boolean;
	readonly json: boolean;
	/** The roles of `--agents`, for this run. */
	readonly roles?: Roles;
};

/** The flags of the command itself, which every workflow has. */
const OWN = { agents: { type: "string" }, detach: { type: "boolean" }, json: { type: "boolean" } } as const;

const modelName = compile(ModelName);

/** The help of each flag that places a run. Only a run with a new worktree clones a repository. */
const PLACEMENT_ROWS: Readonly<Record<PlacementArg, (placement: Placement) => Row>> = {
	repo: (placement) => [
		"--repo REPO",
		placement === "worktree"
			? "Work in this repository, a path or owner/name on GitHub (default the current one)"
			: "Work in this local repository, the path of its top level (default the current one)",
	],
	base: () => ["--base BRANCH", "Start the new branch from BRANCH (default main)"],
	branch: () => ["--branch NAME", "Name the new branch (default from the commit)"],
};

const OWN_ROWS: readonly Row[] = [
	["--agents ROLE=MODEL,...", "Models of this run, as '*=anthropic/claude-opus-5-5:high,judge=:low'"],
	["--detach", "Print the key of the run and leave it running"],
	JSON_ROW,
];

const VALUES = { string: " TEXT", number: " N", boolean: "", text: " TEXT|FILE.md" } as const;

/** The help of a workflow, from the `meta` of its script. */
export function helpOf(workflow: string, { description, args = {}, placement }: Meta): Help {
	const specs = Object.entries(args);
	const given = specs.filter(([, { positional }]) => positional);
	const flags = specs.filter(([, { positional }]) => !positional);

	const words = given.map((spec) => {
		const word = placeholderOf(spec);

		return spec[1].required ? word : `[${word}]`;
	});

	return {
		does: description ?? `Run the workflow ${workflow}.`,
		line: [workflow, ...words, "[flags]"].join(" "),
		arguments: given.map((spec): Row => [placeholderOf(spec), aboutOf(spec)]),
		options: [
			...flags.map((spec): Row => [`--${spec[0]}${VALUES[spec[1].type]}`, aboutOf(spec)]),
			...PLACEMENT_ARGS[placement].map((arg) => PLACEMENT_ROWS[arg](placement)),
			...OWN_ROWS,
		],
	};
}

function placeholderOf([arg, { label }]: Spec): string {
	return (label ?? arg).toUpperCase().replaceAll(" ", "-");
}

/** What an argument does, how its text comes, and its default. */
function aboutOf([, { type, description, label, required, default: value }]: Spec): string {
	const from = type === "text" ? ["as text, a FILE.md or stdin"] : [];
	const missing = value !== undefined ? [`default ${value}`] : required || type === "boolean" ? [] : ["optional"];
	const more = [...from, ...missing].join(", ");

	return [description ?? label ?? "", ...(more === "" ? [] : [`(${more})`])].join(" ").trim();
}

export async function parseStart(
	workflow: string,
	meta: Meta,
	argv: readonly string[],
	stdin: Shell["stdin"],
): Promise<StartLine> {
	const usage = { name: workflow, line: helpOf(workflow, meta).line };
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

	const { agents, detach = false, json = false, ...raw } = values;
	const given = { ...raw, ...positionalOf(specs, raw, positionals, usage) };
	const args: Values = {};

	for (const [arg, value] of Object.entries(given)) {
		if (typeof value !== "string" && typeof value !== "boolean") continue;
		const isNumber = meta.args?.[arg]?.type === "number";
		const number = Number(value);

		if (isNumber && !ARG_VALUES.number.check(number)) {
			throw badUsage(`--${arg} must be ${ARG_VALUES.number.expected}`, usage);
		}

		args[arg] = isNumber ? number : value;
	}

	const missing = specs.filter(([arg, spec]) => spec.default === undefined && args[arg] === undefined);
	const other = missing.find(([, spec]) => spec.required && spec.type !== "text" && spec.type !== "boolean");

	if (other !== undefined) throw badUsage(`missing ${labelOf(other)}`, usage);
	const texts = missing.filter(([, spec]) => spec.type === "text");
	const required = texts.filter(([, spec]) => spec.required);
	const [piped] = [...required, ...texts];

	if (piped !== undefined) {
		const text = (await stdin()) ?? "";

		// Stdin is also blank when a program starts the command without one.
		if (text.trim() !== "") args[piped[0]] = text;
	}

	const without = required.find(([arg]) => args[arg] === undefined);

	if (without !== undefined) throw badUsage(`missing ${labelOf(without)}`, usage);

	const start = { args, detach: detach === true, json: json === true };

	return typeof agents === "string" ? { ...start, roles: parseAgents(agents, usage) } : start;
}

/** The roles of `--agents`: parts `<name>=<provider>/<id>:<thinking>`, split on `,`, where `*` is every role. */
function parseAgents(text: string, usage: Command): Roles {
	const roles: Record<string, Role> = {};

	for (const raw of text.split(",")) {
		const part = raw.trim();
		const equals = part.indexOf("=");
		const name = part.slice(0, equals).trim();
		const value = part.slice(equals + 1);
		const colon = value.lastIndexOf(":");
		const model = (colon < 0 ? value : value.slice(0, colon)).trim();
		const thinking = colon < 0 ? "" : value.slice(colon + 1).trim();

		if (equals < 0 || name === "" || (model === "" && thinking === "")) {
			throw badUsage(`--agents '${part}' must be <name>=<provider>/<id>:<thinking>`, usage);
		}

		if (model !== "" && !modelName.check(model)) {
			throw badUsage(`--agents '${part}' has a model that is not <provider>/<id>`, usage);
		}

		if (Object.hasOwn(roles, name)) throw badUsage(`--agents '${part}' gives ${name} again`, usage);
		roles[name] = { ...(model === "" ? {} : { model }), ...(thinking === "" ? {} : { thinking }) };
	}

	return roles;
}

type Spec = readonly [arg: string, spec: ArgSpec];

/** The word without a flag, as the value of the argument that takes it. */
function positionalOf(
	specs: readonly Spec[],
	flags: Readonly<Record<string, unknown>>,
	words: readonly string[],
	usage: Command,
): Values {
	const [word, ...more] = words;

	if (word === undefined) return {};
	const spec = specs.find(([, { positional }]) => positional);

	if (spec === undefined) throw badUsage(`unexpected argument ${word}`, usage);

	if (more.length > 0) throw badUsage(`give the ${labelOf(spec)} as one argument`, usage);

	if (flags[spec[0]] !== undefined) throw badUsage(`give the ${labelOf(spec)} once`, usage);

	return { [spec[0]]: word };
}

function labelOf([arg, { label }]: Spec): string {
	return label ?? arg;
}
