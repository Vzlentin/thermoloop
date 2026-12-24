import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect } from "vite-plus/test";
import type { BareHost } from "./bare-host.ts";
import { git, onHost, repository, until, write } from "./support.ts";

const start = (host: BareHost, key: string, script: string) =>
	host.start({ key, workflow: "test", script, cwd: host.cwd });

const WAIT = 30_000;

describe("a run", () => {
	onHost("runs a command again that a kill cut off, and nothing else, with one log", async (host) => {
		await start(
			host,
			"killed",
			`log("first"); await sh("echo once >> done");
log("second"); await sh("echo began >> began; sleep 1; echo ended");
log("third"); return "over";`,
		);
		const began = () => readFile(join(host.cwd, "began"), "utf8").catch(() => "");

		await until(host, "killed", async () => (await began()) !== "");
		await host.restart();
		const { run, steps, log } = await host.show("killed", WAIT);

		expect(run).toMatchObject({ state: "completed", result: "over" });
		expect(log).toEqual(["first", "second", "third"]);
		expect(steps.map(({ state }) => state)).toEqual(["done", "done"]);
		expect(await readFile(join(host.cwd, "done"), "utf8")).toBe("once\n");
		expect(await began()).toBe("began\nbegan\n");
	});

	onHost(
		"keeps the outcome of a step and one copy of a log line when a kill comes before the script parks",
		async (host) => {
			await write(
				join(host.cwd, ".workflows/scripts/child.js"),
				`export const meta = { repo: true };
return "ran";`,
			);
			await start(
				host,
				"computing",
				`log("one");
const refused = await run("child", { repo: "sub" }).catch((error) => error.message);
log("two");
const made = sh("git init -q sub; touch made");
for (let i = 0, sum = 0; i < 30000000; i++) sum += i % 7;
await made;
return refused;`,
			);

			const made = () =>
				readFile(join(host.cwd, "made"), "utf8").then(
					() => true,
					() => false,
				);

			await until(host, "computing", made);
			assert.equal((await host.show("computing")).run.state, "running");
			await host.restart();
			const { run, steps, log } = await host.show("computing", WAIT);

			expect(run.result).toMatch(/not the top level/);
			expect(steps[0]).toMatchObject({ state: "failed" });
			expect(steps[0]).not.toHaveProperty("run");
			expect(log).toEqual(["one", "two"]);
		},
	);

	onHost("goes on with a script that computes while a question is open", async (host) => {
		await start(
			host,
			"busy",
			`const answer = input("Go?");
let sum = 0;
for (let i = 0; i < 300000; i++) sum += i % 7;
const said = await sh("echo computed");
return [await answer, said];`,
		);
		await until(host, "busy", ({ steps }) => steps.some(({ kind, state }) => kind === "sh" && state === "done"));
		const { run } = await host.show("busy", WAIT);

		expect(run.state).toBe("waiting");
		expect(host.questions).toEqual([{ run: "busy", id: run.question?.id, text: "Go?" }]);
		expect(host.hidden).toEqual([]);
		await host.answer("busy", run.question?.id ?? 0, "yes");
		expect((await until(host, "busy", (detail) => detail.run.state === "completed")).run.result).toEqual([
			"yes",
			"computed",
		]);
		expect(host.hidden).toEqual(host.questions);
	});

	onHost("keeps the scripts, the prompts and the settings that it started with", async (host) => {
		const child = join(host.cwd, ".workflows/scripts/child.js");

		await write(child, `return prompts.note({ x: "1" });`);
		await write(join(host.cwd, ".workflows/prompts/note.md"), "Old.\n\n$@");
		await start(host, "saved", `await input("Go?"); return run("child");`);
		const { run } = await host.show("saved", WAIT);

		await write(child, "return 'new'");
		await write(join(host.cwd, ".workflows/config.json"), "broken");
		await host.answer("saved", run.question?.id ?? 0, "yes");
		await host.restart();
		expect((await until(host, "saved", (detail) => detail.run.state === "completed")).run.result).toBe(
			"Old.\n\n## x\n1",
		);
		await expect(start(host, "later", "return 1")).rejects.toThrow("config.json");
		expect((await host.list()).map(({ key }) => key)).toEqual(["saved.2", "saved"]);
	});

	onHost("throws for a function that does not exist only when the script calls it", async (host) => {
		await start(
			host,
			"missing",
			`const errors = [];
for (const call of [() => todo.add("x"), () => pastRuns(null), () => harness({}), () => Date.now(), () => Math.random()]) {
	try { await call(); } catch (error) { errors.push(error.message); }
}
return [Math.max(1, 2), ...errors];`,
		);
		expect((await host.show("missing", WAIT)).run.result).toEqual([
			2,
			expect.stringMatching(/^todo is not in this version: use phase/),
			expect.stringMatching(/^pastRuns is not in this version: /),
			expect.stringMatching(/^harness is not in this version: /),
			"Date.now is not available in workflow scripts",
			"Math.random is not available",
		]);
	});

	onHost("lets only a root run ask, one question at a time, and names the child run that failed", async (host) => {
		await write(join(host.cwd, ".workflows/scripts/asks.js"), `return input("Me?");`);
		await start(
			host,
			"asks",
			`const message = (call) => call.catch((error) => error.message);
const child = await message(run("asks"));
const first = input("One?");
return [child, await message(input("Two?")), await message(input(" ")), await first];`,
		);

		const { run } = await until(
			host,
			"asks",
			({ steps, run: { state } }) =>
				state === "waiting" &&
				steps.filter(({ kind, state: step }) => kind === "input" && step === "failed").length === 1,
		);

		expect(run.question?.text).toBe("One?");
		await host.answer("asks", run.question?.id ?? 0, "1");
		expect((await until(host, "asks", (detail) => detail.run.state === "completed")).run.result).toEqual([
			"child run asks.1 failed: input() in the child run asks.1: only a root run can ask the user",
			"the run waits for an answer to: One?",
			"input() needs a question that is not blank",
			"1",
		]);
	});

	onHost("stops while it waits, with its child run, and takes no answer after", async (host) => {
		await write(join(host.cwd, ".workflows/scripts/slow.js"), `await sleep(60000);`);
		await start(host, "stopped", `await parallel([() => input("Go?"), () => run("slow")]);`);

		const { run } = await until(
			host,
			"stopped",
			(detail) => detail.run.state === "waiting" && detail.steps[1]?.run === "stopped.2",
		);

		await until(host, "stopped.2", ({ steps }) => steps.length === 1);

		await host.stop("stopped");
		expect(host.hidden).toEqual([{ run: "stopped", id: run.question?.id, text: "Go?" }]);
		await assert.rejects(host.answer("stopped", run.question?.id ?? 0, "yes"));
		const { run: ended, steps } = await host.show("stopped");

		expect(ended.state).toBe("stopped");
		expect(ended.question).toBeUndefined();
		expect(steps.map(({ state }) => state)).toEqual(["failed", "failed"]);
		expect((await host.show("stopped.2")).run.state).toBe("stopped");
		await host.restart();
		expect((await host.show("stopped")).run.state).toBe("stopped");
	});

	onHost("goes on with the conversation of a session after its first turn failed", async (host) => {
		host.turns(({ prompt }) => (prompt === "two" ? { fail: "no" } : { text: prompt }));
		await start(
			host,
			"session",
			`const s = session("writer");
const all = await parallel([() => s.ask("two", { settle: true }), () => s.ask("one"), () => s.ask("three")]);
return [Object.keys(all[0]), all[1], all[2]];`,
		);
		const { run, steps } = await host.show("session", WAIT);

		expect(run.result).toEqual([["error"], "one", "three"]);
		expect(steps.map(({ label, state }) => [label, state])).toEqual([
			["writer", "failed"],
			["writer", "done"],
			["writer", "done"],
		]);
		expect(new Set(steps.map(({ conversation }) => conversation)).size).toBe(1);
	});

	onHost("works in a worktree of its own and names its branch after the subject", async (host) => {
		const commit = await repository(host.cwd);

		await start(
			host,
			"Some work",
			`export const meta = { worktree: true };
await sh("echo more >> README.md; git commit -qam work");
return { subject: "feat(x): Add more", report: ["done"], start: args.start, cwd };`,
		);
		const { run } = await host.show("Some work", WAIT);

		expect(run.result).toMatchObject({
			start: commit,
			cwd: run.cwd,
			change: { repository: host.cwd, branch: "feat/add-more" },
			report: ["done", "branch feat/add-more"],
		});
		expect(git(run.cwd, "log", "--format=%s", "-1")).toBe("work");
		expect(git(host.cwd, "status", "--porcelain")).toBe("");
	});

	onHost("fails a script whose result has a bad field, and keeps any other result", async (host) => {
		await start(host, "subject", "return { subject: null };");
		expect((await host.show("subject", WAIT)).run.error).toMatch(/^the script result has a bad field: \/subject /);
		await start(host, "report", `return { report: ["a", 1] };`);
		expect((await host.show("report", WAIT)).run.error).toMatch(/^the script result has a bad field: \/report\/1 /);
		await start(host, "list", "return [null, { subject: 1 }];");
		expect((await host.show("list", WAIT)).run.result).toEqual([null, { subject: 1 }]);
	});

	onHost("refuses a child run that uses no prompt of the bundle before it starts", async (host) => {
		await write(join(host.cwd, ".workflows/scripts/lost.js"), `await sh("touch began"); return prompts.nothing({});`);
		await start(host, "prompts", `return run("lost");`);
		const { run } = await host.show("prompts", WAIT);

		expect(run.error).toBe("lost uses prompts.nothing, which has no template");
		expect((await host.list()).map(({ key }) => key)).toEqual(["prompts"]);
	});

	onHost("says what is wrong with a script", async (host) => {
		await start(host, "syntax", "return 1;\nconst x = ;");
		expect((await host.show("syntax", WAIT)).run.error).toMatch(/Unexpected token ';'[^]*:2:11/);
		await start(host, "arguments", `await sh(["git", 1]);`);
		expect((await host.show("arguments", WAIT)).run.error).toMatch(/^sh got bad arguments: \/0/);
		await assert.rejects(host.start({ key: "none", workflow: "none", cwd: host.cwd }), /no workflow none/);
		await assert.rejects(host.show("none"), /no run none/);
	});
});
