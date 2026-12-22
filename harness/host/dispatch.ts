/**
 * The requests of the host: one handler per core request type, on the host's store, children and push.
 */
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import type { Harness } from "@earendil-works/pi-durable";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import type { Input, Spec } from "../children/library.ts";
import { type ModelChoice, subagentModel } from "../children/model.ts";
import { CLI_CALLER } from "../protocol/env.ts";
import { type ChildInfo, type Request, PROTOCOL_VERSION, type Replies, ThinkingLevel } from "../protocol/requests.ts";
import { parseHandle, parseTarget, type Target } from "../protocol/target.ts";
import { serveAsk } from "./asks.ts";
import { queueSend, sendDeliveryKey } from "./deliveries.ts";
import type { Connection, Push } from "./push.ts";
import { queryConversation } from "./query.ts";
import {
	addRecord,
	addRequest,
	ChildRecords,
	childRecord,
	markRead,
	markUserAbort,
	ownRecord,
	recordsByAge,
	renameRecord,
	spawnedHandle,
	type UnreadAnswers,
	unreadAnswers,
} from "./records.ts";
import { senderOf, withSenderLine } from "./sender.ts";
import { savedSession, type Sessions } from "./sessions.ts";
import {
	callerConversation,
	childInfo,
	childOf,
	childTarget,
	endChildren,
	type Found,
	library,
	refuseEnded,
	type SendOptions,
	stoppedEntry,
	type TargetHost,
	target,
	targetConversation,
	turnRunning,
} from "./targets.ts";
import { abortTask, startTask, type TaskHost, taskInfo, waitTask } from "./tasks.ts";
import { addTodo, readTodos, setTodo, type TodoOwner } from "./todo.ts";
import { serveWatch } from "./watch.ts";

const context = BACKGROUND_CONTEXT;

/** The depth limit of the subagent tree when Pi's global settings have no valid `agentDepthLimit`. */
const DEPTH_LIMIT = 4;
const DepthSetting = Type.Object({ agentDepthLimit: Type.Integer({ minimum: 1 }) });

const ThinkingSetting = Type.Object({ subagentThinkingLevel: ThinkingLevel });

/** The answer of a `wait` for a turn whose answer a push already gave. */
const NO_NEW_ANSWERS = "No new answers: the last answer came as a message.";

/** What every request of the host uses. */
export type Base = Omit<TaskHost, "signal"> &
	TargetHost & {
		/**
		 * Pi's settings, for the depth limit of the subagent tree, the default model and thinking level of a spawn, and
		 * the model of a query.
		 */
		readonly settings: SettingsManager;
		/** The directory of the host, whose Pi sessions a query can read. */
		readonly cwd: string;
		/** Pi's agent directory, which holds the folders of the Pi sessions. */
		readonly agentDir: string;
		readonly push: Push;
		readonly sessions: Sessions;
	};

export type Handler = Base &
	TaskHost & {
		/** The socket of the request, and its hook after the reply. The in-process tool has none. */
		readonly connection?: Connection;
	};

/**
 * Handles `request`. Each target is parsed once with `parseTarget`: here, or in `todoOwner` for the list target of
 * `todo`, which can also be none.
 */
export function handleRequest<T extends Request["type"]>(
	request: Extract<Request, { type: T }>,
	handler: Handler,
): Promise<Replies[T]>;
export async function handleRequest(request: Request, handler: Handler): Promise<Replies[Request["type"]]> {
	switch (request.type) {
		case "hello":
			return { version: PROTOCOL_VERSION, pid: process.pid };
		case "spawn":
			return spawnChild(request, handler);
		case "send":
			return send(request, handler);
		case "input":
			return input(request, parseTarget(request), handler);
		case "wait":
			return handler.push.whileActive(request.handle, () => waitChild(request, handler));
		case "answers":
			return answers(request, handler);
		case "busy":
			handler.push.busy(request.caller, request.busy);

			return {};
		case "status":
			return childInfo(handler, request.handle);
		case "abort":
			return abortChild(parseTarget(request), handler);
		case "query":
			return queryConversation(request, handler);
		case "watch":
			return watch(parseTarget(request), handler);
		case "start":
			return startTask(handler, request);
		case "task":
			return taskInfo(handler.harness, request.key);
		case "wait-task":
			return waitTask(handler, request.key);
		case "abort-task":
			return abortTask(handler.harness, request.key);
		case "todo":
			return todo(request, handler);
		case "ask":
			return serveAsk(request, handler.harness, context);
		case "list":
			return list(request, handler);
		case "rename":
			return rename(request, handler);
		case "stop":
			return stop(request, handler);
	}
}

/**
 * Sends the message of `request`, after the sender line of its caller, to the target of its handle: a child of any
 * caller, a Pi session by `session:<caller>`, or a conversation of the children library by
 * `conversation:<id>`. Any target but a child of the caller gets the message as an `input`.
 */
async function send(request: Extract<Request, { type: "send" }>, handler: Handler): Promise<Replies["send"]> {
	const { handle, caller } = request;
	const parsed = parseHandle(handle);

	if (parsed === undefined) throw new Error(`Invalid subagent handle: ${handle}`);
	const sent = { ...request, message: withSenderLine(await senderOf(handler, caller), request.message) };

	switch (parsed.kind) {
		case "session":
			return sendToSession(sent, parsed.caller, handler);
		case "conversation":
			return input(sent, parsed, handler);
		case "child":
			return sendToChild(sent, parsed, handler);
	}
}

/**
 * Sends `request` to the child `ref` of any caller. Only a child of the caller gets the request in its record, so only
 * its answer comes back to the caller.
 */
async function sendToChild(
	request: Extract<Request, { type: "send" }>,
	ref: Extract<Target, { kind: "child" }>,
	handler: Handler,
): Promise<Replies["send"]> {
	const { requestId, notify, caller } = request;
	const { handle } = ref;
	const record = await childRecord(handler.harness, handle);

	if (record.caller !== caller) return input(request, ref, handler);

	return handler.push.whileActive(handle, async () => {
		const found = await childTarget(handler, handle, record);

		return sendTo(request, found, handler.harness, {
			// The request goes into the record's `requests` in the commit that makes it the last request, so a wait
			// that sees it as the last request finds it there.
			admitted: (tx) => addRequest(tx, handle, requestId, { notify }),
		});
	});
}

/**
 * Queues the message of `request` for the Pi session `caller`, which gets it in the reply of its `answers` request: at
 * once while its run works, as a steer, else as a new turn. A repeated request queues nothing.
 */
async function sendToSession(
	request: Extract<Request, { type: "send" }>,
	caller: string,
	handler: Handler,
): Promise<Replies["send"]> {
	const delivery = { key: sendDeliveryKey(request.requestId), to: caller, text: request.message };

	const name = await handler.harness.commit(async (tx) => {
		const saved = await savedSession(tx, caller);

		if (saved === undefined) throw new Error(`Unknown subagent: ${request.handle}`);
		await queueSend(tx, delivery);

		return saved.said?.name;
	}, context);

	const session = name === undefined ? { handle: request.handle } : { handle: request.handle, name };

	return { verb: "Queued for", session };
}

/** Sends the message of `request` to `ref` as input. */
async function input(
	request: Extract<Request, { type: "send" | "input" }>,
	ref: Target,
	handler: Handler,
): Promise<Replies["input"]> {
	const found = await target(handler, ref);

	// A conversation takes input only while it works, so its input is always a steer.
	return sendTo(ref.kind === "conversation" ? { ...request, followUp: false } : request, found, handler.harness);
}

async function answers(request: Extract<Request, { type: "answers" }>, handler: Handler): Promise<Replies["answers"]> {
	if (handler.connection === undefined) throw new Error("answers needs a connection");
	await handler.sessions.listen(request.caller, handler.connection.socket, request.session);

	return handler.push.listen(request.caller, handler.connection, handler.signal);
}

function watch(ref: Target, handler: Handler): Promise<Replies["watch"]> {
	if (handler.connection === undefined) throw new Error("A watch needs a connection");

	return serveWatch(handler, ref, handler.connection);
}

/** Adds, sets or lists the todos of the list that `request` targets. */
async function todo(request: Extract<Request, { type: "todo" }>, handler: Handler): Promise<Replies["todo"]> {
	const owner = await todoOwner(request, handler);

	switch (request.action) {
		case "add":
			return handler.harness.commit((tx) => addTodo(tx, owner, request.text), context);
		case "set":
			return handler.harness.commit((tx) => setTodo(tx, owner, request), context);
		case "list":
			return readTodos(handler.harness, owner, context);
	}
}

/**
 * The owner of the list that `request` targets: a child by handle, a library conversation, or the caller. A caller that
 * is a conversation of the host has the list of its conversation. A child by handle needs no check of its caller.
 */
async function todoOwner(request: Extract<Request, { type: "todo" }>, handler: Handler): Promise<TodoOwner> {
	if (request.handle !== undefined || request.conversation !== undefined) {
		return { kind: "conversation", id: await targetConversation(handler, parseTarget(request)) };
	}

	const own = await callerConversation(handler, request.caller);

	return own === undefined ? { kind: "caller", caller: request.caller } : { kind: "conversation", id: own };
}

async function list(request: Extract<Request, { type: "list" }>, handler: Handler): Promise<Replies["list"]> {
	const state = await handler.harness.snapshot(ChildRecords, context);

	const own = recordsByAge(state).filter(([, record]) => record.caller === request.caller);

	return Promise.all(own.map(([handle, record]) => childInfo(handler, handle, record)));
}

async function rename(request: Extract<Request, { type: "rename" }>, handler: Handler): Promise<Replies["rename"]> {
	await ownRecord(handler.harness, request.handle, request.caller);
	await renameRecord(handler.harness, request.handle, request.name);

	return childInfo(handler, request.handle);
}

/**
 * Stops the child of `request` with the children it spawned. For `cli`, a target with no record, such as a child of a
 * task, has its turn aborted and stays.
 */
async function stop(request: Extract<Request, { type: "stop" }>, handler: Handler): Promise<Replies["stop"]> {
	const ref = parseTarget(request);
	const entry = await stoppedEntry(handler, ref, request.caller);

	if (entry === undefined) {
		const { conversation } = await target(handler, ref);
		await conversation.abort(context);

		return { handle: String(conversation.id) };
	}

	const [handle, record] = entry;
	await endChildren(handler, [record], { keepAnswers: false });

	return record.name === undefined ? { handle } : { handle, name: record.name };
}

async function spawnChild(request: Extract<Request, { type: "spawn" }>, handler: Handler): Promise<ChildInfo> {
	const { harness, place } = handler;
	let handle = await spawnedHandle(harness, request.requestId);

	if (handle === undefined) {
		// A caller that is a conversation of this host is the parent; any other caller is a root.
		const parent = (await callerConversation(handler, request.caller)) === undefined ? undefined : request.caller;

		const settings = await spawnSettings(handler.settings);

		let spec: Spec = {
			...(parent === undefined ? { root: request.caller } : { parent }),
			...spawnModel(request, settings.model),
			fallbackThinking: settings.thinking ?? request.callerThinking,
			cwd: request.cwd,
			limit: settings.limit,
		};

		if (request.thinking !== undefined) spec = { ...spec, thinking: request.thinking };

		if (request.tools !== undefined) spec = { ...spec, tools: request.tools };

		// The record is written in the commit that creates the child, so a retry after a crash finds both or none.
		await library.open(place, handler.owner, `sub:${request.requestId}`, spec, context, async (tx, id) => {
			await addRecord(tx, request.requestId, {
				caller: request.caller,
				conversationId: id,
				name: request.name,
			});
		});

		handle = await spawnedHandle(harness, request.requestId);

		if (handle === undefined) throw new Error(`Missing subagent of ${request.requestId}`);
	}

	const record = await childRecord(harness, handle);
	const requestId = `spawn:${request.requestId}`;
	const found = await childTarget(handler, handle, record);
	// The request ID makes a repeated spawn find the first submission, also after a crash before it. As for a `send`,
	// the request goes into the record's `requests` in the commit that makes it the last request.
	await found.send(
		{ type: "input", content: request.prompt, requestId },
		{
			admitted: (tx) => addRequest(tx, handle, requestId, { notify: request.notify }),
		},
	);

	return childInfo(handler, handle, record);
}

/**
 * Sends the input of `request` to `found`. The verb comes from the conversation's own turn, so a child that only its
 * children hold is prompted.
 */
async function sendTo(
	request: Extract<Request, { type: "send" | "input" }>,
	found: Pick<Found, "conversation" | "info"> & {
		readonly send: (input: Input, options?: SendOptions) => Promise<void>;
	},
	harness: Harness,
	options?: SendOptions,
): Promise<Replies["input"]> {
	const busy = await turnRunning(harness, found.conversation.id);

	const input: Input = {
		type: "input",
		content: request.message,
		whenBusy: request.followUp ? "followUp" : "steer",
		requestId: request.requestId,
	};

	await found.send(input, options);

	return { verb: sendVerb(busy, request.followUp), child: await found.info() };
}

function sendVerb(busy: boolean, followUp: boolean): string {
	return !busy ? "Prompted" : followUp ? "Queued follow-up for" : "Steered";
}

async function waitChild(request: Extract<Request, { type: "wait" }>, handler: Handler): Promise<{ answer: string }> {
	const record = await childRecord(handler.harness, request.handle);
	const child = await childOf(handler, record);
	const timeout = AbortSignal.timeout(request.timeout * 1000);
	const signal = AbortSignal.any([timeout, handler.signal]);
	const waiting = withAbortSignal(signal, context);
	let text: UnreadAnswers;

	try {
		await refuseEnded(child);
		const { main, answer } = await handler.push.done(child, signal);
		// An end during the wait ends the turn with an abort, which is not the child's answer.
		await refuseEnded(child);
		// Read the record after the answer and after a push in flight: a send is in `requests` before it can be the last
		// request, and a push marks its answers read only at the ack of its reply.
		await handler.push.acked(request.handle, signal);
		const latest = await childRecord(handler.harness, request.handle);

		if (main !== null && main === latest.pushed) return { answer: NO_NEW_ANSWERS };
		text = await unreadAnswers(child, request.handle, latest, main, answer, record.requests, waiting);
		await markRead(handler.harness, request.handle, text.read);
	} catch (error) {
		if (timeout.aborted) throw new Error(`Timed out after ${request.timeout}s waiting for ${request.handle}`);
		throw error;
	}

	// A failed last turn is an error that still gives the earlier answers.
	if (text.failed) throw new Error(text.text);

	return { answer: text.text };
}

/** What Pi's global settings give a spawn. */
type SpawnSettings = {
	readonly limit: number;
	readonly model: ModelChoice | undefined;
	readonly thinking: Static<typeof ThinkingLevel> | undefined;
};

/**
 * The provider and the model of a spawn: those of the request when it gives either one, else `setting`. A missing part
 * comes from the caller.
 */
function spawnModel(request: Extract<Request, { type: "spawn" }>, setting: SpawnSettings["model"]): ModelChoice {
	const chosen: { readonly provider?: string | undefined; readonly model?: string | undefined } =
		request.provider !== undefined || request.model !== undefined ? request : (setting ?? {});

	const provider = chosen.provider ?? request.callerProvider;
	const model = chosen.model ?? request.callerModel;

	if (provider === undefined) throw new Error("No provider specified and the caller has no model");

	if (model === undefined) throw new Error("No model specified and the caller has no model");

	return { provider, model };
}

/**
 * What a spawn takes from Pi's global settings, read again at each spawn: the depth limit of a new subagent tree
 * (`agentDepthLimit`), and the default model (`subagentModel`, `provider/model`) and thinking level
 * (`subagentThinkingLevel`). A child of a child keeps the limit of its tree. Each key is checked alone: an invalid key
 * counts as absent.
 */
async function spawnSettings(settings: SettingsManager): Promise<SpawnSettings> {
	await settings.reload();
	const global = settings.getGlobalSettings();

	return {
		limit: Value.Check(DepthSetting, global) ? global.agentDepthLimit : DEPTH_LIMIT,
		model: subagentModel(settings),
		thinking: Value.Check(ThinkingSetting, global) ? global.subagentThinkingLevel : undefined,
	};
}

/**
 * Aborts the turn of `ref` for an `abort` request of the user. A child with a record first gets the requests of that
 * turn marked, so that their answer is the abort of the user, not a failure.
 */
async function abortChild(ref: Target, handler: Handler): Promise<ChildInfo> {
	const entry = await stoppedEntry(handler, ref, CLI_CALLER);

	if (entry !== undefined) await markUserAbort(handler.harness, entry[0]);
	const found = await target(handler, ref);
	await found.conversation.abort(context);

	return found.info();
}
