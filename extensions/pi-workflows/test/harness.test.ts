import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, vi } from "vite-plus/test";
import { readEntries, setEntry } from "../../../packages/harness/protocol/entries.ts";
import { root } from "../../../packages/harness/test/helpers.ts";
import type { FakeAnswer } from "../../../packages/workflows/test/conformance.ts";
import { git, repository, write } from "../../../packages/workflows/test/support.ts";
import { FAKE_MODEL, type HarnessHost, onHarness, type Turn } from "./harness-host.ts";

const BIN = fileURLToPath(new URL("../bin.ts", import.meta.url));

const PIPED = `export const meta = { args: { item: { type: "text" } } };
return args.item.length;`;

const HELD = `phase("held");
while (!(await ok("test -e go"))) await sleep(200);
return "done";`;

/** Follows a run that goes on until the file `go` exists, and gives what the command ends with. */
async function heldRun(host: HarnessHost): Promise<{ readonly followed: ReturnType<typeof command> }> {
	await write(join(host.cwd, ".workflows/scripts/held.js"), HELD);
	const followed = command(host.cwd, "held");

	await vi.waitFor(async () => expect((await host.list())[0]?.phase).toBe("held"), { timeout: 30_000 });

	return { followed };
}

/** Runs the `workflows` command in `cwd`, with an empty stdin. */
function command(cwd: string, ...args: string[]): Promise<{ code: unknown; stdout: string; stderr: string }> {
	return new Promise((resolve) => {
		const child = execFile(process.execPath, [BIN, ...args], { cwd }, (error, stdout, stderr) =>
			resolve({ code: error?.code ?? 0, stdout, stderr }),
		);

		child.stdin?.end();
	});
}

describe("the workflows command", () => {
	onHarness("runs the judge of the kit to its end", async (host) => {
		await repository(host.cwd);
		git(host.cwd, "checkout", "-q", "-b", "feature");
		await write(join(host.cwd, "README.md"), "# Demo\n\nHello world\n");
		git(host.cwd, "commit", "-q", "-am", "fix the typo");
		const answers = ["FAIL", ...Array.from({ length: 6 }, () => "PASS")];

		host.turns(() => ({ result: { answers, findings: ["1 FAIL README.md:3 the title is gone"], divergence: "none" } }));
		const { code, stdout, stderr } = await command(host.cwd, "judge", "--item", "Fix the typo");
		const [first = "", ...report] = stdout.trimEnd().split("\n");

		expect({ code, report, stderr }).toEqual({
			code: 1,
			report: ["Not ready to merge: 6 of the 7 checks passed.", "  the title is gone (README.md:3)."],
			stderr: "judge\n  judge 0.86\n",
		});
		expect(existsSync(join(root, "state", "pi-agents", "main", "runs", first.slice("run ".length)))).toBe(true);
		expect(await command(host.cwd, "show", "none")).toEqual({
			code: 4,
			stdout: "",
			stderr: "workflows: no run none\n",
		});
	});

	onHarness("starts no run after Ctrl+C in the read of stdin", async (host) => {
		await write(join(host.cwd, ".workflows/scripts/piped.js"), PIPED);
		const child = spawn(process.execPath, [BIN, "piped"], { cwd: host.cwd, stdio: ["pipe", "ignore", "inherit"] });
		const exited = once(child, "exit");

		// More than a pipe holds on any machine, so the command reads it when the write ends.
		await new Promise((resolve) => child.stdin.write("part ".repeat(4_000_000), resolve));
		// Ctrl+C also ends the program that writes to the pipe, so the command can see both at once.
		child.kill("SIGSTOP");
		child.kill("SIGINT");
		child.stdin.end();
		child.kill("SIGCONT");
		expect(await exited).toEqual([130, null]);
		expect(await host.list()).toEqual([]);
	});

	onHarness("sets the entry of the workflows when the package is not installed", async (host) => {
		const before = readEntries();

		await writeFile(join(root, "agent", "settings.json"), "{}");
		await host.restart();
		expect(await command(host.cwd, "list")).toEqual({ code: 0, stdout: "", stderr: "no runs\n" });
		expect(readEntries()).toEqual({ ...before, workflows: fileURLToPath(new URL("../entry.ts", import.meta.url)) });
	});

	onHarness("follows a run through a kill and a close of the host", async (host) => {
		const { followed } = await heldRun(host);

		await host.restart();
		setEntry("again", FAKE_MODEL);
		await host.list();
		await write(join(host.cwd, "go"), "");
		expect(await followed).toMatchObject({
			code: 0,
			stdout: expect.stringMatching(/^run \w+\ndone\n$/),
			stderr: "held\n",
		});
	});

	onHarness("gives up on a run when no host starts", async (host) => {
		const { followed } = await heldRun(host);
		const broken = join(root, "broken.mjs");

		await write(broken, "throw new Error('broken');");
		setEntry("broken", broken);
		expect(await followed).toMatchObject({
			code: 1,
			stderr: expect.stringMatching(/^(held\n)?workflows: The harness host exited with code 1; see .*host\.log\n$/),
		});
	});
});

describe("an agent of a run", () => {
	onHarness("goes on after a kill in its turn, and does not see the tools of the engine", async (host) => {
		const turns: Turn[] = [];
		const asked = Promise.withResolvers<void>();

		host.turns((turn, gone) => {
			turns.push(turn);

			if (turns.length > 1) return { text: "done" };
			asked.resolve();

			return new Promise<FakeAnswer>((resolve) => {
				gone.addEventListener("abort", () => resolve({ fail: "gone" }));
			});
		});
		await host.start({ key: "kill", workflow: "test", script: `return agent("long");`, cwd: host.cwd });
		await asked.promise;
		await host.restart();
		expect((await host.show("kill", 30_000)).run).toMatchObject({ state: "completed", result: "done" });
		expect(turns.map(({ prompt, users }) => [prompt, users])).toEqual([
			["long", 1],
			["long", 1],
		]);
		expect(turns[0]?.tools).toContain("codemode");
		expect(turns[0]?.system).toContain("<codemode>");
		expect(turns[0]?.system.split("<codemode>")[1]).not.toContain("workflow");
	});

	onHarness("ends its turn when the run is stopped", async (host) => {
		const asked = Promise.withResolvers<void>();
		const ended = Promise.withResolvers<void>();

		host.turns((_turn, gone) => {
			gone.addEventListener("abort", () => ended.resolve());
			asked.resolve();

			return new Promise<FakeAnswer>(() => {});
		});
		await host.start({ key: "stop", workflow: "test", script: `return agent("long");`, cwd: host.cwd });
		await asked.promise;
		expect((await host.stop("stop")).state).toBe("stopped");
		await ended.promise;
	});
});
