// Writes the entry that shows a run to people in the main conversation of a session: the one of the run, and the one
// whose agent started it.
import { type Context, type RegistryValue, type SessionId, until } from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import type { Harness } from "@earendil-works/pi-roam/v1/worker";
import type { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { RunEntry } from "./contract.ts";

/** Writes it one time per key. It starts no turn and adds nothing to the context of the model. */
export async function showRun(
	settings: RegistryValue<SessionSettings | undefined | null>,
	durable: Harness,
	run: { readonly key: string; readonly session?: SessionId },
	context: Context,
): Promise<void> {
	const now = await until(settings, (value) => value !== undefined, context);

	if (now?.known !== true) throw new Error("this worker has no session");
	const main = await durable.conversation(conversationId(now.main), context);

	if (main === undefined) throw new Error("the session has no main conversation");
	await main.submit(
		{ type: "write", requestId: `thermoloop:run:${run.key}`, entry: { kind: RunEntry.kind, data: run } },
		context,
	);
}
