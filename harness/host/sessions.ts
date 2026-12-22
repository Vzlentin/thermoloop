/**
 * The Pi sessions of the host. A session ends when it has no open `answers` socket for `SESSION_END_MS`, and its end
 * ends its children. The store keeps the sessions, so one that does not come back after a restart of the host ends too.
 */
import type { Socket } from "node:net";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, type Harness, type Tx } from "@earendil-works/pi-durable";
import { boundedReplay } from "../protocol/checkpoint.ts";
import { ChildRecords } from "./records.ts";
import { endChildren, type TargetHost } from "./targets.ts";

const context = BACKGROUND_CONTEXT;

/** How long a session may have no open `answers` socket before it ends. */
export const SESSION_END_MS = 30_000;

/** A Pi session of the host, and the name that it gave last. */
export type SavedSession = { caller: string; name?: string };

/** The sessions whose end did not run yet, in the order the host first saw them. */
export const SessionsDoc = defineDoc<{ sessions: SavedSession[] }>({
	kind: "subagent.sessions",
	version: 1,
	scope: "session",
	checkpointWhen: boundedReplay,
	initial: () => ({ sessions: [] }),
});

/** The Pi session `caller` of the host in `tx`, or nothing. */
export async function savedSession(tx: Tx, caller: string): Promise<SavedSession | undefined> {
	return (await tx.doc(SessionsDoc)).sessions.find((session) => session.caller === caller);
}

/** The Pi sessions of the store of `harness`. */
export async function savedSessions(harness: Harness): Promise<readonly SavedSession[]> {
	return (await harness.snapshot(SessionsDoc, context))?.sessions ?? [];
}

type SessionsHost = TargetHost & { readonly warn: (cause: unknown) => void };

/**
 * The sessions of the host and the timers of their ends. The end of a session closes its children and their subtrees,
 * and marks read the records of the subtrees only, so the session gets the answers of its own children when it comes
 * back.
 */
export class Sessions {
	readonly #host: SessionsHost;
	readonly #endMs: number;
	/** The open `answers` sockets of each session. A session has sockets, a timer, or an end in progress. */
	readonly #sockets = new Map<string, Set<Socket>>();
	readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
	/** The ends in progress, which `close()` awaits. */
	readonly #ending = new Set<Promise<void>>();
	#closed = false;

	private constructor(host: SessionsHost, endMs: number) {
		this.#host = host;
		this.#endMs = endMs;
	}

	/** The sessions of the store of `host`, each with a timer that ends it after `endMs`, unless its listener is back. */
	static async open(host: SessionsHost, endMs: number): Promise<Sessions> {
		const sessions = new Sessions(host, endMs);

		for (const { caller } of await savedSessions(host.harness)) sessions.#startTimer(caller);

		return sessions;
	}

	/** Counts `socket` as an open `answers` socket of `caller`, until it closes. */
	async listen(caller: string, socket: Socket): Promise<void> {
		if (this.#closed) return;

		// A destroyed socket is closed: its `close` event can be gone already.
		if (!socket.destroyed) {
			const sockets = this.#sockets.get(caller) ?? new Set<Socket>();
			this.#sockets.set(caller, sockets);

			if (!sockets.has(socket)) socket.once("close", () => this.#socketClosed(caller, socket));
			sockets.add(socket);
			clearTimeout(this.#timers.get(caller));
			this.#timers.delete(caller);
		}

		await this.#save({ caller });
	}

	/** Keeps the name `name` of `caller`. */
	async rename(caller: string, name: string): Promise<void> {
		if (!this.#closed) await this.#save({ caller, name });
	}

	/** Stops the timers, ignores the later socket closes, and waits for the ends in progress. */
	async close(): Promise<void> {
		this.#closed = true;

		for (const timer of this.#timers.values()) clearTimeout(timer);
		this.#timers.clear();
		await Promise.allSettled(this.#ending);
	}

	/** Adds `session` to the store, or gives the saved one its name. */
	async #save(session: SavedSession): Promise<void> {
		const { caller, name } = session;

		if (!this.#sockets.has(caller) && !this.#timers.has(caller)) this.#startTimer(caller);

		await this.#host.harness.commit(async (tx) => {
			const saved = await savedSession(tx, caller);

			if (saved === undefined) (await tx.doc(SessionsDoc)).sessions.push(session);
			else if (name !== undefined && name !== saved.name) saved.name = name;
		}, context);
	}

	#socketClosed(caller: string, socket: Socket): void {
		const sockets = this.#sockets.get(caller);
		sockets?.delete(socket);

		if (this.#closed || (sockets?.size ?? 0) > 0) return;
		this.#sockets.delete(caller);
		this.#startTimer(caller);
	}

	#startTimer(caller: string): void {
		const timer = setTimeout(() => {
			this.#timers.delete(caller);

			const ending: Promise<void> = this.#end(caller)
				.catch(this.#host.warn)
				.finally(() => this.#ending.delete(ending));

			this.#ending.add(ending);
		}, this.#endMs);

		// The timer alone does not keep the host running.
		timer.unref();
		this.#timers.set(caller, timer);
	}

	/** Ends the children of `caller`, then removes it from the store, unless it came back during the end. */
	async #end(caller: string): Promise<void> {
		const { harness } = this.#host;
		const state = await harness.snapshot(ChildRecords, context);
		const records = Object.values(state?.children ?? {}).filter((record) => record.caller === caller);

		await endChildren(this.#host, records, { keepAnswers: true });

		await harness.commit(async (tx) => {
			if (this.#sockets.has(caller) || this.#timers.has(caller)) return;
			const doc = await tx.doc(SessionsDoc);
			doc.sessions = doc.sessions.filter((saved) => saved.caller !== caller);
		}, context);
	}
}
