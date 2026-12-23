// Writes the entry that shows a run to people in the main conversation of a session: the one of the run, and the one
// whose agent started it.
import type { Context, SessionId } from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import type { Harness } from "@earendil-works/pi-roam/v1/worker";
import { RunEntry } from "./contract.ts";
import { type Sources, settingsOf } from "./sources.ts";

/** Writes it one time per key. It starts no turn and adds nothing to the context of the model. */
export async function showRun(
	settings: Sources["settings"],
	durable: Harness,
	run: { readonly key: string; readonly session?: SessionId },
	context: Context,
): Promise<void> {
	const { main: id } = await settingsOf({ settings }, context);
	const main = await durable.conversation(conversationId(id), context);

	if (main === undefined) throw new Error("the session has no main conversation");
	await main.submit(
		{ type: "write", requestId: `thermoloop:run:${run.key}`, entry: { kind: RunEntry.kind, data: run } },
		context,
	);
}
