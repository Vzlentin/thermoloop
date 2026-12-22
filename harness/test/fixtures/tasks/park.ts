/** An entry with a task that sleeps on a signal that never comes, for at most `ms` milliseconds when it has them. */
import type { EntryHandles } from "../../../host/entries.ts";

export default function parkEntry({ durable }: Pick<EntryHandles, "durable">) {
	const Never = durable.defineSignal({ name: "fixture.never", version: 1, schema: {} });

	const Park = durable.defineTask<{ ms?: number }, { phase: "sleep" | "done" }, null>({
		name: "fixture.park",
		version: 1,
		initial: () => ({ phase: "sleep" }),
		phases: {
			sleep: ({ input }, runtime, context) =>
				runtime.commit(
					() => ({
						status: "sleeping",
						signals: [Never.key("go")],
						...(input.ms === undefined ? {} : { until: runtime.now() + input.ms }),
						checkpoint: { phase: "done" },
					}),
					context,
				),
			done: (_task, runtime, context) =>
				runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context),
		},
		abort: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});

	return { extensions: [], tasks: [Park], close: async () => {} };
}
