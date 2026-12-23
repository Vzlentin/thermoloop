import type { Context } from "@earendil-works/chord/context";

/**
 * `parent` with another abort signal, or with none. Made by hand: shared code imports only types from Chord, because a
 * host brings its own copy.
 */
export function withSignal(parent: Context, abortSignal: AbortSignal | undefined): Context {
	return {
		abortSignal,
		telemetry: parent.telemetry,
		value: (key) => parent.value(key),
		toString: () => String(parent),
	};
}

/**
 * What `work` gives, for `ms` milliseconds at most. A call to a machine on a silent link does not end with its context,
 * so this does not wait for it.
 */
export async function within<T>(parent: Context, ms: number, work: (context: Context) => Promise<T>): Promise<T> {
	const late = AbortSignal.timeout(ms);
	const signal = parent.abortSignal === undefined ? late : AbortSignal.any([parent.abortSignal, late]);
	const ended = Promise.withResolvers<never>();
	const end = () => ended.reject(signal.reason);

	signal.addEventListener("abort", end, { once: true });

	try {
		signal.throwIfAborted();

		return await Promise.race([work(withSignal(parent, signal)), ended.promise]);
	} finally {
		signal.removeEventListener("abort", end);
	}
}
