import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";

/** The Pi of the lockfile. */
const PI = fileURLToPath(
	new URL("../../node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js", import.meta.url),
);
const PACKAGE = fileURLToPath(new URL("..", import.meta.url));
const TOOLS = fileURLToPath(new URL("fixtures/tools.ts", import.meta.url));

type Line = { readonly type: string; readonly id?: string; readonly [field: string]: unknown };

it("loads the workflow tool, the /workflows command and the workflows skill in a real Pi process", async () => {
	const folder = await mkdtemp(join(tmpdir(), "pi-workflows-"));
	const [home, work] = [join(folder, "home"), join(folder, "work")];

	await Promise.all([mkdir(home), mkdir(work)]);
	const pi = spawn(process.execPath, [PI, "--mode", "rpc", "--no-session", "--offline", "-e", PACKAGE, "-e", TOOLS], {
		cwd: work,
		env: {
			...process.env,
			HOME: home,
			PI_CODING_AGENT_DIR: join(folder, "agent"),
			XDG_CONFIG_HOME: join(folder, "config"),
			XDG_STATE_HOME: join(folder, "state"),
			XDG_DATA_HOME: join(folder, "data"),
			XDG_CACHE_HOME: join(folder, "cache"),
			PI_OFFLINE: "1",
		},
		stdio: ["pipe", "pipe", "inherit"],
	});
	const lines: Line[] = [];
	const read = (async () => {
		for await (const text of createInterface({ input: pi.stdout })) {
			const line = JSON.parse(text) as Line;

			lines.push(line);

			if (lines.some(({ method }) => method === "notify") && lines.some(({ id }) => id === "commands")) return;
		}
	})();

	try {
		pi.stdin.write(`${JSON.stringify({ id: "commands", type: "get_commands" })}\n`);
		pi.stdin.write(`${JSON.stringify({ id: "tools", type: "prompt", message: "/tools" })}\n`);
		await read;
		const commands = lines.find(({ id }) => id === "commands") as {
			data?: { commands: { name: string; source: string }[] };
		};
		const names = (commands.data?.commands ?? []).map(({ name, source }) => `${source} ${name}`);
		const tools = JSON.parse(String(lines.find(({ method }) => method === "notify")?.message));

		expect(names).toContain("extension workflows");
		expect(names).toContain("skill skill:workflows");
		expect(tools).toContain("workflow");
	} finally {
		pi.kill();
		await rm(folder, { recursive: true, force: true });
	}
});
