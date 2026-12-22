import { fileURLToPath } from "node:url";
import { requestEntry } from "../harness/client/client.ts";
import { readEntries, setEntry } from "../harness/protocol/entries.ts";
import { toJson } from "../workflows/text.ts";
import type { Door } from "./cli/door.ts";

const ENTRY = fileURLToPath(new URL("entry.ts", import.meta.url));

/** The verbs of the harness host of the current folder, which starts when it does not run. */
export const harnessDoor: Door = {
	async call(verb, input) {
		if (readEntries().workflows !== ENTRY) setEntry("workflows", ENTRY);

		// SAFETY: the entry answers a verb with its output.
		return (await requestEntry({ type: `workflows.${verb}`, input: toJson(input) }, { start: true })) as never;
	},
};
