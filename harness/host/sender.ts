/**
 * The sender of a message between agents: the handle and the name of its caller, and the sender line that the host puts
 * before a `send` message, so the target knows who wrote it.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { CLI_CALLER } from "../protocol/env.ts";
import { runDisplayName } from "../protocol/labels.ts";
import { conversationHandle, sessionHandle } from "../protocol/target.ts";
import { ChildRecords, conversationEntry } from "./records.ts";
import { savedSessions } from "./sessions.ts";
import { library, type TargetHost } from "./targets.ts";

const context = BACKGROUND_CONTEXT;

/** The handle and the name of the sender of a message. */
export type Sender = { readonly handle: string; readonly name?: string };

/**
 * The sender `caller`: a child by handle, a conversation of the children library, or else a Pi session, also one that
 * opened no `answers` request yet, so the handle of each sender is a target of `send`. `cli`, a terminal that is not an
 * agent, is the user, so it has no sender.
 */
export async function senderOf(
	host: Pick<TargetHost, "harness" | "place">,
	caller: string,
): Promise<Sender | undefined> {
	if (caller === CLI_CALLER) return undefined;
	const records = await host.harness.snapshot(ChildRecords, context);
	const child = conversationEntry(Object.entries(records?.children ?? {}), caller);

	if (child !== undefined) {
		const [handle, { name }] = child;

		return name === undefined ? { handle } : { handle, name };
	}

	const lineage = await library.lineage(host.place.store, caller, context);

	if (lineage !== undefined) return { handle: conversationHandle(caller), name: lineage.key };
	const session = (await savedSessions(host.harness)).find((saved) => saved.caller === caller);

	return { handle: sessionHandle(caller), name: session?.said?.name ?? "Pi session" };
}

/** `message` after the line that names `sender`, or `message` alone without a sender. */
export function withSenderLine(sender: Sender | undefined, message: string): string {
	return sender === undefined ? message : `[from ${runDisplayName(sender)}]\n${message}`;
}
