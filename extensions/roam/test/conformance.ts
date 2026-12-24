import { describe, it } from "node:test";
import { CONFORMANCE } from "../../../packages/workflows/test/conformance.ts";
import { onRoam } from "./roam-host.ts";

const PARTS = 2;

/** Every `PARTS`th conformance case from `part` on. Each part is a file, because the files run side by side. */
export function conformancePart(part: 0 | 1): void {
	describe(`the workflows in Pi Roam, part ${part + 1} of ${PARTS}`, () => {
		for (const [index, { name, run }] of CONFORMANCE.entries()) {
			if (index % PARTS === part) it(name, () => onRoam(run));
		}
	});
}
