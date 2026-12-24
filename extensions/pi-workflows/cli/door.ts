import type { Static } from "@earendil-works/pi-schema";
import type { ALL_VERBS, AnyVerbName } from "../../../packages/workflows/verbs.ts";

/** The way to the verbs of the host that has the runs. */
export type Door = {
	call<V extends AnyVerbName>(
		verb: V,
		input: Static<(typeof ALL_VERBS)[V]["input"]>,
	): Promise<Static<(typeof ALL_VERBS)[V]["output"]>>;
};
