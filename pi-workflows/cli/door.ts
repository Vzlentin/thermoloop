import type { Static } from "@earendil-works/pi-schema";
import type { VERBS, VerbName } from "../../workflows/verbs.ts";

/** The way to the verbs of the host that has the runs. */
export type Door = {
	call<V extends VerbName>(
		verb: V,
		input: Static<(typeof VERBS)[V]["input"]>,
	): Promise<Static<(typeof VERBS)[V]["output"]>>;
};
