// Runs on a second machine: they work there and leave nothing on the machine of the server, and they wait while the
// link to it is down.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, until, Workspace, withTicks } from "@earendil-works/pi-roam/v1";
import { ids, machineConnectorCases } from "@earendil-works/pi-roam/v1/testing";
import type { RunView } from "../../workflows/verbs.ts";
import { Runs } from "../contract.ts";
import { go, makeSession, TOOLS, withoutBash } from "./chats.ts";
import { connector } from "./fake-machine/connector.ts";
import { FOLDER, MARK } from "./fake-machine/contract.ts";
import type { ModelAnswer } from "./fake-model/contract.ts";
import { eventually, onRoam, type RoamHost } from "./roam-host.ts";
import { makeFolders, openStudio, type Studio } from "./studio.ts";

machineConnectorCases("the fake machine", async (t) => {
	const folder = await realpath(await mkdtemp(join(tmpdir(), "thermoloop-machine-")));

	await makeFolders(folder);
	process.env[FOLDER] = folder;
	t.after(async () => {
		delete process.env[FOLDER];
		await rm(folder, { recursive: true, force: true });
	});

	return { connector, machine: ids.thing("studio") as never };
});

const onStudio = (run: (host: RoamHost, studio: Studio) => Promise<void>) =>
	onRoam(async (host) => run(host, await openStudio(host)));

const inline = ({ cwd }: Studio, key: string, script: string) => ({ key, workflow: "test", script, cwd });

/** Says where a command runs. */
const WHERE = `echo "$${MARK} $HOME"`;

/** Writes where it began, and goes on until the file `go` is there or the test is over. */
const LONG = `${WHERE} >> began; while [ -e began ] && [ ! -e go ]; do sleep 0.1; done; echo over`;

/** The machine that the run waits for, while it is away. */
const waitsFor = (run: RunView & { readonly waitsFor?: string }) => run.waitsFor;

const readLines = async (file: string) =>
	(await readFile(file, "utf8").catch(() => "")).split("\n").filter((line) => line !== "");

/** The result of a run that must complete, and that waits for no machine any more. */
async function resultOf(host: RoamHost, key: string): Promise<unknown> {
	const { run } = await eventually(
		() => host.show(key),
		({ run: { state } }) => state !== "running",
	);

	assert.equal(run.state, "completed", String(run.error));
	assert.equal(waitsFor(run), undefined);

	return run.result;
}

/** Resolves once `LONG` runs, and checks that it runs on the second machine. */
async function untilLongRuns({ cwd, home }: Studio): Promise<void> {
	const began = await eventually(
		() => readLines(join(cwd, "began")),
		(lines) => lines.length > 0,
	);

	assert.deepEqual(began, [`studio ${home}`]);
}

/** Resolves once the run waits for the machine and nothing works for it, which needs no process. */
async function untilParked(host: RoamHost, key: string): Promise<void> {
	await eventually(
		() => host.show(key),
		({ run }) => waitsFor(run) !== undefined || run.state !== "running",
	);
	await eventually(host.idle, (idle) => idle);
	const { run } = await host.show(key);

	assert.equal(run.state, "running", String(run.error));
	assert.equal(waitsFor(run), "Studio");
}

/** The paths below `folder` whose last name is `name`. */
async function named(folder: string, name: string): Promise<string[]> {
	const paths = await readdir(folder, { recursive: true });

	return paths.filter((path) => path.split("/").at(-1) === name);
}

it("runs a workflow with a worktree on the machine of the project, and leaves nothing at the server", () =>
	onStudio(async (host, studio) => {
		const { cwd, home } = studio;
		const models: (string | undefined)[] = [];
		const config = (model: string) => JSON.stringify({ roles: { "*": { model } } });
		const configDir = join(home, ".config", "workflows");

		await mkdir(configDir, { recursive: true });
		await writeFile(join(configDir, "config.json"), config(host.otherModel));
		await writeFile(join(host.configDir, "config.json"), config(host.defaultModel));
		host.turns(({ prompt, model }) => {
			models.push(model);

			return prompt.includes("Where are you?") ? { bash: `${WHERE}; pwd` } : { text: prompt };
		});

		await host.start(
			inline(
				studio,
				"far-away",
				`export const meta = { worktree: true };
const where = await sh(${JSON.stringify(WHERE)});
await sh(["touch", runDir + "/made"]);
return { where, runDir, agent: await agent("Where are you?") };`,
			),
			studio.project,
		);
		const result = (await resultOf(host, "far-away")) as { where: string; runDir: string; agent: string };
		const { run } = await host.show("far-away");

		assert.equal(result.where, `studio ${home}`);
		assert.ok(result.agent.includes(`studio ${home}`), result.agent);
		assert.ok(result.agent.includes(run.cwd), result.agent);
		assert.deepEqual(new Set(models), new Set([host.otherModel]), "the config of the second machine");

		assert.ok(run.cwd.startsWith(join(cwd, "..", ".worktrees")), run.cwd);
		const calls = await studio.gitCalls();

		assert.ok(calls.some((call) => call.includes("worktree add")));
		assert.deepEqual(
			calls.filter((call) => !call.startsWith(`studio ${home} `)),
			[],
			"Git ran outside the second machine",
		);

		assert.ok(result.runDir.startsWith(`${home}/`), result.runDir);
		assert.ok((await stat(join(result.runDir, "made"))).isFile());
		assert.deepEqual(await named(host.server.dataDir, "far-away"), []);
		assert.deepEqual(await named(join(host.configDir, "..", ".."), "far-away"), []);
	}));

/** The answers of the main agent of a chat that starts a run and reads its result, and the prompts that it got. */
function startsRun(host: RoamHost, request: ReturnType<typeof inline>): string[] {
	const prompts: string[] = [];

	host.turns(({ prompt }) => {
		prompts.push(prompt);

		return prompt.includes("Go.")
			? {
					script: `return await ${TOOLS}__start(${JSON.stringify(request)})
	.then(() => ${TOOLS}__show({ key: ${JSON.stringify(request.key)}, wait: 60000 }))
	.then(({ run }) => run.result ?? run.error, String);`,
				}
			: { text: "Done." };
	});

	return prompts;
}

it("lets an agent whose bash is on the second machine start a run, which works there", () =>
	onStudio(async (host, studio) => {
		const chat = await makeSession(host, studio.project);
		const prompts = startsRun(
			host,
			inline(studio, "from-there", `return "RAN " + await sh(${JSON.stringify(WHERE)});`),
		);

		await go(host, chat);
		await eventually(
			async () => prompts.length,
			(count) => count > 1,
		);

		assert.ok(prompts[1]?.includes(`RAN studio ${studio.home}`), prompts[1]);
	}));

it("refuses a run of an agent on the second machine that has no bash there", () =>
	onStudio(async (host, studio) => {
		const chat = await makeSession(host, studio.project);
		const prompts = startsRun(host, inline(studio, "no-bash", `return ok("touch ran");`));

		await withoutBash(host, chat);
		await go(host, chat);
		await eventually(
			async () => prompts.length,
			(count) => count > 1,
		);

		assert.match(prompts[1] ?? "", /you have no bash/);
		await assert.rejects(host.show("no-bash"), /no run no-bash/);
	}));

it("refuses a run on a machine that the agents of the session may not use, whatever their worker says", () =>
	onStudio(async (host, studio) => {
		const chat = await makeSession(host, studio.project);
		const start = () =>
			host.server.host.root(
				async (ctx) =>
					(await ctx.get(Runs, { workspace: chat })).start(
						{ request: inline(studio, "not-mine", "return 1;"), shell: studio.machine },
						ctx,
					),
				context,
				{ principal: { kind: "worker", session: chat } },
			);

		await host.asOwner(async (ctx) => {
			const hide = withTicks(await ctx.get(Workspace, { workspace: chat }), "hide");

			assert.ok(hide);
			await hide.hideThing({ thing: studio.machine, shown: false }, ctx);
		});
		await assert.rejects(start(), /you have no bash on that machine/);
		await assert.rejects(host.show("not-mine"), /no run not-mine/);

		await host.asOwner(async (ctx) => {
			const hide = withTicks(await ctx.get(Workspace, { workspace: chat }), "hide");

			await hide?.hideThing({ thing: studio.machine, shown: true }, ctx);
		});
		assert.equal((await start()).key, "not-mine");
	}));

it("refuses a start while the machine is away, and leaves no session", () =>
	onStudio(async (host, studio) => {
		const request = inline(studio, "too-far", "return 1;");

		await studio.cut();
		await assert.rejects(host.start(request, studio.project), /the machine Studio does not answer/);
		await assert.rejects(host.show("too-far"), /no run too-far/);
		const names = await host.asOwner(async (ctx) => {
			const { children } = await ctx.get(Workspace, { workspace: studio.project });

			return (await until(children, () => true, ctx)).rows.map(({ name }) => name);
		});

		assert.deepEqual(names, []);

		await studio.restore();
		await host.start(request, studio.project);
		assert.equal(await resultOf(host, "too-far"), 1);
	}));

it("waits without a process when the link drops in a command, and runs the command again", () =>
	onStudio(async (host, studio) => {
		await host.start(inline(studio, "cut-command", `return sh(${JSON.stringify(LONG)});`), studio.project);
		await untilLongRuns(studio);
		await studio.cut();
		await untilParked(host, "cut-command");

		await studio.restore();
		await eventually(
			() => readLines(join(studio.cwd, "began")),
			(began) => began.length === 2,
		);
		await writeFile(join(studio.cwd, "go"), "");
		assert.equal(await resultOf(host, "cut-command"), "over");
		assert.equal((await readLines(join(studio.cwd, "began"))).length, 2);
	}));

it("tells an agent that the link cut its command off, and does not repeat the command", () =>
	onStudio(async (host, studio) => {
		const prompts: string[] = [];

		host.turns(({ prompt }): ModelAnswer => {
			prompts.push(prompt);

			return prompts.length === 1 ? { bash: LONG } : { text: "went on" };
		});
		await host.start(inline(studio, "cut-agent", `return agent("Work.");`), studio.project);
		await untilLongRuns(studio);
		await studio.cut();
		await untilParked(host, "cut-agent");
		assert.equal(prompts.length, 1, "the call waits for the machine");

		await studio.restore();
		assert.equal(await resultOf(host, "cut-agent"), "went on");
		assert.equal(prompts.length, 2);
		assert.match(prompts[1] ?? "", /interrupted/i);
		assert.match(prompts[1] ?? "", /may have part(ly|ially) run/i);
		assert.equal((await readLines(join(studio.cwd, "began"))).length, 1, "the command ran again");
	}));

it("tells a script of an agent that the link cut its command off, once the machine is back", () =>
	onStudio(async (host, studio) => {
		const prompts: string[] = [];

		host.turns(({ prompt }): ModelAnswer => {
			prompts.push(prompt);

			return prompts.length === 1
				? { script: `return await tools.bash({ command: ${JSON.stringify(LONG)} }).then(() => "ran", String);` }
				: { text: prompt };
		});
		await host.start(inline(studio, "cut-script", `return agent("Work.");`), studio.project);
		await untilLongRuns(studio);
		await studio.cut();
		await untilParked(host, "cut-script");
		assert.equal(prompts.length, 1, "the script waits for the machine");

		await studio.restore();
		assert.match(String(await resultOf(host, "cut-script")), /interrupted and may have partially run/);
		assert.equal((await readLines(join(studio.cwd, "began"))).length, 1, "the command ran again");
	}));

it("runs a command that an agent calls while the machine is away once it is back", () =>
	onStudio(async (host, studio) => {
		const ran = join(studio.cwd, "ran");
		const prompts: string[] = [];

		host.turns(async ({ prompt }): Promise<ModelAnswer> => {
			prompts.push(prompt);

			if (prompts.length > 1) return { text: prompt };
			await studio.cut();

			return { bash: `${WHERE} | tee -a ran` };
		});
		await host.start(inline(studio, "away", `return agent("Work.");`), studio.project);
		await untilParked(host, "away");
		assert.equal(prompts.length, 1, "the call waits for the machine");
		assert.deepEqual(await readLines(ran), []);

		await studio.restore();
		const result = String(await resultOf(host, "away"));

		assert.ok(result.includes(`studio ${studio.home}`), result);
		assert.doesNotMatch(result, /interrupted/i);
		assert.deepEqual(await readLines(ran), [`studio ${studio.home}`]);
	}));

/** Once the run asks, does `change` and then answers. */
async function answerAfter(host: RoamHost, key: string, change: () => Promise<void>): Promise<void> {
	const { run } = await eventually(
		() => host.show(key),
		({ run: { state } }) => state !== "running",
	);

	assert.equal(run.state, "waiting", String(run.error));
	await change();
	await host.answer(key, run.question?.id ?? 0, "yes");
}

/** Lets each agent answer with its prompt. Gives the prompts. */
function echoes(host: RoamHost): string[] {
	const prompts: string[] = [];

	host.turns(({ prompt }) => {
		prompts.push(prompt);

		return { text: prompt };
	});

	return prompts;
}

it("starts an agent whose step comes while the machine is away once it is back", () =>
	onStudio(async (host, studio) => {
		const prompts = echoes(host);

		await host.start(inline(studio, "not-started", `await input("Go?"); return agent("Work.");`), studio.project);
		await answerAfter(host, "not-started", studio.cut);
		await untilParked(host, "not-started");
		assert.deepEqual(prompts, []);

		await studio.restore();
		assert.match(String(await resultOf(host, "not-started")), /Work\./);
		assert.equal(prompts.length, 1);
	}));

it("starts a later turn of an agent that comes while the machine is away once it is back", () =>
	onStudio(async (host, studio) => {
		const prompts = echoes(host);

		await host.start(
			inline(
				studio,
				"later",
				`const worker = session();
await worker.ask("One.");
await input("Go?");
return worker.ask("Two.");`,
			),
			studio.project,
		);
		await answerAfter(host, "later", studio.cut);
		await untilParked(host, "later");
		assert.equal(prompts.length, 1);

		await studio.restore();
		assert.match(String(await resultOf(host, "later")), /Two\./);
		assert.equal(prompts.length, 2);
	}));

it("starts an agent again when the link of the server drops before Pi Roam placed its folder", () =>
	onStudio(async (host, studio) => {
		const prompts = echoes(host);

		await host.start(inline(studio, "unplaced", `await input("Go?"); return agent("Work.");`), studio.project);
		await answerAfter(host, "unplaced", studio.cutServerOnce);
		assert.match(String(await resultOf(host, "unplaced")), /Work\./);
		assert.ok(studio.refusedServer(), "the server made no new connection");
		assert.equal(prompts.length, 1);
	}));

it("fails an agent at once for an error that is not of the link", () =>
	onStudio(async (host, studio) => {
		await host.start(inline(studio, "no-model", `return agent("Work.", { model: "faux/none" });`), studio.project);
		const { run } = await eventually(
			() => host.show("no-model"),
			({ run: { state } }) => state !== "running",
		);

		assert.equal(run.state, "failed");
		assert.match(String(run.error), /none/);
	}));
