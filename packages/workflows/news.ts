// What the chat that started a run hears of it. A host decides how a message gets there, and that it comes once.
import { goesOn, outcomeOf } from "./outcome.ts";
import type { RunView } from "./verbs.ts";

export type News = { readonly what: "question"; readonly id: number; readonly text: string } | { readonly what: "end" };

/** What a chat that knows the run as `before` must hear of `run`. */
export function newsOf(before: RunView | undefined, run: RunView): News[] {
	const news: News[] = [];
	const { question } = run;

	if (question !== undefined && question.id !== before?.question?.id) news.push({ what: "question", ...question });

	if (!goesOn(run) && (before === undefined || goesOn(before))) news.push({ what: "end" });

	return news;
}

/** `ship slug-truncate is done`: how a run is, in words. */
export function headOf(run: RunView): string {
	const { kind, status } = outcomeOf(run);

	const words = {
		open: run.state === "waiting" ? "asks a question" : "runs",
		good: "is done",
		short: `ended without success: ${status}`,
		failed: "failed",
		stopped: "was stopped",
	};

	return `${run.workflow} ${run.key} ${words[kind]}`;
}

/** What the agent of the chat gets with a question. `how` says how to answer there. */
export function questionText(
	{ key, workflow }: RunView,
	{ id, text }: Pick<Extract<News, { what: "question" }>, "id" | "text">,
	how: string,
): string {
	return `Workflow run ${key} (${workflow}) asks question ${id}:\n${text}\n\nAnswer what the person or the repository already settled, and ask the person the rest. ${how}`;
}
