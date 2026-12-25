// A chat that drives work: it has the questions of its runs before the person, and keeps the cards of its project true.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { CardUpdate } from "../contract.ts";
import { addCard, move, onlyCard, untilIn } from "./cards.ts";
import { go, makeProject, makeSession, TOOLS } from "./chats.ts";
import { answerRun, declineRun, inbox, runRow, startRun, untilState } from "./doors.ts";
import { repositoryOf } from "./repository.ts";
import { eventually, onRoam, type RoamHost } from "./roam-host.ts";

const BOARD = "tools.vzlentin__thermoloop__board";

/** Lets the agent of `chat` run `script` with its tools, and gives what the agent reads of it. */
async function does(host: RoamHost, chat: SessionId, script: string): Promise<string> {
	const seen: string[] = [];

	host.turns(({ prompt }) => {
		if (prompt.includes("Go.")) return { script: `${script}\nreturn "THE SCRIPT ENDED";` };
		seen.push(prompt);

		return { text: "Noted." };
	});
	await go(host, chat);

	const [read] = await eventually(
		async () => seen.filter((prompt) => prompt.includes("Script ")),
		(found) => found.length === 1,
	);

	return read ?? "";
}

/** The agent starts a run that asks. */
const starts = ({ cwd }: RoamHost, key: string, script = `return "THE " + await input("Which one?");`) =>
	`await ${TOOLS}__start(${JSON.stringify({ key, workflow: "test", script, cwd })});`;

const updates = (update: CardUpdate) => `await ${BOARD}__update(${JSON.stringify(update)});`;

const asks = (run: string, question: number) => `await ${BOARD}__ask(${JSON.stringify({ run, question })});`;

it("holds the question of a run for the chat that started it, and gives it to the person when the chat asks", () =>
	onRoam(async (host) => {
		const project = await makeProject(host);
		const chat = await makeSession(host, project);
		const other = await makeSession(host, project);

		assert.match(await does(host, chat, starts(host, "held")), /THE SCRIPT ENDED/);
		const { run } = await untilState(host, "held", "waiting");
		const id = run.question?.id ?? 0;

		await eventually(host.idle, (idle) => idle);
		assert.deepEqual(await inbox(host), [], "the person is not asked");
		const row = await runRow(host, "held");

		assert.deepEqual([row.chat, row.held], [chat, true]);

		// The hold is durable.
		await host.restartServer();
		await host.restart();
		await host.show("held");
		await eventually(host.idle, (idle) => idle);
		assert.deepEqual(await inbox(host), []);

		assert.match(await does(host, other, asks("held", id)), /no agent of this chat started/);
		assert.deepEqual(await inbox(host), []);

		assert.match(await does(host, chat, asks("held", id)), /THE SCRIPT ENDED/);
		await eventually(
			() => inbox(host),
			(rows) => rows.length === 1,
		);
		assert.equal((await runRow(host, "held")).held, undefined);
		assert.match(await does(host, chat, asks("held", id)), /the person has it already/);

		await answerRun(host, "held", "blue");
		assert.equal((await host.show("held")).run.result, "THE blue");
	}));

it("never asks the person what the chat answers", () =>
	onRoam(async (host) => {
		const chat = await makeSession(host, await makeProject(host));

		await does(host, chat, starts(host, "settled"));
		const { run } = await untilState(host, "settled", "waiting");
		const answer = JSON.stringify({ key: "settled", question: run.question?.id, text: "this one" });

		await does(host, chat, `await ${TOOLS}__answer(${answer});`);
		assert.equal((await host.show("settled", 60_000)).run.result, "THE this one");
		await eventually(host.idle, (idle) => idle);
		assert.deepEqual(await inbox(host), []);
	}));

it("lets a person decline a question that the chat has", () =>
	onRoam(async (host) => {
		const chat = await makeSession(host, await makeProject(host));

		await does(host, chat, starts(host, "asks", `return input("Which one?").catch(({ message }) => message);`));
		const { run } = await untilState(host, "asks", "waiting");

		await eventually(
			() =>
				declineRun(host, "asks", run.question?.id ?? 0).then(
					() => true,
					() => false,
				),
			(declined) => declined,
		);
		assert.equal((await untilState(host, "asks", "completed")).run.result, "the question was declined");
	}));

it("lets a chat put its runs on a card one after the other, with a note that lasts until the next state", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host);
		const chat = await makeSession(host, repository.project);
		const { id } = await addCard(host, repository);
		const fails = `await input("Go on?"); throw new Error("the checks fell over");`;

		await does(host, chat, starts(host, "first", fails) + updates({ id, run: "first", note: { text: "It goes." } }));
		const doing = await onlyCard(host);

		assert.deepEqual([doing.column, doing.run, doing.note], ["doing", "first", { text: "It goes.", from: chat }]);

		const early = starts(host, "second") + updates({ id, run: "second" });

		assert.match(await does(host, chat, early), /the run first of this card goes on/);
		await answerRun(host, "first", "yes");
		const failed = await untilIn(host, "review");

		assert.equal(failed.note, undefined, "the note was about the state before");

		await does(host, chat, updates({ id, note: { text: "Is blas fine?", asks: true } }));
		assert.deepEqual((await onlyCard(host)).note, { text: "Is blas fine?", asks: true, from: chat });

		await does(host, chat, updates({ id, run: "second" }));
		const again = await onlyCard(host);

		assert.deepEqual([again.column, again.run, again.note], ["doing", "second", undefined]);
		await answerRun(host, "second", "blue");
		await untilIn(host, "review");
		await does(host, chat, updates({ id, column: "done", note: { text: "Checked and pushed." } }));
		const done = await onlyCard(host);

		assert.deepEqual([done.column, done.note?.text], ["done", "Checked and pushed."]);
	}));

it("takes a note that asks away when the person moves the card, and keeps one that does not ask", () =>
	onRoam(async (host) => {
		const project = await makeProject(host);
		const chat = await makeSession(host, project);
		const card = await addCard(host, { project });

		await does(host, chat, updates({ id: card.id, note: { text: "After part 1." } }));
		await move(host, card, "review");
		assert.equal((await onlyCard(host)).note?.text, "After part 1.");
		await does(host, chat, updates({ id: card.id, note: { text: "Look at it.", asks: true } }));
		await move(host, card, "done");
		assert.equal((await onlyCard(host)).note, undefined);
	}));

it("keeps an agent to the cards and the runs of its own project", () =>
	onRoam(async (host) => {
		const { project } = await repositoryOf(host);
		const work = await makeProject(host, undefined, "Work");
		const [chat, elsewhere] = [await makeSession(host, project), await makeSession(host, work)];
		const { id } = await addCard(host, { project });

		assert.match(await does(host, elsewhere, updates({ id, column: "done" })), /your project has no card/);
		const listed = `const { cards } = await ${BOARD}__list({}); return "CARDS " + cards.map(({ title }) => title);`;

		assert.doesNotMatch(await does(host, elsewhere, listed), /CARDS Fix it/);
		assert.match(await does(host, chat, listed), /CARDS Fix it/);
		assert.match(await does(host, chat, updates({ id, run: "none" })), /your project has no run none/);

		await does(host, elsewhere, starts(host, "theirs"));
		assert.match(await does(host, chat, updates({ id, run: "theirs" })), /your project has no run theirs/);

		// A run that the person started has no chat.
		const key = await startRun(host, {
			id: "00000000-0000-4000-8000-000000000001",
			text: "Read 3 km",
			project,
			workflow: "ship",
		});

		await untilState(host, key, "waiting");
		assert.equal((await runRow(host, key)).chat, undefined);
		await eventually(
			() => inbox(host),
			(rows) => rows.length === 1,
		);
		await does(host, chat, updates({ id, run: key }));
		assert.deepEqual([(await onlyCard(host)).run, (await onlyCard(host)).column], [key, "doing"]);
	}));
