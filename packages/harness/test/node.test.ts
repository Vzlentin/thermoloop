import { expect, it } from "vite-plus/test";
import { requireNode } from "../protocol/node.ts";

it("refuses a Node below 24, and says what to do", () => {
	expect(() => requireNode("22.19.0")).toThrow("Node 24 or later is needed, and this is Node 22.19.0. Update Node");
	expect(() => requireNode("24.0.0")).not.toThrow();
	expect(() => requireNode("26.15.1")).not.toThrow();
});
