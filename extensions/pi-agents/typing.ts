import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

/** How long a submit of the user holds the messages, so that his message comes first, unless a run starts sooner. */
const SUBMIT_HOLD_MS = 2000;

/**
 * The rule that keeps a message from starting a turn while the user types. An extension makes one and feeds it the
 * events of its session: `begin` at its start, `input`, `start` and `settle` for each submit and run of Pi, `wake` at
 * each tick, and `end` when the session ends.
 */
export class Typing {
	#ctx: ExtensionContext | undefined;
	#idle = true;
	#submittedAt = 0;
	/** The held messages: the function that says whether each may go, and the handles of the agents that it brings. */
	readonly #held = new Map<(go: boolean) => void, readonly string[]>();

	/** Whether Pi runs no turn. */
	get idle(): boolean {
		return this.#idle;
	}

	/** Whether a message must wait: the session is idle, and the editor has text or the user has just submitted. */
	get types(): boolean {
		const ctx = this.#ctx;

		if (!this.#idle || ctx === undefined || !ctx.hasUI) return false;

		return ctx.ui.getEditorText() !== "" || Date.now() - this.#submittedAt < SUBMIT_HOLD_MS;
	}

	/** Whether a held message brings the agent `handle`. */
	holds(handle: string): boolean {
		return [...this.#held.values()].some((handles) => handles.includes(handle));
	}

	/** Starts to watch the editor of the session of `ctx`. */
	begin(ctx: ExtensionContext): void {
		this.#ctx = ctx;
	}

	/**
	 * Resolves with true when a message that brings the agents `handles` may go: at once, or once the user does not type.
	 * Resolves with false when the session ends first.
	 */
	async hold(handles: readonly string[]): Promise<boolean> {
		if (!this.types) return true;

		return new Promise<boolean>((resolve) => this.#held.set(resolve, handles));
	}

	input(): void {
		if (this.#idle) this.#submittedAt = Date.now();
	}

	start(): void {
		this.#idle = false;
		this.wake();
	}

	settle(): void {
		this.#idle = true;
	}

	/** Lets the held messages go once the user does not type. */
	wake(): void {
		if (!this.types) this.#release(true);
	}

	/** Refuses the held messages and forgets the session. */
	end(): void {
		this.#release(false);
		this.#ctx = undefined;
	}

	#release(go: boolean): void {
		const held = [...this.#held.keys()];
		this.#held.clear();

		for (const resolve of held) resolve(go);
	}
}
