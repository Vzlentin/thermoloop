import type { Message } from "@earendil-works/pi-ai";
import type { AgentState, ConversationView, InboxState, LiveState } from "@earendil-works/pi-durable";

/** The arguments of a tool call. */
type Arguments = Readonly<Record<string, unknown>>;

/** The tool call that a tool message answers: the tool, and the command of the call. */
interface ToolCallView {
	readonly name: string;
	readonly command: string;
	readonly callId: string;
}

/** One committed message of the conversation. */
export interface TranscriptMessage {
	readonly role: "user" | "assistant" | "tool";
	/** The text of the message; the whole output for a tool message. */
	readonly markdown: string;
	readonly thinking?: string;
	/** The call of a tool message. */
	readonly tool?: ToolCallView;
	readonly isError?: boolean;
}

/** One tool call of the round in progress. */
interface ActiveTool {
	readonly callId: string;
	readonly name: string;
	readonly status: string;
	readonly command: string;
	readonly output: string;
}

/** Where the agent runs: its folder, its model and effort, and the tokens of its last context. */
interface AgentPlace {
	readonly cwd?: string;
	readonly model?: string;
	readonly effort?: string;
	readonly contextTokens?: number;
}

/** What the screen shows of a conversation view. */
export interface Shown {
	readonly messages: readonly TranscriptMessage[];
	readonly busy: boolean;
	/** The partial answer of a busy turn. */
	readonly streaming?: { readonly markdown: string; readonly thinking: string };
	readonly tools: readonly ActiveTool[];
	/** The texts of the user inputs that wait for their turn. */
	readonly queued: readonly string[];
	/** Why the last run ended without an answer. */
	readonly failure?: { readonly reason: string; readonly detail?: string };
	readonly place: AgentPlace;
}

/** The argument keys that hold what a tool call does, in the order the screen looks for them. */
const COMMAND_KEYS = ["command", "cmd", "path", "file_path", "filePath", "pattern", "query", "url", "code", "title"];

/**
 * The command of a tool call on one line: the first argument that tells what the call does, such as the command of
 * `bash` or the path of `read`, or else all its arguments as JSON. Whitespace runs, line breaks too, become one space.
 */
function toolCommand(args: Arguments | undefined): string {
	if (args === undefined) return "";

	for (const key of COMMAND_KEYS) {
		const value = args[key];

		if (typeof value === "string" && /\S/.test(value)) return value.replace(/\s+/g, " ").trim();
	}

	return Object.keys(args).length === 0 ? "" : JSON.stringify(args);
}

/** The text and the thinking of a message content, each joined and trimmed. */
function textOf(content: Message["content"] | undefined): { markdown: string; thinking: string } {
	if (typeof content === "string") return { markdown: content, thinking: "" };

	const texts: string[] = [];
	const thoughts: string[] = [];

	for (const block of content ?? []) {
		if (block.type === "text") texts.push(block.text);
		else if (block.type === "thinking") thoughts.push(block.thinking);
		else if (block.type === "image") texts.push("[image]");
	}

	return { markdown: texts.join("\n").trim(), thinking: thoughts.join("\n").trim() };
}

/**
 * The messages of `view`, the arguments of each tool call by call ID, and the place of the newest answer: its model
 * and the tokens of its context.
 */
function messagesOf(view: ConversationView) {
	const messages: TranscriptMessage[] = [];
	const calls = new Map<string, Arguments>();
	let last: { model: string; contextTokens: number } | undefined;

	for (const message of view.entries.flatMap((entry) => entry.model ?? [])) {
		if (message.role === "system") continue;

		if (message.role === "assistant") {
			for (const block of message.content) if (block.type === "toolCall") calls.set(block.id, block.arguments);
			const { input, output, cacheRead, cacheWrite } = message.usage;
			const contextTokens = input + output + cacheRead + cacheWrite;

			if (contextTokens > 0) last = { model: message.model, contextTokens };
		}

		const { markdown, thinking } = textOf(message.content);

		if (message.role === "toolResult") {
			const tool = {
				name: message.toolName,
				command: toolCommand(calls.get(message.toolCallId)),
				callId: message.toolCallId,
			};

			messages.push({ role: "tool", markdown, tool, ...(message.isError ? { isError: true } : {}) });
		} else if (markdown.length > 0 || thinking.length > 0) {
			messages.push({ role: message.role, markdown, ...(thinking.length > 0 ? { thinking } : {}) });
		}
	}

	return { messages, calls, last };
}

/** What the screen shows of `view`: its messages, its live turn, its queue and the place of its agent. */
export function shownOf(view: ConversationView): Shown {
	const { messages, calls, last } = messagesOf(view);
	// SAFETY: pi-durable keeps these documents in the shapes of its types, here and below.
	const live = view.docs["pi.live"] as LiveState | undefined;
	// SAFETY: as above.
	const agent = view.docs["pi.agent"] as AgentState | undefined;
	// SAFETY: as above.
	const inbox = view.docs["pi.inbox"] as InboxState | undefined;
	// SAFETY: the live message has the content of a message.
	const partial = textOf(live?.generation?.message?.content as Message["content"] | undefined);
	const model = agent?.model?.modelId ?? last?.model;

	const queued = (inbox?.items ?? []).flatMap((item) => {
		// SAFETY: an input has the content of a message.
		const text = item.mode === "write" ? "" : textOf(item.content as Message["content"]).markdown;

		return text.length === 0 ? [] : [text];
	});

	const tools = (live?.tools ?? []).map((slot) => ({
		callId: slot.callId,
		name: slot.name,
		status: slot.status,
		command: toolCommand(calls.get(slot.callId)),
		output: slot.output ?? "",
	}));

	const failure = live?.runFailure;

	return {
		messages,
		busy: live?.run !== undefined,
		...(partial.markdown.length > 0 || partial.thinking.length > 0 ? { streaming: partial } : {}),
		tools,
		queued,
		...(failure === undefined
			? {}
			: { failure: { reason: failure.reason, ...(failure.detail === undefined ? {} : { detail: failure.detail }) } }),
		place: {
			...(agent?.cwd === undefined ? {} : { cwd: agent.cwd }),
			...(model === undefined ? {} : { model }),
			...(agent?.thinkingLevel === undefined ? {} : { effort: agent.thinkingLevel }),
			...(last === undefined ? {} : { contextTokens: last.contextTokens }),
		},
	};
}
