// The wait for a machine that is away. A call that needs the machine parks, looks again at each wake, and goes on when
// the machine is back. The record of the run keeps the wait, so a view can say it and no call loses it.
import type { Context } from "@earendil-works/chord/context";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { MachineAway, TurnRefused } from "../host.ts";
import { messageOf } from "../text.ts";
import type { MachineWait, Records, RunRecord } from "./record.ts";

const DAY_MS = 86_400_000;

/** How long one wait can last. After it, the run fails. */
const LIMIT_DAYS = 7;

/** The pause after the first look that found the machine away. Each next one is twice as long, up to the longest. */
const FIRST_PAUSE_MS = 1_000;
const LONGEST_PAUSE_MS = 180_000;

/** The pause after a cut, before the call looks at the machine. */
const CUT_PAUSE_MS = 100;

/**
 * How many times in a row work that was cut off runs again while the machine answers. An error of a command does not
 * always tell a cut from another failure, which would come back each time.
 */
const CUTS = 3;

/** The call that waits, by its api, and the run that it works for. */
export type Waiter = {
	readonly records: Records;
	readonly run: string;
	readonly api: Pick<ToolExecutionApi, "taskId" | "now" | "commit" | "snapshot">;
	readonly context: Context;
};

/** The end of a wait that reached the limit. The run fails, whoever catches this. */
export class WaitedTooLong extends Error {}

/**
 * Whether a lost link can be the reason of an error. An error of a file has the reason of the connection as its cause.
 * An error of a command has none, so an unknown one can be a cut or not: only a look at the machine and a repeat tell.
 */
function mayBeCut(error: unknown): boolean {
	if (!(error instanceof Error) || error instanceof MachineAway) return false;

	if (error instanceof TurnRefused) return true;

	if (error.cause instanceof Error) return mayBeCut(error.cause);

	if ("fields" in error) {
		// SAFETY: a host puts the facts of its own errors there.
		return (error.fields as { readonly lost?: unknown }).lost === true;
	}

	return "code" in error && error.code === "unknown";
}

/**
 * When the call must look at the machine again after `error`, which stopped its work there. Throws the error when no
 * machine that is away and no cut explains it, `WaitedTooLong` past the limit, and the reason of a stop after a stop.
 */
export async function waitAfter(error: unknown, waiter: Waiter): Promise<number> {
	const { api, context } = waiter;

	context.abortSignal?.throwIfAborted();
	const known = await waitOf(waiter);
	const now = api.now();

	if (error instanceof MachineAway) {
		const { since, looks } = known?.away ?? { since: now, looks: 0 };
		const end = since + LIMIT_DAYS * DAY_MS;

		if (now >= end) {
			const why = `the machine ${error.machine} did not answer for ${LIMIT_DAYS} days, the longest that a run waits`;

			await failRun(waiter, why);
			throw new WaitedTooLong(why);
		}

		await change(waiter, (run, task) => {
			run.waits = {
				...run.waits,
				[task]: { ...known, cuts: 0, away: { machine: error.machine, since, looks: looks + 1 } },
			};
		});

		return Math.min(now + Math.min(FIRST_PAUSE_MS * 2 ** looks, LONGEST_PAUSE_MS), end);
	}

	const cuts = known?.cuts ?? 0;

	if (!mayBeCut(error) || cuts >= CUTS) {
		await endWait(waiter);
		throw error;
	}

	await change(waiter, (run, task) => {
		run.waits = { ...run.waits, [task]: { cuts: cuts + 1, cut: messageOf(error) } };
	});

	return now + CUT_PAUSE_MS;
}

/** What the record of the run has of the call, or undefined when it does not wait. */
export async function waitOf({ records, run, api, context }: Waiter): Promise<Readonly<MachineWait> | undefined> {
	return (await api.snapshot(records.Run, run, context))?.waits?.[String(api.taskId)];
}

/** Says that the machine answers. The number of cuts stays: the work can still fail. */
export async function machineIsBack(waiter: Waiter): Promise<void> {
	if ((await waitOf(waiter))?.away === undefined) return;

	await change(waiter, (run, task) => {
		delete run.waits?.[task]?.away;
	});
}

/** Forgets the wait of a call whose work on the machine is done, or that ends. */
export async function endWait(waiter: Waiter): Promise<void> {
	if ((await waitOf(waiter)) === undefined) return;

	await change(waiter, (run, task) => {
		delete run.waits?.[task];
	});
}

function change({ records, run, api, context }: Waiter, write: (run: RunRecord, task: string) => void): Promise<void> {
	return api.commit(async (tx) => write(await tx.doc(records.Run, run, null), String(api.taskId)), context);
}

/** Makes the run fail with `why`, and each run above it: a script can catch the error of its child run. */
async function failRun({ records, run, api, context }: Waiter, why: string): Promise<void> {
	await api.commit(async (tx) => {
		for (let key: string | undefined = run; key !== undefined;) {
			const record: RunRecord = await tx.doc(records.Run, key, null);

			record.failure = why;
			delete record.waits?.[String(api.taskId)];
			key = record.parent;
		}
	}, context);
}
