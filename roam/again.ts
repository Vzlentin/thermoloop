// The process of an idle session can end while a call to it is on its way. The call then fails, and the next one goes to
// a new process.
import { setTimeout } from "node:timers/promises";
import { type Context, isChordError } from "@earendil-works/pi-roam/v1";

/** How long after its first failure a call is made again, and the first pause before that, which doubles. */
const LASTS_MS = 5_000;
const PAUSE_MS = 100;

/** Does `work`, and does it again when the link to the session closes. Only for work that is safe to do twice. */
export async function again<T>(work: () => Promise<T>, context: Context): Promise<T> {
	let end: number | undefined;

	for (let pause = PAUSE_MS; ; pause *= 2) {
		try {
			return await work();
		} catch (error) {
			end ??= Date.now() + LASTS_MS;

			if (!isChordError(error, "unavailable") || Date.now() >= end) throw error;
			await setTimeout(pause, undefined, { signal: context.abortSignal });
		}
	}
}
