// The workflows as Pi Roam installs them in the harness of every session: the shared extension, with the agent tool and
// the questions of this host.
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import type { Context } from "@earendil-works/p4/v1";
import * as Durable from "@earendil-works/p4/v1/worker";
import type { Host } from "../workflows/host.ts";
import { workflows } from "../workflows/index.ts";
import type { VerbName } from "../workflows/verbs.ts";
import { AGENT_TOOL, agentTool } from "./agent.ts";
import type { VerbInput, VerbOutput } from "./contract.ts";
import { questionsOf } from "./questions.ts";
import type { Sources } from "./sources.ts";

/** The verbs over the harness of a session. */
export type SessionVerbs = {
	readonly [V in VerbName]: (input: VerbInput<V>, harness: Durable.Harness, context: Context) => Promise<VerbOutput<V>>;
};

export type Flows = { readonly extension: Durable.Extension; readonly verbs: SessionVerbs };

export function flowsOf(sources: Sources): Flows {
	const questions = questionsOf(sources, () => verbs);
	const plugin = dirname(pluginFile("plugin.json"));

	const host = {
		durable: Durable,
		agentTool: AGENT_TOOL,
		runsDir: join(sources.runtime.value.dir, "runs"),
		configDir: join(homedir(), ".config", "workflows"),
		kitDir: join(plugin, "..", "kit"),
		showQuestion: questions.show,
		hideQuestion: questions.hide,
	};

	// SAFETY: the workflows and Pi Roam each have a copy of pi-durable with the same types. TypeScript tells the private
	// marks of the two copies apart, and the module that runs is the one of Pi Roam on both sides.
	const shared = workflows(host as unknown as Host);
	const extension = shared.extension as unknown as Durable.Extension;
	const verbs = shared.verbs as unknown as SessionVerbs;

	return {
		verbs,
		extension: {
			...extension,
			tools: [...(extension.tools ?? []), agentTool(sources)],
			tasks: [...(extension.tasks ?? []), questions.task],
		},
	};
}
