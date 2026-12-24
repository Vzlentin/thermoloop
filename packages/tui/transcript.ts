import type { Mark } from "./marks.ts";
import type { Shown, TranscriptMessage } from "./view.ts";

/** One committed or live tool call inside an activity group. */
export interface ActivityToolItem {
	readonly name: string;
	/** The command of the call on one line, such as the command of `bash` or the path of `read`. */
	readonly command: string;
	readonly mark: Mark;
	/** The whole output of the call. */
	readonly output: string;
}

/**
 * All thinking and tool activity of one turn: its committed thoughts and its tool calls in order. While `live` is
 * true, the turn is in progress and `liveThinking` holds the thinking that streams now.
 */
export interface ActivityGroupBlock {
	readonly kind: "activity";
	readonly thoughts: readonly string[];
	readonly tools: readonly ActivityToolItem[];
	readonly live: boolean;
	readonly liveThinking?: string;
}

/** One text of the assistant, which the transcript shows as live Markdown. */
export interface AssistantTextBlock {
	readonly kind: "message";
	readonly role: "assistant";
	readonly markdown: string;
}

/** One block of the transcript, in the order the screen shows it. */
export type TranscriptBlock =
	| { readonly kind: "message"; readonly role: "user"; readonly markdown: string }
	| AssistantTextBlock
	| ActivityGroupBlock
	| { readonly kind: "note"; readonly tone: "muted" | "error"; readonly text: string }
	/** The user inputs that wait for their turn, one muted line each. */
	| { readonly kind: "queued"; readonly texts: readonly string[] };

/** The mark of a live tool call: done, or still working. */
function toolMark(status: string): Mark {
	return status === "done" ? "done" : "working";
}

/** A committed tool result: its call, its whole output, and whether it failed. */
function committedTool(message: TranscriptMessage): ActivityToolItem {
	return {
		name: message.tool?.name ?? "tool",
		command: message.tool?.command ?? "",
		mark: message.isError === true ? "failed" : "done",
		output: message.markdown,
	};
}

/** A turn: every assistant text, thinking block, and tool call between two user messages. */
interface Turn {
	readonly thoughts: string[];
	readonly tools: ActivityToolItem[];
	readonly texts: string[];
	/** The call IDs of the committed tool results, whose live slots the turn does not show again. */
	readonly callIds: Set<string>;
}

function emptyTurn(): Turn {
	return { thoughts: [], tools: [], texts: [], callIds: new Set() };
}

function textBlock(markdown: string): AssistantTextBlock {
	return { kind: "message", role: "assistant", markdown };
}

/**
 * The blocks of one settled turn: one summary of all its thinking and tool calls, then its assistant texts in
 * order. The summary leads the turn so that intermediate texts do not split the turn into several groups.
 */
function settledTurnBlocks(turn: Turn): TranscriptBlock[] {
	const texts = turn.texts.map(textBlock);

	if (turn.thoughts.length === 0 && turn.tools.length === 0) return texts;

	return [{ kind: "activity", thoughts: turn.thoughts, tools: turn.tools, live: false }, ...texts];
}

/**
 * The blocks of the last turn: its committed texts, then one live activity block for the whole turn, then the
 * streaming answer. The live block stays at the bottom, next to the composer.
 */
function lastTurnBlocks(turn: Turn, shown: Shown): TranscriptBlock[] {
	for (const tool of shown.tools) {
		if (turn.callIds.has(tool.callId)) continue;

		turn.tools.push({ name: tool.name, command: tool.command, mark: toolMark(tool.status), output: tool.output });
	}

	const { streaming } = shown;
	const thinking = streaming !== undefined && streaming.thinking.length > 0 ? streaming.thinking : undefined;
	const answer = streaming !== undefined && streaming.markdown.length > 0 ? [textBlock(streaming.markdown)] : [];

	if (!shown.busy) {
		if (thinking !== undefined) turn.thoughts.push(thinking);

		return [...settledTurnBlocks(turn), ...answer];
	}

	return [
		...turn.texts.map(textBlock),
		{
			kind: "activity",
			thoughts: turn.thoughts,
			tools: turn.tools,
			live: true,
			...(thinking === undefined ? {} : { liveThinking: thinking }),
		},
		...answer,
	];
}

/** The note of a run that ended without an answer: a stop is no failure. */
function failureNote(failure: NonNullable<Shown["failure"]>): TranscriptBlock {
	if (failure.reason === "aborted") return { kind: "note", tone: "muted", text: "Interrupted" };
	const detail = failure.detail === undefined ? "" : `: ${failure.detail}`;

	return { kind: "note", tone: "error", text: `Run failed: ${failure.reason}${detail}` };
}

/**
 * The transcript blocks of a conversation: user messages, one activity group per turn (thinking and tool calls), the
 * answers, the queued inputs and the failure of the last run.
 */
export function transcriptBlocks(shown: Shown): TranscriptBlock[] {
	const blocks: TranscriptBlock[] = [];
	let turn = emptyTurn();

	for (const message of shown.messages) {
		if (message.role === "user") {
			blocks.push(...settledTurnBlocks(turn), { kind: "message", role: "user", markdown: message.markdown });
			turn = emptyTurn();
			continue;
		}

		if (message.role === "tool") {
			turn.tools.push(committedTool(message));

			if (message.tool !== undefined) turn.callIds.add(message.tool.callId);
			continue;
		}

		if (message.thinking !== undefined) turn.thoughts.push(message.thinking);

		if (message.markdown.length > 0) turn.texts.push(message.markdown);
	}

	blocks.push(...lastTurnBlocks(turn, shown));

	if (shown.queued.length > 0) blocks.push({ kind: "queued", texts: shown.queued });

	if (shown.failure !== undefined) blocks.push(failureNote(shown.failure));

	return blocks;
}
