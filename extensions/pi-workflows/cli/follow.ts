import type { RunDetail } from "../../../packages/workflows/verbs.ts";
import { endingOf } from "./print.ts";
import { INTERRUPTED, type Shell } from "./shell.ts";

/** How long the host keeps a `show` of a run that goes on: the most that a new line is late. */
const POLL_MS = 500;

/** The phases and the log lines of a run that did not print yet. */
export class Progress {
	#phase: string | undefined;
	#steps = 0;
	#logged = 0;

	next({ run, steps, log }: RunDetail): string[] {
		const lines: string[] = [];

		for (const phase of [...steps.slice(this.#steps).map((step) => step.phase), run.phase]) {
			if (phase === undefined || phase === this.#phase) continue;
			lines.push(phase);
			this.#phase = phase;
		}

		lines.push(...log.slice(this.#logged).map((line) => `  ${line}`));
		this.#steps = steps.length;
		this.#logged = log.length;

		return lines;
	}
}

/**
 * Prints what a run does until it ends or asks a question, then its outcome, and gives the exit code. Ctrl+C leaves the
 * run. With `json`, stdout gets the view of the run and nothing else, and stderr gets no progress.
 */
export async function follow(shell: Shell, key: string, json: boolean, progress = new Progress()): Promise<number> {
	for (;;) {
		const detail = await unlessAborted(shell.door.call("show", { key, wait: POLL_MS }), shell.interrupt);

		if (detail === undefined) return detach(shell, key, json);
		const { run } = detail;

		if (!json) for (const line of progress.next(detail)) shell.stderr(line);

		if (run.state === "running") continue;
		const { output, note, code } = endingOf(run);

		if (json) shell.stdout(JSON.stringify(run));
		else {
			for (const line of output) shell.stdout(line);

			for (const line of note) shell.stderr(line);
		}

		return code;
	}
}

async function detach({ door, stdout, stderr }: Shell, key: string, json: boolean): Promise<number> {
	if (json) stdout(JSON.stringify((await door.call("show", { key })).run));
	else stderr(`detached, run ${key} goes on. Follow it: workflows wait ${key}. Stop it: workflows stop ${key}`);

	return INTERRUPTED;
}

/** What `work` gives, or undefined once `signal` aborts. */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
	const { promise, resolve, reject } = Promise.withResolvers<T | undefined>();
	const abort = () => resolve(undefined);

	work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));

	if (signal.aborted) abort();
	else signal.addEventListener("abort", abort, { once: true });

	return promise;
}
