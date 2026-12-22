// The commands on runs that exist.
import { agentsOf } from "./agents.ts";
import { follow, Progress } from "./follow.ts";
import { logLines, runLine, showLines } from "./print.ts";
import type { Shell } from "./shell.ts";
import { parseFlags, UsageError } from "./usage.ts";

export type Command = {
	readonly usage: string;
	/** Gives the exit code. */
	run(shell: Shell, args: readonly string[], usage: string): Promise<number>;
};

const JSON_FLAG = { json: { type: "boolean" } } as const;

export const COMMANDS: Readonly<Record<string, Command>> = {
	list: {
		usage: "workflows list [--json]",
		async run({ door, cwd, stdout }, args, usage) {
			const { values, positionals } = parseFlags(args, JSON_FLAG, usage);

			words(positionals, [], usage);
			const runs = (await door.call("list", {})).filter(({ parent }) => parent === undefined);

			if (values.json) stdout(JSON.stringify(runs));
			else for (const run of runs) stdout(run.folder === cwd ? runLine(run) : `${runLine(run)}  in ${run.folder}`);

			return 0;
		},
	},
	show: {
		usage: "workflows show <key> [--json]",
		async run({ door, stdout }, args, usage) {
			const { values, positionals } = parseFlags(args, JSON_FLAG, usage);
			const [key] = words(positionals, ["key"], usage);
			const detail = await door.call("show", { key });

			if (values.json) stdout(JSON.stringify(detail));
			else for (const line of showLines(detail)) stdout(line);

			return 0;
		},
	},
	log: {
		usage: "workflows log <key>",
		async run({ door, stdout }, args, usage) {
			const [key] = words(parseFlags(args, {}, usage).positionals, ["key"], usage);
			const detail = await door.call("show", { key });

			const child = async (run: string, path: string): Promise<string[]> =>
				logLines(await door.call("show", { key: run }), path, child);

			for (const line of await logLines(detail, detail.run.workflow, child)) stdout(line);

			return 0;
		},
	},
	wait: {
		usage: "workflows wait <key> [--json]",
		async run(shell, args, usage) {
			const { values, positionals } = parseFlags(args, JSON_FLAG, usage);
			const [key] = words(positionals, ["key"], usage);

			return follow(shell, key, values.json === true);
		},
	},
	answer: {
		usage: "workflows answer <key> <text> [--json]",
		async run(shell, args, usage) {
			const { values, positionals } = parseFlags(args, JSON_FLAG, usage);
			const [key, text] = words(positionals, ["key", "text"], usage);
			const { run } = await answer(shell, key, text, usage);

			shell.stdout(values.json ? JSON.stringify(run) : `answered run ${key}`);

			return 0;
		},
	},
	resume: {
		usage: "workflows resume <key> --answer <text> [--json]",
		async run(shell, args, usage) {
			const { values, positionals } = parseFlags(args, { ...JSON_FLAG, answer: { type: "string" } }, usage);
			const [key] = words(positionals, ["key"], usage);
			const { progress } = await answer(shell, key, values.answer ?? "", usage);

			return follow(shell, key, values.json === true, progress);
		},
	},
	attach: {
		usage: "workflows attach <key>",
		async run({ door, attach }, args, usage) {
			const [key] = words(parseFlags(args, {}, usage).positionals, ["key"], usage);
			const [agent] = await agentsOf(door, await door.call("show", { key }));

			if (agent === undefined) throw new Error(`run ${key} has no agent`);
			await attach(agent.handle, agent.title);

			return 0;
		},
	},
	stop: {
		usage: "workflows stop <key> [--json]",
		async run({ door, stdout }, args, usage) {
			const { values, positionals } = parseFlags(args, JSON_FLAG, usage);
			const [key] = words(positionals, ["key"], usage);
			const run = await door.call("stop", { key });

			if (run.state !== "stopped") throw new Error(`run ${key} has already ${run.state}`);
			stdout(values.json ? JSON.stringify(run) : `stopped ${run.title}`);

			return 0;
		},
	},
};

/** `given`, when it has one word for each of `names`. */
function words<const N extends readonly string[]>(
	given: readonly string[],
	names: N,
	usage: string,
): { [I in keyof N]: string } {
	const missing = names[given.length];

	if (missing !== undefined) throw new UsageError(`missing <${missing}>`, usage);

	if (given.length > names.length) throw new UsageError(`unexpected argument ${given[names.length]}`, usage);

	// SAFETY: `given` is as long as `names`.
	return given as { [I in keyof N]: string };
}

/** Answers the open question of a run. The progress has what the run did before. */
async function answer({ door }: Shell, key: string, text: string, usage: string) {
	if (text.trim() === "") throw new UsageError("the answer needs a text that is not blank", usage);
	const detail = await door.call("show", { key });
	const { question } = detail.run;

	if (question === undefined) throw new Error(`run ${key} asks no question`);
	const progress = new Progress();

	progress.next(detail);

	return { run: await door.call("answer", { key, question: question.id, text }), progress };
}
