import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { copyText } from "../clipboard.ts";

/** A system whose programs fail unless `took` names them. It records each run, with the text of its input. */
function fakeSystem(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, took: readonly string[] = []) {
	const runs: string[] = [];

	const system = {
		platform,
		env,
		run: async (command: string, _args: readonly string[], input: string) => {
			runs.push(`${command} ${readFileSync(input, "utf8")}`);

			if (!took.includes(command)) throw new Error(`${command} failed`);
		},
	};

	return { system, runs };
}

describe("the clipboard", () => {
	it("gives the text to the first program that takes it, and writes nothing to the terminal", async () => {
		const { system, runs } = fakeSystem("linux", { DISPLAY: ":0" }, ["xsel"]);
		const written: string[] = [];

		await copyText(system, (data) => written.push(data), "héllo");

		expect(runs).toEqual(["xclip héllo", "xsel héllo"]);
		expect(written).toEqual([]);
	});

	it("writes OSC 52 to the terminal on a Linux machine with no display", async () => {
		const { system, runs } = fakeSystem("linux", {});
		const written: string[] = [];

		await copyText(system, (data) => written.push(data), "héllo");

		expect(runs).toEqual([]);
		expect(written).toEqual([`\x1b]52;c;${Buffer.from("héllo").toString("base64")}\x07`]);
	});

	it("gives the text to pbcopy on macOS, and to the terminal too in a remote session", async () => {
		for (const { env, osc52 } of [
			{ env: {}, osc52: [] },
			{ env: { SSH_CONNECTION: "client" }, osc52: ["\x1b]52;c;aMOpbGxv\x07"] },
			{ env: { SSH_CLIENT: "client" }, osc52: ["\x1b]52;c;aMOpbGxv\x07"] },
			{ env: { MOSH_CONNECTION: "client" }, osc52: ["\x1b]52;c;aMOpbGxv\x07"] },
		]) {
			const { system, runs } = fakeSystem("darwin", env, ["pbcopy"]);
			const written: string[] = [];

			await copyText(system, (data) => written.push(data), "héllo");

			expect(runs).toEqual(["pbcopy héllo"]);
			expect(written).toEqual(osc52);
		}
	});

	it("fails when no program takes the text and the terminal cannot", async () => {
		const { system } = fakeSystem("linux", { DISPLAY: ":0" });

		await expect(copyText(system, () => {}, "text")).rejects.toThrow(/xclip or xsel/);
	});
});
