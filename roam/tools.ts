// The five verbs as tools of the agents, behind code mode.
import { agentTool, type Context, type JsonValue } from "@earendil-works/pi-roam/v1";
import { conversationKey, type ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { chord, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { answered, type CodeModeTool } from "@earendil-works/pi-roam/v1/worker/harness";
import type { VerbName } from "../workflows/verbs.ts";
import { Runs, schemasOf, type VerbInput, type VerbOutput, WorkflowsKind } from "./contract.ts";
import type { RootCtx } from "./principal.ts";
import { showRun } from "./run-entry.ts";
import type { Sources } from "./sources.ts";

export const DESCRIPTION =
	"Workflow runs: durable scripts whose steps are agents, commands and questions to a person. Each run has a session of its own.";

const DESCRIPTIONS: Readonly<Record<VerbName, string>> = {
	start:
		"Starts a run of a workflow of the project or of the kit, in a new session next to yours, and answers at once. " +
		"The same `key` gives the same run, so repeat a start with its key. The agents of the run use your model, unless " +
		"the config gives a role another one. The run works on the machine that your bash works on, so you need bash, and " +
		"`cwd` is a folder of that machine. The person sees the run live in this chat, with its result. When the run asks a " +
		"question or ends, a message comes to this chat: do not wait for it with `show`. An agent of a run gets no message, " +
		"and waits with `show`.",
	list: "Lists the runs of this Pi, the newest first.",
	show:
		"Shows a run with its steps and its log. With `wait`, it answers once the run ends or asks a question, or after that " +
		"many milliseconds. Outside a run, a run that you started sends a message to this chat when it asks or ends, so " +
		"you need not wait.",
	answer:
		"Answers the open question of a run. `question` is the `question.id` of the run. A run does not take the answer of its own agents.",
	stop: "Stops a run, with the agents and the commands that it runs.",
};

export function verbTools(sources: Sources): readonly CodeModeTool[] {
	const runs = (ctx: RootCtx) => ctx.get(Runs, { workspace: sources.runtime.value.session });

	return [
		verbTool("start", "safe", async (request, api, context) => {
			const model = await ownModel(api, context);
			const shell = await ownShell(sources, api, context);

			const start = {
				request,
				...(model === undefined ? {} : { model }),
				...(shell === undefined ? {} : { shell }),
			};

			const { run, session } = await chord(async (ctx) => {
				const all = await runs(ctx);

				return { run: await all.start(start, ctx), session: await all.sessionOf({ key: request.key }, ctx) };
			}, context);

			// The harness is open while one of its tools runs.
			if (session !== null)
				await showRun(sources.settings, sources.harness.value!.durable, { key: run.key, session }, context);

			return run;
		}),
		verbTool("list", "safe", (input, _api, context) =>
			chord(async (ctx) => (await runs(ctx)).list(input, ctx), context),
		),
		verbTool("show", "safe", (input, _api, context) =>
			chord(async (ctx) => (await runs(ctx)).show(input, ctx), context),
		),
		// A repeat after a restart would report that the question is not open.
		verbTool("answer", "unsafe", (input, _api, context) =>
			chord(async (ctx) => (await runs(ctx)).answer(input, ctx), context),
		),
		verbTool("stop", "safe", (input, _api, context) =>
			chord(async (ctx) => (await runs(ctx)).stop(input, ctx), context),
		),
	];
}

function verbTool<V extends VerbName>(
	verb: V,
	replay: "safe" | "unsafe",
	call: (input: VerbInput<V>, api: ToolExecutionApi, context: Context) => Promise<VerbOutput<V>>,
): CodeModeTool {
	const { input, output } = schemasOf(verb);

	return {
		name: agentTool(WorkflowsKind.name, verb),
		description: DESCRIPTIONS[verb],
		parameters: input,
		structuredOutputSchema: output,
		replay,
		// SAFETY: the harness checked the arguments against the schema, and the views are JSON.
		execute: async (args, api, context) =>
			answered((await call(args as VerbInput<V>, api, context)) as unknown as JsonValue),
	};
}

/** The machine that the bash of the calling agent works on. */
async function ownShell({ harness }: Sources, api: ToolExecutionApi, context: Context): Promise<string | undefined> {
	const { tools } = await api.agent(context);

	if (!tools.some(({ name }) => name === "bash")) return undefined;

	// The harness is open while one of its tools runs.
	return (await harness.value!.location(conversationKey(api.conversationId), context))?.machine;
}

/** The model that the calling agent runs on. */
async function ownModel(api: ToolExecutionApi, context: Context): Promise<ModelChoice | undefined> {
	const { model, thinkingLevel } = await api.agent(context);

	// SAFETY: the harness names each provider by the id of its thing.
	return model === undefined
		? undefined
		: ({ provider: model.provider, model: model.modelId, thinking: thinkingLevel } as ModelChoice);
}
