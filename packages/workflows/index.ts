import type { Context } from "@earendil-works/chord/context";
import type { Extension, Harness } from "@earendil-works/pi-durable";
import { verbsOf } from "./control/control.ts";
import { runTool } from "./engine/engine.ts";
import type { Host, Question } from "./host.ts";
import { defineRecords, endQuestion } from "./run/record.ts";
import { stepTools } from "./steps/steps.ts";
import type { Verbs } from "./verbs.ts";

export type Workflows = {
	/** What the host installs in its registry, beside its agent tool and code mode. */
	readonly extension: Extension;
	/** What the doors of the host call. */
	readonly verbs: Verbs;
	/** Ends an open question that gets no answer: its step fails with `why`. For the host alone, which showed it. */
	failQuestion(question: Pick<Question, "run" | "id">, why: string, harness: Harness, context: Context): Promise<void>;
};

/** The workflows of a host. */
export function workflows(host: Host): Workflows {
	const records = defineRecords(host.durable);
	const { tools, wraps } = stepTools(host, records);

	return {
		extension: host.durable.defineExtension({
			name: "workflows",
			namespace: { name: "workflow", description: "The steps of a workflow run. Only the engine calls them." },
			tools: [runTool(host, records), ...tools],
			wraps,
		}),
		verbs: verbsOf(host, records),
		failQuestion: (question, why, harness, context) => endQuestion(records, harness, question, { error: why }, context),
	};
}
