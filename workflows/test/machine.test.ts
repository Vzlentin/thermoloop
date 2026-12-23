import { existsSync } from "node:fs";
import { chmod, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect } from "vite-plus/test";
import type { RunView } from "../verbs.ts";
import type { BareHost } from "./bare-host.ts";
import { MACHINE, SWITCHES } from "./protocol.ts";
import { git, onHost, repository, until, write } from "./support.ts";

const DAY_MS = 86_400_000;

/** The machine that the run waits for, while it is away. */
const waitsFor = (run: RunView & { readonly waitsFor?: string }) => run.waitsFor;

const inline = ({ cwd }: BareHost, key: string, script: string) => ({ key, workflow: "test", script, cwd });

/** The switch that cuts the link, for a command of a script. */
const awayFile = ({ cwd }: BareHost) => join(cwd, "..", SWITCHES.away);

/** Resolves once the run waits for the machine, or ended. */
async function untilWaits(host: BareHost, key: string): Promise<void> {
	const { run } = await until(
		host,
		key,
		(detail) => waitsFor(detail.run) !== undefined || detail.run.state !== "running",
	);

	expect(run).toMatchObject({ state: "running", waitsFor: MACHINE });
}

/** The end of a run, which waits for no machine any more. */
async function endOf(host: BareHost, key: string): Promise<RunView> {
	const { run } = await until(host, key, (detail) => detail.run.state !== "running");

	expect(waitsFor(run)).toBeUndefined();

	return run;
}

describe("a machine that is away", () => {
	onHost("fails the run after the limit, with a sentence that names the machine and the limit", async (host) => {
		await host.start({
			key: "away",
			workflow: "test",
			script: `await input("Go?"); return sh("echo ran");`,
			cwd: host.cwd,
		});
		const { run } = await until(host, "away", (detail) => detail.run.state === "waiting");

		await host.cutLink();
		await host.answer("away", run.question?.id ?? 0, "yes");

		const waits = await until(
			host,
			"away",
			(detail) => waitsFor(detail.run) !== undefined || detail.run.state === "failed",
		);

		expect(waits.run).toMatchObject({ state: "running", waitsFor: MACHINE });
		await host.restartAhead(60 * DAY_MS);
		const { run: ended } = await until(host, "away", (detail) => detail.run.state !== "running");

		expect(ended.state).toBe("failed");
		expect(ended.error).toContain(MACHINE);
		expect(ended.error).toMatch(/\b\d+ days\b/);
		expect(waitsFor(ended)).toBeUndefined();
	});

	onHost(
		"shows the wait of a child run, and fails both runs after the limit when the script catches it",
		async (host) => {
			await write(
				join(host.cwd, ".workflows/scripts/child.js"),
				`await sh(${JSON.stringify(`touch "${awayFile(host)}"`)}); return sh("echo ran", { settle: true });`,
			);
			await host.start(inline(host, "above", `try { await run("child"); } catch {} return "went on";`));
			await untilWaits(host, "above");
			await untilWaits(host, "above.1");

			await host.restartAhead(8 * DAY_MS);
			expect(await endOf(host, "above")).toMatchObject({ state: "failed", error: expect.stringMatching(/ 7 days\b/) });
			expect(await endOf(host, "above.1")).toMatchObject({
				state: "failed",
				error: expect.stringMatching(/ 7 days\b/),
			});
		},
	);

	onHost("fails the run after the limit of an agent's call, and the agent does not go on", async (host) => {
		let turns = 0;

		host.turns(async () => {
			turns++;
			await host.cutLink();

			return { bash: "echo ran" };
		});
		await host.start(inline(host, "agent", `return agent("Work.", { settle: true });`));
		await untilWaits(host, "agent");
		await host.restartAhead(8 * DAY_MS);

		expect(await endOf(host, "agent")).toMatchObject({ state: "failed", error: expect.stringMatching(/ 7 days\b/) });
		expect(turns).toBe(1);
	});

	onHost("runs the call of an agent once the machine is back", async (host) => {
		const prompts: string[] = [];

		host.turns(async ({ prompt }) => {
			prompts.push(prompt);

			if (prompts.length > 1) return { text: "went on" };
			await host.cutLink();

			return { bash: "echo ran >> ran" };
		});
		await host.start(inline(host, "agent", `return agent("Work.");`));
		await untilWaits(host, "agent");
		await host.restart();
		expect(existsSync(join(host.cwd, "ran"))).toBe(false);

		await host.restoreLink();
		expect(await endOf(host, "agent")).toMatchObject({ state: "completed", result: "went on" });
		expect(await readFile(join(host.cwd, "ran"), "utf8")).toBe("ran\n");
	});

	onHost("starts a turn of an agent only once the machine is back, also a later one", async (host) => {
		const prompts: string[] = [];

		host.turns(({ prompt }) => {
			prompts.push(prompt);

			return { text: prompt };
		});
		await host.start(
			inline(
				host,
				"turns",
				`const worker = session();
await input("First?");
const first = await worker.ask("One.");
await input("Second?");
return [first, await worker.ask("Two.")];`,
			),
		);

		for (const [turn, prompt] of ["One.", "Two."].entries()) {
			const { run } = await until(host, "turns", (detail) => detail.run.state === "waiting");

			await host.cutLink();
			await host.answer("turns", run.question?.id ?? 0, "yes");
			await untilWaits(host, "turns");
			await host.restart();
			await untilWaits(host, "turns");
			await until(host, "turns", () => host.idle());
			expect(prompts).toHaveLength(turn);

			await host.restoreLink();
			await until(host, "turns", (detail) => detail.run.state !== "running");
			expect(prompts[turn]).toBe(prompt);
		}

		expect(await endOf(host, "turns")).toMatchObject({ state: "completed", result: ["One.", "Two."] });
		expect(prompts).toHaveLength(2);
	});

	onHost("stops an agent that waits to start", async (host) => {
		await host.start(inline(host, "stop", `await input("Go?"); return agent("Work.");`));
		const { run } = await until(host, "stop", (detail) => detail.run.state === "waiting");

		await host.cutLink();
		await host.answer("stop", run.question?.id ?? 0, "yes");
		await untilWaits(host, "stop");
		await until(host, "stop", () => host.idle());

		expect(await host.stop("stop")).toMatchObject({ state: "stopped" });
	});

	onHost("fails an agent whose folder a machine that answers refuses each time", async (host) => {
		await host.refuseTurns();
		await host.start(inline(host, "refused", `return agent("Work.");`));

		expect(await endOf(host, "refused")).toMatchObject({ state: "failed", error: "the folder can't be placed" });
		expect(await host.refusals()).toBe(4);
	});

	onHost("waits no more after a final error, which a script can catch", async (host) => {
		await host.start(
			inline(
				host,
				"final",
				`await sh(${JSON.stringify(`touch "${awayFile(host)}"`)});
const { error } = await sh("echo ran", { settle: true });
await sleep(1500);
return error;`,
			),
		);
		await untilWaits(host, "final");
		await host.forbidMachine();
		const { run } = await until(host, "final", ({ steps }) => steps.some(({ kind }) => kind === "sleep"));

		expect(run.state).toBe("running");
		expect(waitsFor(run)).toBeUndefined();
		expect(await endOf(host, "final")).toMatchObject({
			state: "completed",
			result: "the agents have no Work there",
		});
	});

	onHost("makes the worktree again when the link drops while the engine makes it", async (host) => {
		await repository(host.cwd);
		const hook = join(host.cwd, ".git/hooks/post-checkout");

		await write(hook, `#!/bin/sh\n[ -e "${host.cwd}/../once" ] || touch "${host.cwd}/../once" "${awayFile(host)}"\n`);
		await chmod(hook, 0o755);
		await host.start(
			inline(
				host,
				"worktree",
				`export const meta = { worktree: true };\nreturn { top: await sh("git rev-parse --show-toplevel") };`,
			),
		);
		await untilWaits(host, "worktree");

		await host.restoreLink();
		const run = await endOf(host, "worktree");

		expect(run).toMatchObject({ state: "completed", result: { top: run.cwd } });
		expect(git(host.cwd, "worktree", "list").split("\n")).toHaveLength(2);
		expect(git(host.cwd, "worktree", "list", "--porcelain")).not.toContain("locked");
	});

	onHost("keeps the result when the machine is away at the end, and does not run the script again", async (host) => {
		await repository(host.cwd);
		await host.start(
			inline(
				host,
				"end",
				`export const meta = { worktree: true };
log("one time");
await sh(${JSON.stringify(`echo ran >> "${host.cwd}/../count"; touch "${awayFile(host)}"`)});
return { subject: "feat: far away", report: ["done"] };`,
			),
		);
		await untilWaits(host, "end");
		await host.restart();
		await host.restoreLink();

		expect(await endOf(host, "end")).toMatchObject({
			state: "completed",
			result: { report: ["done", "branch feat/far-away"], change: { repository: host.cwd, branch: "feat/far-away" } },
		});
		expect(await readFile(join(host.cwd, "../count"), "utf8")).toBe("ran\n");
		expect((await host.show("end")).log).toEqual(["one time"]);
	});

	onHost("places a child run once the machine is back", async (host) => {
		await write(join(host.cwd, ".workflows/scripts/child.js"), `return "child " + await sh("echo ran");`);
		await host.start(
			inline(host, "place", `await sh(${JSON.stringify(`touch "${awayFile(host)}"`)}); return run("child");`),
		);
		await untilWaits(host, "place");
		await until(host, "place", () => host.idle());

		await host.restoreLink();
		expect(await endOf(host, "place")).toMatchObject({ state: "completed", result: "child ran" });
	});

	onHost("stops a run that waits at once", async (host) => {
		await host.start(
			inline(host, "stop", `await sh(${JSON.stringify(`touch "${awayFile(host)}"`)}); return sh("echo ran");`),
		);
		await untilWaits(host, "stop");
		const stopped = await host.stop("stop");

		expect(stopped.state).toBe("stopped");
		expect(waitsFor(stopped)).toBeUndefined();
	});

	onHost("fails a command whose unknown error comes back on a machine that answers", async (host) => {
		await host.start(inline(host, "broken", `await input("Go?"); return sh("echo ran");`));
		const { run } = await until(host, "broken", (detail) => detail.run.state === "waiting");

		await host.breakCommands();
		await host.answer("broken", run.question?.id ?? 0, "yes");
		expect(await endOf(host, "broken")).toMatchObject({ state: "failed", error: "broken" });
	});
});
