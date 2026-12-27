// The cards of the board. The index of the runs keeps them, so a change of a run and the move of its card are one
// transaction.
import {
	arr,
	evolveTable,
	int,
	invalid,
	json,
	method,
	nul,
	obj,
	opt,
	queries,
	query,
	type Static,
	type StoreSelf,
	str,
	type TableOf,
	type Tx,
	union,
	uuidv7,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { goesOn, landOf } from "../../../packages/workflows/outcome.ts";
import type { RunView } from "../../../packages/workflows/verbs.ts";
import { Card, CARD_CHANGES, type CardUpdate, Column, Note } from "../contract.ts";
import { thermoloopPlugin } from "../plugin.ts";

/**
 * The start of a run that the index does not know yet. The card keeps the key until the run is there, so each repeat
 * gives the same run.
 */
const Start = obj({
	key: str(),
	workflow: str(),
	/** Why the last try started nothing. */
	refused: opt(str()),
});

/** A card whose run has to start. */
const Starting = obj({
	id: str(),
	title: str(),
	text: str(),
	project: opt(WorkspaceId),
	key: str(),
	workflow: str(),
});

export type Starting = Static<typeof Starting>;

/** The first version of the table, whose rows a store can have. A card has a project in it. */
export const CardsV1 = thermoloopPlugin.table("cards", {
	version: 1,
	columns: {
		id: str(),
		title: str(),
		text: str(),
		project: WorkspaceId,
		column: json(Column, { version: 1 }),
		order: int(),
		/** The last run of the card that started. */
		run: opt(str()),
		start: opt(json(Start, { version: 1 })),
	},
	key: ["id"],
});

/** A column cannot become optional, so an optional one takes its place and its values. */
const CardsV2 = evolveTable(CardsV1, (table) =>
	table
		.rename("project", "given")
		.add("project", opt(WorkspaceId))
		.rows(({ given }) => ({ project: given }))
		.drop("given"),
);

const CardsV3 = evolveTable(CardsV2, (table) => table.add("note", opt(json(Note, { version: 1 }))));

const Cards = evolveTable(CardsV3, (table) => table.add("goal", opt(str())));

type CardRows = TableOf<typeof Cards>;

type CardRow = Awaited<ReturnType<typeof allCards>>[number];

export const CARD_MEMBERS = {
	cards: queries(Card, { all: obj({}) }),
	...CARD_CHANGES,
	cardsIn: method(obj({ project: WorkspaceId }), arr(Card)),
	/** Changes a card of `project` for the chat `from`. */
	follow: method(
		obj({
			id: str(),
			project: WorkspaceId,
			run: opt(str()),
			column: opt(Column),
			note: opt(union([Note, nul()])),
		}),
	),
	/** The run of a card. */
	runOf: method(obj({ id: str() }), union([str(), nul()])),
	/** Puts the key of the next run on the card. Null when the run of the card, or its landing, goes on. */
	begin: method(obj({ id: str(), workflow: str() }), union([Starting, nul()])),
	/** Says on the card why `key` did not start. Nothing happens when the run is there. */
	refuse: method(obj({ id: str(), key: str(), why: str() })),
	/** What a stop of the server can leave: the starts that have no answer, and the runs that go on in the index. */
	unsettled: method(obj({}), obj({ starts: arr(Starting), runs: arr(str()) })),
} as const;

/**
 * The members of `CARD_MEMBERS`. `openRunOf` gives the run, or its last landing, that goes on in the index. `isOpenIn`
 * says whether a run of a project goes on, and gives undefined when the project has no such run.
 */
export function serveCards(
	self: Pick<StoreSelf, "queries" | "table" | "tx">,
	openRunOf: (tx: Tx, run: string) => Promise<string | undefined>,
	isOpenIn: (tx: Tx, run: string, project: WorkspaceId) => Promise<boolean | undefined>,
) {
	const cards = self.table(Cards);

	return {
		cards,
		members: {
			cards: self.queries(
				cards,
				{ reads: ["id", "title", "text", "project", "column", "order", "run", "start", "note", "goal"], map: cardOf },
				{ all: (_args: Record<string, never>) => query(Cards) },
			),
			add: (input: CardText, ctx: Ctx) =>
				self.tx(async (tx) => {
					const last = Math.max(0, ...(await allCards(tx, cards)).map(({ order }) => order));

					const id = uuidv7();

					tx.put(cards, { id, ...input, column: "todo", order: last + 1 });

					return id;
				}, ctx),
			edit: ({ id, title, text, project, goal }: CardText & { id: string }, ctx: Ctx) =>
				self.tx(async (tx) => {
					tx.update(cards, { id }, { title, text, project, goal });

					return null;
				}, ctx),
			move: ({ id, column, before }: { id: string; column: Column; before?: string }, ctx: Ctx) =>
				self.tx(async (tx) => {
					const card = await tx.get(cards, { id });

					// The person did what the note asked for.
					if (card !== undefined && card.column !== column && card.note?.asks === true) {
						tx.update(cards, { id }, { note: undefined });
					}

					const ids = (await allCards(tx, cards))
						.filter((card) => card.column === column && card.id !== id)
						.sort((a, b) => a.order - b.order)
						.map((card) => card.id);

					ids.splice(before === undefined || !ids.includes(before) ? ids.length : ids.indexOf(before), 0, id);

					for (const [order, each] of ids.entries()) tx.update(cards, { id: each }, { column, order });

					return null;
				}, ctx),
			remove: ({ id }: { id: string }, ctx: Ctx) =>
				self.tx(async (tx) => {
					tx.delete(cards, { id });

					return null;
				}, ctx),
			cardsIn: ({ project }: { project: WorkspaceId }, ctx: Ctx) =>
				self.tx(async (tx) => (await allCards(tx, cards)).filter((card) => card.project === project).map(cardOf), ctx),
			follow: ({ id, project, run, column, note }: Follow, ctx: Ctx) =>
				self.tx(async (tx) => {
					const card = await tx.get(cards, { id });

					if (card === undefined || card.project !== project) throw invalid("args", `your project has no card ${id}`);
					const set: Partial<CardRow> = {};

					if (run !== undefined && run !== card.run) {
						const isOpen = await isOpenIn(tx, run, project);

						if (isOpen === undefined) throw invalid("args", `your project has no run ${run}`);
						const starting = card.start?.refused === undefined ? card.start?.key : undefined;
						const open = starting ?? (card.run === undefined ? undefined : await openRunOf(tx, card.run));

						if (open !== undefined) {
							throw invalid("args", `the run ${open} of this card goes on: stop it, or wait for its end`);
						}

						Object.assign(set, { run, start: undefined, note: undefined, column: isOpen ? "doing" : "review" });
					}

					if (column !== undefined) set.column = column;

					if (note !== undefined) Object.assign(set, { note: note ?? undefined });

					// The store refuses a write of nothing.
					if (Object.keys(set).length > 0) tx.update(cards, { id }, set);

					return null;
				}, ctx),
			runOf: ({ id }: { id: string }, ctx: Ctx) =>
				self.tx(async (tx) => (await tx.get(cards, { id }))?.run ?? null, ctx),
			begin: ({ id, workflow }: { id: string; workflow: string }, ctx: Ctx) =>
				self.tx(async (tx) => {
					const card = await tx.get(cards, { id });

					if (card === undefined) throw invalid("args", "this card is gone");

					if (card.run !== undefined && (await openRunOf(tx, card.run)) !== undefined) return null;
					const start = { key: card.start?.key ?? keyOf(card.title), workflow };

					tx.update(cards, { id }, { start });

					return startingOf(card, start);
				}, ctx),
			refuse: ({ id, key, why }: { id: string; key: string; why: string }, ctx: Ctx) =>
				self.tx(async (tx) => {
					const start = (await tx.get(cards, { id }))?.start;

					if (start?.key === key) tx.update(cards, { id }, { start: { ...start, refused: why } });

					return null;
				}, ctx),
			unsettled: (_args: Record<string, never>, ctx: Ctx) =>
				self.tx(async (tx) => {
					const starts: Starting[] = [];
					const runs: string[] = [];

					for (const card of await allCards(tx, cards)) {
						const { run, start } = card;
						const open = run === undefined ? undefined : await openRunOf(tx, run);

						if (open !== undefined) runs.push(open);

						if (start !== undefined && start.refused === undefined) starts.push(startingOf(card, start));
					}

					return { starts, runs };
				}, ctx),
		},
	};
}

type Ctx = Parameters<StoreSelf["tx"]>[1];

type Follow = Omit<CardUpdate, "note"> & { project: WorkspaceId; note?: Note | null };

type CardText = Pick<Card, "title" | "text" | "project" | "goal">;

async function allCards(tx: Tx, cards: CardRows) {
	const rows = [];

	for await (const row of tx.rows(cards, query(Cards))) rows.push(row);

	return rows;
}

/**
 * Moves the card of `run`, which has a new state, and takes away its note, which was about the state before. `lands` is
 * the run whose branch it lands.
 */
export async function followRun(tx: Tx, cards: CardRows, run: RunView, lands: string | undefined): Promise<void> {
	const column = goesOn(run) ? "doing" : "review";

	const isOnMain = landOf(run)?.onMain === true;

	for (const { id, start, run: last } of await allCards(tx, cards)) {
		if (start?.key === run.key) tx.update(cards, { id }, { run: run.key, start: undefined, column, note: undefined });
		else if (last === run.key) tx.update(cards, { id }, { column, note: undefined });
		else if (last !== undefined && last === lands)
			tx.update(cards, { id }, { note: undefined, ...(isOnMain ? { column: "done" } : {}) });
	}
}

/** Takes runs that are gone from their cards. */
export async function forgetRuns(tx: Tx, cards: CardRows, gone: readonly string[]): Promise<void> {
	for (const { id, run, column } of await allCards(tx, cards)) {
		if (run === undefined || !gone.includes(run)) continue;
		tx.update(cards, { id }, { run: undefined, column: column === "doing" ? "todo" : column });
	}
}

/** A card stands in Doing while its run starts, and a refusal leaves it where it was. */
function cardOf({ start, ...card }: CardRow): Card {
	if (start === undefined) return card;

	return start.refused === undefined
		? { ...card, column: "doing", run: start.key, starting: true }
		: { ...card, refused: start.refused };
}

function startingOf(
	{ id, title, text, project }: CardRow,
	{ key, workflow }: Pick<Starting, "key" | "workflow">,
): Starting {
	return { id, title, text, ...(project === undefined ? {} : { project }), key, workflow };
}

/** A key with the words of `text`, because a run names its branch after its key. The same `id` gives the same key. */
export function keyOf(text: string, id: string = uuidv7()): string {
	const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? ["card"];

	return `${words.join("-").slice(0, 40).replace(/-$/, "")}-${id.slice(-8)}`;
}
