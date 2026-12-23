import { type Context, type RegistryValue, until } from "@earendil-works/pi-roam/v1";
import type { WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import type { MachineUploader } from "@earendil-works/pi-roam/v1/worker/environments";
import type { Holding, KnownSettings, OpenHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";

/** What the plugin reads of a session's worker, at each use. */
export type Sources = {
	readonly runtime: RegistryValue<WorkerRuntime>;
	readonly harness: RegistryValue<OpenHarness | undefined>;
	readonly settings: RegistryValue<SessionSettings | undefined | null>;
	readonly held: RegistryValue<Holding | undefined | null>;
	readonly uploads: RegistryValue<MachineUploader>;
};

/** The settings of the session, once they are known. */
export async function settingsOf({ settings }: Pick<Sources, "settings">, context: Context): Promise<KnownSettings> {
	const known = await until(settings, (now) => now !== undefined, context);

	if (known?.known !== true) throw new Error("this worker has no session");

	return known;
}
