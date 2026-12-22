// Tells the chat whose agent started a run that the run asks a question or ended, with a message that starts a turn.
import { agentTool, type SessionId, Workspace, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { RunView } from "../workflows/verbs.ts";
import { reportOf, WorkflowsKind } from "./contract.ts";
import { thermoloopPlugin } from "./plugin.ts";
import type { RootCtx } from "./principal.ts";

/** One message. `id` is the same at each report of the same change, so Pi Roam places it once. */
export type News = { readonly id: string; readonly text: string };

const ENDED: readonly RunView["state"][] = ["completed", "failed", "stopped"];

/** What changed from `before` to `run` that the chat must know. `session` is the session of the run. */
export function newsOf(session: SessionId, before: RunView | undefined, run: RunView): News[] {
	const news: News[] = [];
	const { question } = run;

	if (question !== undefined && question.id !== before?.question?.id) {
		news.push({ id: `thermoloop:${session}:${run.key}:question:${question.id}`, text: questionText(run, question) });
	}

	if (ENDED.includes(run.state) && (before === undefined || !ENDED.includes(before.state))) {
		news.push({ id: `thermoloop:${session}:${run.key}:end`, text: endText(run) });
	}

	return news;
}

/** Sends `news` to the main conversation of `from`, as the server, when `from` is a session. */
export async function tell(
	runtime: { readonly value: ServerRuntime },
	from: WorkspaceId,
	news: readonly News[],
	ctx: RootCtx,
): Promise<void> {
	await runtime.value.host.root(async (root) => {
		const { kind } = (await root.get(Workspace, { workspace: from })).info.value;

		if (kind !== SessionWorkspace.name) return;
		const control = await root.get(SessionControl, { session: from as SessionId });

		for (const { id, text } of news) {
			await control.send(
				{ text, author: { kind: "plugin", plugin: thermoloopPlugin.name, name: "Workflows" }, requestId: id },
				root,
			);
		}
	}, ctx);
}

function questionText({ key, workflow }: RunView, { id, text }: { id: number; text: string }): string {
	const call = `${agentTool(WorkflowsKind.name, "answer")}(${JSON.stringify({ key, question: id, text: "<the words of the person>" })})`;

	return `Workflow run ${key} (${workflow}) asks question ${id}:\n${text}\n\nShow the question to the person. The person can also answer it on its card in the Inbox. Give the words of the person with: ${call}`;
}

function endText(run: RunView): string {
	const { key, workflow, state, title, exit, error } = run;
	const status = exit === undefined ? "" : `, exit ${exit}`;
	const outcome = state === "completed" ? reportOf(run.result) : state === "failed" ? [error ?? "no reason"] : [];

	return [`Workflow run ${key} (${workflow}) ${state}${status}: ${title}`, ...outcome].join("\n");
}
