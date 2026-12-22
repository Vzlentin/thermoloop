// The workflows as Pi Roam installs them in the harness of every session: the shared extension, with the agent tool and
// the questions of this host.
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import type { Context } from "@earendil-works/pi-roam/v1";
import * as Durable from "@earendil-works/pi-roam/v1/worker";
import type { Host, Question } from "../workflows/host.ts";
import { workflows } from "../workflows/index.ts";
import type { VerbName } from "../workflows/verbs.ts";
import { AGENT_TOOL, agentTool } from "./agent.ts";
import type { VerbInput, VerbOutput } from "./contract.ts";
import type { RootCtx } from "./principal.ts";
import { questionsOf } from "./questions.ts";
import type { Sources } from "./sources.ts";

/** The verbs over the harness of a session. */
export type SessionVerbs = {
	readonly [V in VerbName]: (input: VerbInput<V>, harness: Durable.Harness, context: Context) => Promise<VerbOutput<V>>;
};

/** The shared workflows, with the types of the pi-durable of Pi Roam. */
export type SharedFlows = {
	readonly extension: Durable.Extension;
	readonly verbs: SessionVerbs;
	failQuestion(
		question: Pick<Question, "run" | "id">,
		why: string,
		harness: Durable.Harness,
		context: Context,
	): Promise<void>;
};

export type Flows = Pick<SharedFlows, "extension" | "verbs"> & {
	/** Raises the open questions again that lost their requests while the session was in the archive. */
	recheckQuestions(harness: Durable.Harness, ctx: RootCtx): Promise<void>;
};

export function flowsOf(sources: Sources): Flows {
	const questions = questionsOf(sources, () => shared);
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
	const shared = workflows(host as unknown as Host) as unknown as SharedFlows;
	const { extension, verbs } = shared;

	return {
		verbs,
		recheckQuestions: questions.recheck,
		extension: {
			...extension,
			tools: [...(extension.tools ?? []), agentTool(sources)],
			tasks: [...(extension.tasks ?? []), questions.task],
		},
	};
}
