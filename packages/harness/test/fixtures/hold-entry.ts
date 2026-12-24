/**
 * An entry that holds one push to a conversation of the host until the test releases it, between the take of its sweep
 * and the commit of its input. The host loads this module apart from the tests, so the entry and the tests share their
 * state through `globalThis`.
 */
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { EntryDelivery } from "../../host/deliveries.ts";
import type { EntryHandles } from "../../host/entries.ts";

/** What the entry shares with the tests. */
export type HoldShared = {
	/** Whether the entry holds the next push. */
	armed: boolean;
	/** True while the entry holds a push. */
	holding: boolean;
	/** Releases the held push. */
	release: PromiseWithResolvers<void>;
	/** Queues a delivery in a commit of its own with the `deliver` handle of the entry, and gives whether it queued it. */
	deliver?: (delivery: EntryDelivery) => Promise<boolean>;
};

declare global {
	/** The state of the entry, which the tests and the host share in this process. */
	var harnessHold: HoldShared | undefined;
}

/** The module of the entry, for `setEntry`. */
export const HOLD_MODULE = fileURLToPath(import.meta.url);

/** The state that the entry shares with the tests. */
export function holdShared(): HoldShared {
	globalThis.harnessHold ??= { armed: false, holding: false, release: Promise.withResolvers() };

	return globalThis.harnessHold;
}

/** Holds the next push to a conversation of the host, with a new release. */
export function holdNext(): void {
	const shared = holdShared();
	shared.release = Promise.withResolvers();
	shared.armed = true;
}

export default function holdEntry({ deliver, place }: Pick<EntryHandles, "deliver" | "place">) {
	const shared = holdShared();
	shared.deliver = async (delivery) => {
		let queued = false;

		await place.store.commit(async (tx) => {
			queued = await deliver(tx, delivery);

			return undefined;
		}, BACKGROUND_CONTEXT);

		return queued;
	};

	const open = async ({ harness }: { readonly harness: Harness }) => {
		const commit = harness.commit.bind(harness);

		harness.commit = async (change, context, options) => {
			// The push commits an input to a conversation in its private method `#push`, and nothing else does.
			if (shared.armed && new Error().stack?.includes("Push.#push ") === true) {
				shared.armed = false;
				shared.holding = true;
				await shared.release.promise;
				shared.holding = false;
			}

			return commit(change, context, options);
		};
	};

	return { extensions: [], open, close: async () => {} };
}
