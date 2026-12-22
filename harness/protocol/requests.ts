import type { Socket } from "node:net";
import type { Op } from "@earendil-works/chord/delta";
import type { JsonValue } from "@earendil-works/chord/json";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ConversationView } from "@earendil-works/pi-durable";
import { type Static, Type } from "typebox";
import { displayName } from "./handle.ts";

/** The UTF-8 size of an answer that a `wait` and a push give, and of the transcript that a query reads. */
export const MAX_TEXT = { bytes: 256 * 1024, text: "256 KiB" } as const;

/** The last line of an answer that was cut. */
export const CUT_LINE = `[The answer was cut at ${MAX_TEXT.text}]`;

/** The first line of the answer of a query that read only the last part of its conversation. */
export const QUERY_CUT_LINE = `[The conversation is longer than ${MAX_TEXT.text}: this answer reads only its last ${MAX_TEXT.text}]`;

/** The error of each open request of a host that stops. */
export const HOST_CLOSING = "The host is closing";

/** The error of a request of `type`, which no entry of the host serves. */
export function notServed(type: string): string {
	return `no loaded entry serves request type "${type}"`;
}

/**
 * pi-ai's thinking levels, in its order. pi-ai exports them only from a module that the protocol must not load at run
 * time, so this is a copy, and a test checks it against pi-ai's `MODEL_THINKING_LEVELS`.
 */
export const THINKING_LEVELS = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
] as const satisfies readonly ModelThinkingLevel[];

/** One of pi-ai's thinking levels. */
export const ThinkingLevel = Type.Enum(THINKING_LEVELS);

/** Whether `value` is one of pi-ai's thinking levels. */
export function isThinkingLevel(value: string): value is ModelThinkingLevel {
	return THINKING_LEVELS.some((level) => level === value);
}

/** How long the host waits for the lock of `durable.sqlite`, which a program that reads the file can hold. */
export const STORE_LOCK_WAIT_MS = 60_000;

/** The states of a child, as the host reports them. */
export const CHILD_STATES = ["busy", "idle", "error", "ended"] as const;

type ChildState = (typeof CHILD_STATES)[number];

/**
 * One agent as the host reports it. Provider, model and thinking level come from its agent. The `name` of a
 * conversation that is not a child is its lineage key.
 */
export type ChildInfo = {
	readonly handle: string;
	readonly name?: string;
	readonly state: ChildState;
	readonly provider: string;
	readonly model: string;
	readonly thinking: ModelThinkingLevel;
	/** The child's working directory. */
	readonly cwd: string;
};

/** The prototypes of a plain object, which JSON gives and the store takes. */
const PLAIN_PROTOTYPES: readonly unknown[] = [Object.prototype, null];

/**
 * A JSON value: null, a boolean, a finite number, a string, or an array or a plain object of JSON values. A value with
 * `undefined`, a function or a class instance in it is not JSON.
 */
export const Json = Type.Cyclic(
	{
		Json: Type.Union([
			Type.Null(),
			Type.Boolean(),
			Type.Number(),
			Type.String(),
			Type.Array(Type.Ref("Json")),
			Type.Refine(
				Type.Record(Type.String(), Type.Ref("Json")),
				(value) => PLAIN_PROTOTYPES.includes(Object.getPrototypeOf(value)),
				() => "must be a plain object",
			),
		]),
	},
	"Json",
);

/**
 * The fields of each request type that the host owns, beside `type`. A `caller` is `PI_SESSION_ID`, or `cli` without
 * one. A `handle` names an agent, as `parseHandle` reads it. Unknown extra keys are allowed.
 */
export const REQUESTS = {
	hello: Type.Object({}),
	spawn: Type.Object({
		requestId: Type.String(),
		caller: Type.String(),
		/** Whether the host pushes the answers of this request to the caller. */
		notify: Type.Boolean(),
		name: Type.Optional(Type.String()),
		/**
		 * The provider and the model that the caller asks for. Without both, the host takes `subagentModel` from Pi's
		 * global settings, else the caller's. With only one, the other is the caller's.
		 */
		provider: Type.Optional(Type.String()),
		model: Type.Optional(Type.String()),
		/** The level the caller asks for. The host refuses a level that the model does not have. */
		thinking: Type.Optional(ThinkingLevel),
		/** The caller's own provider and model, used when the request and the settings give none. */
		callerProvider: Type.Optional(Type.String()),
		callerModel: Type.Optional(Type.String()),
		/**
		 * The caller's own level, used without `thinking` and without `subagentThinkingLevel` in Pi's global settings,
		 * clamped to the nearest level that the model has.
		 */
		callerThinking: Type.String(),
		cwd: Type.String({ minLength: 1 }),
		tools: Type.Optional(Type.Immutable(Type.Array(Type.String()))),
		prompt: Type.String(),
	}),
	send: Type.Object({
		requestId: Type.String(),
		caller: Type.String(),
		handle: Type.String(),
		message: Type.String(),
		followUp: Type.Boolean(),
		/** As for `spawn`. */
		notify: Type.Boolean(),
	}),
	wait: Type.Object({ handle: Type.String(), timeout: Type.Number() }),
	status: Type.Object({ handle: Type.String() }),
	list: Type.Object({ caller: Type.String() }),
	/**
	 * Waits until the host has answers of the children of `caller`, or deliveries to it, to push, and replies with them.
	 * The answers of the children then become read, and the deliveries leave the queue. A newer request of the same
	 * caller replaces this one. It needs a connection.
	 */
	answers: Type.Object({ caller: Type.String() }),
	/**
	 * Says whether `caller` works. While it works, the host does not reply to its open `answers` request, and its
	 * answers stay unread, for a `wait` or for the reply after it stops to work. A Pi session gives its `name`, for its sender line.
	 */
	busy: Type.Object({
		caller: Type.String(),
		busy: Type.Boolean(),
		name: Type.Optional(Type.String({ minLength: 1 })),
	}),
	rename: Type.Object({ caller: Type.String(), handle: Type.String(), name: Type.String() }),
	/**
	 * Ends a child and the children it spawned. The records stay, so a `send` resumes a child. The caller `cli` can stop
	 * any child; another caller only its own children. For `cli`, a stop of another conversation aborts its turn.
	 */
	stop: Type.Object({ caller: Type.String(), handle: Type.String() }),
	/**
	 * The stream of a conversation, for a program that shows it: the reply, then `{ event: WatchLine }` lines. Every
	 * other line on the connection stays a reply, in request order. A connection carries one watch.
	 */
	watch: Type.Object({ handle: Type.String() }),
	/** Stops the current turn of the conversation for the user. */
	abort: Type.Object({ handle: Type.String() }),
	/** A message of the user, with no caller. A conversation that is not a child takes it only while it works. */
	input: Type.Object({
		requestId: Type.String(),
		handle: Type.String(),
		message: Type.String(),
		followUp: Type.Boolean(),
	}),
	/**
	 * Asks a model of Pi's settings `question` about any conversation of the host, or about the current branch of a Pi
	 * session `file`: a `.jsonl` file in the Pi session folder of the host directory, after the links are followed. The
	 * model reads the messages of the user, the text of the assistant and the tool calls, at most `MAX_TEXT` of the last
	 * part. It writes nothing and starts no turn.
	 */
	query: Type.Object({
		caller: Type.String(),
		question: Type.String({ minLength: 1 }),
		handle: Type.Optional(Type.String()),
		file: Type.Optional(Type.String({ minLength: 1 })),
	}),
};

type RequestType = keyof typeof REQUESTS;

/** A request of a type that the host owns. */
export type Request = {
	[T in RequestType]: { readonly type: T } & Static<(typeof REQUESTS)[T]>;
}[RequestType];

/** A request line of a type that an entry serves: its type, and its other fields as JSON. */
export type EntryRequestLine = Readonly<Record<string, JsonValue>> & { readonly type: string };

/** The reply to an input to a conversation: the verb of what the input did, and the child of the conversation. */
type InputReply = { readonly verb: string; readonly child: ChildInfo };

/** The value of the reply to each request type. */
export type Replies = {
	readonly hello: { readonly pid: number };
	readonly spawn: ChildInfo;
	/** The verb and the child, or `Queued for` and the Pi session of a `session:<caller>` handle. */
	readonly send:
		| InputReply
		| { readonly verb: string; readonly session: { readonly handle: string; readonly name?: string } };
	readonly wait: { readonly answer: string; readonly stopped?: true };
	readonly status: ChildInfo;
	readonly list: readonly ChildInfo[];
	readonly answers: readonly Delivery[];
	readonly busy: Record<string, never>;
	readonly rename: ChildInfo;
	readonly stop: { readonly handle: string; readonly name?: string };
	readonly watch: { readonly view: ConversationView; readonly child: ChildInfo };
	readonly abort: ChildInfo;
	readonly query: { readonly answer: string };
	readonly input: InputReply;
};

/**
 * An event of a watch after its reply: the ops of a commit, which `applyImmutable` of `@earendil-works/chord/delta`
 * applies to the view, or none after another change of the child, such as a rename.
 */
export type WatchLine = { readonly ops: readonly Op[]; readonly child: ChildInfo };

/** How the last turn of a child ended: with an answer, with a failure, or stopped by the user. */
export type AnswerEnd = "answered" | "failed" | "stopped";

/** The words of `deliveryText` for each end of a child. */
const END_WORDS: Record<AnswerEnd, string> = { answered: "finished", failed: "failed", stopped: "was stopped" };

/**
 * What the host pushes to a caller: the answers of a child, as `wait` gives them, or its error when it failed, and how
 * its last turn ended, or the text of a delivery of an entry, with its key.
 */
export type Delivery =
	| {
			readonly source: "child";
			readonly handle: string;
			readonly name?: string;
			readonly text: string;
			readonly end: AnswerEnd;
	  }
	| { readonly source: "entry"; readonly key: string; readonly text: string };

/** The text of the message that brings `delivery` to its caller. */
export function deliveryText(delivery: Delivery): string {
	if (delivery.source === "entry") return delivery.text;

	return `subagent ${displayName(delivery)} ${END_WORDS[delivery.end]}\n\n${delivery.text}`;
}

/** One reply line. */
export type Reply = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: string };

/** The message of a thrown value. */
export function errorMessage(cause: unknown): string {
	return cause instanceof Error ? cause.message : String(cause);
}

/** Calls `onLine` with each line that arrives on `socket`, without its newline. */
export function onLines(socket: Socket, onLine: (line: string) => void): void {
	let buffer = "";
	socket.setEncoding("utf8");
	socket.on("data", (chunk: string) => {
		buffer += chunk;

		for (let end = buffer.indexOf("\n"); end !== -1; end = buffer.indexOf("\n")) {
			const line = buffer.slice(0, end);
			buffer = buffer.slice(end + 1);
			onLine(line);
		}
	});
}
