import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect } from "vite-plus/test";
import { root } from "../../harness/test/helpers.ts";
import type { FakeAnswer } from "../../workflows/test/conformance.ts";
import { git, repository, write } from "../../workflows/test/support.ts";
import { onHarness, type Turn } from "./harness-host.ts";

const BIN = fileURLToPath(new URL("../bin.ts", import.meta.url));

const PIPED = `export const meta = { args: { item: { type: "text" } } };
return args.item.length;`;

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

		host.turns(() => ({ result: { answers, findings: ["1 FAIL README.md:3"], divergence: "none" } }));
		const { code, stdout, stderr } = await command(host.cwd, "judge", "--item", "Fix the typo");
		const [first = "", ...report] = stdout.trimEnd().split("\n");

		expect({ code, report, stderr }).toEqual({
			code: 1,
			report: ["judge 0.86: Fix the typo", "  1 FAIL README.md:3"],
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

		// More than a pipe holds, so the command reads it when the write ends.
		await new Promise((resolve) => child.stdin.write("part ".repeat(100_000), resolve));
		// Ctrl+C also ends the program that writes to the pipe, so the command can see both at once.
		child.kill("SIGSTOP");
		child.kill("SIGINT");
		child.stdin.end();
		child.kill("SIGCONT");
		expect(await exited).toEqual([130, null]);
		expect(await host.list()).toEqual([]);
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
		expect(turns[0]?.system).not.toContain("workflow");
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
