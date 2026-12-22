/**
 * The deliveries of the entries and of the sends to Pi sessions: texts that wait to go to hosted conversations as
 * input, or to Pi sessions in the reply of their `answers` request, once for each key. The push sends each one, then
 * removes it from the queue and keeps its key as sent. A delivery to a Pi session that waits longer than its time to
 * live expires: it leaves the queue unsent, and its key is not kept as sent.
 */
import type { Context } from "@earendil-works/chord/context";
import { type ConversationId, defineDoc, type Harness, type Tx } from "@earendil-works/pi-durable";
import { type Static, Type } from "typebox";
import { boundedReplay } from "../protocol/checkpoint.ts";
import { CLI_CALLER } from "../protocol/env.ts";
import { library } from "./targets.ts";

/** A delivery of an entry: the text that goes to the conversation or Pi session `to` once for the key `key`. */
export const EntryDelivery = Type.Object({
	key: Type.String({ minLength: 1 }),
	to: Type.String({ minLength: 1 }),
	text: Type.String({ minLength: 1 }),
});

export type EntryDelivery = Static<typeof EntryDelivery>;

/** The key of a delivery and its destination. */
type Sent = { key: string; to: string };

/**
 * A delivery that waits in the queue. Only `queueSend` sets `steers`, for a `send` to a Pi session, which steers its
 * run while it works; an entry cannot set it. `queuedAt` is the time of the queue in epoch milliseconds.
 */
export type QueuedDelivery = EntryDelivery & { readonly steers?: true; readonly queuedAt: number };

/** How long a delivery to a Pi session waits in the queue before it expires: 7 days. */
export const DELIVERY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The deliveries that wait, oldest first, and the deliveries that went to their conversations. A Pi session keeps no
 * request ID, and the input of a hosted conversation can hold more than one delivery under one request ID, so `sent`
 * keeps the key of each delivery that went.
 */
const Deliveries = defineDoc<{ deliveries: QueuedDelivery[]; sent: Sent[] }>({
	kind: "harness.deliveries",
	version: 1,
	scope: "session",
	checkpointWhen: boundedReplay,
	initial: () => ({ deliveries: [], sent: [] }),
});

/** The kind of the document of the queue. */
export const DELIVERIES_KIND = Deliveries.definition.kind;

/** The key of the delivery of the `send` request `requestId` to a Pi session. */
export function sendDeliveryKey(requestId: string): string {
	return `send:${requestId}`;
}

/** The request ID of the input of the delivery `key`. The conversation takes a request ID once. */
export function deliveryRequest(key: string): string {
	return `delivery:${key}`;
}

/**
 * The target of a delivery of an entry to `to` in `tx`: the conversation of `to` when the children library opened it,
 * or undefined for a Pi session, also one that the host does not know now: its delivery waits until a caller with that
 * ID opens an `answers` request. Another `to` of digits, and `CLI_CALLER`, throw.
 */
export async function deliveryTarget(tx: Tx, to: string): Promise<ConversationId | undefined> {
	const id = await library.opened(tx, to);

	if (id === undefined && (/^[0-9]+$/.test(to) || to === CLI_CALLER)) {
		throw new Error(`${to} is not a conversation or a Pi session of the host`);
	}

	return id;
}

/**
 * Queues `delivery` for the push in `tx`. `id` is the target of its `to` from `deliveryTarget`. It does nothing when
 * the key waits for `to`, or when `to` took it, and gives whether it queued the delivery.
 */
export async function queueDelivery(tx: Tx, id: ConversationId | undefined, delivery: EntryDelivery): Promise<boolean> {
	const { key, to, text } = delivery;

	return queue(tx, id, { key, to, text, queuedAt: Date.now() });
}

/**
 * Queues `delivery`, a `send` to a Pi session, in `tx`, marked to steer the run of the session while it works. It does
 * nothing when the key waits for its `to`, or when its `to` took it, and gives whether it queued the delivery.
 */
export async function queueSend(tx: Tx, delivery: EntryDelivery): Promise<boolean> {
	const { key, to, text } = delivery;

	return queue(tx, undefined, { key, to, text, steers: true, queuedAt: Date.now() });
}

/** Queues `delivery` in `tx`, as `queueDelivery` says. */
async function queue(tx: Tx, id: ConversationId | undefined, delivery: QueuedDelivery): Promise<boolean> {
	const { key, to } = delivery;
	const queued = await tx.doc(Deliveries);
	const same = (each: Sent) => each.key === key && each.to === to;

	if (queued.deliveries.some(same) || queued.sent.some(same)) return false;

	if (id !== undefined && (await tx.submissionByRequest(id, deliveryRequest(key))) !== undefined) return false;
	queued.deliveries.push(delivery);

	return true;
}

/**
 * Removes from the queue in `tx` each delivery of `expiring` whose `to` is not a conversation of the host. It keeps no
 * key in `sent`, and changes the document only when a delivery goes. It gives the key and the `to` of each delivery
 * that it removed.
 */
export async function expireDeliveries(tx: Tx, expiring: readonly Sent[]): Promise<Sent[]> {
	const queue = await tx.doc(Deliveries);
	const staying: QueuedDelivery[] = [];
	const removed: Sent[] = [];

	for (const delivery of queue.deliveries) {
		const { key, to } = delivery;

		if (expiring.some((each) => each.key === key && each.to === to) && (await library.opened(tx, to)) === undefined)
			removed.push({ key, to });
		else staying.push(delivery);
	}

	if (removed.length > 0) queue.deliveries = staying;

	return removed;
}

/** The deliveries that wait, oldest first. */
export async function readDeliveries(harness: Pick<Harness, "snapshot">, context: Context): Promise<QueuedDelivery[]> {
	return (await harness.snapshot(Deliveries, context))?.deliveries ?? [];
}

/** Whether the delivery `key` of `to` waits in the queue in `tx`. */
export async function waitsDelivery(tx: Tx, key: string, to: string): Promise<boolean> {
	return (await tx.doc(Deliveries)).deliveries.some((each) => each.key === key && each.to === to);
}

/**
 * Removes the delivery `key` of `to` from the queue in `tx`, after its input or after the reply to the `answers`
 * request of the Pi session `to`, and keeps the key in `sent`.
 */
export async function removeDelivery(tx: Tx, key: string, to: string): Promise<void> {
	const queue = await tx.doc(Deliveries);
	queue.deliveries = queue.deliveries.filter((each) => each.key !== key || each.to !== to);
	queue.sent = [...queue.sent, { key, to }];
}
