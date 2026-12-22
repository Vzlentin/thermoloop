/**
 * The push of the answers of children to their callers, and of the queued deliveries to their targets: a caller in the
 * host gets them as one input after its own turn ends, admitted in the commit that settles them, and another caller as
 * the reply to its open `answers` request.
 */
import type { Socket } from "node:net";
import { setImmediate } from "node:timers/promises";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { CommitChange, CommitObservation, Conversation, Tx } from "@earendil-works/pi-durable";
import { type Answer, type Child, type Input, library } from "../children/library.ts";
import { type Delivery, deliveryText, HOST_CLOSING } from "../protocol/requests.ts";
import type { Connection } from "./connection.ts";
import { DELIVERIES_KIND, type QueuedDelivery, readDeliveries, removeDelivery, waitsDelivery } from "./deliveries.ts";
import {
	type ChildRecord,
	ChildRecords,
	conversationEntry,
	isHeld,
	isPushRequest,
	markReadIn,
	pushRequest,
	recordOf,
	recordsByAge,
	unreadAnswers,
	unreadNotify,
} from "./records.ts";
import { childOf, type TargetHost, turnEnded, turnRunning, turnRunningIn } from "./targets.ts";

const context = BACKGROUND_CONTEXT;

/** What the push uses of the host. */
type PushHost = TargetHost & { readonly warn: (cause: unknown) => void };

/** An open `answers` request. */
type Listener = {
	readonly socket: Socket;
	/** Resolves with true at the ack of the reply, or with false when the write failed or the socket closed first. */
	readonly acked: Promise<boolean>;
	readonly resolve: (deliveries: readonly Delivery[]) => void;
	readonly reject: (cause: Error) => void;
};

/**
 * What a sweep finds for a caller: the answers of a child, whose key is its handle, or a queued delivery. `take` gives
 * it as it is now, or nothing when there is nothing to give; `reply` says that it goes to a Pi session.
 */
type Waiting = {
	readonly key: string;
	readonly caller: string;
	readonly take: (reply: boolean) => Promise<Pending | undefined>;
};

/**
 * A delivery that a sweep took. `requestId` is its part of the request ID of an input. One that `steers` goes to a Pi
 * session while it works, too. `stays(tx)` says whether it is still as the sweep took it, and reads documents only.
 * `settle(tx)` makes it read, or takes it from its queue.
 */
type Pending = {
	readonly key: string;
	readonly requestId: string;
	readonly delivery: Delivery;
	readonly steers: boolean;
	readonly stays: (tx: Tx) => Promise<boolean>;
	readonly settle: (tx: Tx) => Promise<void>;
};

type Entry = readonly [handle: string, record: ChildRecord];

/** A conversation of the host that a push sends input to. `admit` runs before the first table write of its commit. */
type HostedInput = {
	readonly conversation: Conversation;
	readonly endedIn: (tx: Tx) => Promise<boolean>;
	readonly admit: (tx: Tx, input: Input) => Promise<void>;
};

/** The failed pushes of a delivery in a row, and when the next try may run. */
type Failure = { readonly count: number; readonly retryAt: number };

/** The wait after the first failed push of a delivery. It doubles after each other failure, up to `MAX_RETRY_MS`. */
const FIRST_RETRY_MS = 1000;
const MAX_RETRY_MS = 60_000;

/**
 * Pushes the unread answers of each child that is done to its caller, and the queued deliveries after them, oldest
 * first. A child is done when its own turn ended and no child of its own holds it. A sweep runs at the start, after each
 * commit that can end a turn, change a record or queue a delivery, at the end of each `wait` and `send`, and when an
 * `answers` request opens or its reply is acked or not.
 *
 * A caller in the host gets nothing while its own turn runs: its answers stay unread, so a `wait` gives them, and the
 * sweep at the end of the turn sends them as a new turn. A Pi session that works, as its last `busy` request says, gets
 * only the deliveries that steer it.
 *
 * Between the take of a sweep and the push, a `wait` can read an answer, or a turn can start. So each push takes a
 * second look in a commit, and leaves out what changed: the next sweep takes it again. After a push fails, the sweeps
 * skip that delivery, and the later ones of its caller, for a time that doubles with each failure.
 */
export class Push {
	readonly #host: PushHost;
	/** The number of waits and sends in progress for each handle. A sweep does not push the answers of such a child. */
	readonly #active = new Map<string, number>();
	/** The deliveries in a reply that its client did not ack yet, by key, each with the end of its settle. */
	readonly #unacked = new Map<string, Promise<void>>();
	/** The callers that the last sweep took something for, until a sweep finds nothing to give them. */
	readonly #undelivered = new Set<string>();
	/** The ack of the reply that waits for the next line on each socket. */
	readonly #acks = new Map<Socket, () => void>();
	/** The open `answers` request of each Pi session. */
	readonly #listeners = new Map<string, Listener>();
	/** The Pi sessions that work, as their last `busy` request says. */
	readonly #busy = new Set<string>();
	/** The deliveries whose last pushes failed, by key. */
	readonly #failures = new Map<string, Failure>();
	readonly #observation: CommitObservation;
	/** Whether something asked for a sweep since the last one started. */
	#dirty = false;
	/** The loop of sweeps in progress. */
	#sweeping: Promise<void> | undefined;
	/** Resolves at the end of the next sweep, or at the close. */
	#swept = Promise.withResolvers<void>();
	/** The timer of the sweep at the end of the earliest wait of `#failures`. */
	#retry: ReturnType<typeof setTimeout> | undefined;
	#closed = false;

	constructor(host: PushHost) {
		this.#host = host;
		this.#observation = host.harness.observeCommits({
			advance: ({ changes }) => {
				if (changes.some(wantsSweep)) this.schedule();
			},
			end: () => {},
		});
		this.schedule();
	}

	/** Schedules a sweep. Any number of calls while one runs give one more. */
	schedule(): void {
		if (this.#closed) return;
		this.#dirty = true;
		this.#sweeping ??= this.#run();
	}

	/** Runs `run` while `handle` counts as active, then sweeps: a sweep does not push the answers of an active child. */
	async whileActive<T>(handle: string, run: () => Promise<T>): Promise<T> {
		this.#active.set(handle, (this.#active.get(handle) ?? 0) + 1);

		try {
			return await run();
		} finally {
			const count = (this.#active.get(handle) ?? 1) - 1;

			if (count > 0) this.#active.set(handle, count);
			else this.#active.delete(handle);
			this.schedule();
		}
	}

	/**
	 * The last request of `child` and its answer, once the child is done. While its children hold it, the child gets
	 * their pushes, and the input of each push becomes its last request. It throws once the push closes.
	 */
	async done(child: Child, signal: AbortSignal): Promise<{ readonly main: string | null; readonly answer: Answer }> {
		const waiting = withAbortSignal(signal, context);
		let main = await child.lastRequest(waiting);
		let answer = await child.settled(waiting, main ?? undefined);

		for (;;) {
			// Taken before the checks, so that a sweep that ends during them is not missed.
			const swept = this.#swept.promise;
			const latest = await child.lastRequest(waiting);

			if (latest !== null && latest !== main && isPushRequest(latest)) {
				main = latest;
				answer = await child.settled(waiting, main);
				continue;
			}

			if (!isHeld(await this.#host.harness.snapshot(ChildRecords, waiting), child.id)) return { main, answer };

			if (this.#closed) throw new Error(HOST_CLOSING);
			await orAborted(swept, signal);
		}
	}

	/** Waits until the reply with the answers of `handle` is acked or lost, when a push gives one. */
	async acked(handle: string, signal: AbortSignal): Promise<void> {
		const unacked = this.#unacked.get(handle);

		if (unacked !== undefined) await orAborted(unacked, signal);
	}

	/** Acks the reply that waits on `socket`, if one does: any line that the host reads after a reply is its ack. */
	lineOn(socket: Socket): void {
		this.#acks.get(socket)?.();
	}

	/**
	 * Opens the `answers` request of `caller` on its connection, in place of an older one, which gets an error. The reply comes
	 * with the next deliveries that a sweep pushes to the caller. They become read only at its ack: when the write fails,
	 * or the socket closes first, they stay unread for the next request or a `wait`.
	 */
	listen(caller: string, { socket, signal, afterReply }: Connection): Promise<readonly Delivery[]> {
		const deliveries = Promise.withResolvers<readonly Delivery[]>();
		const ack = Promise.withResolvers<boolean>();
		afterReply((written) => void this.#awaitAck(socket, written).then(ack.resolve));

		const listener: Listener = {
			socket,
			acked: ack.promise,
			resolve: deliveries.resolve,
			reject: deliveries.reject,
		};

		this.#listeners.get(caller)?.reject(new Error("A newer answers request of the same caller replaced this one"));
		this.#listeners.set(caller, listener);
		signal.addEventListener(
			"abort",
			() => {
				if (this.#listeners.get(caller) === listener) this.#listeners.delete(caller);
				// The host aborts with its reason when it closes.
				deliveries.reject(signal.reason instanceof Error ? signal.reason : new Error("The connection closed"));
			},
			{ once: true },
		);
		this.schedule();

		return deliveries.promise;
	}

	/** Keeps whether the Pi session `caller` works. When it stops to work, a sweep gives all that waited in one reply. */
	busy(caller: string, busy: boolean): void {
		if (busy) this.#busy.add(caller);
		else {
			this.#busy.delete(caller);
			this.schedule();
		}
	}

	/**
	 * Whether a caller with an open `answers` request has a delivery that it did not get yet, such as a Pi session that
	 * works, or a reply waits for its ack or settles its deliveries.
	 */
	delivering(): boolean {
		return this.#unacked.size > 0 || [...this.#undelivered].some((caller) => this.#listeners.has(caller));
	}

	/** Whether `socket` has an open `answers` request. */
	listens(socket: Socket): boolean {
		return [...this.#listeners.values()].some((listener) => listener.socket === socket);
	}

	/**
	 * Stops the sweeps, and wakes each `done()`, which then throws. It resolves once the sweep in progress ends, and each
	 * reply got its ack or the close of its socket and settled.
	 */
	async close(): Promise<void> {
		this.#closed = true;
		this.#observation.detach();
		clearTimeout(this.#retry);
		this.#swept.resolve();
		await this.#sweeping;

		while (this.#unacked.size > 0) await Promise.allSettled(this.#unacked.values());
	}

	/** Waits for the ack of the reply that the host wrote on `socket`: false when the write failed or the socket closed. */
	#awaitAck(socket: Socket, written: Promise<boolean>): Promise<boolean> {
		const acked = Promise.withResolvers<boolean>();
		const ack = () => acked.resolve(true);
		const lost = () => acked.resolve(false);
		this.#acks.set(socket, ack);
		socket.once("close", lost);
		void written.then((ok) => {
			if (!ok) lost();
		});

		return acked.promise.finally(() => {
			if (this.#acks.get(socket) === ack) this.#acks.delete(socket);
			socket.off("close", lost);
		});
	}

	/** Sweeps until nothing asks for one more. */
	async #run(): Promise<void> {
		// Out of the listener of a commit, which must not call the store.
		await setImmediate();

		while (this.#dirty && !this.#closed) {
			this.#dirty = false;
			// One reading of the clock, so each delivery that the sweep skips after a failure gets a timer.
			const now = Date.now();
			await this.#sweep(now).catch(this.#host.warn);
			this.#setRetry(now);
			this.#swept.resolve();
			this.#swept = Promise.withResolvers();
		}

		this.#sweeping = undefined;
	}

	/** Pushes to each caller what waits for it, in order: the answers of its children, then its deliveries. */
	async #sweep(now: number): Promise<void> {
		const state = await this.#host.harness.snapshot(ChildRecords, context);
		const entries = recordsByAge(state);

		const waiting: Waiting[] = entries
			.filter(([, record]) => unreadNotify(record))
			.map(([key, { caller }]) => ({ key, caller, take: (reply) => this.#take(key, reply) }));

		for (const queued of await readDeliveries(this.#host.harness, context)) waiting.push(waitingDelivery(queued));
		const keys = new Set(waiting.map(({ key }) => key));

		for (const key of this.#failures.keys()) if (!keys.has(key)) this.#failures.delete(key);

		// The callers with a delivery that waits after a failure: their later ones wait too, to keep the order.
		const blocked = new Set<string>();
		const ready = new Map<string, Waiting[]>();

		for (const one of waiting) {
			const { key, caller } = one;

			if ((this.#failures.get(key)?.retryAt ?? 0) > now) blocked.add(caller);

			if (blocked.has(caller) || this.#active.has(key) || this.#unacked.has(key)) continue;
			ready.set(caller, [...(ready.get(caller) ?? []), one]);
		}

		for (const caller of this.#undelivered) if (!ready.has(caller)) this.#undelivered.delete(caller);

		for (const [caller, own] of ready) await this.#give(caller, own, entries);
	}

	/** Takes what waits for `caller` and pushes it, when the caller can get it now. */
	async #give(caller: string, waiting: readonly Waiting[], entries: readonly Entry[]): Promise<void> {
		const listens = this.#listeners.has(caller);
		let found: HostedInput | undefined;

		if (!listens) {
			try {
				found = await this.#hosted(caller, entries);

				if (found === undefined || (await turnRunning(this.#host.harness, found.conversation.id))) return;
			} catch (cause) {
				this.#fail(
					waiting.map(({ key }) => key),
					cause,
				);

				return;
			}
		}

		const pending: Pending[] = [];

		for (const one of waiting) {
			try {
				const taken = await one.take(listens);

				if (taken === undefined) this.#failures.delete(one.key);
				else pending.push(taken);
			} catch (cause) {
				this.#fail([one.key], cause);
				// The later ones wait, to keep the order.
				break;
			}
		}

		if (pending.length === 0) {
			this.#undelivered.delete(caller);

			return;
		}

		this.#undelivered.add(caller);

		if (found !== undefined) return this.#push(found, pending);
		const now = this.#busy.has(caller) ? pending.filter(({ steers }) => steers) : pending;

		if (now.length > 0) await this.#reply(caller, now);
	}

	/** The conversation of `caller` with its input: a child, or another conversation of the children library. */
	async #hosted(caller: string, entries: readonly Entry[]): Promise<HostedInput | undefined> {
		const parent = conversationEntry(entries, caller);

		if (parent !== undefined) {
			const child = await childOf(this.#host, parent[1]);

			return {
				conversation: child.conversation,
				endedIn: child.endedIn,
				admit: (tx, input) => child.sendIn(tx, input),
			};
		}

		const inspected = await library.inspect(this.#host.place, caller, context);

		if (inspected === undefined) return undefined;

		const { conversation, endedIn } = inspected;

		return { conversation, endedIn, admit: (tx, input) => inspected.inputIn(tx, input) };
	}

	/**
	 * Gives `pending` to the conversation `found` as one input, in the commit that settles them, so both are stored or
	 * none. It admits nothing while a turn of `found` runs: the sweep at its end pushes again. The input steers a turn
	 * that starts before the admission, and stays queued when that turn is aborted. An input resumes an ended
	 * conversation: a delivery of an entry may do that, and the answers of children stay unread until something does.
	 */
	async #push(found: HostedInput, pending: readonly Pending[]): Promise<void> {
		const keys = pending.map(({ key }) => key);

		try {
			const held = await this.#host.harness.commit(async (tx) => {
				if (await turnRunningIn(tx, found.conversation.id)) return true;
				const ended = await found.endedIn(tx);
				const open = ended ? pending.filter(({ delivery }) => delivery.source === "entry") : pending;
				const staying = await stayingIn(tx, open);

				if (staying.length === 0) return false;

				await found.admit(tx, {
					type: "input",
					content: staying.map(({ delivery }) => deliveryText(delivery)).join("\n\n"),
					whenBusy: "steer",
					onAbort: "keep",
					requestId: staying.map(({ requestId }) => requestId).join(" "),
				});

				for (const { settle } of staying) await settle(tx);

				return false;
			}, context);

			if (!held) for (const key of keys) this.#failures.delete(key);
		} catch (cause) {
			this.#fail(keys, cause);
		}
	}

	/**
	 * Replies to the open `answers` request of `caller` with `pending`, after the second look. When nothing stays, the
	 * request stays open. Each delivery that goes settles at the ack of the reply, and is in `#unacked` until then.
	 */
	async #reply(caller: string, pending: readonly Pending[]): Promise<void> {
		let staying: Pending[];

		// The code after the commit is synchronous until `#unacked` holds the keys that go.
		try {
			staying = await this.#host.harness.commit((tx) => stayingIn(tx, pending), context);
		} catch (cause) {
			this.#fail(
				pending.map(({ key }) => key),
				cause,
			);

			return;
		}

		// A `wait` or a `send` that started after the commit reads the same answers: leave them to it.
		const sent = staying.filter(({ key }) => !this.#active.has(key));
		const listener = this.#listeners.get(caller);

		if (sent.length === 0 || listener === undefined) return;
		this.#listeners.delete(caller);

		const settled: Promise<void> = listener.acked
			.then(async (ok) => {
				if (ok) for (const { settle } of sent) await this.#host.harness.commit(settle, context).catch(this.#host.warn);
			})
			.finally(() => {
				for (const { key } of sent) if (this.#unacked.get(key) === settled) this.#unacked.delete(key);
				this.schedule();
			});

		for (const { key } of sent) {
			this.#failures.delete(key);
			this.#unacked.set(key, settled);
		}

		listener.resolve(sent.map(({ delivery }) => delivery));
	}

	/** Counts a failed push of each of the deliveries `keys`, and writes `cause` as a warning. */
	#fail(keys: readonly string[], cause: unknown): void {
		const now = Date.now();

		for (const key of keys) {
			const count = (this.#failures.get(key)?.count ?? 0) + 1;
			const wait = Math.min(FIRST_RETRY_MS * 2 ** (count - 1), MAX_RETRY_MS);
			this.#failures.set(key, { count, retryAt: now + wait });
		}

		this.#host.warn(cause);
	}

	/** Sets the timer of a sweep at the earliest wait of `#failures` that had not ended at `now`. */
	#setRetry(now: number): void {
		clearTimeout(this.#retry);
		const next = Math.min(...[...this.#failures.values()].flatMap(({ retryAt }) => (retryAt > now ? [retryAt] : [])));

		if (!Number.isFinite(next) || this.#closed) return;
		this.#retry = setTimeout(() => this.schedule(), Math.max(0, next - Date.now()));
		// The timer alone does not keep the host running.
		this.#retry.unref();
	}

	/**
	 * The unread answers of `handle` once it is done, as `wait` gives them; nothing when no answer is new. An `input` of
	 * the user sends nothing up: its turn is not the main request, the caller's last request is. The answers of an ended
	 * child go only in a `reply`, to a Pi session whose end ended it, also while its own children hold it: a `stop` marks
	 * the other ones read, after it aborts their turns.
	 */
	async #take(handle: string, reply: boolean): Promise<Pending | undefined> {
		const records = await this.#host.harness.snapshot(ChildRecords, context);
		const record = recordOf(records, handle);

		if (record === undefined) return undefined;
		const child = await childOf(this.#host, record);
		const state = await child.state(context);

		if (state === "ended" ? !reply : state === "busy" || isHeld(records, child.id)) return undefined;
		const last = await child.lastRequest(context);
		const ids = record.requests.map((request) => request.id);

		if (last === null) return undefined;
		const main = ids.includes(last) || isPushRequest(last) ? last : ids.at(-1);

		if (main === undefined) return undefined;
		const answer = await child.settled(context, main);
		const { text, failed, read } = await unreadAnswers(child, handle, record, main, answer, record.requests, context);

		if (read <= record.read) return undefined;
		const named = record.name === undefined ? { handle } : { handle, name: record.name };

		return {
			key: handle,
			requestId: pushRequest(handle, read),
			delivery: { source: "child", ...named, text, failed },
			steers: false,
			stays: async (tx) => {
				if (this.#active.has(handle)) return false;
				const now = recordOf(await tx.doc(ChildRecords), handle);

				// `addRequest` only appends to the requests, so the same length is the same requests.
				if (now?.read !== record.read || now.requests.length !== record.requests.length) return false;

				return (await child.lastRequestIn(tx)) === last;
			},
			settle: (tx) => markReadIn(tx, handle, read, main),
		};
	}
}

/** The deliveries of `all` that are still as the sweep took them, in order. */
async function stayingIn(tx: Tx, all: readonly Pending[]): Promise<Pending[]> {
	const staying: Pending[] = [];

	for (const one of all) if (await one.stays(tx)) staying.push(one);

	return staying;
}

/** The queued delivery `queued`. Its own key is unique only for its target. */
function waitingDelivery({ key, to, text, steers }: QueuedDelivery): Waiting {
	const requestId = `delivery:${key}`;
	const pending: Pending = {
		key: `${requestId} to ${to}`,
		requestId,
		delivery: { source: "entry", key, text },
		steers: steers === true,
		stays: (tx) => waitsDelivery(tx, key, to),
		settle: (tx) => removeDelivery(tx, key, to),
	};

	return { key: pending.key, caller: to, take: () => Promise.resolve(pending) };
}

/** `promise`, or a rejection with the reason of `signal` when it aborts first. */
function orAborted(promise: Promise<void>, signal: AbortSignal): Promise<void> {
	signal.throwIfAborted();
	const aborted = Promise.withResolvers<void>();
	const abort = () => aborted.reject(signal.reason);
	signal.addEventListener("abort", abort, { once: true });

	return Promise.race([promise, aborted.promise]).finally(() => signal.removeEventListener("abort", abort));
}

/** Whether `change` can end a turn, change a record or queue a delivery. */
function wantsSweep(change: CommitChange): boolean {
	if (change.type !== "document") return false;

	return [ChildRecords.definition.kind, DELIVERIES_KIND].includes(change.record.kind) || turnEnded(change);
}
