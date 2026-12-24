import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { type Bundle, loadBundle } from "../../../packages/workflows/bundle.ts";
import { readMeta } from "../../../packages/workflows/meta.ts";
import { messageOf } from "../../../packages/workflows/text.ts";
import { helpOf, parseStart } from "./args.ts";
import { COMMANDS } from "./commands.ts";
import { currentOf, earlierRuns, goneOf } from "./earlier.ts";
import { follow } from "./follow.ts";
import { INTERRUPTED, type Shell } from "./shell.ts";
import { asksHelp, helpLines, type Row, section, summaryOf, UsageError } from "./usage.ts";

const HELP = "workflows --help";

/** The commands of the help, by what a person does with them. */
const GROUPS = {
	Runs: ["list", "show", "log", "wait", "attach", "stop"],
	"A question of a run": ["answer", "resume"],
	"What a run left": ["diff", "clean"],
} as const;

const EXAMPLES = ['workflows ship "Fix the README typo"', "workflows ship plan.md --detach", "workflows wait KEY"];

/**
 * The `workflows` command. Gives the exit code: that of the run by `meta.exit`, 1 for a run that failed or stopped and
 * for an error, 2 for bad usage, 3 for a run that waits for an answer, 4 for an unknown run, and 130 after Ctrl+C.
 */
export async function main(argv: readonly string[], shell: Shell): Promise<number> {
	try {
		const [name, ...args] = currentOf(argv[0] === "help" ? [...argv.slice(1), "--help"] : argv);

		if (name === "--version") {
			shell.stdout(await shell.version());

			return 0;
		}

		if (name === undefined || name === "--help" || name === "-h") return await printHelp(shell);
		const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;

		if (command === undefined) return await start(name, args, shell);

		if (!asksHelp(args)) return await command.run(shell, args, { name, line: command.help.line });

		for (const line of helpLines(command.help)) shell.stdout(line);

		return 0;
	} catch (error) {
		if (error instanceof Error && error.name === "AbortError") return INTERRUPTED;
		shell.stderr(`workflows: ${messageOf(error)}`);

		// A door carries only the message of an error.
		if (!(error instanceof UsageError)) {
			if (!/^(Error: )?no run /.test(messageOf(error))) return 1;

			for (const line of earlierRuns(shell)) shell.stderr(line);

			return 4;
		}

		if (error.usage !== undefined) shell.stderr(`usage: ${error.usage}`);
		shell.stderr(`Run "${error.help}" for more.`);

		return 2;
	}
}

/** The scripts of the kit and of the project. */
async function scriptsOf({ kitDir, configDir, cwd }: Shell): Promise<Bundle["scripts"]> {
	const at = { env: new NodeExecutionEnv({ cwd }), configDir, context: BACKGROUND_CONTEXT };

	return (await loadBundle(kitDir, at, cwd)).scripts;
}

/** The workflows that a person starts. A script without a description is a part of others. */
async function printHelp(shell: Shell): Promise<number> {
	const rows = await Promise.all(
		Object.entries(await scriptsOf(shell)).map(async ([name, source]): Promise<Row[]> => {
			// One script that is wrong does not hide the others.
			const { description } = await readMeta(source, name).catch((error: unknown) => ({
				description: `cannot run: ${messageOf(error)}`,
			}));

			return description === undefined ? [] : [[name, summaryOf(description)]];
		}),
	);

	const lines = [
		"Run durable coding workflows: agents that build, review and judge a change on a branch of its own.",
		"",
		"Usage:",
		"  workflows WORKFLOW [flags]",
		"  workflows COMMAND [flags]",
		"  workflows SCRIPT.js [flags]      (or - for a script on stdin)",
		...section("Workflows", rows.flat()),
		...Object.entries(GROUPS).flatMap(([title, names]) =>
			section(
				title,
				names.map((name): Row => [name, summaryOf(COMMANDS[name]?.help.does ?? "")]),
			),
		),
		"",
		"Examples:",
		...EXAMPLES.map((line) => `  ${line}`),
		"",
		"Exit codes: 0 done, 1 not done, 2 bad usage, 3 waits for an answer, 4 no such run",
		"",
		'Run "workflows NAME --help" for the arguments of a workflow or a command.',
	];

	for (const line of lines) shell.stdout(line);

	return 0;
}

/** The script of a start. `isOwn`: it comes from stdin, as `-`, or from a file, and has no name in the project. */
async function sourceOf(workflow: string, shell: Shell): Promise<{ readonly source: string; readonly isOwn: boolean }> {
	if (workflow === "-") return { source: (await shell.stdin()) ?? "", isOwn: true };

	if (workflow.endsWith(".js") || workflow.includes("/")) {
		return { source: await readFile(resolve(shell.cwd, workflow), "utf8"), isOwn: true };
	}

	const scripts = await scriptsOf(shell);
	const source = Object.hasOwn(scripts, workflow) ? scripts[workflow] : undefined;

	if (source === undefined) throw new UsageError(goneOf(workflow) ?? `no command or workflow ${workflow}`, HELP);

	return { source, isOwn: false };
}

async function start(workflow: string, argv: readonly string[], shell: Shell): Promise<number> {
	const { door, cwd, stdout, stderr } = shell;
	const { source, isOwn } = await sourceOf(workflow, shell);
	const meta = await readMeta(source, workflow);

	if (asksHelp(argv)) {
		for (const line of helpLines(helpOf(workflow, meta))) stdout(line);

		return 0;
	}

	const { args, detach, json, roles } = await parseStart(
		workflow,
		meta,
		argv,
		workflow === "-" ? async () => undefined : shell.stdin,
	);

	// A Ctrl+C that also ends the writer of stdin arrives in the same turn as the end of stdin, after it.
	await setImmediate(undefined, { signal: shell.interrupt });

	const run = await door.call("start", {
		key: randomBytes(6).toString("hex"),
		workflow: workflow === "-" ? "script" : workflow,
		...(isOwn ? { script: source } : {}),
		args,
		cwd,
		...(roles === undefined ? {} : { roles }),
	});

	// With --json, stdout has only JSON. A person who follows the run still needs its key.
	if (!json) stdout(`run ${run.key}`);
	else if (detach) stdout(JSON.stringify(run));
	else stderr(`run ${run.key}`);

	return detach ? 0 : follow(shell, run.key, json);
}
