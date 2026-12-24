import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentCall } from "../host.ts";
import type { RunDetail, RunView, StartRequest, StepView, Verbs } from "../verbs.ts";

/** What the fake model of a host under test does with one agent turn. */
export type FakeTurn = Pick<AgentCall, "prompt"> & { readonly model: string | undefined };

export type FakeAnswer = { readonly text: string } | { readonly result: unknown } | { readonly fail: string };

/** A real host on a fake model. `answer` decides each turn from its prompt, so the order of parallel turns is free. */
export interface HostUnderTest {
	/** A folder of the test's own that runs may work in. */
	readonly cwd: string;
	/** The folder that the host reads as `~/.config/workflows`. */
	readonly configDir: string;
	/** The model of an agent that no config and no call gives one, as `<provider>/<id>`. */
	readonly defaultModel: string;
	/** A model that the host knows, as `<provider>/<id>`, and that is not its default. */
	readonly otherModel: string;
	turns(answer: (turn: FakeTurn) => FakeAnswer | Promise<FakeAnswer>): void;
	start(request: StartRequest): Promise<RunView>;
	list(): Promise<readonly RunView[]>;
	show(key: string, wait?: number): Promise<RunDetail>;
	answer(key: string, question: number, text: string): Promise<RunView>;
	stop(key: string): Promise<RunView>;
	/** What a person reads of a run. */
	readonly person: {
		readonly [V in "asked" | "change" | "patch"]: (input: Parameters<Verbs[V]>[0]) => ReturnType<Verbs[V]>;
	};
	/** Ends the process that holds the runs, without a clean end when the host can, and opens the same store again. */
	restart(): Promise<void>;
	/** Whether no work of the host needs a process now (`wake().active` of pi-durable is false). */
	idle(): Promise<boolean>;
}

export interface ConformanceCase {
	readonly name: string;
	run(host: HostUnderTest): Promise<void>;
}

const WAIT = 60_000;

/** A step of the kind `input` has the whole question. */
type AskedStep = StepView & { readonly question?: string };

async function until(host: HostUnderTest, key: string, done: (detail: RunDetail) => boolean): Promise<RunDetail> {
	const end = Date.now() + WAIT;

	for (;;) {
		const detail = await host.show(key);

		if (done(detail)) return detail;
		assert.ok(Date.now() < end, `gave up on ${key}: ${JSON.stringify(detail)}`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

/** Whether a process has the number `pid`. */
function isAlive(pid: number): boolean {
	try {
		return process.kill(pid, 0);
	} catch {
		return false;
	}
}

async function untilIdle(host: HostUnderTest): Promise<void> {
	const end = Date.now() + WAIT;

	while (!(await host.idle())) {
		assert.ok(Date.now() < end, "the host never became idle");
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

async function resultOf(host: HostUnderTest, key: string): Promise<unknown> {
	const { run } = await host.show(key, WAIT);

	assert.equal(run.state, "completed", JSON.stringify(run));

	return run.result;
}

/** Where the open question of the run finds it: its phase, its number and the phases to come, the same in `list`. */
async function phaseAtQuestion(host: HostUnderTest, key: string, text: string) {
	const { run } = await until(host, key, ({ run: { question } }) => question?.text === text);
	const listed = (await host.list()).find((each) => each.key === key);
	const facts = ({ phase, phaseNumber, next }: RunView) => ({ phase, phaseNumber, next });

	assert.ok(listed);
	assert.deepEqual(facts(listed), facts(run), "list and show");

	return { ...facts(run), answer: () => host.answer(key, run.question?.id ?? 0, "go on") };
}

const script = (host: HostUnderTest, key: string, program: string, args?: Record<string, unknown>): StartRequest => ({
	key,
	workflow: "test",
	script: program,
	cwd: host.cwd,
	...(args === undefined ? {} : { args }),
});

/** Commits two files on a branch of its own. */
const CHANGES = `export const meta = { args: { item: { type: "text" } }, worktree: true, exit: { done: 0 } };
await sh("printf 'one\\\\ntwo\\\\n' > a.txt && echo new > b.txt && git add -A && git commit -q -m 'feat: count to two'");
return { status: "done", report: ["Ready."] };`;

const LOOP = `
const seen = [await agent("build: " + args.item)];
for (let round = 1; round <= 3; round++) {
	const review = await agent("review " + round);
	seen.push(review);
	await sleep(1500);
	if (review === "SHIP") break;
	seen.push(await agent("fix: " + review));
}
return seen;`;

/** The behaviour that every host of the workflows must have. */
export const CONFORMANCE: readonly ConformanceCase[] = [
	{
		name: "gives a person what a run was asked, what it changed, and the diff of one file",
		async run(host) {
			const git = (...args: string[]) => execFileSync("git", args, { cwd: host.cwd, stdio: "pipe" });

			git("init", "-q", "-b", "main");
			git("config", "user.name", "Test");
			git("config", "user.email", "test@example.com");
			await writeFile(join(host.cwd, "a.txt"), "one\n");
			git("add", "a.txt");
			git("commit", "-q", "-m", "chore: start");
			await host.start(script(host, "changes", CHANGES, { item: "Count to **two**." }));
			await resultOf(host, "changes");

			assert.equal(await host.person.asked({ key: "changes" }), "Count to **two**.");
			const change = await host.person.change({ key: "changes" });

			assert.ok(change.kind === "change", JSON.stringify(change));
			assert.equal(change.title, "feat: count to two");
			assert.deepEqual(
				change.files.map(({ path, added, removed }) => [path, added, removed]),
				[
					["a.txt", 1, 0],
					["b.txt", 1, 0],
				],
			);
			assert.match((await host.person.patch({ key: "changes", path: "a.txt" })).text, /^\+two$/m);
			await assert.rejects(host.person.patch({ key: "changes", path: "c.txt" }), /not in the change/);
		},
	},
	{
		name: "resumes a loop of agents after a restart and runs no finished step again",
		async run(host) {
			const prompts: string[] = [];

			host.turns(({ prompt }) => {
				prompts.push(prompt);

				if (prompt.includes("build: it")) return { text: "BUILT" };

				if (prompt.includes("review 1")) return { text: "one" };

				return { text: prompt.includes("review 2") ? "SHIP" : "FIXED" };
			});
			await host.start(script(host, "loop", LOOP, { item: "it" }));
			await until(host, "loop", ({ steps }) => steps.some(({ kind }) => kind === "sleep"));
			await host.restart();
			assert.deepEqual(await resultOf(host, "loop"), ["BUILT", "one", "FIXED", "SHIP"]);
			assert.equal(prompts.filter((prompt) => prompt.includes("build: it")).length, 1);
		},
	},
	{
		name: "gives the same run for the same key, also at once and after a restart",
		async run(host) {
			const request = script(host, "same", `await sh("echo x >> count"); return 1;`);
			const [first, second] = await Promise.all([host.start(request), host.start(request)]);

			assert.equal(first.startedAt, second.startedAt);
			await resultOf(host, "same");
			await host.restart();
			assert.equal((await host.start(request)).state, "completed");
			assert.equal(await readFile(join(host.cwd, "count"), "utf8"), "x\n");
			assert.equal((await host.list()).filter(({ key }) => key === "same").length, 1);
		},
	},
	{
		name: "answers a start of an unknown workflow with those of the project and of the kit, and their arguments",
		async run(host) {
			const scripts = join(host.cwd, ".workflows", "scripts");
			const mine = `{ description: "Mine.", args: { item: { type: "text", required: true }, n: { type: "number", default: 2 } } }`;

			await mkdir(scripts, { recursive: true });
			await writeFile(join(scripts, "mine.js"), `export const meta = ${mine};\nreturn 1;`);
			await assert.rejects(host.start({ key: "which", workflow: "?", cwd: host.cwd }), (error: Error) => {
				assert.match(error.message, /\n- mine \{ item: text, n\?: number = 2 \}: Mine\.$/m);
				assert.match(error.message, /\n- judge \{ change\?: string, .*\brepo\?: string \}: Judge /);

				return true;
			});
			await assert.rejects(
				host.start({ key: "which", workflow: "mine", args: { goal: "x" }, cwd: host.cwd }),
				/mine: no argument goal\. Its args: \{ item: text, n\?: number = 2 \}/,
			);
			assert.deepEqual(await host.list(), []);
		},
	},
	{
		name: "refuses a key of a run in another folder, and names the key and the folder of that run",
		async run(host) {
			const request = script(host, "owned", `return 1;`);
			const first = await host.start(request);
			const other = join(host.cwd, "other");

			await mkdir(other);
			await assert.rejects(host.start({ ...request, cwd: other }), (error: Error) => {
				assert.match(error.message, /owned/);
				assert.ok(error.message.replaceAll(other, "").includes(host.cwd), error.message);

				return true;
			});
			assert.equal((await host.start(request)).startedAt, first.startedAt);
			assert.equal((await host.list()).filter(({ key }) => key === "owned").length, 1);
		},
	},
	{
		name: "runs agents in parallel and gives each its own answer",
		async run(host) {
			host.turns(({ prompt }) => ({ text: prompt.includes("left") ? "L" : "R" }));
			await host.start(script(host, "parallel", `return parallel([() => agent("left"), () => agent("right")]);`));
			assert.deepEqual(await resultOf(host, "parallel"), ["L", "R"]);
		},
	},
	{
		name: "gives an answer that matches a schema",
		async run(host) {
			host.turns(() => ({ result: { verdict: "PASS" } }));
			const schema = `{ type: "object", required: ["verdict"], properties: { verdict: { enum: ["PASS", "FAIL"] } } }`;

			await host.start(script(host, "schema", `return (await agent("judge", { schema: ${schema} })).verdict;`));
			assert.equal(await resultOf(host, "schema"), "PASS");
		},
	},
	{
		name: "keeps a session's conversation over its turns and a restart",
		async run(host) {
			host.turns(({ prompt }) => ({ text: prompt.includes("second") ? "2" : "1" }));
			await host.start(
				script(
					host,
					"session",
					`const s = session("reviewer"); return [await s.ask("first"), await sleep(1500), await s.ask("second")];`,
				),
			);
			await until(host, "session", ({ steps }) => steps.some(({ kind }) => kind === "sleep"));
			await host.restart();
			const result = await resultOf(host, "session");

			assert.ok(Array.isArray(result));
			assert.deepEqual([result[0], result[2]], ["1", "2"]);
			const agents = (await host.show("session")).steps.filter(({ kind }) => kind === "agent");

			assert.equal(agents.length, 2);
			assert.ok(agents[0]?.conversation);
			assert.equal(agents[0].conversation, agents[1]?.conversation);
		},
	},
	{
		name: "takes the model of a role from the config, the project over the global one",
		async run(host) {
			const models: (string | undefined)[] = [];

			host.turns(({ model }) => {
				models.push(model);

				return { text: "ok" };
			});
			await mkdir(join(host.cwd, ".workflows"), { recursive: true });
			await writeFile(join(host.configDir, "config.json"), JSON.stringify({ roles: { judge: { model: "no/such" } } }));
			await writeFile(
				join(host.cwd, ".workflows", "config.json"),
				JSON.stringify({ roles: { judge: { model: host.otherModel } } }),
			);
			await host.start(script(host, "role", `return agent("hi", { as: "judge" });`));
			assert.equal(await resultOf(host, "role"), "ok");
			assert.deepEqual(models, [host.otherModel]);
		},
	},
	{
		name: "takes the roles of the start over the config, for the roles that they give",
		async run(host) {
			const models = new Map<string, string | undefined>();
			const { defaultModel: usual, otherModel: other } = host;

			host.turns(({ prompt, model }) => {
				// A host can put words of its own around the prompt.
				models.set(/(named|every|back) (judge|fixer|critic)/.exec(prompt)?.[0] ?? prompt, model);

				return { text: "ok" };
			});
			await mkdir(join(host.cwd, ".workflows"), { recursive: true });
			await writeFile(
				join(host.cwd, ".workflows", "config.json"),
				JSON.stringify({ roles: { judge: { model: usual }, fixer: { model: other }, critic: { model: other } } }),
			);

			const starts = {
				named: { judge: { model: other } },
				every: { "*": { model: other } },
				back: { critic: { model: usual } },
			};

			for (const [key, roles] of Object.entries(starts)) {
				const turns = ["judge", "fixer", "critic"].map((role) => `await agent("${key} ${role}", { as: "${role}" });`);

				const request = { ...script(host, key, `${turns.join("\n")}\nreturn 1;`), roles };

				await host.start(request);
			}

			for (const key of Object.keys(starts)) assert.equal(await resultOf(host, key), 1);
			assert.deepEqual(Object.fromEntries(models), {
				"named judge": other,
				"named fixer": other,
				"named critic": other,
				"every judge": other,
				"every fixer": other,
				"every critic": other,
				"back judge": usual,
				"back fixer": other,
				"back critic": usual,
			});
		},
	},
	{
		name: "fails the script on a failed agent, and settles it when asked",
		async run(host) {
			host.turns(() => ({ fail: "out of tokens" }));
			await host.start(script(host, "settled", `return typeof (await agent("x", { settle: true })).error;`));
			assert.equal(await resultOf(host, "settled"), "string");
			await host.start(script(host, "thrown", `return agent("x");`));
			const { run, steps } = await host.show("thrown", WAIT);

			assert.equal(run.state, "failed");
			assert.ok(run.error);
			assert.equal(steps[0]?.state, "failed");
		},
	},
	{
		name: "runs commands: output, failure with its stderr, settle and ok",
		async run(host) {
			await host.start(
				script(
					host,
					"sh",
					`const out = await sh("printf 'a\\nb\\n'");
const failed = await sh("echo bad >&2; exit 3", { settle: true });
return { out, failed: failed.error, yes: await ok("true"), no: await ok(["false"]), args: await sh(["printf", "%s", "$HOME"]) };`,
				),
			);
			const result = JSON.stringify(await resultOf(host, "sh"));

			assert.match(result, /"out":"a\\nb"/);
			assert.match(result, /exited with 3.*bad/);
			assert.match(result, /"yes":true,"no":false,"args":"\$HOME"/);
		},
	},
	{
		name: "runs a project workflow as a child run, over the kit's one of that name",
		async run(host) {
			const folder = join(host.cwd, ".workflows", "scripts");

			await mkdir(folder, { recursive: true });
			await writeFile(
				join(folder, "judge.js"),
				`export const meta = { args: { n: { type: "number", default: 2 } } };\nphase("double"); return { status: "ok", n: args.n * 2 };`,
			);
			await host.start(script(host, "parent", `return [(await run("judge", { n: 4 })).n, (await run("judge")).n];`));
			assert.deepEqual(await resultOf(host, "parent"), [8, 4]);
			const children = (await host.list()).filter(({ parent }) => parent === "parent");

			assert.equal(children.length, 2);
		},
	},
	{
		name: "waits for a person, over a restart, and takes one answer to the open question only",
		async run(host) {
			await host.start(
				script(host, "ask", `const a = await input("Which?"); const b = await input("Sure?"); return [a, b];`),
			);
			const first = await until(host, "ask", ({ run }) => run.state === "waiting");

			assert.equal(first.run.question?.text, "Which?");
			await host.restart();
			const id = first.run.question?.id ?? 0;

			await host.answer("ask", id, "this one");
			const second = await until(host, "ask", ({ run }) => run.question !== undefined && run.question.id !== id);

			await assert.rejects(host.answer("ask", id, "too late"));
			await host.answer("ask", second.run.question?.id ?? 0, "yes");
			assert.deepEqual(await resultOf(host, "ask"), ["this one", "yes"]);
		},
	},
	{
		name: "keeps the whole text of a question and of its answer in its step, also over a restart",
		async run(host) {
			const question = `Which ${"very ".repeat(30)}long name?\n\n- **one**\n- two`;
			const answer = `The ${"very ".repeat(30)}long one.\n\nNot the other.`;

			const asked = async () =>
				(await host.show("whole")).steps.map(({ kind, question, answer }: AskedStep) => ({ kind, question, answer }));

			const command = { kind: "sh", question: undefined, answer: undefined };

			await host.start(script(host, "whole", `await sh("true"); return input(args.question);`, { question }));
			const { run } = await until(host, "whole", ({ run: { state } }) => state === "waiting");

			assert.deepEqual(await asked(), [command, { kind: "input", question, answer: undefined }]);
			await host.answer("whole", run.question?.id ?? 0, answer);
			assert.equal(await resultOf(host, "whole"), answer);
			assert.deepEqual(await asked(), [command, { kind: "input", question, answer }]);
			await host.restart();
			assert.deepEqual(await asked(), [command, { kind: "input", question, answer }]);
		},
	},
	{
		name: "needs no process while a run sleeps or waits for a person, however often the host is killed",
		async run(host) {
			await host.start(script(host, "sleeps", `await sleep(3600000);`));
			await until(host, "sleeps", ({ steps }) => steps.length > 0);
			await untilIdle(host);
			await host.stop("sleeps");
			await host.start(script(host, "asks", `return input("Which?");`));
			const { run } = await until(host, "asks", ({ run: { state } }) => state === "waiting");

			await untilIdle(host);

			for (let restart = 0; restart < 8; restart++) await host.restart();
			await untilIdle(host);
			await host.answer("asks", run.question?.id ?? 0, "this one");
			assert.equal(await resultOf(host, "asks"), "this one");
		},
	},
	{
		name: "gives the conversation of an agent while its turn runs",
		async run(host) {
			const turn = Promise.withResolvers<FakeAnswer>();

			host.turns(() => turn.promise);
			await host.start(script(host, "open", `return agent("long");`));
			const { steps } = await until(host, "open", ({ steps: [step] }) => step?.conversation !== undefined);

			assert.equal(steps[0]?.state, "running");
			turn.resolve({ text: "done" });
			assert.equal(await resultOf(host, "open"), "done");
			assert.equal((await host.show("open")).steps[0]?.conversation, steps[0].conversation);
		},
	},
	{
		name: "stops a run and the command it runs",
		async run(host) {
			const file = join(host.cwd, "shell");
			const go = join(host.cwd, "go");
			const command = "echo $$ > shell; while [ ! -e go ]; do sleep 0.05; done; touch late";

			await host.start(script(host, "stop", `await sh(${JSON.stringify(command)}); return 1;`));
			await until(host, "stop", () => existsSync(file) && readFileSync(file, "utf8").endsWith("\n"));
			const shell = Number(readFileSync(file, "utf8"));

			assert.equal((await host.stop("stop")).state, "stopped");

			try {
				await until(host, "stop", () => !isAlive(shell));
			} finally {
				await writeFile(go, "");
			}

			await assert.rejects(readFile(join(host.cwd, "late")));
			assert.equal((await host.show("stop")).run.state, "stopped");
		},
	},
	{
		name: "gives a completed run the exit code of its status, also after a restart",
		async run(host) {
			const meta = `export const meta = { args: { status: { type: "string" } }, exit: { good: 0, bad: 7 } };`;

			const codes = async () => [
				(await host.show("bad", WAIT)).run.exit,
				(await host.show("other", WAIT)).run.exit,
				(await host.show("none", WAIT)).run.exit,
				(await host.show("throws", WAIT)).run.exit,
			];

			await host.start(script(host, "bad", `${meta}\nreturn args;`, { status: "bad" }));
			await host.start(script(host, "other", `${meta}\nreturn args;`, { status: "other" }));
			await host.start(script(host, "none", `${meta}\nreturn 7;`));
			await host.start(script(host, "throws", `${meta}\nthrow new Error("boom");`));
			assert.deepEqual(await codes(), [7, 1, 0, undefined]);
			await host.restart();
			assert.deepEqual(await codes(), [7, 1, 0, undefined]);
		},
	},
	{
		name: "records phases, the title, the log and a failed script",
		async run(host) {
			await host.start(
				script(
					host,
					"record",
					`title("My run"); phase("One"); await sh("true"); log("a line"); phase("Two"); await sh("true"); throw new Error("boom");`,
				),
			);
			const { run, steps, log } = await host.show("record", WAIT);

			assert.equal(run.state, "failed");
			assert.match(run.error ?? "", /boom/);
			assert.equal(run.title, "My run");
			assert.deepEqual(
				steps.map(({ phase }) => phase),
				["One", "Two"],
			);
			assert.deepEqual([run.phaseNumber, run.next], [2, undefined], "no script said what follows");
			assert.deepEqual(log, ["a line"]);
		},
	},
	{
		name: "counts the phases, and gives those to come in show and in list",
		async run(host) {
			const phases = [
				{ call: `phase("a", ["b", "c", "d"])`, phase: "a", next: ["b", "c", "d"] },
				{ call: `phase("c")`, phase: "c", next: ["d"] },
				{ call: `phase("other")`, phase: "other", next: ["d"] },
				{ call: `phase("e", ["f"])`, phase: "e", next: ["f"] },
				{ call: `phase("f")`, phase: "f", next: [] },
			];

			await host.start(
				script(host, "phases", phases.map(({ call, phase }) => `${call}; await input("at ${phase}");`).join("\n")),
			);

			for (const [index, { phase, next }] of phases.entries()) {
				const { answer, ...at } = await phaseAtQuestion(host, "phases", `at ${phase}`);

				assert.deepEqual(at, { phase, phaseNumber: index + 1, next });
				await answer();
			}

			await resultOf(host, "phases");
		},
	},
	{
		name: "begins no new phase for the title of the current one, unless the list has it, and refuses a bad list",
		async run(host) {
			await host.start(
				script(
					host,
					"phases-same",
					`const refused = [];
phase("a", ["a", "b"]);
for (const next of ["b", [1], null]) try { phase("bad", next); } catch (error) { refused.push(error.message); }
phase("a"); phase("a"); await input("at a"); return refused;`,
				),
			);
			const { answer, ...at } = await phaseAtQuestion(host, "phases-same", "at a");

			assert.deepEqual(at, { phase: "a", phaseNumber: 2, next: ["b"] });
			await answer();
			const refused = await resultOf(host, "phases-same");

			assert.ok(Array.isArray(refused) && refused.length === 3);

			for (const message of refused) assert.match(message, /phase got bad arguments/);
		},
	},
	{
		name: "keeps the phases to come and their count over a restart, and goes on from them",
		async run(host) {
			await host.start(
				script(
					host,
					"phases-kept",
					`phase("a", ["b", "c", "d"]); await sh("true"); phase("b"); await input("at b"); phase("c"); await input("at c");`,
				),
			);
			const { answer: _before, ...before } = await phaseAtQuestion(host, "phases-kept", "at b");

			assert.deepEqual(before, { phase: "b", phaseNumber: 2, next: ["c", "d"] });
			await host.restart();
			const { answer, ...kept } = await phaseAtQuestion(host, "phases-kept", "at b");

			assert.deepEqual(kept, before);
			await answer();
			const { answer: end, ...after } = await phaseAtQuestion(host, "phases-kept", "at c");

			assert.deepEqual(after, { phase: "c", phaseNumber: 3, next: ["d"] });
			await end();
			await resultOf(host, "phases-kept");
		},
	},
	{
		name: "gives the answer of an agent whose schema gives a short string, and none of another one",
		async run(host) {
			host.turns(({ prompt }) => {
				if (prompt.includes("review it")) return { result: "SHIP" };

				if (prompt.includes("explain it")) return { result: "x".repeat(41) };

				if (prompt.includes("list it")) return { result: "a\nb" };

				return prompt.includes("judge it") ? { result: { verdict: "PASS" } } : { text: "a long story" };
			});
			await host.start(
				script(
					host,
					"answers",
					`const object = { type: "object", required: ["verdict"], properties: { verdict: { type: "string" } } };
return [await agent("review it", { schema: { enum: ["SHIP", "FIX"] } }), (await agent("judge it", { schema: object })).verdict, await agent("tell it"),
(await agent("explain it", { schema: { type: "string" } })).length, await agent("list it", { schema: { type: "string" } })];`,
				),
			);
			assert.deepEqual(await resultOf(host, "answers"), ["SHIP", "PASS", "a long story", 41, "a\nb"]);
			assert.deepEqual(
				(await host.show("answers")).steps.map(({ answer }) => answer),
				["SHIP", undefined, undefined, undefined, undefined],
			);
		},
	},
];
