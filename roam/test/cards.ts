// The cards of the board as the tests make, move and read them.
import assert from "node:assert/strict";
import { type Card, type Column, onBoard, runRows } from "./doors.ts";
import { type Repository } from "./repository.ts";
import { eventually, type RoamHost } from "./roam-host.ts";

export const cardsOf = (host: RoamHost) => onBoard(host, async ({ cards }) => cards.value);

/** The only card. */
export async function onlyCard(host: RoamHost): Promise<Card> {
	const cards = await cardsOf(host);

	assert.equal(cards.length, 1);

	return cards[0]!;
}

/** Resolves once the only card is in `column`. */
export const untilIn = (host: RoamHost, column: Column) =>
	eventually(
		() => onlyCard(host),
		(card) => card.column === column,
	);

export async function addCard(
	host: RoamHost,
	{ project }: Pick<Repository, "project">,
	title = "Fix it",
): Promise<Card> {
	await onBoard(host, (board, ctx) => board.add({ title, text: "The parser reads 3 km.", project }, ctx));

	return onlyCard(host);
}

export const start = (host: RoamHost, { id }: Card, workflow = "ship") =>
	onBoard(host, (board, ctx) => board.start({ id, workflow }, ctx));

export const land = (host: RoamHost, { id }: Card) => onBoard(host, (board, ctx) => board.land({ id }, ctx));

export const move = (host: RoamHost, { id }: Card, column: Column) =>
	onBoard(host, (board, ctx) => board.move({ id, column }, ctx));

/** Answers the question of the run of the card. */
export async function answer(host: RoamHost, { run: key }: Card, text: string): Promise<void> {
	assert.ok(key, "the card has no run");

	const { run } = await eventually(
		() => host.show(key),
		(detail) => detail.run.state === "waiting",
	);

	await host.answer(key, run.question?.id ?? 0, text);
}

/** The runs of `ship`, in every state. */
export const ships = async (host: RoamHost) => (await host.list()).filter(({ workflow }) => workflow === "ship");

/** All that the page has to show on a card: the card, and the line of its run. */
export async function toldOn(host: RoamHost): Promise<string> {
	const card = await onlyCard(host);

	return JSON.stringify([card, (await runRows(host)).filter(({ key }) => key === card.run)]);
}

/** A card in To review, whose run is done. */
export async function reviewed(host: RoamHost, repository: Repository): Promise<Card> {
	await start(host, await addCard(host, repository));
	await answer(host, await untilIn(host, "doing"), "done");

	return untilIn(host, "review");
}

/** The arguments of a workflow that a card can start. */
export const ITEM = `args: { item: { type: "text", positional: true, required: true } }`;
