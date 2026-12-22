/**
 * The deliveries that the host pushes to a Pi session: the answers of its children, and what an entry or another agent
 * sent it. It has no runtime import of Pi, chord or pi-durable, so the Pi extension can load it.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { type Delivery, errorMessage } from "../protocol/requests.ts";
import { type Client, connect, request } from "./client.ts";

/** The waits before the tries to connect again. The last one repeats until a try connects. */
const RETRY_DELAYS_MS: readonly number[] = [0, 2000, 5000];

/** A connection that ends sooner than this shows a host that fails at each start. */
const SHORT_CONNECTION_MS = 10_000;

export type AnswersOptions = {
	/** Whether the first try to connect starts the host when none runs. The later tries never do. */
	readonly start: boolean;
	/** Default 0, 2 and 5 s. */
	readonly retryDelaysMs?: readonly number[];
	/** Gets the error of each reply that `onDeliveries` threw. The next replies still come. */
	readonly onError: (error: Error) => void;
	/** The name of the session, which the sender line of its messages has. */
	readonly name?: string | undefined;
};

/**
 * Keeps one `answers` request of the Pi session `caller` open until `close()`, on a connection of its own that it opens
 * again after each end, and gives the deliveries of each reply to `onDeliveries`. The next request acks the reply: it
 * goes once `onDeliveries` resolves to true or rejects. On false, the connection closes without the ack, so the host
 * gives the deliveries again.
 */
export class AnswerListener {
	readonly #caller: string;
	readonly #onDeliveries: (deliveries: readonly Delivery[]) => Promise<boolean>;
	readonly #options: AnswersOptions;
	readonly #closing = new AbortController();
	#client: Client | undefined;
	#name: string | undefined;
	#busy = false;
	/** The `busy` requests in progress, which go one at a time, so the host gets them in order. */
	#told: Promise<void> = Promise.resolve();

	constructor(
		caller: string,
		onDeliveries: (deliveries: readonly Delivery[]) => Promise<boolean>,
		options: AnswersOptions,
	) {
		this.#caller = caller;
		this.#onDeliveries = onDeliveries;
		this.#options = options;
		this.#name = options.name;
		void this.#run();
	}

	/**
	 * Tells the host whether the session works. While it does, the host keeps its answers unread, for a `wait` or for
	 * the reply after it stops to work. It resolves once the host knows, or no host runs: the next connection tells it.
	 */
	busy(busy: boolean): Promise<void> {
		if (busy === this.#busy) return this.#told;
		this.#busy = busy;

		return this.#tell();
	}

	/** Tells the host the new name of the session. */
	rename(name: string): Promise<void> {
		this.#name = name;

		return this.#tell();
	}

	/** Drops the connection at once, so that the host does not write a reply that it would then count as given. */
	close(): void {
		this.#closing.abort();
		this.#client?.abort(new Error("The answers listener is closed"));
	}

	/** Tells the host the state of the session on a connection of its own, because the listener waits on the other one. */
	#tell(): Promise<void> {
		this.#told = this.#told.then(async () => {
			await request(this.#state(), { start: false, signal: this.#closing.signal }).catch(() => undefined);
		});

		return this.#told;
	}

	#state() {
		const state = { type: "busy", caller: this.#caller, busy: this.#busy } as const;

		return this.#name === undefined ? state : { ...state, name: this.#name };
	}

	async #run(): Promise<void> {
		const { signal } = this.#closing;
		const delays = this.#options.retryDelaysMs ?? RETRY_DELAYS_MS;
		const last = delays.length - 1;
		let { start } = this.#options;
		let tries = 0;
		let wait = 0;

		for (;;) {
			if (wait > 0) await sleep(wait, undefined, { signal }).catch(() => undefined);

			if (signal.aborted) return;
			const client = await connect({ start, signal }).catch(() => undefined);
			start = false;

			if (client !== undefined) {
				// A close during the connect found no client to drop.
				if (signal.aborted) return client.close();
				const opened = Date.now();
				this.#client = client;

				const refused = await this.#receive(client).catch(() => false);
				client.close();
				this.#client = undefined;
				tries = refused || Date.now() - opened >= SHORT_CONNECTION_MS ? 0 : last;
			}

			wait = delays[Math.min(tries, last)] ?? 0;
			tries += 1;
		}
	}

	/** Gives the deliveries of each reply on `client`, until the session refuses one. It rejects once `client` ends. */
	async #receive(client: Client): Promise<true> {
		// The host serves the lines of a connection in order, so it knows the state before the first `answers`.
		client.request(this.#state()).catch(() => undefined);

		for (;;) {
			const deliveries = await client.request({ type: "answers", caller: this.#caller });
			this.#closing.signal.throwIfAborted();

			if (!(await this.#give(deliveries))) return true;
		}
	}

	/** Gives `deliveries` to `onDeliveries`, and whether the session took them. An error counts as taken. */
	async #give(deliveries: readonly Delivery[]): Promise<boolean> {
		try {
			return await this.#onDeliveries(deliveries);
		} catch (error) {
			this.#options.onError(error instanceof Error ? error : new Error(errorMessage(error)));

			return true;
		}
	}
}
