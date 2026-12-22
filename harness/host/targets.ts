/** The agents that the requests of the host name by a handle, their info, and the end of the children. */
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
import { type Child, createChildren, type Input, type Owner, type Place } from "../children/library.ts";
import { conversationHandle, parseHandle } from "../protocol/handle.ts";
import type { ChildInfo } from "../protocol/requests.ts";
import {
	type ChildRecord,
	ChildRecords,
	childRecord,
	conversationEntry,
	isHeld,
	markAllRead,
	recordOf,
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

/** An agent that a handle names. */
export type Found = {
	readonly handle: string;
	/** The record of a child; none for another conversation, such as an agent of a workflow. */
	readonly record: ChildRecord | undefined;
	readonly conversation: Conversation;
	readonly info: () => Promise<ChildInfo>;
	/**
	 * Sends `input`, which resumes an ended child. `admitted` runs in the commit that admits it. A conversation with no
	 * record takes it only while it works, and has no `admitted`.
	 */
	readonly send: (input: Input, admitted?: (tx: Tx) => Promise<void>) => Promise<void>;
};

/** The agent that `handle` names. The `conversation:<id>` of a child names that child. */
export async function find(host: TargetHost, handle: string): Promise<Found> {
	const parsed = parseHandle(handle);

	if (parsed.kind === "session") throw new Error(`${handle} is a Pi session: it only takes a send`);

	if (parsed.kind === "child") return foundChild(host, handle, await childRecord(host.harness, handle));
	const records = await host.harness.snapshot(ChildRecords, context);
	const entry = conversationEntry(Object.entries(records?.children ?? {}), parsed.id);

	return entry === undefined ? foundConversation(host, parsed.id) : foundChild(host, ...entry);
}

async function foundChild(host: TargetHost, handle: string, record: ChildRecord): Promise<Found> {
	const child = await childOf(host, record);

	return {
		handle,
		record,
		conversation: child.conversation,
		info: () => childInfo(host, handle),
		send: (input, admitted) => child.send(input, context, admitted === undefined ? {} : { admitted }),
	};
}

async function foundConversation(host: TargetHost, id: string): Promise<Found> {
	const child = await library.inspect(host.place, id, context);

	if (child === undefined) throw new Error(`Unknown conversation: ${id}`);
	const { conversation, lineage } = child;
	const handle = conversationHandle(id);

	return {
		handle,
		record: undefined,
		conversation,
		info: async () => ({
			handle,
			name: lineage.key,
			state: await child.state(context),
			...(await agentFields(conversation)),
		}),
		send: async (input) => {
			try {
				await conversation.submit({ ...input, whenBusy: "steer", whenIdle: "reject" }, context);
			} catch (error) {
				if (error instanceof durable.ConversationIdle)
					throw new Error(`${lineage.key} takes input only while it works`);
				throw error;
			}
		},
	};
}

/** Refuses a wait on an ended child: its last turn was aborted, so it has no answer to give. */
export async function refuseEnded(child: Child): Promise<void> {
	if ((await child.state(context)) === "ended") {
		throw new Error(`The child ${child.id} ended: send a message to resume it`);
	}
}

/**
 * Ends the children of `records` and the children they spawned, and marks the requests of the ended children read, so
 * that they hold no caller. With `keepAnswers`, the records of `records` stay unread, so their callers still get their
 * answers. The records stay, so a `send` resumes a child. A repeat finishes an end.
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

	if (options.keepAnswers) for (const record of records) ended.delete(String(record.conversationId));
	await markAllRead(host.harness, ended);
}

export async function childOf(host: TargetHost, record: ChildRecord): Promise<Child> {
	const child = await library.find(host.place, host.owner, { id: String(record.conversationId) }, context);

	if (child === undefined) throw new Error(`Missing conversation ${record.conversationId}`);

	return child;
}

/** The info of the child `handle`. It is `busy` also while one of its own children holds it, unless it ended. */
export async function childInfo(host: TargetHost, handle: string): Promise<ChildInfo> {
	const child = await childOf(host, await childRecord(host.harness, handle));
	const own = await child.state(context);
	const records = await host.harness.snapshot(ChildRecords, context);
	const state = own !== "ended" && isHeld(records, child.id) ? "busy" : own;
	const name = recordOf(records, handle)?.name;

	return { handle, ...(name === undefined ? {} : { name }), state, ...(await agentFields(child.conversation)) };
}

/** The model, thinking level and directory of the agent of `conversation`, for its info. */
async function agentFields(
	conversation: Conversation,
): Promise<Pick<ChildInfo, "provider" | "model" | "thinking" | "cwd">> {
	const { model, cwd, thinkingLevel } = await conversation.agent(context);

	if (model === undefined) throw new Error(`The conversation ${conversation.id} has no model`);

	if (cwd === undefined) throw new Error(`The conversation ${conversation.id} has no working directory`);

	return { provider: model.provider, model: model.modelId, thinking: thinkingLevel, cwd };
}

/** Whether `change` ends a turn: a live document with no run, or retired. */
export function turnEnded(change: CommitChange): boolean {
	if (change.type !== "document" || change.record.kind !== LiveDoc.definition.kind) return false;

	return change.kind === "retire" || change.value.run === undefined;
}

/** Whether the conversation `id` runs a turn of its own, whatever its children do. */
export async function turnRunning(harness: Harness, id: ConversationId): Promise<boolean> {
	return (await harness.snapshot(LiveDoc, id, context))?.run !== undefined;
}

/** Whether the conversation `id` runs a turn of its own in `tx`, as `turnRunning` says outside a commit. */
export async function turnRunningIn(tx: Tx, id: ConversationId): Promise<boolean> {
	return (await tx.doc(LiveDoc, id)).run !== undefined;
}
