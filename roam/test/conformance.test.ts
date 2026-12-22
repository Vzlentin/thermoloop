import { describe, it } from "node:test";
import { CONFORMANCE } from "../../workflows/test/conformance.ts";
import { onRoam } from "./roam-host.ts";

describe("the workflows in Pi Roam", () => {
	for (const { name, run } of CONFORMANCE) it(name, () => onRoam(run));
});
