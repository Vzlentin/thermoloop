// The names of version 0.9 that have no counterpart, each with what to do instead. A person who still uses one reads why
// it does not run.

/** What to use in place of a workflow. */
export const GONE_WORKFLOWS: Readonly<Record<string, string>> = {
	rpi: "use ship, which builds the work item on a branch of its own",
	fix: "use thermoloop, which reviews a change and fixes it. ship also fixes what the judge finds",
};

/** What to use in place of a function or a constant of a script. */
export const GONE_NAMES: Readonly<Record<string, string>> = {
	pastRuns: "a script sees only its own run and the results of `run()`",
	todo: "use phase() and log() to show how far the script is",
	harness: "use agent(), session() and sh()",
	workflowsCommand: "use run() to start another workflow",
};

/** `rpi is not in this version: ...`, or undefined for a name that was never there. */
export function goneText(names: Readonly<Record<string, string>>, name: string): string | undefined {
	return Object.hasOwn(names, name) ? `${name} is not in this version: ${names[name]}` : undefined;
}
