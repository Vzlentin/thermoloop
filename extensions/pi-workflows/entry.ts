import { join } from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { Extension, Harness } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { obj, str } from "@earendil-works/pi-schema";
import type { Entry, EntryHandles, EntryRequest } from "../../packages/harness/host/entries.ts";
import { workflows } from "../../packages/workflows/index.ts";
import { toJson } from "../../packages/workflows/text.ts";
import { ALL_VERBS, type AnyVerbName } from "../../packages/workflows/verbs.ts";
import { agentTool } from "./agent.ts";
import { CONFIG_DIR, KIT_DIR } from "./folders.ts";

/** The entry of the harness that runs the workflows in its host, and serves each verb as `workflows.<verb>`. */
export default function workflowsEntry(handles: EntryHandles): Entry {
	const opened = Promise.withResolvers<Harness>();
	const agent = agentTool(handles, opened.promise);

	const { extension, verbs } = workflows({
		durable: handles.durable,
		agentTool: agent.name,
		machine: async (folder) => ({
			env: new NodeExecutionEnv({ cwd: folder }),
			runsDir: join(handles.stateDir, "runs"),
			configDir: CONFIG_DIR,
		}),
		kitDir: KIT_DIR,
	});

	const steps: Extension = { ...extension, tools: [...(extension.tools ?? []), agent] };

	const requestOf = (verb: AnyVerbName): EntryRequest => ({
		type: `workflows.${verb}`,
		schema: obj({ type: str(), input: ALL_VERBS[verb].input }),
		passive: () => false,
		handle: async ({ input }, { signal }) =>
			toJson(
				// SAFETY: the host checked the input against the schema of the verb.
				await verbs[verb](input as never, await opened.promise, withAbortSignal(signal, BACKGROUND_CONTEXT)),
			),
	});

	return {
		extensions: [steps],
		// SAFETY: the keys of `ALL_VERBS` are the names of the verbs.
		requests: (Object.keys(ALL_VERBS) as AnyVerbName[]).map(requestOf),
		async open({ harness }) {
			// A new agent of the host copies the selection of the root conversation, so it does not see the steps. The
			// conversation of a run belongs to nobody and copies nothing.
			const root = await harness.root(BACKGROUND_CONTEXT);

			await root.configure({ extensions: { remove: [steps] } }, BACKGROUND_CONTEXT);
			opened.resolve(harness);
		},
		close: async () => {},
	};
}
