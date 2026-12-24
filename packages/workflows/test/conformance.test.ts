import { describe } from "vite-plus/test";
import { CONFORMANCE } from "./conformance.ts";
import { onHost } from "./support.ts";

describe("the workflows on a bare host", () => {
	for (const { name, run } of CONFORMANCE) onHost(name, run);
});
