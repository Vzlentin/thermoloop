import { fileURLToPath } from "node:url";
import { HostUnreachableError, requestEntry } from "../../packages/harness/client/client.ts";
import { setEntry } from "../../packages/harness/protocol/entries.ts";
import { errorMessage, notServed } from "../../packages/harness/protocol/requests.ts";
import { toJson } from "../../packages/workflows/text.ts";
import type { Door } from "./cli/door.ts";

const ENTRY = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "entry.ts" : "entry.js", import.meta.url));

/** How often a verb goes to a host before the command gives up. */
const TRIES = 5;

/**
 * The verbs of the harness host of the current folder, which starts when it does not run. The host loads the entry of
 * an installed package. When it did not, as for a command of a checkout, the verb sets the entry and goes again. A verb
 * whose host closes before its reply also goes again: a second `start` with the same key gives the same run.
 */
export const harnessDoor: Door = {
	async call(verb, input) {
		const type = `workflows.${verb}`;

		for (let tries = 1; ; tries++) {
			try {
				// SAFETY: the entry answers a verb with its output.
				return (await requestEntry({ type, input: toJson(input) }, { start: true })) as never;
			} catch (error) {
				if (tries === TRIES) throw error;

				if (errorMessage(error) === notServed(type)) setEntry("workflows", ENTRY);
				else if (!(error instanceof HostUnreachableError) || error.cause !== undefined) throw error;
			}
		}
	},
};
