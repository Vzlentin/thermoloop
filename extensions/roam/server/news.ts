// Tells the chat whose agent started a run that the run asks a question or ended, with a message that starts a turn.
import { agentTool, type Context, type SessionId, Workspace, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { headOf, type News, questionText } from "../../../packages/workflows/news.ts";
import { outcomeOf } from "../../../packages/workflows/outcome.ts";
import type { RunView } from "../../../packages/workflows/verbs.ts";
import { BoardKind, CHAT_FIRST_MINUTES, NewsEntry, WorkflowsKind } from "../contract.ts";
import { thermoloopPlugin } from "../plugin.ts";
import { again } from "./again.ts";

type Runtime = { readonly value: Pick<ServerRuntime, "host"> };

/**
 * Sends the `news` of `run`, which lives in `session`, to the main conversation of `from`, as the server, when `from` is
 * a session. After a closed link it sends all of them again, and Pi Roam places each one once by its id.
 */
export function tell(
	runtime: Runtime,
	from: WorkspaceId,
	session: SessionId,
	run: RunView,
	news: readonly News[],
	context: Context,
): Promise<void> {
	return again(() => send(runtime, from, session, run, news, context), context);
}

async function send(
	runtime: Runtime,
	from: WorkspaceId,
	session: SessionId,
	run: RunView,
	news: readonly News[],
	context: Context,
): Promise<void> {
	await runtime.value.host.root(async (root) => {
		const { kind } = (await root.get(Workspace, { workspace: from })).info.value;

		if (kind !== SessionWorkspace.name) return;
		// SAFETY: the place is a session, by its kind.
		const control = await root.get(SessionControl, { session: from as SessionId });

		for (const each of news) {
			const of = `thermoloop:${session}:${run.key}`;

			await control.send(
				{
					text: each.what === "question" ? questionText(run, each, howToAnswer(run.key, each.id)) : endText(run),
					author: { kind: "plugin", plugin: thermoloopPlugin.name, name: "Workflows" },
					entry: { kind: NewsEntry.kind, data: { title: run.title, what: each.what } },
					requestId: each.what === "question" ? `${of}:question:${each.id}` : `${of}:end`,
				},
				root,
			);
		}
	}, context);
}

function howToAnswer(key: string, question: number): string {
	const answer = `${agentTool(WorkflowsKind.name, "answer")}(${JSON.stringify({ key, question, text: "<the answer>" })})`;
	const ask = `${agentTool(BoardKind.name, "ask")}(${JSON.stringify({ run: key, question })})`;

	return `You have this question before the person. Answer it with: ${answer}\nWhen it is his to decide, give it to him with: ${ask}\nHe then answers it on the page of the run or in the Inbox. After ${CHAT_FIRST_MINUTES} minutes without either, he gets it by itself.`;
}

const SEEN =
	"This chat shows the person one line of the run, which opens its page with this result. Do not repeat the result: say in a sentence or two what it means for what they asked, and what comes next. When a card of the board follows the run, say on the card what you do next, or what the person has to do.";

function endText(run: RunView): string {
	const { error, report } = outcomeOf(run);

	return [`Workflow run ${headOf(run)}: ${run.title}`, ...(error === undefined ? report : [error]), "", SEEN].join(
		"\n",
	);
}
