import type { RegistryValue } from "@earendil-works/pi-roam/v1";
import type { WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import type { Holding, OpenHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";

/** What the plugin reads of a session's worker, at each use. */
export type Sources = {
	readonly runtime: RegistryValue<WorkerRuntime>;
	readonly harness: RegistryValue<OpenHarness | undefined>;
	readonly settings: RegistryValue<SessionSettings | undefined | null>;
	readonly held: RegistryValue<Holding | undefined | null>;
};
