// The verbs of the workflows, over the record of the runs.
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { Host } from "../host.ts";
import { withSignal } from "../machine/context.ts";
import { detailOf, endQuestion, type Records, type RunRecord, readRun, taskOf, viewOf } from "../run/record.ts";
import type { Verbs } from "../verbs.ts";
import { leftOf } from "./left.ts";
import { startRun } from "./start.ts";

export function verbsOf(host: Host, records: Records): Verbs {
	const view = async (harness: Harness, key: string, context: Context) =>
		viewOf(records, harness, key, await readRun(records, harness, key, context), context);

	return {
		async start(request, harness, context) {
			await startRun(host, records, request, harness, context);

			return view(harness, request.key, context);
		},

		async list({ limit }, harness, context) {
			const { keys } = (await harness.snapshot(records.Index, context)) ?? { keys: [] };
			const newest = keys.toReversed().slice(0, limit);

			return Promise.all(newest.map((key) => view(harness, key, context)));
		},

		async show({ key, wait }, harness, context) {
			if (wait !== undefined) await waitWhileRunning(records, harness, key, wait, context);

			return detailOf(records, harness, key, await readRun(records, harness, key, context), context);
		},

		async answer({ key, question, text }, harness, context) {
			await endQuestion(records, harness, { run: key, id: question }, { text }, context);

			return view(harness, key, context);
		},

		async stop({ key }, harness, context) {
			const run = await readRun(records, harness, key, context);

			if (run.end === undefined) {
				if (run.parent !== undefined && run.task === undefined) throw new Error(`run ${key} is still starting`);
				await harness.abortTask(taskOf(run), context);
				await harness.waitForTask(taskOf(run), context);
			}

			return view(harness, key, context);
		},

		...leftOf(host, records),
	};
}

/** Resolves when the run ends or asks a question, or after `ms` milliseconds. */
async function waitWhileRunning(
	{ Run }: Records,
	harness: Harness,
	key: string,
	ms: number,
	parent: Context,
): Promise<void> {
	const { context, cancel } = cancellable(parent);
	const changed = Promise.withResolvers<void>();

	const look = (run: Readonly<RunRecord>) => {
		if (run.end !== undefined || run.question !== undefined) changed.resolve();
	};

	const observation = await harness.observeDoc(
		Run,
		key,
		{
			advance(call) {
				if (call.kind === "value") look(call.value);
			},
			end: () => changed.resolve(),
		},
		context,
	);

	if (observation === undefined) return;
	look(observation.value);
	const timer = setTimeout(changed.resolve, ms);

	try {
		await Promise.race([changed.promise, harness.waitForTask(taskOf(observation.value), context)]);
	} finally {
		clearTimeout(timer);
		observation.detach();
		cancel();
	}
}

function cancellable(parent: Context): { readonly context: Context; readonly cancel: () => void } {
	const stop = new AbortController();
	const signals = parent.abortSignal === undefined ? [stop.signal] : [parent.abortSignal, stop.signal];

	return { context: withSignal(parent, AbortSignal.any(signals)), cancel: () => stop.abort() };
}
