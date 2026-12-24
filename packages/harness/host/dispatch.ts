/**
 * The requests of the host: one handler per core request type, on the host's store, children and push.
 */
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import type { Tx } from "@earendil-works/pi-durable";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { library, type Spec } from "../children/library.ts";
import { type ModelChoice, subagentModel } from "../children/model.ts";
import { CLI_CALLER } from "../protocol/env.ts";
import { conversationHandle, displayName, parseHandle, sessionHandle } from "../protocol/handle.ts";
import { type ChildInfo, type Request, type Replies, ThinkingLevel } from "../protocol/requests.ts";
import { type Connection, serveWatch } from "./connection.ts";
import { queueDelivery } from "./deliveries.ts";
import type { Push } from "./push.ts";
import { queryConversation } from "./query.ts";
import {
	addRecord,
	addRequest,
	ChildRecords,
	childRecord,
	conversationEntry,
	markRead,
	markUserAbort,
	recordsByAge,
	renameRecord,
	spawnedHandle,
	type UnreadAnswers,
	unreadAnswers,
} from "./records.ts";
import { savedSession, savedSessions, type Sessions } from "./sessions.ts";
import {
	childInfo,
	childOf,
	endChildren,
	find,
	type Found,
	refuseEnded,
	type TargetHost,
	turnRunning,
} from "./targets.ts";
import { watchConversation } from "./watch.ts";

const context = BACKGROUND_CONTEXT;

/** The depth limit of the subagent tree when Pi's global settings have no valid `agentDepthLimit`. */
const DEPTH_LIMIT = 4;
const DepthSetting = Type.Object({ agentDepthLimit: Type.Integer({ minimum: 1 }) });

const ThinkingSetting = Type.Object({ subagentThinkingLevel: ThinkingLevel });

/** The answer of a `wait` for a turn whose answer a push already gave. */
const NO_NEW_ANSWERS = "No new answers: the last answer came as a message.";

/** What every request of the host uses. */
export type Base = TargetHost & {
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

type Handler = Base & {
	/** Aborted when the connection of the request closes. */
	readonly signal: AbortSignal;
	/** The socket of the request. The in-process tool has none. */
	readonly connection?: Connection;
};

type RequestOf<T extends Request["type"]> = Extract<Request, { type: T }>;

/** Handles `request`. */
export function handleRequest<T extends Request["type"]>(request: RequestOf<T>, handler: Handler): Promise<Replies[T]>;
export async function handleRequest(request: Request, handler: Handler): Promise<Replies[Request["type"]]> {
	switch (request.type) {
		case "hello":
			return { pid: process.pid };
		case "spawn":
			return spawnChild(request, handler);
		case "send":
			return send(request, handler);
		case "input":
			return sendTo(request, await find(handler, request.handle), handler);
		case "wait":
			return handler.push.whileActive(request.handle, () => waitChild(request, handler));
		case "answers":
			return answers(request, handler);
		case "busy":
			handler.push.busy(request.caller, request.busy);

			if (request.name !== undefined) await handler.sessions.rename(request.caller, request.name);

			return {};
		case "status":
			return (await find(handler, request.handle)).info();
		case "abort":
			return abort(request, handler);
		case "query":
			return queryConversation(request, handler);
		case "watch":
			return serveWatch(connectionOf(handler), (options) => watchConversation(handler, request.handle, options));
		case "list":
			return list(request, handler);
		case "rename":
			return rename(request, handler);
		case "stop":
			return stop(request, handler);
	}
}

function connectionOf({ connection }: Handler): Connection {
	if (connection === undefined) throw new Error("This request needs a connection");

	return connection;
}

/**
 * Sends the message of `request`, after the line of its sender, to any agent of the host or to a Pi session. Only a
 * child of the caller gets the request in its record, so only its answer comes back to the caller.
 */
async function send(request: RequestOf<"send">, handler: Handler): Promise<Replies["send"]> {
	const { handle, caller, requestId, notify } = request;
	const target = parseHandle(handle);
	const sent = { ...request, message: `${await senderLine(handler, caller)}${request.message}` };

	if (target.kind === "session") return sendToSession(sent, target.caller, handler);
	const found = await find(handler, handle);

	if (found.record?.caller !== caller) return sendTo(sent, found, handler);

	// The request goes into the record in the commit that makes it the last request, so a wait that sees it as the last
	// request finds it there.
	return handler.push.whileActive(found.handle, () =>
		sendTo(sent, found, handler, (tx) => addRequest(tx, found.handle, requestId, { notify })),
	);
}

/**
 * The line that names the sender `caller` before its message: a child, another conversation of the host, or else a Pi
 * session, also one that the host does not know. `cli`, a terminal that is not an agent, is the user and has no line.
 */
async function senderLine({ harness, place }: Handler, caller: string): Promise<string> {
	if (caller === CLI_CALLER) return "";
	const line = (handle: string, name: string | undefined) => `[from ${displayName({ handle, name })}]\n`;
	const records = await harness.snapshot(ChildRecords, context);
	const child = conversationEntry(Object.entries(records?.children ?? {}), caller);

	if (child !== undefined) return line(child[0], child[1].name);
	const lineage = await library.lineage(place.store, caller, context);

	if (lineage !== undefined) return line(conversationHandle(caller), lineage.key);
	const session = (await savedSessions(harness)).find((saved) => saved.caller === caller);

	return line(sessionHandle(caller), session?.name ?? "Pi session");
}

/**
 * Queues the message of `request` for the Pi session `caller`, which gets it in the reply of its `answers` request: at
 * once while its run works, as a steer, else as a new turn. A repeated request queues nothing.
 */
async function sendToSession(
	request: RequestOf<"send">,
	caller: string,
	{ harness }: Handler,
): Promise<Replies["send"]> {
	const { handle, message } = request;

	const name = await harness.commit(async (tx) => {
		const saved = await savedSession(tx, caller);

		if (saved === undefined) throw new Error(`Unknown subagent: ${handle}`);
		await queueDelivery(tx, { key: `send:${request.requestId}`, to: caller, text: message, steers: true });

		return saved.name;
	}, context);

	return { verb: "Queued for", session: name === undefined ? { handle } : { handle, name } };
}

/**
 * Sends the message of `request` to `found`. The verb comes from the conversation's own turn, so a child that only its
 * children hold is prompted.
 */
async function sendTo(
	request: RequestOf<"send" | "input">,
	found: Found,
	{ harness }: Handler,
	admitted?: (tx: Tx) => Promise<void>,
): Promise<Replies["input"]> {
	const busy = await turnRunning(harness, found.conversation.id);
	// A conversation that is not a child takes input only while it works, so its input is always a steer.
	const followUp = request.followUp && found.record !== undefined;
	const whenBusy = followUp ? "followUp" : "steer";

	await found.send({ type: "input", content: request.message, whenBusy, requestId: request.requestId }, admitted);

	return { verb: !busy ? "Prompted" : followUp ? "Queued follow-up for" : "Steered", child: await found.info() };
}

async function answers(request: RequestOf<"answers">, handler: Handler): Promise<Replies["answers"]> {
	const connection = connectionOf(handler);
	await handler.sessions.listen(request.caller, connection.socket);

	return handler.push.listen(request.caller, connection);
}

async function list(request: RequestOf<"list">, handler: Handler): Promise<Replies["list"]> {
	const own = recordsByAge(await handler.harness.snapshot(ChildRecords, context)).filter(
		([, record]) => record.caller === request.caller,
	);

	return Promise.all(own.map(([handle]) => childInfo(handler, handle)));
}

async function rename(request: RequestOf<"rename">, handler: Handler): Promise<Replies["rename"]> {
	const { handle, record } = await find(handler, request.handle);

	if (record?.caller !== request.caller) throw notOwn(handle);
	await renameRecord(handler.harness, handle, request.name);

	return childInfo(handler, handle);
}

async function stop(request: RequestOf<"stop">, handler: Handler): Promise<Replies["stop"]> {
	const { handle, record, conversation } = await find(handler, request.handle);

	if (request.caller !== CLI_CALLER && record?.caller !== request.caller) throw notOwn(handle);

	if (record === undefined) await conversation.abort(context);
	else await endChildren(handler, [record], { keepAnswers: false });

	return record?.name === undefined ? { handle } : { handle, name: record.name };
}

function notOwn(handle: string): Error {
	return new Error(`Subagent ${handle} belongs to another session`);
}

/**
 * Aborts the turn of an agent for the user. A child first gets the requests of that turn marked, so that their answer
 * is the abort of the user, not a failure.
 */
async function abort(request: RequestOf<"abort">, handler: Handler): Promise<ChildInfo> {
	const { handle, record, conversation, info } = await find(handler, request.handle);

	if (record !== undefined) await markUserAbort(handler.harness, handle);
	await conversation.abort(context);

	return info();
}

async function spawnChild(request: RequestOf<"spawn">, handler: Handler): Promise<ChildInfo> {
	const { harness, place } = handler;
	const { caller, thinking, tools } = request;
	let handle = await spawnedHandle(harness, request.requestId);

	if (handle === undefined) {
		// A caller that is a conversation of this host is the parent; any other caller is a root.
		const hosted = (await library.lineage(place.store, caller, context)) !== undefined;
		const settings = await spawnSettings(handler.settings);

		const spec: Spec = {
			...(hosted ? { parent: caller } : { root: caller }),
			...spawnModel(request, settings.model),
			...(thinking === undefined ? {} : { thinking }),
			...(tools === undefined ? {} : { tools }),
			fallbackThinking: settings.thinking ?? request.callerThinking,
			cwd: request.cwd,
			limit: settings.limit,
		};

		// The record is written in the commit that creates the child, so a retry after a crash finds both or none.
		await library.open(place, handler.owner, `sub:${request.requestId}`, spec, context, (tx, conversationId) =>
			addRecord(tx, request.requestId, { caller, conversationId, name: request.name }),
		);

		handle = await spawnedHandle(harness, request.requestId);

		if (handle === undefined) throw new Error(`Missing subagent of ${request.requestId}`);
	}

	const child = handle;
	// The request ID makes a repeated spawn find the first submission, also after a crash before it.
	const requestId = `spawn:${request.requestId}`;
	const found = await find(handler, child);
	await found.send({ type: "input", content: request.prompt, requestId }, (tx) =>
		addRequest(tx, child, requestId, { notify: request.notify }),
	);

	return found.info();
}

async function waitChild(request: RequestOf<"wait">, handler: Handler): Promise<Replies["wait"]> {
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
	if (text.end === "failed") throw new Error(text.text);

	return text.end === "stopped" ? { answer: text.text, stopped: true } : { answer: text.text };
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
function spawnModel(request: RequestOf<"spawn">, setting: SpawnSettings["model"]): ModelChoice {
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
