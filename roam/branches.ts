// The tree of a run as data: its phases, and below each one its agents and what its child runs did.
import type { RunDetail, StepView } from "../workflows/verbs.ts";
import { goesOn, whyOf } from "./contract.ts";
import type { Shown, Span } from "./run-view.tsx";

/** What a reviewer or a judge said: the key of its words. */
export type Verdict = "saidYes" | "saidFix" | "saidDecide";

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

export type Branch = {
	readonly id: string;
	readonly name: string;
	readonly state: "done" | "now" | "failed" | "next";
	readonly span?: Span | undefined;
	readonly error?: string | undefined;
	readonly says?: Verdict | undefined;
	/** Whether its name is that of a phase. */
	readonly phase: boolean;
	/** Whether it is an agent, whose conversation opens. */
	readonly agent: boolean;
	readonly conversation?: string | undefined;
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

/** The phases of a run in their order, with those to come while it goes on. Steps without a phase stand beside them. */
export function treeOf({ run, steps }: RunDetail, reads: Reads): Level {
	const on = goesOn(run);
	const branches: Branch[] = [];
	const commands: Branch[] = [];
	const phases = phasesOf(steps);

	// A phase that just began has no step yet.
	if (on && phases.length > 0 && phases.at(-1)!.phase !== run.phase) phases.push({ phase: run.phase, steps: [] });

	for (const [index, { phase, steps: inPhase }] of phases.entries()) {
		const level = levelOf(run.key, inPhase, reads);

		if (phase === undefined) {
			branches.push(...level.branches);
			commands.push(...level.commands);
			continue;
		}
		const last = index === phases.length - 1;
		const now = on && (last || inPhase.some(({ state }) => state === "running"));
		const [first] = inPhase;
		const endedAt = now ? undefined : Math.max(...inPhase.map((step) => step.endedAt ?? 0));

		branches.push(
			joined({
				id: `${run.key}/phase/${index}`,
				name: phase,
				phase: true,
				agent: false,
				state: now ? "now" : last && (run.state === "failed" || run.state === "stopped") ? "failed" : "done",
				span: first && { startedAt: first.startedAt, endedAt },
				...level,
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

/** What the steps of one phase of the run `key` did. */
function levelOf(key: string, steps: readonly StepView[], reads: Reads): Level {
	const branches: Branch[] = [];
	const commands: Branch[] = [];

	for (const step of steps) {
		// The page shows the open question above.
		if (step.kind === "input") continue;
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

function lineOf(key: string, step: StepView): Branch {
	const { id, kind, label, state, startedAt, endedAt, error, answer, conversation } = step;

	return {
		id: `${key}/${id}`,
		name: label,
		phase: false,
		agent: kind === "agent",
		state: state === "running" ? "now" : state,
		span: { startedAt, endedAt },
		error: error === undefined ? undefined : whyOf(error),
		says: ANSWERS.get(answer),
		conversation,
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
	const says = STATUSES.get((run.result as { status?: unknown } | null | undefined)?.status);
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
