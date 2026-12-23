// Tells the chat whose agent started a run that the run asks a question or ended, with a message that starts a turn.
import { setTimeout } from "node:timers/promises";
import { agentTool, isChordError, type SessionId, Workspace, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { RunView } from "../workflows/verbs.ts";
import { goesOn, type Headline, NewsEntry, reportOf, WorkflowsKind } from "./contract.ts";
import { thermoloopPlugin } from "./plugin.ts";
import type { RootCtx } from "./principal.ts";

/** One message. `id` is the same at each report of the same change, so Pi Roam places it once. */
export type News = {
	readonly id: string;
	/** For the agent. */
	readonly text: string;
	/** For people. */
	readonly shown: Headline;
};

/** What changed from `before` to `run` that the chat must know. `session` is the session of the run. */
export function newsOf(session: SessionId, before: RunView | undefined, run: RunView): News[] {
	const news: News[] = [];
	const { question, title } = run;

	if (question !== undefined && question.id !== before?.question?.id) {
		news.push({
			id: `thermoloop:${session}:${run.key}:question:${question.id}`,
			text: questionText(run, question),
			shown: { title, what: "question" },
		});
	}

	if (!goesOn(run) && (before === undefined || goesOn(before))) {
		news.push({
			id: `thermoloop:${session}:${run.key}:end`,
			text: endText(run),
			shown: { title, what: "end" },
		});
	}

	return news;
}

/** How often `tell` sends again when the link to the session closes, and its first pause, which doubles. */
const TRIES = 6;
const PAUSE_MS = 100;

/**
 * Sends `news` to the main conversation of `from`, as the server, when `from` is a session. The process of an idle
 * session can end while a message is on its way, so a closed link sends all of them again, to the next process.
 */
export async function tell(
	runtime: { readonly value: Pick<ServerRuntime, "host"> },
	from: WorkspaceId,
	news: readonly News[],
	ctx: RootCtx,
): Promise<void> {
	for (let tries = 1; ; tries++) {
		try {
			return await send(runtime, from, news, ctx);
		} catch (error) {
			if (!isChordError(error, "unavailable") || tries === TRIES) throw error;
			await setTimeout(PAUSE_MS * 2 ** (tries - 1), undefined, { signal: ctx.abortSignal });
		}
	}
}

async function send(
	runtime: { readonly value: Pick<ServerRuntime, "host"> },
	from: WorkspaceId,
	news: readonly News[],
	ctx: RootCtx,
): Promise<void> {
	await runtime.value.host.root(async (root) => {
		const { kind } = (await root.get(Workspace, { workspace: from })).info.value;

		if (kind !== SessionWorkspace.name) return;
		const control = await root.get(SessionControl, { session: from as SessionId });

		for (const { id, text, shown } of news) {
			await control.send(
				{
					text,
					author: { kind: "plugin", plugin: thermoloopPlugin.name, name: "Workflows" },
					entry: { kind: NewsEntry.kind, data: shown },
					requestId: id,
				},
				root,
			);
		}
	}, ctx);
}

function questionText({ key, workflow }: RunView, { id, text }: { id: number; text: string }): string {
	const call = `${agentTool(WorkflowsKind.name, "answer")}(${JSON.stringify({ key, question: id, text: "<the words of the person>" })})`;

	return `Workflow run ${key} (${workflow}) asks question ${id}:\n${text}\n\nShow the question to the person. The person can also answer it on the page of the run, and in the Inbox. Give the words of the person with: ${call}`;
}

const SEEN =
	"This chat shows the person one line of the run, which opens its page with this result. Do not repeat the result: say in a sentence or two what it means for what they asked, and what comes next.";

function endText(run: RunView): string {
	const { key, workflow, state, title, exit, error } = run;
	const status = exit === undefined ? "" : `, exit ${exit}`;
	const outcome = state === "completed" ? reportOf(run.result) : state === "failed" ? [error ?? "no reason"] : [];

	return [`Workflow run ${key} (${workflow}) ${state}${status}: ${title}`, ...outcome, "", SEEN].join("\n");
}
