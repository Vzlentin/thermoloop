// The words of `--help`, and the flags of a command line.
import { type ParseArgsConfig, parseArgs } from "node:util";

/** A row of a help section: a flag or a name, and what it does. */
export type Row = readonly [name: string, does: string];

/** What the help of one command says. */
export type Help = {
	/** One sentence, which the list of the commands has too. */
	readonly does: string;
	/** The command line without `workflows`, as `show KEY [flags]`. */
	readonly line: string;
	/** What a person must know beside the flags. */
	readonly about?: readonly string[];
	readonly arguments?: readonly Row[];
	readonly options?: readonly Row[];
};

const WIDTH = 100;

export const JSON_ROW: Row = ["--json", "Print JSON and nothing else"];
const HELP_ROW: Row = ["-h, --help", "Print this help"];

/** Bad usage: the command prints the message and where its help is, and exits 2. */
export class UsageError extends Error {
	/** The command line of the help that fits. */
	readonly help: string;
	/** The command line that was meant, when one is known. */
	readonly usage: string | undefined;

	constructor(message: string, help: string, usage?: string) {
		super(message);
		this.help = help;
		this.usage = usage;
	}
}

type Options = NonNullable<ParseArgsConfig["options"]>;

/** The flags and the other words of `args`. Any flag that `options` does not have is bad usage of `command`. */
export function parseFlags<const T extends Options>(args: readonly string[], options: T, command: Command) {
	try {
		return parseArgs({ args: [...args], options, allowPositionals: true, strict: true });
	} catch (error) {
		if (error instanceof TypeError && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS")) {
			throw badUsage(error.message.split(". To specify")[0] ?? error.message, command);
		}

		throw error;
	}
}

/** The name of a command or a workflow, with its command line. */
export type Command = { readonly name: string; readonly line: string };

export function badUsage(message: string, { name, line }: Command): UsageError {
	return new UsageError(message, `workflows ${name} --help`, `workflows ${line}`);
}

/** Whether `args` ask for help, before a `--`. */
export function asksHelp(args: readonly string[]): boolean {
	const end = args.indexOf("--");
	const flags = end === -1 ? args : args.slice(0, end);

	return flags.includes("--help") || flags.includes("-h");
}

export function helpLines({ does, line, about = [], arguments: given = [], options = [] }: Help): string[] {
	return [
		...wrapped(does, WIDTH),
		...(about.length === 0 ? [] : ["", ...about]),
		"",
		"Usage:",
		`  workflows ${line}`,
		...section("Arguments", given),
		...section("Options", [...options, HELP_ROW]),
	];
}

/** A title with its rows below it, the second column in line. A long text goes on below itself. */
export function section(title: string, rows: readonly Row[]): string[] {
	if (rows.length === 0) return [];
	const width = Math.max(...rows.map(([name]) => name.length)) + 2;

	const lines = rows.flatMap(([name, does]) => {
		const [first = "", ...rest] = wrapped(does, WIDTH - width - 2);

		return [`  ${name.padEnd(width)}${first}`.trimEnd(), ...rest.map((line) => " ".repeat(width + 2) + line)];
	});

	return ["", `${title}:`, ...lines];
}

function wrapped(text: string, width: number): string[] {
	const lines: string[] = [];

	for (const word of text.split(" ")) {
		const last = lines.at(-1);

		if (last === undefined || last.length + 1 + word.length > width) lines.push(word);
		else lines[lines.length - 1] = `${last} ${word}`;
	}

	return lines;
}

/** The first statement of a description, without what is in parentheses: what a list has room for. */
export function summaryOf(description: string): string {
	const plain = description.replaceAll(/ \([^)]*\)/g, "");

	return (/^.*?(?=: |\. |\.?$)/.exec(plain)?.[0] ?? plain).trim();
}
