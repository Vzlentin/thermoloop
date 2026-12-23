import { randomBytes } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { type Bundle, loadBundle } from "../../workflows/bundle.ts";
import { readMeta } from "../../workflows/meta.ts";
import { messageOf } from "../../workflows/text.ts";
import { parseStart, usageOf } from "./args.ts";
import { COMMANDS } from "./commands.ts";
import { follow } from "./follow.ts";
import { INTERRUPTED, type Shell } from "./shell.ts";
import { UsageError } from "./usage.ts";

const USAGE = [
	"workflows",
	"workflows <name> [args] [--agents <role>=<provider>/<id>:<thinking>,...] [--detach] [--json]",
	"workflows <name> --help",
	...Object.values(COMMANDS).map(({ usage }) => usage),
].join("\n       ");

/**
 * The `workflows` command. Gives the exit code: that of the run by `meta.exit`, 1 for a run that failed or stopped and
 * for an error, 2 for bad usage, 3 for a run that waits for an answer, 4 for an unknown run, and 130 after Ctrl+C.
 */
export async function main([name, ...args]: readonly string[], shell: Shell): Promise<number> {
	try {
		if (name === undefined) return await listWorkflows(shell);

		if (name === "--help") {
			shell.stdout(`usage: ${USAGE}`);

			return 0;
		}

		const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;

		return await (command === undefined ? start(name, args, shell) : command.run(shell, args, command.usage));
	} catch (error) {
		if (error instanceof Error && error.name === "AbortError") return INTERRUPTED;
		shell.stderr(`workflows: ${messageOf(error)}`);

		// A door carries only the message of an error.
		if (!(error instanceof UsageError)) return /^(Error: )?no run /.test(messageOf(error)) ? 4 : 1;
		shell.stderr(`usage: ${error.usage}`);

		return 2;
	}
}

/** The scripts of the kit and of the project. */
async function scriptsOf({ kitDir, configDir, cwd }: Shell): Promise<Bundle["scripts"]> {
	const at = { env: new NodeExecutionEnv({ cwd }), configDir, context: BACKGROUND_CONTEXT };

	return (await loadBundle(kitDir, at, cwd)).scripts;
}

async function listWorkflows(shell: Shell): Promise<number> {
	const lines = await Promise.all(
		Object.entries(await scriptsOf(shell)).map(async ([name, source]) => {
			const { description } = await readMeta(source, name);

			return description === undefined ? name : `${name}: ${description}`;
		}),
	);

	for (const line of lines) shell.stdout(line);

	return 0;
}

async function start(workflow: string, argv: readonly string[], shell: Shell): Promise<number> {
	const { door, cwd, stdout, stderr } = shell;
	const scripts = await scriptsOf(shell);
	const source = Object.hasOwn(scripts, workflow) ? scripts[workflow] : undefined;

	if (source === undefined) throw new UsageError(`no command or workflow ${workflow}`, USAGE);
	const meta = await readMeta(source, workflow);
	const end = argv.indexOf("--");

	if (argv.slice(0, end === -1 ? argv.length : end).includes("--help")) {
		stdout(`usage: ${usageOf(workflow, meta)}`);

		if (meta.description !== undefined) stdout(meta.description);

		return 0;
	}

	const { args, detach, json, roles } = await parseStart(workflow, meta, argv, shell.stdin);

	// A Ctrl+C that also ends the writer of stdin arrives in the same turn as the end of stdin, after it.
	await setImmediate(undefined, { signal: shell.interrupt });
	const run = await door.call("start", {
		key: randomBytes(6).toString("hex"),
		workflow,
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
