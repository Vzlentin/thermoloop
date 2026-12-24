// The five verbs and a new card of the board as tools of the agents, behind code mode.
import { agentTool, type Context, type JsonValue, obj } from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey, type ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { chord, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	type CodeModeTool,
	defineTool,
	getThingWith,
	type HarnessPart,
	type HeldThing,
	WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";
import type { VerbName } from "../../../packages/workflows/verbs.ts";
import {
	BoardKind,
	NewCard,
	RunEntry,
	Runs,
	schemasOf,
	type VerbInput,
	type VerbOutput,
	WorkflowsKind,
} from "../contract.ts";
import type { RootCtx } from "../principal.ts";
import { type Sources, settingsOf } from "./sources.ts";

export const DESCRIPTION =
	"Workflow runs: durable scripts whose steps are agents, commands and questions to a person. Each run has a session of its own.";

const DESCRIPTIONS: Readonly<Record<VerbName, string>> = {
	start:
		"Starts a run of a workflow of the project or of the kit, in a session of its own, and answers at once. " +
		"The same `key` gives the same run, so repeat a start with its key. The agents of the run use your model, unless " +
		"the config gives a role another one. The run works on the machine that your bash works on, so you need bash, and " +
		"`cwd` is a folder of that machine. This chat shows the person one live line of the run, which opens its page with " +
		"its result. When the run asks a question or ends, a message comes to this chat: do not wait for it with `show`. An agent of a run gets no message, " +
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

			const run = await chord(async (ctx) => (await runs(ctx)).start(start, ctx), context);

			await showRun(sources, run.key, context);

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

/** The one tool of the board, for an agent that may add a card. */
export function addsCard(board: HeldThing<typeof BoardKind> | undefined): HarnessPart {
	if (board?.granted.has("addCard") !== true) return {};

	return {
		description: "The board of the person, with the work to do.",
		tools: [
			defineTool({
				name: agentTool(BoardKind.name, "add"),
				description:
					"Adds a card to To do on the board. Use it only when the person asks for a card. A run can get `title` and " +
					`\`text\` as its task, so \`text\` says what must be true when the work is done. \`project\` is the id of a project, the ${WORKSPACE_FROM}. ` +
					"Leave it out when the person names none.",
				parameters: NewCard,
				structuredOutputSchema: obj({}),
				execute: async (card, _api, context) => {
					await chord(
						async (ctx) => (await getThingWith(BoardKind, board.thing, "addCard", ctx)).add(card, ctx),
						context,
					);

					return answered({});
				},
			}),
		],
	};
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

/** Writes the line of a run in the main conversation, one time per key. It starts no turn, and the model does not get it. */
async function showRun(sources: Sources, key: string, context: Context): Promise<void> {
	const { main } = await settingsOf(sources, context);
	// The harness is open while one of its tools runs.
	const conversation = await sources.harness.value!.durable.conversation(conversationId(main), context);

	if (conversation === undefined) throw new Error("the session has no main conversation");
	await conversation.submit(
		{ type: "write", requestId: `thermoloop:run:${key}`, entry: { kind: RunEntry.kind, data: { key } } },
		context,
	);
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
