/** The watch of a conversation, for a program that shows it. */
import { isDeepStrictEqual } from "node:util";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { CommitChange } from "@earendil-works/pi-durable";
import { CHILD_DOC_KIND } from "../children/library.ts";
import type { ChildInfo, Replies, WatchLine } from "../protocol/requests.ts";
import type { Target } from "../protocol/target.ts";
import type { WatchOptions } from "./connection.ts";
import { ChildRecords } from "./records.ts";
import { type TargetHost, target } from "./targets.ts";

/**
 * Watches the conversation of `ref`: its view and its child as the state, then an event for each commit to the
 * conversation, and one with no ops for each other change of the child, such as a rename or an end. While a slow client
 * drains, pi-durable folds the commits into one replacement of the view. The end of the conversation ends the watch.
 */
export async function watchConversation(
	host: TargetHost,
	ref: Target,
	{ emit, drained, end, signal }: WatchOptions<WatchLine>,
): Promise<Replies["watch"]> {
	const found = await target(host, ref);
	signal.throwIfAborted();
	let last: ChildInfo | undefined;
	// The events of the commits and of the child go one at a time, so no event has older info than the one before it.
	let queue = Promise.resolve();

	const send = (ops: WatchLine["ops"]) => {
		queue = queue.then(async () => {
			// Some store reads per commit; cache the agent fields if streaming gets slow. A store failure drops this event.
			const child = await found.info().catch(() => undefined);

			if (child === undefined || (ops.length === 0 && isDeepStrictEqual(child, last))) return;
			last = child;
			emit({ ops, child });
			await drained();
		});

		return queue;
	};

	const changesChild = (change: CommitChange) =>
		change.type === "document" &&
		(change.record.kind === ChildRecords.definition.kind ||
			(change.record.kind === CHILD_DOC_KIND && change.conversationId === found.conversation.id));

	const observation = host.harness.observeCommits({
		advance: ({ changes }) => {
			if (changes.some(changesChild)) void send([]);
		},
		end: () => {},
	});

	signal.addEventListener("abort", () => observation.detach(), { once: true });

	try {
		const child = await found.info();
		last ??= child;
		const watch = await found.conversation.watch(withAbortSignal(signal, BACKGROUND_CONTEXT));
		const view = watch.value;
		void watch.closed.then(end);
		watch.start(async (call) => {
			if (call.kind === "value") await send(call.ops);
		});

		return { view, child };
	} catch (error) {
		observation.detach();
		throw error;
	}
}
