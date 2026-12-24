import { realpath } from "node:fs/promises";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { compile, obj, opt, type Static } from "@earendil-works/pi-schema";
import { Box, Text } from "@earendil-works/pi-tui";
import { requireNode } from "../../packages/harness/protocol/node.ts";
import { headOf } from "../../packages/workflows/news.ts";
import {
	type RunDetail,
	type RunView,
	type StartRequest,
	VERBS,
	type VerbName,
} from "../../packages/workflows/verbs.ts";
import { withBin } from "../pi-agents/bin-path.ts";
import { inheritedModel } from "../pi-agents/index.ts";
import { openConversation } from "../pi-agents/open.ts";
import { Typing } from "../pi-agents/typing.ts";
import { ChatRuns, endLines, GIVEN, Given } from "./chat-runs.ts";
import { agentsOf } from "./cli/agents.ts";
import { runLine, stepLines } from "./cli/print.ts";
import { harnessDoor } from "./door.ts";

/** One optional field for each verb, with the input schema of that verb. A call gives exactly one. */
const Parameters = obj({
	start: opt(VERBS.start.input),
	list: opt(VERBS.list.input),
	show: opt(VERBS.show.input),
	answer: opt(VERBS.answer.input),
	stop: opt(VERBS.stop.input),
});

const Call = compile(Parameters);

// SAFETY: the keys of `VERBS` are the names of the verbs.
const VERB_NAMES = Object.keys(VERBS) as VerbName[];

const DESCRIPTION = `Start and follow workflow runs of this project. Give exactly one of ${VERB_NAMES.join(", ")}.
- start: a new run of \`workflow\` under a \`key\` that you make up. The same key gives the same run. It answers at once. When the run ends or asks a question, a message comes to this chat.
- list: the runs of all folders, newest first, each with the \`folder\` that started it. show: one run, with its steps and its log.
- answer: the open question of a run, with the words of the person.
- stop: ends a run.`;

/** The Pi extension of the workflows: the `workflow` tool, `/workflows`, and the runs that come back to their chat. */
export default function workflowsExtension(pi: ExtensionAPI): void {
	requireNode();
	process.env.PATH = withBin(import.meta.url, process.env.PATH);
	let chat: ChatRuns | undefined;
	const typing = new Typing();

	const end = (): void => {
		chat?.close();
		chat = undefined;
		typing.end();
	};

	pi.on("session_start", (_event, ctx) => {
		end();
		typing.begin(ctx);
		chat = new ChatRuns(pi, ctx, typing);
	});
	pi.on("session_shutdown", end);
	pi.on("input", () => typing.input());
	pi.on("agent_start", () => typing.start());
	pi.on("agent_settled", () => typing.settle());

	pi.registerTool({
		name: "workflow",
		label: "Workflow",
		description: DESCRIPTION,
		parameters: Parameters,
		async execute(_id, params: Static<typeof Parameters>, _signal, _onUpdate, ctx) {
			const verb = verbOf(params);
			const input = params.start === undefined ? params[verb] : startOf(params.start, pi, ctx);
			// SAFETY: Pi checked the input of the verb against its schema.
			const output = await harnessDoor.call(verb, input as never);

			if (params.start !== undefined) chat?.start(params.start.key);

			return { content: [{ type: "text", text: JSON.stringify(output) }], details: output };
		},
		// While the model writes the call, its arguments can be partial.
		renderCall: (args, theme) =>
			new Text(theme.fg("toolTitle", theme.bold(Call.check(args) ? callLine(args) : "workflow")), 0, 0),
		renderResult({ content, details }, _options, theme, { args, isError }) {
			const [text = ""] = content.flatMap((part) => (part.type === "text" ? [part.text] : []));

			if (isError || !Call.check(args)) return new Text(theme.fg("error", text.split("\n")[0] ?? ""), 0, 0);

			return new Text(theme.fg("muted", resultLine(verbOf(args), details)), 0, 0);
		},
	});

	pi.registerMessageRenderer(GIVEN, ({ details }, { outputPad }, theme) => {
		if (!Given.check(details) || details.shown === undefined) return undefined;
		const [head = "", ...rest] = details.shown;
		const box = new Box(outputPad, 1, (text) => theme.bg("customMessageBg", text));

		box.addChild(new Text([theme.fg("customMessageLabel", theme.bold(head)), ...rest].join("\n"), 0, 0));

		return box;
	});

	pi.registerCommand("workflows", {
		description: "Show the workflow runs of this project, and open an agent of one",
		async handler(_args, ctx) {
			const here = await realpath(ctx.cwd);

			const runs = (await harnessDoor.call("list", {})).filter(
				({ parent, folder }) => parent === undefined && folder === here,
			);

			if (runs.length === 0) {
				ctx.ui.notify("No workflow runs in this project", "info");

				return;
			}

			const keys = new Map(runs.map((run) => [runLine(run), run.key]));
			const chosen = await ctx.ui.select("Workflow runs of this project", [...keys.keys()]);
			const key = chosen === undefined ? undefined : keys.get(chosen);

			if (key === undefined) return;
			const detail = await harnessDoor.call("show", { key });
			const agents = await agentsOf(harnessDoor, detail);

			ctx.ui.notify([...stepLines(detail), ...(await endLines(detail.run))].join("\n"), "info");

			if (agents.length === 0) return;

			const options = agents.map(({ title, state }) => `${title}  ${state}`);
			const agent = agents[options.indexOf((await ctx.ui.select("Open an agent", options)) ?? "")];

			if (agent !== undefined) await openConversation(ctx, agent.handle, agent.title);
		},
	});
}

/** The one verb that a call of the tool gives. */
function verbOf(params: Static<typeof Parameters>): VerbName {
	const verbs = VERB_NAMES.filter((verb) => params[verb] !== undefined);
	const [verb] = verbs;

	if (verb === undefined || verbs.length > 1) throw new Error(`give exactly one of ${VERB_NAMES.join(", ")}`);

	return verb;
}

/** What a call of the tool does, in words: `start ship slug-truncate`. */
function callLine(params: Static<typeof Parameters>): string {
	const { start, show, answer, stop } = params;

	if (start !== undefined) return `start ${start.workflow} ${start.key}`;

	if (answer !== undefined) return `answer ${answer.key}`;
	const key = (show ?? stop)?.key;

	return key === undefined ? "list the workflow runs" : `${show === undefined ? "stop" : "show"} ${key}`;
}

/** What the tool gave, in words: `ship slug-truncate runs`. */
function resultLine(verb: VerbName, details: unknown): string {
	if (verb === "list") {
		// SAFETY: the details of a call are the output of its verb.
		return `${(details as RunView[]).length} workflow runs`;
	}

	// SAFETY: as above.
	return headOf(verb === "show" ? (details as RunDetail).run : (details as RunView));
}

/** `start` with the model and thinking level of the chat as its caller, in place of a caller that the agent gave. */
function startOf({ caller: _given, ...start }: StartRequest, pi: ExtensionAPI, ctx: ExtensionContext): StartRequest {
	const { provider, model, thinking } = inheritedModel(pi, ctx);

	return provider === undefined || model === undefined
		? start
		: { ...start, caller: { model: `${provider}/${model}`, thinking } };
}
