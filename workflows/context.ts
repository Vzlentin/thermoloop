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
