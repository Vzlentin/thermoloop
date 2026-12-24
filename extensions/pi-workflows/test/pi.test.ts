import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { entriesPath } from "../../../packages/harness/protocol/entries.ts";
import { root, setUp, tearDown } from "../../../packages/harness/test/helpers.ts";
import { openChat } from "./chat.ts";
import { kill } from "./harness-host.ts";

/** The Pi of the lockfile. */
const PI = fileURLToPath(
	new URL("../../../node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js", import.meta.url),
);

const TOOLS = fileURLToPath(new URL("fixtures/tools.ts", import.meta.url));

type Line = { readonly type: string; readonly id?: string; readonly [field: string]: unknown };

/** Installs the package in the folder `name` of the checkout, as a person does. */
async function install(name: string): Promise<void> {
	const folder = fileURLToPath(new URL(`../../${name}`, import.meta.url));

	await promisify(execFile)(process.execPath, [PI, "install", folder], { cwd: root });
}

/** The commands, the skills and the tools of a new Pi process, and what it writes to stderr. */
async function loaded(): Promise<{ readonly names: string[]; readonly tools: string[]; readonly stderr: string }> {
	const pi = spawn(process.execPath, [PI, "--mode", "rpc", "--no-session", "--offline", "-e", TOOLS], { cwd: root });
	const stderr = text(pi.stderr);
	const lines: Line[] = [];

	try {
		pi.stdin.write(`${JSON.stringify({ id: "commands", type: "get_commands" })}\n`);
		pi.stdin.write(`${JSON.stringify({ id: "tools", type: "prompt", message: "/tools" })}\n`);

		for await (const line of createInterface({ input: pi.stdout })) {
			lines.push(JSON.parse(line));

			if (lines.some(({ method }) => method === "notify") && lines.some(({ id }) => id === "commands")) break;
		}
	} finally {
		pi.kill();
	}

	const commands = lines.find(({ id }) => id === "commands") as {
		data?: { commands: { name: string; source: string }[] };
	};

	return {
		names: (commands.data?.commands ?? []).map(({ name, source }) => `${source} ${name}`),
		tools: JSON.parse(String(lines.find(({ method }) => method === "notify")?.message)),
		stderr: await stderr,
	};
}

beforeEach(setUp);

afterEach(tearDown);

it.each([[["pi-workflows"]], [["pi-workflows", "pi-agents"]], [["pi-agents", "pi-workflows"]]])(
	"gives a real Pi the workflows and the subagents once, after an install of %j",
	async (packages) => {
		for (const name of packages) await install(name);
		const { names, tools, stderr } = await loaded();

		expect(names.filter((name) => /workflow|subagent/.test(name)).toSorted()).toEqual([
			"extension subagent",
			"extension workflows",
			"skill skill:subagent",
			"skill skill:workflows",
		]);
		expect(tools.filter((name) => /workflow|subagent/.test(name)).toSorted()).toEqual(["subagent", "workflow"]);
		expect(stderr).not.toMatch(/conflict|error/i);
	},
);

it("runs a workflow of the workflow tool after an install of the package, with no entries.json", async () => {
	await install("pi-workflows");
	const chat = await openChat(root);

	try {
		chat.act(({ text }) =>
			text === "go" ? { start: { key: "k", workflow: "test", script: `return "ran";`, cwd: root } } : undefined,
		);
		await chat.session.prompt("go");
		await vi.waitFor(() => expect(chat.messages()).toEqual([expect.stringContaining("ran")]), { timeout: 60_000 });
		expect(existsSync(entriesPath())).toBe(false);
	} finally {
		await chat.close();
		await kill();
	}
});
