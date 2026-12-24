// Tells the server how the runs of the session are, so the index lists them without a worker.
import { BACKGROUND_CONTEXT, type Context, reportError } from "@earendil-works/pi-roam/v1";
import type { CommitPublication, Harness } from "@earendil-works/pi-roam/v1/worker";
import type { RunView } from "../../../packages/workflows/verbs.ts";
import type { SessionVerbs } from "./flows.ts";

export type Reports = {
	/** Resolves when the index has every change of the runs that this worker made before the call. */
	flush(): Promise<void>;
};

/** Follows the runs of `harness` until `context` ends, and gives each change to `send`. */
export function reportRuns(
	harness: Harness,
	{ list }: Pick<SessionVerbs, "list">,
	send: (runs: RunView[]) => Promise<void>,
	context: Context,
): Reports {
	/** What the index has of each run. */
	const sent = new Map<string, string>();
	let last = Promise.resolve();
	let scheduled: Promise<void> | undefined;

	const report = async () => {
		scheduled = undefined;
		const texts = (await list({}, harness, context)).map((run) => [run, JSON.stringify(run)] as const);
		const changed = texts.filter(([{ key }, text]) => sent.get(key) !== text);

		if (changed.length === 0) return;
		await send(changed.map(([run]) => run));

		for (const [{ key }, text] of changed) sent.set(key, text);
	};

	const flush = () => {
		if (scheduled === undefined) {
			const next = last.then(report);

			scheduled = next;
			last = next.catch(() => undefined);
		}

		return scheduled;
	};

	const follow = () => {
		flush().catch((error: unknown) => {
			if (context.abortSignal?.aborted !== true) reportError("thermoloop: report the runs", error, BACKGROUND_CONTEXT);
		});
	};

	const commits = harness.observeCommits({
		advance(publication) {
			if (concernsRuns(publication)) follow();
		},
		end: () => undefined,
	});

	context.abortSignal?.addEventListener("abort", () => commits.detach(), { once: true });
	follow();

	return { flush };
}

/** The runs are documents of the session, and a run that the engine could not end ends with a task that no task owns. */
function concernsRuns({ changes }: CommitPublication): boolean {
	return changes.some(
		(change) =>
			(change.type === "document" && change.record.scope.kind === "session") ||
			(change.type === "task" && change.value.owner === undefined && change.value.state.status === "terminal"),
	);
}
