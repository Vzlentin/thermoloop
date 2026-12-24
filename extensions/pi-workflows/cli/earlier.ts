// The command lines of version 0.9: those that have another form now, and why the others do not run.
import { existsSync } from "node:fs";
import { GONE_WORKFLOWS, goneText } from "../../../packages/workflows/gone.ts";
import type { Shell } from "./shell.ts";

const GONE: Readonly<Record<string, string>> = {
	...GONE_WORKFLOWS,
	save: "copy the script to .workflows/scripts/NAME.js of the project",
	check: "use `workflows NAME --help`, which reads the script and says what is wrong with its meta",
	outline: "use `workflows NAME --help`, and `workflows show KEY` for the phases of a run",
};

/** Why the workflow or the command `name` does not run, or undefined for a name that was never there. */
export function goneOf(name: string): string | undefined {
	return goneText(GONE, name);
}

/** The command line of this version that does what `argv` asks. */
export function currentOf(argv: readonly string[]): readonly string[] {
	const [name, ...args] = argv;
	const flags = args.includes("--") ? args.indexOf("--") : args.length;
	const has = (flag: string) => args.slice(0, flags).includes(flag);
	const without = (flag: string) => args.filter((arg, at) => at >= flags || arg !== flag);

	if (name === "sweep") return ["clean", ...without("--yes")];

	if (name === "log" && has("--follow")) return ["wait", ...without("--follow")];

	// It opens in this terminal.
	if (name === "attach") return ["attach", ...without("--side")];

	// The steps of a run name its agents.
	if (name === "show") return ["show", ...without("--agents")];

	if (name === undefined || !has("--background")) return argv;

	return [name, ...args.map((arg, at) => (at < flags && arg === "--background" ? "--detach" : arg))];
}

/** Where the runs of version 0.9 are, when this machine has some. This version cannot read them. */
export function earlierRuns({ earlierState }: Shell): readonly string[] {
	return existsSync(earlierState)
		? ["Runs of version 0.9 are not here. To see or resume them: npx @vzlentin/workflows@0.9 list"]
		: [];
}
