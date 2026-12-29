// The board on the server: the cards, and how a card starts a run and follows it.
import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, uuidv7 } from "@earendil-works/pi-roam/v1";
import { ITEM, addCard, answer, cardsOf, move, onlyCard, ships, start, toldOn, untilIn } from "./cards.ts";
import { go, makeProject, makeSession, TOOLS } from "./chats.ts";
import {
	askedOf,
	onBoard,
	onBoardAsAgent,
	removeModels,
	removeRun,
	removeSession,
	runRow,
	sessionsBelow,
	startRun,
} from "./doors.ts";
import { openRepository, repositoryOf } from "./repository.ts";
import { eventually, onRoam } from "./roam-host.ts";
import { openStudio } from "./studio.ts";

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

it("lets an agent add a card to any project, and never edit, move, delete, start or land one", () =>
	onRoam(async (host) => {
		const home = await makeProject(host);
		const work = await makeProject(host, undefined, "Work");
		const chat = await makeSession(host, home);
		const prompts: string[] = [];

		const BOARD = "vzlentin__thermoloop__board";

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
const others = own.filter((name) => !${JSON.stringify(known)}.includes(name)).sort();
if (others.join() !== ${JSON.stringify(["add", "ask", "list", "update"].map((name) => `${BOARD}__${name}`).join())}) return "OTHERS " + others;
const add = (project) => tools.${BOARD}__add({ ...${JSON.stringify(text)}, project });
await add("Work").catch(() => add(${JSON.stringify(work)}));
await tools.${BOARD}__add({ title: "Think", text: "" });
return "ADDED";`,
					}
				: { text: "Done." };
		});
		await go(host, chat);
		await eventually(
			async () => prompts.length,
			(count) => count === 2,
		);
		assert.match(prompts[1] ?? "", /ADDED/);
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

		assert.deepEqual(names, ["ship", "task", "campaign", "optimize", "polish"]);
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

it("refuses a card for a place that is no project", () =>
	onRoam(async (host) => {
		const chat = await makeSession(host, await makeProject(host));

		await assert.rejects(addCard(host, { project: chat }), /is no project/);
		assert.deepEqual(await cardsOf(host), []);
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
