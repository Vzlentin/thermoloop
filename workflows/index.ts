import type { Extension } from "@earendil-works/pi-durable";
import { agentWrap } from "./agent.ts";
import { shTool } from "./command.ts";
import { runTool } from "./engine.ts";
import type { Host } from "./host.ts";
import { inputTool } from "./question.ts";
import { defineRecords } from "./record.ts";
import { verbsOf } from "./runs.ts";
import { sleepTool } from "./sleep.ts";
import type { Verbs } from "./verbs.ts";

/**
 * The workflows of a host: the extension that it installs in its registry, beside its agent tool and code mode, and the
 * verbs that its doors call.
 */
export function workflows(host: Host): { readonly extension: Extension; readonly verbs: Verbs } {
	const records = defineRecords(host.durable);

	return {
		extension: host.durable.defineExtension({
			name: "workflows",
			namespace: { name: "workflow", description: "The steps of a workflow run. Only the engine calls them." },
			tools: [runTool(host, records), shTool(host), sleepTool(host), inputTool(host, records)],
			wraps: [agentWrap(host, records)],
		}),
		verbs: verbsOf(host, records),
	};
}
