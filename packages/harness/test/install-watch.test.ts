import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { HostUnreachableError, request } from "../client/client.ts";
import type { Host } from "../host/run.ts";
import { setEntry } from "../protocol/entries.ts";
import { MAIN_HOST } from "../protocol/hosts.ts";
import { cli, handleOf, root, scripts, setSettings, setUp, startHost, tearDown } from "./helpers.ts";

let host: Host | undefined;
let install: string;

beforeEach(async () => {
	await setUp();
	install = await mkdtemp(join(root, "install-"));
	await writeFile(join(install, "package.json"), JSON.stringify({ name: "harness", version: "1.0.0" }));
});

afterEach(async () => {
	vi.restoreAllMocks();
	await host?.close();
	host = undefined;
	await tearDown();
});

/** Resolves with true when `closed` resolves within `ms`, else with false. */
function closesWithin(closed: Promise<void>, ms: number): Promise<boolean> {
	return Promise.race([closed.then(() => true), new Promise<boolean>((resolve) => setTimeout(resolve, ms, false))]);
}

describe("the close of the host when its install changes", () => {
	it("closes when npm replaces the harness package, and the running call ends as interrupted", async () => {
		const stderr = vi.spyOn(process.stderr, "write");
		host = await startHost(MAIN_HOST, { install });
		const work = await mkdtemp(join(root, "work-"));
		const started = join(work, "started");
		const go = join(work, "go");
		const prompt = "Task:\nUpdated install";
		const command = `touch ${started}; while [ ! -f ${go} ]; do sleep 0.05; done`;
		scripts.set(prompt, [{ name: "bash", arguments: { command } }]);
		const handle = handleOf(await cli(["spawn", "--prompt", "Updated install"]));
		await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 30_000 });

		await rename(install, `${install}.old`);
		await mkdir(install);
		await writeFile(join(install, "package.json"), JSON.stringify({ name: "harness", version: "1.0.1" }));

		expect(await closesWithin(host.closed, 30_000)).toBe(true);
		const lines = stderr.mock.calls.map(([line]) => String(line));
		expect(lines).toContain(`The host closes: ${join(install, "package.json")} changed\n`);

		host = await startHost(MAIN_HOST, { install });
		const waited = (await cli(["wait", handle])).stdout;
		expect(waited).toContain(`${handle} finished\n\nTool said: `);
		expect(waited).toContain("Tool bash was interrupted and may have partially run");
	});

	it("keeps running when another file of the install folder or a file outside it changes", async () => {
		host = await startHost(MAIN_HOST, { install });

		await writeFile(join(install, "README.md"), "other");
		await writeFile(join(root, "outside.json"), "{}");

		expect(await closesWithin(host.closed, 2_500)).toBe(false);
		expect((await cli(["list"])).code).toBe(0);
	});

	it("keeps running when a configured Pi package that gives no entry changes", async () => {
		const skills = await mkdtemp(join(root, "skills-"));
		const manifest = join(skills, "package.json");
		await writeFile(manifest, JSON.stringify({ name: "skills", version: "1.0.0" }));
		await setSettings({ packages: [skills] });
		host = await startHost(MAIN_HOST, { install });

		await writeFile(manifest, JSON.stringify({ name: "skills", version: "1.0.1" }));

		expect(await closesWithin(host.closed, 2_500)).toBe(false);
		expect((await cli(["list"])).code).toBe(0);
	});

	it("closes when the module of an entries.json entry changes", async () => {
		const folder = await mkdtemp(join(root, "entry-"));
		const module = join(folder, "entry.mjs");
		const source = "export default () => ({ extensions: [], close: async () => {} });\n";
		await writeFile(module, source);
		setEntry("watched", module);
		host = await startHost(MAIN_HOST, { install });

		await writeFile(module, `${source}// changed\n`);

		expect(await closesWithin(host.closed, 30_000)).toBe(true);
	});

	it("closes when the module of an entry changes while the host starts", async () => {
		const module = join(root, "early.mjs");
		await writeFile(
			module,
			`import { appendFileSync } from "node:fs";
export default () => ({
	extensions: [],
	open: async () => appendFileSync(${JSON.stringify(module)}, "// changed"),
	close: async () => {},
});
`,
		);
		setEntry("early", module);

		host = await startHost(MAIN_HOST, { install });

		expect(await closesWithin(host.closed, 30_000)).toBe(true);
	});

	it("closes when a new entry is set, and serves no request before that", async () => {
		const module = join(root, "late.mjs");
		await writeFile(module, "export default () => ({ extensions: [], close: async () => {} });\n");

		host = await startHost(MAIN_HOST, { install });
		setEntry("late", module);
		expect(await closesWithin(host.closed, 30_000)).toBe(true);

		host = await startHost(MAIN_HOST, { install });
		setEntry("later", module);
		await expect(request({ type: "list", caller: "cli" }, { start: false })).rejects.toBeInstanceOf(
			HostUnreachableError,
		);
		await host.closed;
	});
});
