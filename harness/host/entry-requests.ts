/**
 * The requests of the types that the entries serve: a handler that gives the reply, or a watch that gives the state as
 * the reply and then sends the events of the entry.
 */
import { once } from "node:events";
import type { JsonValue } from "@earendil-works/chord/json";
import type { EntryLine, EntryRequest } from "./entries.ts";
import type { Connection } from "./push.ts";

/**
 * The reply of the entry's `served` type to `request`. A watch needs `connection`, and fails without it with
 * `A <type> watch needs a connection`.
 */
export function serveEntryRequest(
	served: EntryRequest,
	request: EntryLine,
	signal: AbortSignal,
	connection: Connection,
): Promise<JsonValue> {
	if (served.handle !== undefined) return served.handle(request, { signal });

	return serveEntryWatch(connection, signal, (options) => served.watch(request, options));
}

/** What a watch of an entry gets: where it sends its events, and the signal that stops it. */
export type EntryWatchOptions = {
	/** Sends `event`. It is false when the client must drain first. */
	emit(event: JsonValue): boolean;
	/** Resolves once the client drained. */
	drained(): Promise<void>;
	/** Ends the watch for the client. */
	end(): void;
	/** Aborts when the socket or the host closes. */
	readonly signal: AbortSignal;
};

/**
 * Opens the watch `watch` on `connection`, and returns its state as the reply. Each `emit` of the watch becomes one
 * `{ event }` line after the reply, in order: the events before the reply wait for it. `emit` is false when the socket
 * holds the line until it drains, and `drained` waits for that. `end` ends the connection once the reply and the events
 * before it are written. A watch that fails sends no event.
 */
async function serveEntryWatch(
	connection: Connection,
	signal: AbortSignal,
	watch: (options: EntryWatchOptions) => Promise<JsonValue>,
): Promise<JsonValue> {
	const { socket } = connection;
	/** The events that wait for the reply, until it is written. */
	let waiting: JsonValue[] | undefined = [];
	let ended = false;

	const write = (event: JsonValue) => !socket.writable || socket.write(`${JSON.stringify({ event })}\n`);

	const close = () => {
		if (socket.writable) socket.end();
	};

	const emit = (event: JsonValue) => {
		if (ended) return true;

		if (waiting === undefined) return write(event);
		waiting.push(event);

		return true;
	};

	// A socket that closes first never drains: the wait then goes with it.
	const drained = () =>
		socket.writableNeedDrain
			? once(socket, "drain").then(
					() => undefined,
					() => undefined,
				)
			: Promise.resolve();

	const end = () => {
		if (ended) return;
		ended = true;

		if (waiting === undefined) close();
	};

	let state: JsonValue;

	try {
		state = await watch({ signal, emit, drained, end });
	} catch (error) {
		ended = true;
		throw error;
	}

	connection.afterReply(() => {
		const events = waiting ?? [];
		waiting = undefined;

		for (const event of events) write(event);

		if (ended) close();
	});

	return state;
}
