import { describe } from "vite-plus/test";
import { CONFORMANCE } from "../../../packages/workflows/test/conformance.ts";
import { onHarness } from "./harness-host.ts";

describe("the workflows on a harness host", () => {
	for (const { name, run } of CONFORMANCE) onHarness(name, run);
});
