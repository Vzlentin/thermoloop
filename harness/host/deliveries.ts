/**
 * The queue of the texts that an entry delivers and that a `send` gives a Pi session. The push sends each one once for
 * its key: as input to a conversation of the host, or in the reply of the `answers` request of a Pi session.
 */
import type { Context } from "@earendil-works/chord/context";
import { defineDoc, type Harness, type Tx } from "@earendil-works/pi-durable";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { boundedReplay } from "../children/checkpoint.ts";
import { library } from "../children/library.ts";
import { CLI_CALLER } from "../protocol/env.ts";

/** A delivery of an entry: the text that goes to the conversation or Pi session `to` once for the key `key`. */
export const EntryDelivery = Type.Object({
	key: Type.String({ minLength: 1 }),
	to: Type.String({ minLength: 1 }),
	text: Type.String({ minLength: 1 }),
});

export type EntryDelivery = Static<typeof EntryDelivery>;

/** A delivery that waits. One that `steers` goes to a Pi session while it works, too: only a `send` sets it. */
export type QueuedDelivery = EntryDelivery & { readonly steers?: true };

/**
 * The deliveries that wait, oldest first, and the key of each one that went. A Pi session keeps no request ID, and one
 * input of a conversation can hold more than one delivery, so only `sent` knows them all.
 */
const Deliveries = defineDoc<{ deliveries: QueuedDelivery[]; sent: { key: string; to: string }[] }>({
	kind: "harness.deliveries",
	version: 1,
	scope: "session",
	checkpointWhen: boundedReplay,
	initial: () => ({ deliveries: [], sent: [] }),
});

/** The kind of the document of the queue. */
export const DELIVERIES_KIND = Deliveries.definition.kind;

/** Queues `delivery` of an entry in `tx`, as `EntryHandles.deliver` says. */
export async function deliver(tx: Tx, delivery: EntryDelivery): Promise<boolean> {
	if (!Value.Check(EntryDelivery, delivery)) throw new Error("Invalid delivery: it needs a key, a to and a text");
	const { key, to, text } = delivery;

	if ((/^[0-9]+$/.test(to) || to === CLI_CALLER) && (await library.opened(tx, to)) === undefined) {
		throw new Error(`${to} is not a conversation or a Pi session of the host`);
	}

	return queueDelivery(tx, { key, to, text });
}

/** Queues `delivery` in `tx`, and gives whether it did: not when its key waits for its `to`, or went to it. */
export async function queueDelivery(tx: Tx, delivery: QueuedDelivery): Promise<boolean> {
	const queue = await tx.doc(Deliveries);

	if ([...queue.deliveries, ...queue.sent].some((each) => each.key === delivery.key && each.to === delivery.to)) {
		return false;
	}

	queue.deliveries.push(delivery);

	return true;
}

/** The deliveries that wait, oldest first. */
export async function readDeliveries(harness: Pick<Harness, "snapshot">, context: Context): Promise<QueuedDelivery[]> {
	return (await harness.snapshot(Deliveries, context))?.deliveries ?? [];
}

/** Whether the delivery `key` of `to` waits in `tx`. */
export async function waitsDelivery(tx: Tx, key: string, to: string): Promise<boolean> {
	return (await tx.doc(Deliveries)).deliveries.some((each) => each.key === key && each.to === to);
}

/** Moves the delivery `key` of `to` in `tx` from the ones that wait to the ones that went. */
export async function removeDelivery(tx: Tx, key: string, to: string): Promise<void> {
	const queue = await tx.doc(Deliveries);
	queue.deliveries = queue.deliveries.filter((each) => each.key !== key || each.to !== to);
	queue.sent.push({ key, to });
}
