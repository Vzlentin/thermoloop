// The commands on runs that exist.
import { agentsOf } from "./agents.ts";
import { earlierRuns } from "./earlier.ts";
import { follow, Progress } from "./follow.ts";
import { changeLines, logLines, runLine, showLines } from "./print.ts";
import type { Shell } from "./shell.ts";
import { badUsage, type Command as Line, type Help, JSON_ROW, parseFlags } from "./usage.ts";

export type Command = {
	readonly help: Help;
	/** Gives the exit code. */
	run(shell: Shell, args: readonly string[], usage: Line): Promise<number>;
};

const KEY_ROW = ["KEY", "The key of the run, as `workflows list` gives it"] as const;

const JSON_FLAG = { json: { type: "boolean" } } as const;

export const COMMANDS: Readonly<Record<string, Command>> = {
	list: {
		help: {
			does: "List the runs, the newest first.",
			line: "list [flags]",
			options: [JSON_ROW],
		},
		async run(shell, args, usage) {
			const { door, cwd, stdout } = shell;
			const { values, positionals } = parseFlags(args, JSON_FLAG, usage);

			words(positionals, [], usage);
			const runs = (await door.call("list", {})).filter(({ parent }) => parent === undefined);

			if (values.json) stdout(JSON.stringify(runs));
			else if (runs.length === 0) for (const line of ["no runs", ...earlierRuns(shell)]) shell.stderr(line);
			else for (const run of runs) stdout(run.folder === cwd ? runLine(run) : `${runLine(run)}  in ${run.folder}`);

			return 0;
		},
	},
	show: {
		help: {
			does: "Show a run: its steps, its question and its result.",
			line: "show KEY [flags]",
			arguments: [KEY_ROW],
			options: [JSON_ROW],
		},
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
		help: {
			does: "Print what a run and its child runs did, with times.",
			line: "log KEY",
			arguments: [KEY_ROW],
		},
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
		help: {
			does: "Follow a run until it ends or asks a question.",
			line: "wait KEY [flags]",
			about: ["Ctrl+C leaves the run, which goes on."],
			arguments: [KEY_ROW],
			options: [JSON_ROW],
		},
		async run(shell, args, usage) {
			const { values, positionals } = parseFlags(args, JSON_FLAG, usage);
			const [key] = words(positionals, ["key"], usage);

			return follow(shell, key, values.json === true);
		},
	},
	answer: {
		help: {
			does: "Answer the open question of a run.",
			line: "answer KEY TEXT [flags]",
			arguments: [KEY_ROW, ["TEXT", "The answer, as one argument"]],
			options: [JSON_ROW],
		},
		async run(shell, args, usage) {
			const { values, positionals } = parseFlags(args, JSON_FLAG, usage);
			const [key, text] = words(positionals, ["key", "text"], usage);
			const { run } = await answer(shell, key, text, usage);

			shell.stdout(values.json ? JSON.stringify(run) : `answered run ${key}`);

			return 0;
		},
	},
	resume: {
		help: {
			does: "Follow a run, after an answer to its open question.",
			line: "resume KEY [--answer TEXT] [flags]",
			arguments: [KEY_ROW],
			options: [
				["--answer TEXT", "The answer, else the run is only followed"],
				["--detach", "Leave the run after the answer"],
				JSON_ROW,
			],
		},
		async run(shell, args, usage) {
			const { values, positionals } = parseFlags(
				args,
				{ ...JSON_FLAG, answer: { type: "string" }, detach: { type: "boolean" } },
				usage,
			);

			const [key] = words(positionals, ["key"], usage);
			const answered = values.answer === undefined ? undefined : await answer(shell, key, values.answer, usage);

			if (!values.detach) return follow(shell, key, values.json === true, answered?.progress);
			const run = answered?.run ?? (await shell.door.call("show", { key })).run;

			shell.stdout(values.json ? JSON.stringify(run) : `run ${key} goes on`);

			return 0;
		},
	},
	attach: {
		help: {
			does: "Open the agent that works in the terminal, else the last one.",
			line: "attach KEY",
			arguments: [KEY_ROW],
		},
		async run({ door, attach }, args, usage) {
			const [key] = words(parseFlags(args, {}, usage).positionals, ["key"], usage);
			const [agent] = await agentsOf(door, await door.call("show", { key }));

			if (agent === undefined) throw new Error(`run ${key} has no agent`);
			await attach(agent.handle, agent.title);

			return 0;
		},
	},
	diff: {
		help: {
			does: "Show what the branch of a run changes, also after it landed.",
			line: "diff KEY [FILE] [flags]",
			arguments: [KEY_ROW, ["FILE", "Print the diff of this file, else list the files"]],
			options: [JSON_ROW],
		},
		async run({ door, stdout }, args, usage) {
			const { values, positionals } = parseFlags(args, JSON_FLAG, usage);
			const [path] = positionals.slice(1);
			const [key] = words(positionals.slice(0, 1), ["key"], usage);

			if (positionals.length > 2) throw badUsage(`unexpected argument ${positionals[2]}`, usage);
			const answer = path === undefined ? await door.call("change", { key }) : await door.call("patch", { key, path });

			if (values.json) stdout(JSON.stringify(answer));
			else for (const line of "kind" in answer ? changeLines(answer) : [answer.text.trimEnd()]) stdout(line);

			return 0;
		},
	},
	clean: {
		help: {
			does: "Remove the worktree of a run that ended. Its branch stays.",
			line: "clean KEY [flags]",
			about: ["A worktree with changes that are not committed stays too."],
			arguments: [KEY_ROW],
			options: [JSON_ROW],
		},
		async run({ door, stdout, stderr }, args, usage) {
			const { values, positionals } = parseFlags(args, JSON_FLAG, usage);
			const [key] = words(positionals, ["key"], usage);
			const done = await door.call("clean", { key });

			if (values.json) stdout(JSON.stringify(done));
			else {
				for (const path of done.removed) stdout(`removed ${path}`);

				for (const path of done.kept) stderr(`kept ${path}: it has changes that are not committed, or is locked`);

				if (done.removed.length + done.kept.length === 0) stdout("no worktree to remove");
			}

			return done.kept.length === 0 ? 0 : 1;
		},
	},
	stop: {
		help: {
			does: "Stop a run, with its agents and its commands.",
			line: "stop KEY [flags]",
			arguments: [KEY_ROW],
			options: [JSON_ROW],
		},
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
	usage: Line,
): { [I in keyof N]: string } {
	const missing = names[given.length];

	if (missing !== undefined) throw badUsage(`missing <${missing}>`, usage);

	if (given.length > names.length) throw badUsage(`unexpected argument ${given[names.length]}`, usage);

	// SAFETY: `given` is as long as `names`.
	return given as { [I in keyof N]: string };
}

/** Answers the open question of a run. The progress has what the run did before. */
async function answer({ door }: Shell, key: string, text: string, usage: Line) {
	if (text.trim() === "") throw badUsage("the answer needs a text that is not blank", usage);
	const detail = await door.call("show", { key });
	const { question } = detail.run;

	if (question === undefined) throw new Error(`run ${key} asks no question`);
	const progress = new Progress();

	progress.next(detail);

	return { run: await door.call("answer", { key, question: question.id, text }), progress };
}
