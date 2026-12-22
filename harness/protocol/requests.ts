import type { JsonValue } from "@earendil-works/chord/json";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ConversationView, TaskId, TaskOutcome, TaskState } from "@earendil-works/pi-durable";
import { type Static, Type } from "typebox";
import { AnswerInputs, type Ask, AskInput, type AskList, LocalId } from "./asks.ts";
import { withListTarget, withTarget } from "./target.ts";
import { Todo, type TodoList, TodoState } from "./todo.ts";
import type { ViewChange } from "./view-change.ts";

/** The version of the protocol between a client and the host, for information only: no side refuses on it. */
export const PROTOCOL_VERSION = 1;

/** What a Pi session says of itself in its `answers` requests: its name, which the sender line of its messages has. */
export const SessionIdentity = Type.Object({ name: Type.String({ minLength: 1 }) });

export type SessionIdentity = Static<typeof SessionIdentity>;

/** The error of each open request of a host that stops. */
export const HOST_CLOSING = "The host is closing";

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

export type ChildState = (typeof CHILD_STATES)[number];

/**
 * One child as the host reports it. Provider, model and thinking level come from the child's agent. For a `{
 * conversation }` target, `handle` and `conversation` are the conversation ID, and `name` is the child's lineage key.
 */
export type ChildInfo = {
	readonly handle: string;
	readonly conversation?: string;
	readonly name?: string;
	readonly state: ChildState;
	readonly provider: string;
	readonly model: string;
	readonly thinking: ModelThinkingLevel;
	/** The child's working directory. */
	readonly cwd: string;
};

/** A task that `start` created, by its client key. `outcome` is there only when the task is terminal. */
export type TaskInfo = {
	readonly key: string;
	readonly id: TaskId<JsonValue>;
	/** The name of the task definition. */
	readonly kind: string;
	/**
	 * The version on the task's record: the version of the definition that last ran or migrated it, so a client can
	 * tell which version of an entry the host used for this task. A task that no loaded definition can run keeps its
	 * version.
	 */
	readonly version: number;
	readonly status: TaskState<JsonValue, JsonValue>["status"];
	readonly outcome?: TaskOutcome<JsonValue>;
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
 * One request line of a type that the host owns, as the host checks it. The caller is `PI_SESSION_ID`, or `cli`
 * without one. Unknown extra keys are allowed.
 */
export const RequestLine = Type.Union([
	Type.Object({ type: Type.Literal("hello"), version: Type.Number() }),
	Type.Object({
		type: Type.Literal("spawn"),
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
	Type.Object({
		type: Type.Literal("send"),
		requestId: Type.String(),
		caller: Type.String(),
		handle: Type.String(),
		message: Type.String(),
		followUp: Type.Boolean(),
		/** As for `spawn`. */
		notify: Type.Boolean(),
	}),
	Type.Object({ type: Type.Literal("wait"), handle: Type.String(), timeout: Type.Number() }),
	Type.Object({ type: Type.Literal("status"), handle: Type.String() }),
	Type.Object({ type: Type.Literal("list"), caller: Type.String() }),
	/**
	 * Waits until the host has answers of the children of `caller`, or answers to its asks, to push, and replies with
	 * them. The answers of the children then become read, and the answers to asks leave the queue. A newer request of
	 * the same caller replaces this one, which then gets no reply. It needs a connection. The `session` of the newest
	 * request wins.
	 */
	Type.Object({ type: Type.Literal("answers"), caller: Type.String(), session: Type.Optional(SessionIdentity) }),
	/**
	 * Says whether `caller` works. While it works, the host does not reply to its open `answers` request, and its
	 * answers stay unread, for a `wait` or for the reply after it stops to work.
	 */
	Type.Object({ type: Type.Literal("busy"), caller: Type.String(), busy: Type.Boolean() }),
	Type.Object({ type: Type.Literal("rename"), caller: Type.String(), handle: Type.String(), name: Type.String() }),
	/**
	 * Ends the child of the target and the children it spawned. The records stay, so a `send` resumes a child. The
	 * caller `cli` can stop any child; another caller only its own children. For `cli`, a stop of a conversation with
	 * no record aborts its turn, and the conversation stays.
	 */
	...withTarget({ type: Type.Literal("stop"), caller: Type.String() }),
	/**
	 * The stream of a conversation, for a program that shows it: the reply, then one `{ event: WatchLine }` line after
	 * each commit to the conversation and after each rename. Every other line on the connection stays a reply, in
	 * request order. A connection carries one watch.
	 */
	...withTarget({ type: Type.Literal("watch") }),
	/** Stops the current turn of the conversation for the user. */
	...withTarget({ type: Type.Literal("abort") }),
	/**
	 * Asks a model of Pi's settings `question` about the conversation of the target, and replies with its answer. The
	 * model reads the messages of the user, the text of the assistant and the tool calls, at most `MAX_QUERY` of the
	 * last part. It writes nothing and starts no turn. Any caller can query any conversation of the host: a child by
	 * handle, or any conversation by ID.
	 */
	...withTarget({ type: Type.Literal("query"), caller: Type.String(), question: Type.String({ minLength: 1 }) }),
	/**
	 * The same question about the Pi session file `file`: the messages of its current branch. The file must be a
	 * `.jsonl` file in the Pi session folder of the host directory, after the links are followed. A relative path is in
	 * that folder.
	 */
	Type.Object({
		type: Type.Literal("query"),
		caller: Type.String(),
		question: Type.String({ minLength: 1 }),
		file: Type.String({ minLength: 1 }),
		handle: Type.Optional(Type.Never()),
		conversation: Type.Optional(Type.Never()),
	}),
	/**
	 * A message of the user to the conversation, which has no caller. A conversation takes it only while it works, as a
	 * steer.
	 */
	...withTarget({
		type: Type.Literal("input"),
		requestId: Type.String(),
		message: Type.String(),
		followUp: Type.Boolean(),
	}),
	/**
	 * Starts a background task of the kind `kind`, a task of an entry, in the root conversation. A repeated `key` gives
	 * the first task, and its new kind, version and input are ignored. With `version`, a host whose definition of
	 * `kind` has another version refuses before it creates anything.
	 */
	Type.Object({
		type: Type.Literal("start"),
		kind: Type.String(),
		input: Json,
		key: Type.String(),
		version: Type.Optional(Type.Number()),
	}),
	Type.Object({ type: Type.Literal("task"), key: Type.String() }),
	/** Waits until the task is terminal, and replies with its outcome. A client polls `task` for the status. */
	Type.Object({ type: Type.Literal("wait-task"), key: Type.String() }),
	/** Aborts the task and the work that it owns. */
	Type.Object({ type: Type.Literal("abort-task"), key: Type.String() }),
	/**
	 * Adds a todo with the state `open` to a list, and replies with it. The list is the one of a handle or a
	 * conversation, or, with none of them, the caller's own list.
	 */
	...withListTarget({
		type: Type.Literal("todo"),
		caller: Type.String(),
		action: Type.Literal("add"),
		text: Type.String(),
	}),
	/**
	 * Sets the state of the todo `id`, and its text with `text`, and replies with the todo. It comes before `list`, so
	 * a `set` with a bad state fails on `state`, not on `action`.
	 */
	...withListTarget({
		type: Type.Literal("todo"),
		caller: Type.String(),
		action: Type.Literal("set"),
		id: Todo.properties.id,
		state: TodoState,
		text: Type.Optional(Type.String()),
	}),
	/** Replies with the list, in ID order. */
	...withListTarget({ type: Type.Literal("todo"), caller: Type.String(), action: Type.Literal("list") }),
	/** Writes a round of asks, with the caller as their asker, and replies with them. */
	Type.Object({
		type: Type.Literal("ask"),
		action: Type.Literal("round"),
		caller: Type.String(),
		asks: Type.Array(AskInput, { minItems: 1 }),
	}),
	/** Writes the answers of asks in one write, and replies with the answered asks. */
	Type.Object({
		type: Type.Literal("ask"),
		action: Type.Literal("answer"),
		caller: Type.String(),
		answers: AnswerInputs,
	}),
	/** Drops the open ask `id`, and replies with it. */
	Type.Object({ type: Type.Literal("ask"), action: Type.Literal("drop"), caller: Type.String(), id: LocalId }),
	/** Replies with the ask `id`, in any state. */
	Type.Object({ type: Type.Literal("ask"), action: Type.Literal("read"), id: LocalId }),
	/** Replies with the open asks, in ID order. */
	Type.Object({ type: Type.Literal("ask"), action: Type.Literal("list") }),
]);

export type Request = Static<typeof RequestLine>;

/** A request line of a type that an entry serves: its type, and its other fields as JSON. */
export type EntryRequestLine = Readonly<Record<string, JsonValue>> & { readonly type: string };

/** An `ask` request. */
export type AskRequest = Extract<Request, { type: "ask" }>;

/** The reply to an input to a conversation: the verb of what the input did, and the child of the conversation. */
type InputReply = { readonly verb: string; readonly child: ChildInfo };

/** The value of the reply to each request type. */
export type Replies = {
	readonly hello: { readonly version: number; readonly pid: number };
	readonly spawn: ChildInfo;
	/** The verb and the child, or `Queued for` and the Pi session of a `session:<caller>` handle. */
	readonly send:
		| InputReply
		| { readonly verb: string; readonly session: { readonly handle: string; readonly name?: string } };
	readonly wait: { readonly answer: string };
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
	readonly start: TaskInfo;
	readonly task: TaskInfo;
	readonly "wait-task": TaskInfo;
	readonly "abort-task": TaskInfo;
	/** The todo of `add` and `set`, or the list of `list`. */
	readonly todo: Todo | TodoList;
	/** The ask of `drop` and `read`, or the asks of `round`, `answer` and `list`. */
	readonly ask: Ask | AskList;
};

/**
 * An event of a watch after its reply, sent as `{ event: WatchLine }`: the change of one commit, or an empty change
 * after a rename, an end or a resume.
 */
export type WatchLine = { readonly change: ViewChange; readonly child: ChildInfo };

/** The answer to the ask `ask`, as the host pushes it to the asker: the line and the words of the ask. */
export type AskDelivery = { readonly source: "ask"; readonly ask: number; readonly text: string };

/**
 * What the host pushes to a caller: the answers of a child, as `wait` gives them, or its error when `failed`, the
 * answer to an ask of the caller, or the text of a delivery of an entry, with its key.
 */
export type Delivery =
	| {
			readonly source: "child";
			readonly handle: string;
			readonly name?: string;
			readonly text: string;
			readonly failed: boolean;
	  }
	| AskDelivery
	| { readonly source: "entry"; readonly key: string; readonly text: string };

/** One reply line. */
export type Reply = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: string };

/** The message of a thrown value. */
export function errorMessage(cause: unknown): string {
	return cause instanceof Error ? cause.message : String(cause);
}
