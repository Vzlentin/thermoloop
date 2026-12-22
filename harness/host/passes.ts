/** The passes that the host runs after commits, such as the sweeps of the push. */
import { setImmediate } from "node:timers/promises";
import type { CommitChange, CommitObservation, Harness } from "@earendil-works/pi-durable";

/**
 * Runs `pass` at once, after each commit with a change that `filter` accepts, and after each request, one pass at a
 * time, out of the commit listener, which must not call the store. The requests during a pass give one more pass after
 * it. `pass` must not reject: it handles its own errors.
 */
export class CommitPasses {
	readonly #pass: () => Promise<void>;
	readonly #observation: CommitObservation;
	/** Whether a request came after the start of the last pass. */
	#dirty = false;
	#running = false;
	#stopped = false;
	/** The loop of passes in progress, which `close()` awaits. */
	#loop: Promise<void> = Promise.resolve();

	constructor(
		harness: Pick<Harness, "observeCommits">,
		filter: (change: CommitChange) => boolean,
		pass: () => Promise<void>,
	) {
		this.#pass = pass;
		this.#observation = harness.observeCommits({
			advance: (publication) => {
				if (publication.changes.some(filter)) this.request();
			},
			end: () => {},
		});
		this.request();
	}

	/** Requests a pass. After `close()`, it does nothing. */
	request(): void {
		if (this.#stopped) return;
		this.#dirty = true;

		if (this.#running) return;
		this.#running = true;
		this.#loop = this.#run();
	}

	/** Stops the passes, and waits for the pass in progress. */
	async close(): Promise<void> {
		this.#stopped = true;
		this.#observation.detach();
		await this.#loop;
	}

	async #run(): Promise<void> {
		await setImmediate();

		while (this.#dirty && !this.#stopped) {
			this.#dirty = false;
			await this.#pass();
		}

		this.#running = false;
	}
}
