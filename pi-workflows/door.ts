import { fileURLToPath } from "node:url";
import { HostUnreachableError, requestEntry } from "../harness/client/client.ts";
import { readEntries, setEntry } from "../harness/protocol/entries.ts";
import { toJson } from "../workflows/text.ts";
import type { Door } from "./cli/door.ts";

const ENTRY = fileURLToPath(new URL("entry.ts", import.meta.url));

/** How often a verb goes to a host before the command gives up. */
const TRIES = 5;

/**
 * The verbs of the harness host of the current folder, which starts when it does not run. A verb whose host closes
 * before its reply goes again: a second `start` with the same key gives the same run.
 */
export const harnessDoor: Door = {
	async call(verb, input) {
		for (let tries = 1; ; tries++) {
			if (readEntries().workflows !== ENTRY) setEntry("workflows", ENTRY);

			try {
				// SAFETY: the entry answers a verb with its output.
				return (await requestEntry({ type: `workflows.${verb}`, input: toJson(input) }, { start: true })) as never;
			} catch (error) {
				const closed = error instanceof HostUnreachableError && error.cause === undefined;

				if (!closed || tries === TRIES) throw error;
			}
		}
	},
};
