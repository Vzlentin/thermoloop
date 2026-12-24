import { applyImmutable, type Op } from "@earendil-works/chord/delta";
import type { JsonValue } from "@earendil-works/chord/json";
import { type FauxContentBlock, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId, ConversationView, EntryId, EntryRecord, JsonObject } from "@earendil-works/pi-durable";
import { afterEach, expect, vi } from "vite-plus/test";
import { type Conversation, show } from "../index.ts";
import { type FakeTerminal, fakeTerminal } from "./fake-terminal.ts";

export const ESC = "\x1b";
export const ENTER = "\r";
export const CTRL_C = "\x03";
export const CTRL_O = "\x0f";
export const PAGE_UP = `${ESC}[5~`;
export const WHEEL_UP = `${ESC}[<64;10;5M`;

const CONVERSATION = 1 as ConversationId;

/** `value` as JSON, the form that crosses the wire. */
function json(value: unknown): JsonValue {
	return JSON.parse(JSON.stringify(value)) as JsonValue;
}

function entry(id: number, kind: string, message: unknown): EntryRecord {
	return json({ id: id as EntryId, conversationId: CONVERSATION, kind, model: [message] }) as unknown as EntryRecord;
}

export function user(id: number, text: string): EntryRecord {
	return entry(id, "pi.user", { role: "user", content: text, timestamp: 0 });
}

/** An answer of the assistant, whose context took `tokens` input tokens. */
export function assistant(id: number, content: string | FauxContentBlock[], tokens = 0): EntryRecord {
	const message = fauxAssistantMessage(content, { timestamp: 0 });

	return entry(id, "pi.assistant", { ...message, usage: { ...message.usage, input: tokens } });
}

/** An answer that calls `bash` with `command`, as the call `call`. */
export function bashCall(id: number, call: string, command: string, before: FauxContentBlock[] = []): EntryRecord {
	return assistant(id, [...before, fauxToolCall("bash", { command }, { id: call })]);
}

export function toolResult(id: number, call: string, output: string, isError = false): EntryRecord {
	const message = {
		role: "toolResult",
		toolCallId: call,
		toolName: "bash",
		content: [{ type: "text", text: output }],
		isError,
		timestamp: 0,
	};

	return entry(id, "pi.tool-result", message);
}

/** The `pi.live` document of a busy conversation, with the partial answer `partial` when given. */
export function live(partial?: string | FauxContentBlock[]): JsonObject {
	const run = { taskId: 1, inputs: [1], turns: 0 };

	if (partial === undefined) return json({ run }) as JsonObject;

	return json({
		run,
		generation: { attempt: 1, message: fauxAssistantMessage(partial, { timestamp: 0 }) },
	}) as JsonObject;
}

export function view(entries: readonly EntryRecord[], docs: Record<string, JsonObject> = {}): ConversationView {
	return { conversation: { id: CONVERSATION }, entries, docs };
}

/** `count` user messages, `message <n>`, numbered from `from + 1`. */
export function messages(count: number, from = 0): EntryRecord[] {
	return Array.from({ length: count }, (_, index) => user(from + index + 1, `message ${from + index + 1}`));
}

/**
 * A conversation that a test drives: its watch gives `first`, then each change that the test makes, until its signal
 * aborts. It records the messages that the screen sends and its aborts.
 */
export function fakeConversation(first: ConversationView) {
	let current = first;
	const pending: (ConversationView | readonly Op[])[] = [first];
	let wake = (): void => {};
	let watching = false;
	let ending: Error | "ended" | undefined;
	const sent: string[] = [];
	let aborts = 0;

	async function* watch(signal: AbortSignal): AsyncGenerator<ConversationView | readonly Op[]> {
		watching = true;
		signal.addEventListener("abort", () => wake());

		try {
			while (!signal.aborted) {
				if (ending === "ended") return;

				if (ending !== undefined) throw ending;
				const next = pending.shift();

				if (next !== undefined) yield next;
				else await new Promise<void>((resolve) => (wake = resolve));
			}
		} finally {
			watching = false;
		}
	}

	const conversation: Conversation = {
		title: "fake conversation",
		watch,
		send: async (message) => void sent.push(message),
		abort: async () => void (aborts += 1),
	};

	/** Sends the ops of one commit to the watch. */
	const change = (ops: readonly Op[]): void => {
		current = applyImmutable(current, ops);
		pending.push(ops);
		wake();
	};

	return {
		conversation,
		sent,
		aborts: () => aborts,
		watching: () => watching,
		change,
		/** Ends the watch, or makes it throw `error`. */
		end: (error?: Error) => {
			ending = error ?? "ended";
			wake();
		},
		/** Commits `entries` after the current ones. */
		append: (...entries: EntryRecord[]) =>
			change([["p", ["entries"], current.entries.length, 0, json(entries) as JsonValue[]]]),
	};
}

export type Chat = ReturnType<typeof fakeConversation> & FakeTerminal & { readonly closed: Promise<void> };

const shown: Chat[] = [];

/** Shows `first` on a fake terminal, with `copyText` for Visual Copy. Each test quits its screens at its end. */
export function showChat(
	first: ConversationView,
	options: {
		readonly terminal?: Parameters<typeof fakeTerminal>[0];
		readonly copyText?: (text: string) => Promise<void>;
	} = {},
): Chat {
	const fake = fakeConversation(first);
	const terminal = fakeTerminal(options.terminal);

	const closed = show(fake.conversation, {
		terminal: terminal.terminal,
		...(options.copyText === undefined ? {} : { copyText: options.copyText }),
	});

	const chat = { ...fake, ...terminal, closed };
	shown.push(chat);

	return chat;
}

/** Quits `chat` with ctrl+c, which first clears a draft. */
export async function quit(chat: Chat): Promise<void> {
	let done = false;
	void chat.closed.then(() => (done = true));

	for (let tries = 0; tries < 3 && !done; tries++) {
		chat.send(CTRL_C);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}

	await chat.closed;
}

afterEach(async () => {
	for (const chat of shown.splice(0)) await quit(chat);
});

/** The whole text that `chat` shows now, one row on each line. */
export function text(chat: Chat): string {
	return chat.screen().join("\n");
}

/** Waits until `chat` shows `wanted`. */
export async function untilShown(chat: Chat, wanted: string | RegExp): Promise<void> {
	await vi.waitFor(() => expect(text(chat)).toMatch(wanted), { timeout: 10_000 });
}
