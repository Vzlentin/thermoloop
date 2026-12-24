import { describe, expect, it } from "vite-plus/test";
import { withBin } from "../bin-path.ts";

describe("withBin", () => {
	it("puts the folder of the commands beside an installed module last, once", () => {
		const url = "file:///home/me/npm/node_modules/@scope/one/node_modules/@scope/two/index.js";
		const bin = "/home/me/npm/node_modules/@scope/one/node_modules/.bin";

		expect(withBin(url, `/usr/bin:${bin}:/bin`)).toBe(`/usr/bin:/bin:${bin}`);
		expect(withBin(url)).toBe(bin);
	});

	it("leaves the path alone for a module of a checkout", () => {
		expect(withBin("file:///home/me/thermoloop/pi-agents/index.ts", "/usr/bin")).toBe("/usr/bin");
	});
});
