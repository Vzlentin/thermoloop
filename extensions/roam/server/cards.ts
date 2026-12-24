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
import { Card, CARD_CHANGES, Column } from "../contract.ts";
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
const Cards = evolveTable(CardsV1, (table) =>
	table
		.rename("project", "given")
		.add("project", opt(WorkspaceId))
		.rows(({ given }) => ({ project: given }))
		.drop("given"),
);

type CardRows = TableOf<typeof Cards>;

type CardRow = Awaited<ReturnType<typeof allCards>>[number];

export const CARD_MEMBERS = {
	cards: queries(Card, { all: obj({}) }),
	...CARD_CHANGES,
	/** The run of a card. */
	runOf: method(obj({ id: str() }), union([str(), nul()])),
	/** Puts the key of the next run on the card. Null when the run of the card, or its landing, goes on. */
	begin: method(obj({ id: str(), workflow: str() }), union([Starting, nul()])),
	/** Says on the card why `key` did not start. Nothing happens when the run is there. */
	refuse: method(obj({ id: str(), key: str(), why: str() })),
	/** What a stop of the server can leave: the starts that have no answer, and the runs that go on in the index. */
	unsettled: method(obj({}), obj({ starts: arr(Starting), runs: arr(str()) })),
} as const;

/** The members of `CARD_MEMBERS`. `openRunOf` gives the run, or its last landing, that goes on in the index. */
export function serveCards(
	self: Pick<StoreSelf, "queries" | "table" | "tx">,
	openRunOf: (tx: Tx, run: string) => Promise<string | undefined>,
) {
	const cards = self.table(Cards);

	return {
		cards,
		members: {
			cards: self.queries(
				cards,
				{ reads: ["id", "title", "text", "project", "column", "order", "run", "start"], map: cardOf },
				{ all: (_args: Record<string, never>) => query(Cards) },
			),
			add: (input: CardText, ctx: Ctx) =>
				self.tx(async (tx) => {
					const last = Math.max(0, ...(await allCards(tx, cards)).map(({ order }) => order));

					tx.put(cards, { id: uuidv7(), ...input, column: "todo", order: last + 1 });

					return null;
				}, ctx),
			edit: ({ id, title, text, project }: CardText & { id: string }, ctx: Ctx) =>
				self.tx(async (tx) => {
					tx.update(cards, { id }, { title, text, project });

					return null;
				}, ctx),
			move: ({ id, column, before }: { id: string; column: Column; before?: string }, ctx: Ctx) =>
				self.tx(async (tx) => {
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

type CardText = Pick<Card, "title" | "text" | "project">;

async function allCards(tx: Tx, cards: CardRows) {
	const rows = [];

	for await (const row of tx.rows(cards, query(Cards))) rows.push(row);

	return rows;
}

/** Moves the card of `run`, which has a new state. `lands` is the run whose branch it lands. */
export async function followRun(tx: Tx, cards: CardRows, run: RunView, lands: string | undefined): Promise<void> {
	const column = goesOn(run) ? "doing" : "review";

	for (const { id, start, run: last } of await allCards(tx, cards)) {
		if (start?.key === run.key) tx.update(cards, { id }, { run: run.key, start: undefined, column });
		else if (last === run.key) tx.update(cards, { id }, { column });
		else if (last !== undefined && last === lands && landOf(run)?.onMain === true)
			tx.update(cards, { id }, { column: "done" });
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
