/** The socket of a request, for the replies that need more than one line. */
import { once } from "node:events";
import type { Socket } from "node:net";
import type { JsonValue } from "@earendil-works/chord/json";

/**
 * The socket of a request, and a hook that runs `run` once the reply goes to the socket. `written` resolves once the
 * write ends, with false when it failed.
 */
export type Connection = {
	readonly socket: Socket;
	/** Aborts when the socket or the host closes. */
	readonly signal: AbortSignal;
	afterReply(run: (written: Promise<boolean>) => void): void;
};

/** What a watch gets: where it sends its events, and the signal that stops it. */
export type WatchOptions<Event = JsonValue> = {
	/** Sends `event`. It is false when the client must drain first. */
	emit(event: Event): boolean;
	/** Resolves once the client drained. */
	drained(): Promise<void>;
	/** Ends the connection, once the events before it are written. */
	end(): void;
	/** Aborts when the socket or the host closes. */
	readonly signal: AbortSignal;
};

/**
 * Opens `watch` on `connection`, and gives its state as the reply. Each event is one `{ event }` line after the reply,
 * in order: the events before the reply wait for it. A watch that fails sends no event.
 */
export async function serveWatch<State, Event>(
	{ socket, signal, afterReply }: Connection,
	watch: (options: WatchOptions<Event>) => Promise<State>,
): Promise<State> {
	/** The events that wait for the reply, until it is written. */
	let waiting: Event[] | undefined = [];
	let ended = false;

	const write = (event: Event) => !socket.writable || socket.write(`${JSON.stringify({ event })}\n`);

	const state = await watch({
		signal,
		emit: (event) => {
			if (ended) return true;

			if (waiting === undefined) return write(event);
			waiting.push(event);

			return true;
		},
		drained: async () => {
			// A socket that closes first never drains: the wait then goes with it.
			if (socket.writableNeedDrain) await once(socket, "drain").catch(() => undefined);
		},
		end: () => {
			ended = true;

			if (waiting === undefined) socket.end();
		},
	});

	afterReply(() => {
		for (const event of waiting ?? []) write(event);
		waiting = undefined;

		if (ended) socket.end();
	});

	return state;
}
