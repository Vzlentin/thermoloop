// The board on the server: the cards, and how a card follows its run and the land of its branch, also when the server
// stops at a bad moment.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, uuidv7 } from "@earendil-works/pi-roam/v1";
import { go, makeProject, makeSession, TOOLS } from "./chats.ts";
import {
	askedOf,
	type Card,
	type Column,
	landRun,
	onBoard,
	onBoardAsAgent,
	removeModels,
	removeRun,
	removeSession,
	runRow,
	runRows,
	sessionsBelow,
	startRun,
} from "./doors.ts";
import { holdGit, openRepository, type Repository, repositoryOf } from "./repository.ts";
import { eventually, onRoam, type RoamHost } from "./roam-host.ts";
import { openStudio } from "./studio.ts";

const cardsOf = (host: RoamHost) => onBoard(host, async ({ cards }) => cards.value);

/** The only card. */
async function onlyCard(host: RoamHost): Promise<Card> {
	const cards = await cardsOf(host);

	assert.equal(cards.length, 1);

	return cards[0]!;
}

/** Resolves once the only card is in `column`. */
const untilIn = (host: RoamHost, column: Column) =>
	eventually(
		() => onlyCard(host),
		(card) => card.column === column,
	);

async function addCard(host: RoamHost, { project }: Pick<Repository, "project">, title = "Fix it"): Promise<Card> {
	await onBoard(host, (board, ctx) => board.add({ title, text: "The parser reads 3 km.", project }, ctx));

	return onlyCard(host);
}

const start = (host: RoamHost, { id }: Card, workflow = "ship") =>
	onBoard(host, (board, ctx) => board.start({ id, workflow }, ctx));

const land = (host: RoamHost, { id }: Card) => onBoard(host, (board, ctx) => board.land({ id }, ctx));

const move = (host: RoamHost, { id }: Card, column: Column) =>
	onBoard(host, (board, ctx) => board.move({ id, column }, ctx));

/** Answers the question of the run of the card. */
async function answer(host: RoamHost, { run: key }: Card, text: string): Promise<void> {
	assert.ok(key, "the card has no run");
	const { run } = await eventually(
		() => host.show(key),
		(detail) => detail.run.state === "waiting",
	);

	await host.answer(key, run.question?.id ?? 0, text);
}

/** The runs of `ship`, in every state. */
const ships = async (host: RoamHost) => (await host.list()).filter(({ workflow }) => workflow === "ship");

/** All that the page has to show on a card: the card, and the line of its run. */
async function toldOn(host: RoamHost): Promise<string> {
	const card = await onlyCard(host);

	return JSON.stringify([card, (await runRows(host)).filter(({ key }) => key === card.run)]);
}

/** A card in To review, whose run is done. */
async function reviewed(host: RoamHost, repository: Repository): Promise<Card> {
	await start(host, await addCard(host, repository));
	await answer(host, await untilIn(host, "doing"), "done");

	return untilIn(host, "review");
}

it("adds, edits, moves and deletes a card", () =>
	onRoam(async (host) => {
		const project = await makeProject(host);
		const other = await makeProject(host, undefined, "Work");
		const { id, ...first } = await addCard(host, { project });

		assert.deepEqual(
			{ title: first.title, text: first.text, project: first.project, column: first.column },
			{ title: "Fix it", text: "The parser reads 3 km.", project, column: "todo" },
		);
		await onBoard(host, (board, ctx) => board.edit({ id, title: "Fix all", text: "New", project: other }, ctx));
		await onBoard(host, (board, ctx) => board.add({ title: "Second", text: "", project }, ctx));
		await onBoard(host, (board, ctx) => board.move({ id, column: "review" }, ctx));
		const [second, ...others] = (await cardsOf(host)).filter((card) => card.id !== id);
		const edited = (await cardsOf(host)).find((card) => card.id === id);

		assert.ok(second);
		assert.deepEqual(others, []);
		assert.equal(second.column, "todo");
		assert.deepEqual(
			[edited?.title, edited?.text, edited?.project, edited?.column],
			["Fix all", "New", other, "review"],
		);

		await onBoard(host, (board, ctx) => board.move({ id: second.id, column: "review", before: id }, ctx));
		assert.deepEqual(
			(await cardsOf(host)).toSorted((a, b) => a.order - b.order).map(({ title }) => title),
			["Second", "Fix all"],
		);
		await onBoard(host, (board, ctx) => board.remove({ id }, ctx));
		assert.equal((await onlyCard(host)).id, second.id);
		await host.restartServer();
		assert.equal((await onlyCard(host)).title, "Second");
	}));

it("keeps a card without a project, and starts it once it has one", () =>
	onRoam(async (host) => {
		await onBoard(host, (board, ctx) => board.add({ title: "Fix it", text: "" }, ctx));
		const card = await onlyCard(host);

		assert.deepEqual([card.project, card.column], [undefined, "todo"]);
		await start(host, card);
		assert.equal((await untilIn(host, "todo")).refused, "This card has no project: choose one.");
		assert.deepEqual(await host.list(), []);

		const { project } = await repositoryOf(host);
		const edit = (text: { project?: typeof project }) =>
			onBoard(host, (board, ctx) => board.edit({ id: card.id, title: "Fix it", text: "", ...text }, ctx));

		await edit({ project });
		await edit({});
		assert.equal((await onlyCard(host)).project, undefined, "the project can go again");
		await edit({ project });
		await start(host, card);
		assert.equal((await untilIn(host, "doing")).project, project);
	}));

it("starts a run without a card, once for two presses", () =>
	onRoam(async (host) => {
		const { project, cwd } = await repositoryOf(host);
		const input = { id: uuidv7(), text: "Read 3 km as one number.\n\nAnd 3 m.", project, workflow: "ship" };
		const keys = await Promise.all([startRun(host, input), startRun(host, input)]);
		const [run, ...others] = await ships(host);

		assert.ok(run);
		assert.deepEqual(others, []);
		assert.deepEqual(keys, [run.key, run.key]);
		assert.match(run.key, /^read-3-km-as-one-number/);
		assert.deepEqual([run.title, run.folder], ["Read 3 km as one number.", cwd]);
		assert.equal(await askedOf(host, run.key), input.text);
		assert.equal((await runRow(host, run.key)).place, project);
		assert.deepEqual(await cardsOf(host), []);
	}));

it("says why a run without a card does not start, and starts it with the same press later", () =>
	onRoam(async (host) => {
		const studio = await openStudio(host);

		await openRepository(studio.cwd, studio.project);
		const input = { id: uuidv7(), text: "Fix it", project: studio.project, workflow: "ship" };

		await studio.cut();
		await assert.rejects(startRun(host, input), /the machine Studio does not answer/);
		await studio.restore();
		await assert.rejects(startRun(host, { ...input, workflow: "none" }), /has no workflow none/);
		assert.deepEqual(await host.list(), []);
		assert.deepEqual(await sessionsBelow(host, studio.project), []);

		const key = await startRun(host, input);

		assert.equal((await host.show(key)).run.folder, studio.cwd);
		await removeModels(host);
		await assert.rejects(startRun(host, { ...input, id: uuidv7() }), /No model is available/);
	}));

it("lets an agent add a card, and nothing else on the board", () =>
	onRoam(async (host) => {
		const home = await makeProject(host);
		const work = await makeProject(host, undefined, "Work");
		const chat = await makeSession(host, home);
		const prompts: string[] = [];
		// The five verbs, and the tools that Pi Roam makes for the switches of a place.
		const known = ["start", "list", "show", "answer", "stop", "make", "config", "switch"].map((name) =>
			`${TOOLS}__${name}`.replace("tools.", ""),
		);
		const text = { title: "Read units", text: "3 km is one number." };

		host.turns(({ prompt }) => {
			prompts.push(prompt);

			return prompt.includes("Go.")
				? {
						script: `const own = Object.keys(tools).filter((name) => name.startsWith("vzlentin__thermoloop__"));
const others = own.filter((name) => !${JSON.stringify(known)}.includes(name));
if (others.length !== 1) return "OTHERS " + JSON.stringify(others);
const add = (project) => tools[others[0]]({ ...${JSON.stringify(text)}, project });
await add("Work").catch(() => add(${JSON.stringify(work)}));
await tools[others[0]]({ title: "Think", text: "" });
return "ADDED";`,
					}
				: { text: "Done." };
		});
		await go(host, chat);
		await eventually(
			async () => prompts.length,
			(count) => count === 2,
		);
		assert.match(prompts[1] ?? "", /ADDED/, "one tool beside the verbs, which adds the card");
		const cards = (await cardsOf(host)).toSorted((a, b) => a.order - b.order);
		const [card] = cards;

		assert.ok(card);
		assert.deepEqual(
			cards.map(({ title, project, column }) => ({ title, project, column })),
			[
				{ title: text.title, project: work, column: "todo" },
				{ title: "Think", project: undefined, column: "todo" },
			],
		);
		assert.equal(card.text, text.text);

		const { id } = card;
		const asAgent = (call: Parameters<typeof onBoardAsAgent>[2]) =>
			assert.rejects(async () => onBoardAsAgent(host, chat, call, context));

		await asAgent((board, ctx) => board.edit({ id, title: "Mine", text: "", project: home }, ctx));
		await asAgent((board, ctx) => board.move({ id, column: "done" }, ctx));
		await asAgent((board, ctx) => board.remove({ id }, ctx));
		await asAgent((board, ctx) => board.start({ id, workflow: "ship" }, ctx));
		await asAgent((board, ctx) => board.land({ id }, ctx));
		assert.deepEqual(
			(await cardsOf(host)).find((each) => each.id === id),
			card,
		);
	}));

it("offers the workflows of the kit and of the project that take a text, ship first", () =>
	onRoam(async (host) => {
		const meta = (description: string, type: string, positional: boolean) =>
			`export const meta = { ${description} args: { it: { type: "${type}", positional: ${positional} } } };\nreturn 1;`;

		const { project } = await repositoryOf(host, {
			polish: meta(`description: "Polish a text.",`, "text", true),
			part: meta("", "text", true),
			named: meta(`description: "Takes a name.",`, "string", true),
			apart: meta(`description: "Takes its text by name.",`, "text", false),
			bare: "return 1;",
		});
		const names = (await onBoard(host, (board, ctx) => board.workflows({ project }, ctx))).map(({ name }) => name);

		assert.deepEqual(names, ["ship", "task", "campaign", "polish"]);
	}));

it("runs one agent in a folder without Git, and offers nothing there that needs a repository", () =>
	onRoam(async (host) => {
		const project = await makeProject(host);

		await writeFile(
			join(host.configDir, "config.json"),
			JSON.stringify({ roles: { "*": { model: host.defaultModel } } }),
		);
		const offers = await onBoard(host, (board, ctx) => board.workflows({ project }, ctx));

		assert.deepEqual(
			offers.map(({ name }) => name),
			["task"],
		);
		host.turns(() => ({ text: "It reads 3 km now.\n\nNothing is open." }));
		await start(host, await addCard(host, { project }), "task");
		const { run = "" } = await untilIn(host, "review");
		const view = (await host.show(run)).run;

		assert.equal(view.state, "completed");
		assert.deepEqual(view.result, { status: "done", report: ["It reads 3 km now.", "", "Nothing is open."] });
	}));

it("starts the workflow that the person chose, with the text of the card", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, {
			polish: `export const meta = {
	description: "Polish a text.",
	args: { draft: { type: "text", positional: true, required: true } },
};
return args.draft;`,
		});

		await start(host, await addCard(host, repository), "polish");
		const { run = "" } = await untilIn(host, "review");
		const view = (await host.show(run)).run;

		assert.equal(view.workflow, "polish");
		assert.match(String(view.result), /Fix it[^]*The parser reads 3 km\./);
		assert.equal((await runRow(host, run)).place, repository.project);
	}));

for (const [end, reason] of [
	["done", "Ready to merge."],
	["fail", "the checks fell over"],
	["reject", "Not ready to merge: two checks failed."],
] as const) {
	it(`follows its run to Doing and once to To review, with the reason, when the answer is ${end}`, () =>
		onRoam(async (host) => {
			const card = await addCard(host, await repositoryOf(host));

			await start(host, card);
			const doing = await untilIn(host, "doing");

			await answer(host, doing, end);
			await untilIn(host, "review");
			const told = await toldOn(host);

			assert.ok(told.includes(reason), told);

			// A second report of the same end would bring the card back.
			await move(host, card, "todo");
			await host.show(doing.run ?? "");
			await host.restartServer();
			await host.show(doing.run ?? "");
			assert.equal((await onlyCard(host)).column, "todo");

			await start(host, card);
			const again = await untilIn(host, "doing");

			assert.notEqual(again.run, doing.run, "Start again gives a new run");
		}));
}

it("starts one run for two Starts at once", () =>
	onRoam(async (host) => {
		const card = await addCard(host, await repositoryOf(host));

		await Promise.allSettled([start(host, card), start(host, card)]);
		const { run } = await untilIn(host, "doing");

		assert.deepEqual(
			(await ships(host)).map(({ key }) => key),
			[run],
		);
		await start(host, card).catch(() => undefined);
		assert.equal((await ships(host)).length, 1, "a card in Doing starts no other run");
	}));

/** The first signs of a start, from the outside. */
const MOMENTS: Readonly<Record<string, (host: RoamHost, project: Repository["project"]) => Promise<boolean>>> = {
	"Start was accepted": async (host, project) =>
		(await onlyCard(host)).column !== "todo" || (await sessionsBelow(host, project)).length > 0,
	"the run exists": async (host) => (await ships(host)).length > 0,
};

for (const [moment, came] of Object.entries(MOMENTS)) {
	it(`has one run at most when the server stops right after ${moment}`, () =>
		onRoam(async (host) => {
			const repository = await repositoryOf(host);
			const card = await addCard(host, repository);

			// The stop cuts the answer off.
			const pressed = start(host, card).catch(() => undefined);

			await eventually(
				() => came(host, repository.project),
				(now) => now,
			);
			await host.restartServer();
			await pressed;

			const settled = await eventually(
				async () => ({ card: await onlyCard(host), runs: await ships(host) }),
				({ card: { column, run }, runs }) => column !== "doing" || runs.some(({ key }) => key === run),
			);

			if (settled.card.column !== "doing") await start(host, settled.card);
			await answer(host, await untilIn(host, "doing"), "done");
			await untilIn(host, "review");
			assert.equal((await ships(host)).length, 1);
		}));
}

/** Stops this process, and so the server in it, for a time. The sessions go on. */
const freeze = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const WAITS = `await sh("touch " + BEGAN + "; while [ ! -e " + GO + " ]; do sleep 0.05; done");`;

/** The script of a workflow that goes on until `endUnheard`. */
const waiting = (cwd: string, meta: string, end: string) =>
	`export const meta = { description: "Work.", ${meta} };
const BEGAN = ${JSON.stringify(join(cwd, "began"))}, GO = ${JSON.stringify(join(cwd, "go"))};
${WAITS}
${end}`;

/** Lets the run end while the server hears nothing, and starts the server again. The session dies before it can tell. */
async function endUnheard(host: RoamHost): Promise<void> {
	await eventually(
		async () => existsSync(join(host.cwd, "began")),
		(began) => began,
	);
	const workers = Object.values(await host.server.workers(context)).flatMap((worker) =>
		"pid" in worker ? [worker.pid] : [],
	);

	await writeFile(join(host.cwd, "go"), "");
	freeze(3_000);
	for (const pid of workers) process.kill(pid, "SIGKILL");
	assert.ok(
		(await host.list()).some(({ state }) => state === "running"),
		"the server has no report of the end",
	);
	await host.restartServer();
}

const ITEM = `args: { item: { type: "text", positional: true, required: true } }`;

it("takes the card out of Doing when the server stops between the end of its run and the report of it", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: waiting(host.cwd, ITEM, `return "OVER";`) });

		await start(host, await addCard(host, repository));
		const { run = "" } = await untilIn(host, "doing");

		await endUnheard(host);
		await untilIn(host, "review");
		assert.equal((await ships(host)).length, 1);
		assert.equal((await host.show(run)).run.result, "OVER");
	}));

it("moves the card to Done when the server stops between the end of its land and the report of it", () =>
	onRoam(async (host) => {
		const exit = 'repo: true, exit: { merged: 0 }, args: { branch: { type: "string", positional: true } }';
		const repository = await repositoryOf(host, {
			ship: `export const meta = { description: "Build.", worktree: true, exit: { done: 0 }, ${ITEM} };
await sh("echo done > work.txt && git add work.txt && git commit -q -m 'feat: do the work'");
return { status: "done", report: [] };`,
			land: waiting(host.cwd, exit, `return { status: "merged", report: ["Landed."] };`),
		});

		await start(host, await addCard(host, repository));
		await land(host, await untilIn(host, "review"));
		await endUnheard(host);
		await untilIn(host, "done");
	}));

it("starts the run of a card after a stop of the server that came before the run had a session", () =>
	onRoam(async (host) => {
		const { hold, held, release } = await holdGit(join(host.cwd, "..", "bin"));
		const repository = await repositoryOf(host);
		const card = await addCard(host, repository);

		await hold();
		const pressed = start(host, card).catch(() => undefined);

		await eventually(held, (now) => now);
		const starting = await onlyCard(host);

		assert.equal(starting.column, "doing");
		assert.ok(starting.run, "the card has the key before the run starts");
		assert.deepEqual(await sessionsBelow(host, repository.project), []);
		await host.restartServer();
		await release();
		await pressed;
		await eventually(
			() => ships(host),
			(runs) => runs.length > 0,
		);
		assert.deepEqual(
			(await ships(host)).map(({ key }) => key),
			[starting.run],
		);
		assert.equal((await onlyCard(host)).column, "doing");
	}));

it("leaves a card without a run when its run goes, and the card can start again", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host);
		const card = await addCard(host, repository);

		await start(host, card);
		await untilIn(host, "doing");
		const [session] = await sessionsBelow(host, repository.project);

		assert.ok(session);
		await removeSession(host, session);
		assert.equal((await untilIn(host, "todo")).run, undefined);

		await start(host, card);
		await answer(host, await untilIn(host, "doing"), "done");
		await removeRun(host, (await untilIn(host, "review")).run ?? "");
		const left = await onlyCard(host);

		assert.deepEqual([left.column, left.run], ["review", undefined]);
		await start(host, card);
		await untilIn(host, "doing");
	}));

it("moves a card to To review when a person stops its run", () =>
	onRoam(async (host) => {
		await start(host, await addCard(host, await repositoryOf(host)));
		const { run = "" } = await untilIn(host, "doing");

		await host.stop(run);
		await untilIn(host, "review");
	}));

it("puts a card back with the sentence of the machine that does not answer, and starts it there later", () =>
	onRoam(async (host) => {
		const studio = await openStudio(host);

		await openRepository(studio.cwd, studio.project);
		await mkdir(join(studio.home, ".config", "workflows"), { recursive: true });
		await writeFile(
			join(studio.home, ".config", "workflows", "config.json"),
			JSON.stringify({ roles: { "*": { model: host.defaultModel } } }),
		);
		const card = await addCard(host, studio);

		await studio.cut();
		await start(host, card);
		const refused = await onlyCard(host);

		assert.equal(refused.column, "todo");
		assert.match(await toldOn(host), /the machine Studio does not answer/);
		assert.deepEqual(await sessionsBelow(host, studio.project), []);
		await assert.rejects(
			onBoard(host, (board, ctx) => board.workflows({ project: studio.project }, ctx)),
			/the machine Studio does not answer/,
		);

		await studio.restore();
		await start(host, card);
		const { run = "" } = await untilIn(host, "doing");

		assert.equal((await host.show(run)).run.folder, studio.cwd);
		assert.doesNotMatch(await toldOn(host), /does not answer/);
	}));

it("moves a card to Done with the sentence of a red main, when the land starts on the page of the run", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host);
		const { run = "" } = await reviewed(host, repository);

		await writeFile(join(host.cwd, "land-end"), "landed-red");
		await landRun(host, run);
		await untilIn(host, "done");
		assert.equal((await runRow(host, run)).lands?.at(-1)?.short, "landed-red");
		assert.ok((await toldOn(host)).includes("Landed."));
	}));

it("refuses a card for a place that is no project", () =>
	onRoam(async (host) => {
		const chat = await makeSession(host, await makeProject(host));

		await assert.rejects(addCard(host, { project: chat }), /is no project/);
		assert.deepEqual(await cardsOf(host), []);
	}));

it("keeps a card where a person moved it until its run changes state, also over a restart", () =>
	onRoam(async (host) => {
		const card = await addCard(host, await repositoryOf(host));

		await start(host, card);
		const doing = await untilIn(host, "doing");

		await eventually(
			() => host.show(doing.run ?? ""),
			({ run }) => run.state === "waiting",
		);
		await move(host, card, "todo");
		await host.restartServer();
		await host.show(doing.run ?? "");
		await eventually(host.idle, (idle) => idle);
		assert.equal((await onlyCard(host)).column, "todo");

		await answer(host, doing, "done");
		await untilIn(host, "review");
	}));

it("moves a card to Done when its branch is on main, with the land of the kit on the first model on offer", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host);

		await rm(join(host.cwd, ".workflows", "scripts", "land.js"));
		repository.git("commit", "-q", "-a", "-m", "chore: use the land of the kit");
		host.turns(() => ({ result: { commands: [] } }));
		const card = await reviewed(host, repository);

		await rm(join(host.configDir, "config.json"));
		await land(host, card);
		await untilIn(host, "done");
		assert.match(repository.git("log", "--format=%s", "main"), /^feat: do the work$/m);
		assert.deepEqual(repository.branches(), []);
		assert.equal((await runRows(host)).length, 1, "the land has no line of its own");
	}));

it("keeps a card in To review with the link when the land ends with a pull request", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host);
		const card = await reviewed(host, repository);

		await repository.landEnds("ready");
		await land(host, card);
		await eventually(
			() => toldOn(host),
			(told) => told.includes("https://github.com/o/r/pull/7"),
		);
		assert.equal((await onlyCard(host)).column, "review");
	}));

it("keeps a card in To review with the sentence of a land that stopped, and lands it again", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host);
		const card = await reviewed(host, repository);

		await repository.landEnds("stopped");
		await land(host, card);
		await eventually(
			() => toldOn(host),
			(told) => told.includes("The check fell over: fix the branch, then land again."),
		);
		assert.equal((await onlyCard(host)).column, "review");

		await repository.landEnds("merged");
		await land(host, card);
		await untilIn(host, "done");
		assert.equal((await repository.lands()).length, 2);
	}));

it("says what to set when Land finds no model, and lands once there is one", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host);
		const card = await reviewed(host, repository);
		const config = join(host.configDir, "config.json");

		await repository.landEnds("merged");
		await rm(config);
		await removeModels(host);
		await assert.rejects(land(host, card), /No model is available: add a provider under Models in Home/);
		assert.equal((await onlyCard(host)).column, "review");
		assert.equal((await host.list()).length, 1, "no land started");
		assert.equal((await sessionsBelow(host, repository.project)).length, 1);

		// The model of the role `land` is enough.
		await writeFile(config, JSON.stringify({ roles: { land: { model: host.defaultModel } } }));
		await land(host, card);
		await untilIn(host, "done");
	}));

it("starts on the first model on offer when neither the config nor the project has one, as a new chat does", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, {
			ship: `export const meta = { description: "Build.", ${ITEM} };
return agent("Work.");`,
		});
		const models: (string | undefined)[] = [];

		await rm(join(host.configDir, "config.json"));
		host.turns(({ model }) => {
			models.push(model);

			return { text: "Done." };
		});
		await start(host, await addCard(host, repository));
		await untilIn(host, "review");
		assert.equal((await ships(host))[0]?.state, "completed");
		assert.deepEqual(models, [host.defaultModel]);
	}));

it("says what to set when no model is on offer, and starts nothing", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host);

		await rm(join(host.configDir, "config.json"));
		await removeModels(host);
		const card = await addCard(host, repository);
		const said = await start(host, card).then(
			() => toldOn(host),
			(error: unknown) => String(error),
		);

		assert.match(said, /No model is available: add a provider under Models in Home/);
		assert.equal((await onlyCard(host)).column, "todo");
		await delay(500);
		assert.deepEqual(await host.list(), []);
		assert.deepEqual(await sessionsBelow(host, repository.project), []);
	}));
