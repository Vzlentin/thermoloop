// The tree of a run as data: its phases, and below each one its agents and what its child runs did.
import type { RunDetail, RunView, StepView } from "../workflows/verbs.ts";
import { failedOf, goesOn, reportOf, statusOf, whyOf } from "./contract.ts";
import { firstLine, plain, type Shown, type Span } from "./run-view.tsx";

/** What a reviewer, a judge or a person said: the key of its words. */
export type Verdict = "saidYes" | "saidFix" | "saidDecide" | "saidAnswer";

/** The answers of a reviewer. */
const ANSWERS: ReadonlyMap<unknown, Verdict> = new Map([
	["SHIP", "saidYes"],
	["FIX", "saidFix"],
	["ESCALATE", "saidDecide"],
]);

/** The statuses in the result of a judge. */
const STATUSES: ReadonlyMap<unknown, Verdict> = new Map([
	["judged", "saidYes"],
	["rejected", "saidFix"],
]);

/**
 * The commands that tell a person nothing: those of Git and GitHub, and the files that a script reads. A fetch stays,
 * since it waits for another machine.
 */
const PLUMBING = /^(?:git (?!fetch\b)|gh |cat \/)/;

/** How the label of a command begins that a script runs with a shell of its own. */
const SHELL = /^sh -c /;

export type Branch = {
	readonly id: string;
	readonly name: string;
	/** `short`: it ended, and did not do what it was asked for. `rejected`: a judge said no. */
	readonly state: "done" | "now" | "failed" | "short" | "rejected" | "next";
	readonly span?: Span | undefined;
	readonly error?: string | undefined;
	readonly says?: Verdict | undefined;
	/** Whether its name is that of a phase. */
	readonly phase: boolean;
	/** Whether it is an agent, whose conversation opens. */
	readonly agent: boolean;
	readonly conversation?: string | undefined;
	/** What a person was asked and answered. */
	readonly asked?: { readonly question: string; readonly answer?: string | undefined } | undefined;
	/** What the page knows of the child run that has this line. */
	readonly child?: Shown;
	readonly branches: readonly Branch[];
	/** The commands that ended. */
	readonly commands: readonly Branch[];
};

type Level = Pick<Branch, "branches" | "commands">;

/** The details of the child runs that the page has read, by their keys. */
export type Reads = ReadonlyMap<string, Shown>;

/** The child runs at any depth whose keys are known, each with the state of its step. */
export function childrenOf({ steps }: RunDetail, reads: Reads): Map<string, string> {
	const found = new Map<string, string>();

	for (const { run, state } of steps) {
		if (run === undefined) continue;
		const child = reads.get(run);

		found.set(run, state);

		if (child?.kind === "ready") for (const [key, each] of childrenOf(child.detail, reads)) found.set(key, each);
	}

	return found;
}

/** The commands of a line: none while it works, because a script can go on after a command that failed. */
export function quietOf({ state, commands }: Pick<Branch, "state" | "commands">): readonly Branch[] {
	return state === "now" ? [] : commands;
}

/** How many lines the branches have when all is open. */
export function linesIn(branches: readonly Branch[]): number {
	return branches.reduce(
		(sum, branch) => sum + 1 + (quietOf(branch).length === 0 ? 0 : 1) + linesIn(branch.branches),
		0,
	);
}

/** How a run did not pass: the state of the phases that say so, and why. */
type Miss = {
	readonly state: "failed" | "short" | "rejected";
	/** The phase that the result names, which need not be the last one, and its reason in one line. */
	readonly named?: { readonly phase: string; readonly why: string } | undefined;
	/** Whether the last phase did not pass either, because the run stopped there. */
	readonly isStop?: boolean;
	/** The reason of the last phase in one line. A run that failed has it on its page and in its steps. */
	readonly why?: string | undefined;
	/** All that the run says. */
	readonly says: string;
};

function missOf({ state, exit = 0, result, error = "" }: RunView): Miss | undefined {
	if (state === "failed" || state === "stopped") return { state: "failed", says: error };

	if (state !== "completed" || exit === 0) return undefined;
	const status = statusOf(result);
	// Without a report, there is no line for a person.
	const lines = (result as { report?: unknown }).report === undefined ? [] : reportOf(result);
	const says = lines.join("\n");
	const isRejected = status === "rejected";
	// The findings of a judge are the items of its report.
	const finding = isRejected ? lines.find((each) => /^ {2}\S/.test(each)) : undefined;
	const failed = failedOf(result);
	const isStop = status === "stopped";

	return {
		state: isRejected ? "rejected" : "short",
		named: failed && { phase: failed.phase, why: firstLine(failed.why) },
		isStop,
		why: firstLine((isStop ? undefined : failed?.why) ?? finding ?? says),
		says,
	};
}

/** The phases of a run in their order, with those to come while it goes on. Steps without a phase stand beside them. */
export function treeOf({ run, steps }: RunDetail, reads: Reads): Level {
	const on = goesOn(run);
	const branches: Branch[] = [];
	const commands: Branch[] = [];
	const phases = phasesOf(steps);

	// A phase that just began has no step yet.
	if (on && phases.length > 0 && phases.at(-1)!.phase !== run.phase) phases.push({ phase: run.phase, steps: [] });

	const miss = missOf(run);
	const named = phases.findLastIndex(({ phase }) => phase !== undefined && phase === miss?.named?.phase);
	const last = named === -1 || miss?.isStop === true ? phases.length - 1 : named;

	for (const [index, { phase, steps: inPhase }] of phases.entries()) {
		const level = levelOf(run.key, inPhase, reads, miss?.says ?? "");

		if (phase === undefined) {
			branches.push(...level.branches);
			commands.push(...level.commands);
			continue;
		}
		const here = index === named || index === last ? miss : undefined;
		const why = index === named ? here?.named?.why : here?.why;
		const now = on && (index === phases.length - 1 || inPhase.some(({ state }) => state === "running"));
		const [first] = inPhase;
		const endedAt = now ? undefined : Math.max(...inPhase.map((step) => step.endedAt ?? 0));

		branches.push(
			joined({
				id: `${run.key}/phase/${index}`,
				name: phase,
				phase: true,
				agent: false,
				state: now ? "now" : (here?.state ?? "done"),
				span: first && { startedAt: first.startedAt, endedAt },
				error: why,
				commands: level.commands,
				// The phase says the reason of a child run that ended it.
				branches: level.branches.map((each) =>
					each.error !== undefined && each.error === why ? { ...each, error: undefined } : each,
				),
			}),
		);
	}

	for (const [index, name] of (on ? (run.next ?? []) : []).entries()) {
		branches.push({
			id: `${run.key}/next/${index}`,
			name,
			phase: true,
			agent: false,
			state: "next",
			branches: [],
			commands: [],
		});
	}

	return { branches, commands };
}

/** The steps in the runs of one phase, in their order. */
function phasesOf(steps: readonly StepView[]): { phase: string | undefined; steps: StepView[] }[] {
	const phases: { phase: string | undefined; steps: StepView[] }[] = [];

	for (const step of steps) {
		const last = phases.at(-1);

		if (last !== undefined && last.phase === step.phase) last.steps.push(step);
		else phases.push({ phase: step.phase, steps: [step] });
	}

	return phases;
}

/** What the steps of one phase of the run `key` did. `why` is what the run says when it did not pass. */
function levelOf(key: string, steps: readonly StepView[], reads: Reads, why: string): Level {
	const branches: Branch[] = [];
	const commands: Branch[] = [];

	for (const step of steps) {
		// The page shows the open question above.
		if (step.kind === "input" && step.state === "running") continue;

		if (step.kind === "sh" && isPlumbing(step.label) && !tells(why, step.error)) continue;
		const line = lineOf(key, step);

		if (step.kind === "sh" && step.state !== "running") {
			commands.push(line);
			continue;
		}
		const level =
			step.run === undefined ? { branches: [line], commands: [] } : childOf(line, reads.get(step.run), reads);

		commands.push(...level.commands);
		for (const branch of level.branches) addTo(branches, branch);
	}

	return { branches, commands };
}

/** Whether a command tells a person nothing. The helpers of the kit are programs for a shell with arguments. */
function isPlumbing(label: string): boolean {
	return PLUMBING.test(label.replace(SHELL, "")) || (SHELL.test(label) && /\$\d/.test(label));
}

/** Whether `why` has a line of `error`, which a land gives without the name of its command. */
function tells(why: string, error = ""): boolean {
	const words = why.replaceAll(/\s+/g, " ");
	const lines = error.replace(/^.*? failed: /, "").split("\n");

	return lines.map((line) => line.trim().replaceAll(/\s+/g, " ")).some((line) => line !== "" && words.includes(line));
}

/** Why a step failed. A command that ended by itself has its exit code, and the last line that it wrote to stderr. */
function reasonOf(error: string, label: string): string {
	const [start, exited] = /^sh (exited with \d+): /.exec(error) ?? [];

	if (start === undefined) return whyOf(error);
	const last = error.slice(start.length).trimEnd().split("\n").at(-1)!.trim();

	// Without stderr, the command itself is the last line.
	return last === label ? exited! : `${exited}: ${last}`;
}

function lineOf(key: string, step: StepView): Branch {
	const { id, kind, label, state, startedAt, endedAt, error, question, answer, conversation } = step;
	const isAnswer = kind === "input" && state === "done";

	return {
		id: `${key}/${id}`,
		name: kind === "sh" ? label.replace(SHELL, "") : kind === "input" ? plain(label) : label,
		phase: false,
		agent: kind === "agent",
		state: state === "running" ? "now" : state,
		span: { startedAt, endedAt },
		error: error === undefined ? undefined : reasonOf(error, label),
		// A person can answer a question with the same word.
		says: kind === "agent" ? ANSWERS.get(answer) : isAnswer ? "saidAnswer" : undefined,
		conversation,
		asked: kind === "input" && question !== undefined ? { question, answer } : undefined,
		branches: [],
		commands: [],
	};
}

/**
 * What a child run adds to the phase that started it: its phases, or its one agent. Another one has a line of its own,
 * and so has one that failed while none of its lines says why.
 */
function childOf(line: Branch, child: Shown = { kind: "loading" }, reads: Reads): Level {
	if (child.kind !== "ready") return { branches: [{ ...line, child }], commands: [] };
	const { run, steps } = child.detail;
	const tree = treeOf(child.detail, reads);
	// The commands of all its phases are one line, that of the phase or the line that has them.
	const level = {
		branches: tree.branches.map((branch) => (branch.phase ? { ...branch, commands: [] } : branch)),
		commands: [...tree.commands, ...tree.branches.flatMap(({ phase, commands }) => (phase ? commands : []))],
	};
	const says = STATUSES.get(statusOf(run.result));
	const [only] = level.branches;
	const isOne = level.branches.length === 1 && only!.branches.length === 0;
	const isPart = steps.some(({ phase }) => phase !== undefined) || (isOne && only!.agent);

	if (!isPart || (line.state === "failed" && !level.branches.some(saysWhy))) {
		return { branches: [joined({ ...line, says, child, ...level })], commands: [] };
	}

	return isOne ? { ...level, branches: [{ ...only!, says: only!.says ?? says }] } : level;
}

function saysWhy({ error, branches }: Branch): boolean {
	return error !== undefined || branches.some(saysWhy);
}

/** A line and the only one below it are one line when they have one name. */
function joined(line: Branch): Branch {
	const [only] = line.branches;

	if (only === undefined || line.branches.length > 1 || only.name !== line.name) return line;

	return {
		...only,
		id: line.id,
		phase: line.phase || only.phase,
		state: line.state === "done" ? only.state : line.state,
		span: line.span,
		error: line.error ?? only.error,
		says: only.says ?? line.says,
		commands: [...line.commands, ...only.commands],
	};
}

/** Adds a line to those of a phase. The turns of one conversation are one line. */
function addTo(branches: Branch[], line: Branch): void {
	const isTurn = ({ conversation, phase }: Branch) =>
		conversation !== undefined && conversation === line.conversation && !phase;
	const index = line.phase ? -1 : branches.findIndex(isTurn);
	const before = branches[index];

	if (before === undefined) {
		branches.push(line);

		return;
	}
	const isNow = before.state === "now" || line.state === "now";
	const ends = [before, line].map(({ span }) => span?.endedAt ?? 0);

	branches[index] = {
		...before,
		state: isNow ? "now" : line.state,
		span: before.span && { ...before.span, endedAt: isNow ? undefined : Math.max(...ends) },
		error: line.error,
		says: line.says ?? before.says,
	};
}
