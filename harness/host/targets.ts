/**
 * The targets of the host's requests: the children by handle, and the conversations of the children library by ID, with
 * their info, and the end of the children.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import * as durable from "@earendil-works/pi-durable";
import {
	type CommitChange,
	type Conversation,
	type ConversationId,
	type Harness,
	LiveDoc,
	type Tx,
} from "@earendil-works/pi-durable";
import { type Child, createChildren, type Input, type Owner, type Place, type State } from "../children/library.ts";
import { CLI_CALLER } from "../protocol/env.ts";
import type { ChildInfo, ChildState } from "../protocol/requests.ts";
import type { Target } from "../protocol/target.ts";
import {
	type ChildRecord,
	ChildRecords,
	type ChildrenState,
	childRecord,
	conversationEntry,
	isHeld,
	markAllRead,
	ownRecord,
} from "./records.ts";

const context = BACKGROUND_CONTEXT;

/** What the targets use of the host. */
export type TargetHost = {
	readonly harness: Harness;
	/** The host's store, models and tools, for the children library. */
	readonly place: Place;
	readonly owner: Owner;
};

/** The children library, on this process's pi-durable. */
export const library = createChildren(durable);

/**
 * The conversation of `ref`: a child by handle, or a conversation of the children library by ID, with its info, its
 * input, and the record of a child.
 */
export async function target(handler: TargetHost, ref: Target) {
	return ref.kind === "child"
		? childTarget(handler, ref.handle, await childRecord(handler.harness, ref.handle))
		: conversationTarget(handler, ref.id);
}

/** The conversation ID of `ref`, with no check of the caller of a child. */
export async function targetConversation(
	host: Pick<TargetHost, "harness" | "place">,
	ref: Target,
): Promise<ConversationId> {
	return ref.kind === "child"
		? (await childRecord(host.harness, ref.handle)).conversationId
		: (await libraryConversation(host.place, ref.id)).conversation.id;
}

export type Found = Awaited<ReturnType<typeof target>>;

/** The options of a child's `send`, which a target that is not a child does not take. */
export type SendOptions = Parameters<Child["send"]>[2];

/**
 * The target of the library conversation `id`, of any owner, such as a child of a task. It has no record, and it takes
 * input only while it works.
 */
async function conversationTarget(handler: TargetHost, id: string) {
	const child = await libraryConversation(handler.place, id);
	const { conversation, lineage } = child;

	const info = async (): Promise<ChildInfo> => ({
		handle: id,
		conversation: id,
		name: lineage.key,
		state: await child.state(context),
		...(await agentFields(conversation)),
	});

	return {
		conversation,
		info,
		send: async (input: Input) => {
			try {
				await conversation.submit({ ...input, whenBusy: "steer", whenIdle: "reject" }, context);
			} catch (error) {
				if (error instanceof durable.ConversationIdle)
					throw new Error(`${lineage.key} takes input only while it works`);
				throw error;
			}
		},
		record: undefined,
	};
}

/**
 * The conversation `id` that the children library opened, of any owner. A root, an unknown ID, or text that is not an
 * ID is refused.
 */
async function libraryConversation(place: Place, id: string) {
	const child = await library.inspect(place, id, context);

	if (child === undefined) throw new Error(`Unknown conversation: ${id}`);

	return child;
}

/**
 * The handle and the record of the child of `target`, when `caller`, which is not `cli`, spawned it. A conversation
 * with no record, such as a child of a task, is not a child of this host.
 */
async function callerEntry(
	host: Pick<TargetHost, "harness" | "place">,
	target: Target,
	caller: string,
): Promise<readonly [string, ChildRecord]> {
	if (target.kind === "child") return [target.handle, await ownRecord(host.harness, target.handle, caller)];
	const entry = await recordOfConversation(host, target.id);

	if (entry?.[1].caller !== caller) throw new Error(`The conversation ${target.id} is not a child of this caller`);

	return entry;
}

/**
 * The handle and the record of the child of `target` that `caller` stops. `cli`, a terminal that is not an agent, stops
 * any child, and gets nothing when the target has no record, such as a child of a task. Another caller gets what
 * `callerEntry` gives.
 */
export async function stoppedEntry(
	host: Pick<TargetHost, "harness" | "place">,
	target: Target,
	caller: string,
): Promise<readonly [string, ChildRecord] | undefined> {
	if (caller !== CLI_CALLER) return callerEntry(host, target, caller);

	return target.kind === "child"
		? [target.handle, await childRecord(host.harness, target.handle)]
		: recordOfConversation(host, target.id);
}

/** The handle and the record of the library conversation `id`, when it is a child of this host. */
async function recordOfConversation(
	host: Pick<TargetHost, "harness" | "place">,
	id: string,
): Promise<readonly [string, ChildRecord] | undefined> {
	const conversation = (await libraryConversation(host.place, id)).conversation.id;
	const state = await host.harness.snapshot(ChildRecords, context);

	return conversationEntry(Object.entries(state?.children ?? {}), String(conversation));
}

/**
 * The conversation of `caller` when the children library opened it, such as a child of this host; nothing for another
 * caller, such as a Pi session or `cli`.
 */
export async function callerConversation(
	host: Pick<TargetHost, "place">,
	caller: string,
): Promise<ConversationId | undefined> {
	return (await library.inspect(host.place, caller, context))?.conversation.id;
}

/**
 * The target of the child `handle`, whose record is `record`. An input resumes an ended child.
 */
export async function childTarget(handler: TargetHost, handle: string, record: ChildRecord) {
	const child = await childOf(handler, record);

	return {
		conversation: child.conversation,
		info: () => childInfo(handler, handle, record),
		send: async (input: Input, options?: SendOptions) => {
			await child.send(input, context, options);
		},
		record,
	};
}

/** Refuses a wait on an ended child: its last turn was aborted, so it has no answer to give. */
export async function refuseEnded(child: Child): Promise<void> {
	if ((await child.state(context)) === "ended") {
		throw new Error(`The child ${child.id} ended: send a message to resume it`);
	}
}

/**
 * Ends the children of `records` and the children they spawned, and marks the requests of the records of the ended
 * children read, so that they hold no caller. With `keepAnswers`, the records of `records` stay unread, so their
 * callers still get their answers. The records stay, so a `send` resumes a child. A repeat finishes an end.
 */
export async function endChildren(
	host: TargetHost,
	records: readonly ChildRecord[],
	options: { readonly keepAnswers: boolean },
): Promise<void> {
	const ended = new Set<string>();

	for (const record of records) {
		const child = await childOf(host, record);

		for (const id of await child.close(context)) ended.add(String(id));
	}

	const read = new Set(ended);

	if (options.keepAnswers) {
		for (const record of records) read.delete(String(record.conversationId));
	}

	await markAllRead(host.harness, read);
}

export async function childOf(handler: Pick<TargetHost, "place" | "owner">, record: ChildRecord): Promise<Child> {
	const child = await library.find(handler.place, handler.owner, { id: String(record.conversationId) }, context);

	if (child === undefined) throw new Error(`Missing conversation ${record.conversationId}`);

	return child;
}

/**
 * The info of `handle`. A caller that already has the record gives it as `record`.
 */
export async function childInfo(
	handler: Pick<TargetHost, "harness" | "place" | "owner">,
	handle: string,
	record?: ChildRecord,
): Promise<ChildInfo> {
	record ??= await childRecord(handler.harness, handle);
	const child = await childOf(handler, record);
	const childState = await child.state(context);
	const records = await handler.harness.snapshot(ChildRecords, context);
	const state = heldState(childState, records, record.conversationId);
	const fields = await agentFields(child.conversation);

	return record.name === undefined ? { handle, state, ...fields } : { handle, name: record.name, state, ...fields };
}

/**
 * The state of a child by handle, from `state`, the state of its conversation: `busy` also while one of its notify
 * children holds it, in `records`.
 */
function heldState(
	state: State,
	records: Readonly<ChildrenState> | undefined,
	conversationId: ConversationId,
): ChildState {
	// An ended child that still holds its caller is ended: it runs no turn until its next input.
	return state !== "ended" && isHeld(records, conversationId) ? "busy" : state;
}

/** The model, thinking level and directory of the agent of `conversation`, for its info. */
async function agentFields(
	conversation: Conversation,
): Promise<Pick<ChildInfo, "provider" | "model" | "thinking" | "cwd">> {
	const agent = await conversation.agent(context);
	const { model, cwd } = agent;

	if (model === undefined) throw new Error(`The conversation ${conversation.id} has no model`);

	if (cwd === undefined) throw new Error(`The conversation ${conversation.id} has no working directory`);

	return { provider: model.provider, model: model.modelId, thinking: agent.thinkingLevel, cwd };
}

/** Whether `change` ends a turn: a live document with no run, or retired. */
export function turnEnded(change: CommitChange): boolean {
	if (change.type !== "document" || change.record.kind !== LiveDoc.definition.kind) return false;

	return change.kind === "retire" || change.value.run === undefined;
}

/** Whether the conversation `id` runs a turn of its own, whatever its children do. */
export async function turnRunning(harness: Harness, id: ConversationId): Promise<boolean> {
	return (await harness.snapshot(durable.LiveDoc, id, context))?.run !== undefined;
}

/** Whether the conversation `id` runs a turn of its own in `tx`, as `turnRunning` says outside a commit. */
export async function turnRunningIn(tx: Tx, id: ConversationId): Promise<boolean> {
	return (await tx.doc(LiveDoc, id)).run !== undefined;
}
