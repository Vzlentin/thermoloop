// The record of the runs in the store of the host, and the views that the verbs give of it.
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type * as Durable from "@earendil-works/pi-durable";
import type { Harness, JsonObject, TaskId, Tx } from "@earendil-works/pi-durable";
import { obj, str, union } from "@earendil-works/pi-schema";
import type { Worktree } from "../git/worktree.ts";
import type { Question } from "../host.ts";
import type { Bundle } from "../script/bundle.ts";
import { isObject } from "../text.ts";
import type { RunDetail, RunView, StepView } from "../verbs.ts";

export type StepRecord = {
	id: number;
	/** The key of the step's nested call. */
	key: string;
	kind: StepView["kind"];
	label: string;
	phase?: string;
	state: StepView["state"];
	conversation?: string;
	question?: string;
	answer?: string;
	run?: string;
	startedAt: number;
	endedAt?: number;
	error?: string;
};

export type RunEnd = { at: number; result: JsonValue; error?: never } | { at: number; error: string; result?: never };

/** The wait of a call for the machine of its run. */
export type MachineWait = {
	/** While the machine is away: its name, when a look first found it so, and how many looks did. */
	away?: { machine: string; since: number; looks: number };
	/** How many times in a row the work was cut off while the machine answered at the next look. */
	cuts: number;
	/** The error of the last cut. */
	cut?: string;
};

export type RunRecord = {
	workflow: string;
	title: string;
	/** The real path of the folder that the run started from. Its key belongs to this folder. */
	folder: string;
	/** The folder that the run works in: its worktree, or `folder`. */
	cwd: string;
	/** The folder of its own files (`runDir` in a script). */
	runDir: string;
	startedAt: number;
	parent?: string;
	/** The run that a person or an agent started, whose bundle this run uses. */
	root: string;
	/** The task that owns the call of the engine: the call that wraps it, or the engine of the parent. */
	owner: TaskId;
	/** The task of the engine, once it runs. */
	task?: TaskId;
	source: string;
	/** The exit code of each status, from the `meta` of the source. */
	exit?: Readonly<Record<string, number>>;
	args: JsonObject;
	/** The prompts that `run()` replaced for this run and its children. */
	prompts: { [name: string]: string };
	worktree?: Worktree;
	phase?: string;
	phaseNumber?: number;
	next?: string[];
	question?: { id: number; text: string; task: TaskId };
	/** The calls of the run and of its agents that wait for the machine, by the task of the call. */
	waits?: { [task: string]: MachineWait };
	/** Why the run fails at its next step, whatever its script and its agents catch. */
	failure?: string;
	end?: RunEnd;
	steps: StepRecord[];
	log: string[];
};

/** Bounds the changes that a read of a document replays. */
const checkpointWhen = (_value: unknown, _ops: unknown, { deltasSinceBase }: { readonly deltasSinceBase: number }) =>
	deltasSinceBase >= 50;

function seeded<T>(seed: T | null): T {
	if (seed === null) throw new Error("this run has no record");

	return seed;
}

/** The documents and the signal of the runs, made with the pi-durable module of the host. */
export function defineRecords({ defineDoc, defineDocFamily, defineSignal }: typeof Durable) {
	return {
		/** The keys of the runs, oldest first. */
		Index: defineDoc<{ keys: string[] }>({
			kind: "workflows.index",
			version: 1,
			scope: "session",
			initial: () => ({ keys: [] }),
			checkpointWhen,
		}),
		/** One run by its key. The seed is the new record, or null to open one that exists. */
		Run: defineDocFamily<RunRecord, RunRecord | null>({
			kind: "workflows.run",
			version: 1,
			scope: "session",
			family: true,
			initial: seeded,
			checkpointWhen,
		}),
		/** The bundle of a root run by its key. */
		Bundle: defineDocFamily<Bundle, Bundle | null>({
			kind: "workflows.bundle",
			version: 1,
			scope: "session",
			family: true,
			initial: seeded,
			checkpointWhen,
		}),
		/** The end of a question: its answer, or why it has none. */
		Answer: defineSignal({
			name: "workflows.answer",
			version: 1,
			schema: union([obj({ text: str() }), obj({ error: str() })]),
		}),
	};
}

export type Records = ReturnType<typeof defineRecords>;

/** Adds a run to the store, unless its key has one. `owner` makes the task that owns it, in the same commit. */
export async function addRun(
	tx: Tx,
	{ Index, Run }: Records,
	key: string,
	run: Omit<RunRecord, "owner">,
	owner: () => Promise<TaskId>,
): Promise<boolean> {
	const index = await tx.doc(Index);

	if (index.keys.includes(key)) return false;
	index.keys.push(key);
	await tx.doc(Run, key, { ...run, owner: await owner() });

	return true;
}

export async function readRun(
	{ Run }: Records,
	harness: Harness,
	key: string,
	context: Context,
): Promise<Readonly<RunRecord>> {
	const run = await harness.snapshot(Run, key, context);

	if (run === undefined) throw new Error(`no run ${key}`);

	return run;
}

/** Gives an open question its end, which the waiting step takes. */
export async function endQuestion(
	records: Records,
	harness: Harness,
	{ run: key, id }: Pick<Question, "run" | "id">,
	end: { text: string } | { error: string },
	context: Context,
): Promise<void> {
	await readRun(records, harness, key, context);

	await harness.commit(async (tx) => {
		const run = await tx.doc(records.Run, key, null);
		const open = run.question;

		if (open?.id !== id) throw new Error(`question ${id} of run ${key} is not open`);
		const sent = await tx.signal(open.task, records.Answer, "answer", end);

		if (sent !== "delivered") throw new Error(`question ${id} of run ${key} takes no answer: ${sent}`);
		delete run.question;
	}, context);
}

/** The task whose end is the end of the run, also when the engine could not record one. */
export function taskOf(run: Readonly<RunRecord>): TaskId {
	return run.parent === undefined ? run.owner : (run.task ?? run.owner);
}

export async function detailOf(
	records: Records,
	harness: Harness,
	key: string,
	record: Readonly<RunRecord>,
	context: Context,
): Promise<RunDetail> {
	const run = await viewOf(records, harness, key, record, context);
	const over = run.state !== "running" && run.state !== "waiting";

	return { run, steps: record.steps.map((step) => stepView(step, over ? run : undefined)), log: [...record.log] };
}

export async function viewOf(
	records: Records,
	harness: Harness,
	key: string,
	record: Readonly<RunRecord>,
	context: Context,
): Promise<RunView> {
	const { workflow, title, folder, cwd, startedAt, parent, phase, phaseNumber, next, question, end } = record;

	const base = {
		key,
		workflow,
		title,
		folder,
		cwd,
		startedAt,
		...(phase === undefined ? {} : { phase }),
		...(phaseNumber === undefined ? {} : { phaseNumber }),
		...(next === undefined ? {} : { next: [...next] }),
		...(parent === undefined ? {} : { parent }),
	};

	if (end !== undefined) {
		return end.error === undefined
			? { ...base, state: "completed", endedAt: end.at, result: end.result, exit: exitOf(record, end.result) }
			: { ...base, state: "failed", endedAt: end.at, error: end.error };
	}

	const lost = await lostEnd(harness, record, context);

	if (lost !== undefined) return { ...base, ...lost };

	if (question !== undefined) {
		return { ...base, state: "waiting", question: { id: question.id, text: question.text } };
	}

	const waitsFor = await machineAwayOf(records, harness, record, context);

	return { ...base, state: "running", ...(waitsFor === undefined ? {} : { waitsFor }) };
}

/** The machine that the run waits for, or one of its child runs. */
async function machineAwayOf(
	records: Records,
	harness: Harness,
	{ waits = {}, steps }: Readonly<RunRecord>,
	context: Context,
): Promise<string | undefined> {
	const own = Object.values(waits).find(({ away }) => away !== undefined);

	if (own?.away !== undefined) return own.away.machine;

	for (const { run, state } of steps) {
		const child =
			run === undefined || state !== "running" ? undefined : await harness.snapshot(records.Run, run, context);

		const machine = child === undefined ? undefined : await machineAwayOf(records, harness, child, context);

		if (machine !== undefined) return machine;
	}

	return undefined;
}

/** The exit code of a run that returned `result`. A status that the script does not declare is 1. */
function exitOf({ exit }: Readonly<RunRecord>, result: JsonValue): number {
	const status = isObject(result) ? result.status : undefined;

	if (exit === undefined || typeof status !== "string") return 0;

	return Object.hasOwn(exit, status) ? (exit[status] ?? 1) : 1;
}

/** How a run ended that has no recorded end: a stop, or a failure outside the script. */
async function lostEnd(
	harness: Harness,
	record: Readonly<RunRecord>,
	context: Context,
): Promise<Pick<RunView, "state" | "endedAt" | "error"> | undefined> {
	const task = await harness.getTask(taskOf(record), context);

	if (task === undefined) return { state: "failed", error: "the task of the run is gone" };
	const at = task.endedAt === undefined ? {} : { endedAt: task.endedAt };

	if (task.state.status !== "terminal") return task.abortRequested ? { state: "stopped", ...at } : undefined;
	const { outcome } = task.state;

	if (outcome.status === "aborted") return { state: "stopped", ...at };
	const error = outcome.error?.message ?? outcome.reason ?? "the engine ended without a result";

	return { state: "failed", ...at, error };
}

/** With the end of the run, a step that still ran ended with it. */
function stepView({ key: _key, ...step }: Readonly<StepRecord>, ended: RunView | undefined): StepView {
	if (step.state !== "running" || ended === undefined) return step;

	return {
		...step,
		state: "failed",
		error: `the run ${ended.state === "stopped" ? "was stopped" : "ended"} before the end of this step`,
		...(ended.endedAt === undefined ? {} : { endedAt: ended.endedAt }),
	};
}
