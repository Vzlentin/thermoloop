/**
 * The asks of the store of the host, by ID: the questions that someone puts to the user, their answers and drops, and
 * their reads, for the `ask` requests and for the entries. The commit of an answer also queues it for its asker.
 */
import type { Context } from "@earendil-works/chord/context";
import { type CommitChange, defineDoc, type DocumentReader, type Harness, type Tx } from "@earendil-works/pi-durable";
import { Value } from "typebox/value";
import { type AnswerInput, type Ask, askAnswerText, type AskInput, type AskList } from "../protocol/asks.ts";
import { boundedReplay } from "../protocol/checkpoint.ts";
import type { AskRequest, Replies } from "../protocol/requests.ts";
import { queueAnswers } from "./user-answers.ts";

export const Asks = defineDoc<AskList>({
	kind: "harness.asks",
	version: 1,
	scope: "session",
	checkpointWhen: boundedReplay,
	initial: () => ({ asks: [] }),
});

/** An open ask, whose fields every ask has. */
type OpenAsk = Extract<Ask, { readonly state: "open" }>;

/** Whether `change`, a change of a commit, can change an ask. */
export function asksChange(change: CommitChange): boolean {
	return change.type === "document" && change.record.kind === Asks.definition.kind;
}

/** Adds an open ask for each of `inputs`, asked now by the caller `by`, each with the next ID, and gives them. */
export async function addAsks(tx: Tx, inputs: readonly AskInput[], by: string): Promise<Ask[]> {
	const list = (await tx.doc(Asks)).asks;
	const at = Date.now();
	const written: Ask[] = [];

	for (const input of inputs) {
		const ask: OpenAsk = { id: (list.at(-1)?.id ?? 0) + 1, title: input.title, state: "open", asker: by, at, by };

		if (input.view !== undefined) ask.view = input.view;

		if (input.options !== undefined) ask.options = input.options.map(({ key, label }) => ({ key, label }));

		list.push(ask);
		written.push(Value.Clone(ask));
	}

	return written;
}

/**
 * Writes the answers `answers` for the caller `by`, and gives the answered asks, in the order of `answers`. An ask
 * takes `own`, and the key of one of its options. Each answer replaces the answer of its ask, with its label and its
 * words, as one unit. A dropped ask takes no answer. The same commit queues each answered ask whose asker is not `by`
 * for its asker.
 */
async function answerAsks(tx: Tx, answers: readonly AnswerInput[], by: string): Promise<Ask[]> {
	const { asks } = await tx.doc(Asks);
	const at = Date.now();
	const written: Ask[] = [];

	for (const input of answers) {
		const ask = knownAsk(asks, input.id);

		if (ask.state === "dropped") throw new Error(`Ask ${ask.id} is dropped: it takes no answer`);
		const keys = [...(ask.options ?? []).map(({ key }) => key), "own"];

		if (!keys.includes(input.answer))
			throw new Error(`Ask ${ask.id} takes ${keys.join(", ").replace(/, own$/, " or own")}`);
		const answered: Extract<Ask, { state: "answered" }> = {
			...question(ask),
			state: "answered",
			answer: input.answer,
			at,
			by,
		};

		if (input.label !== undefined) answered.label = input.label;

		if (input.words !== undefined) answered.words = [...input.words];
		asks[asks.indexOf(ask)] = answered;
		written.push(Value.Clone(answered));
	}

	await queueAnswers(
		tx,
		written
			.filter(({ asker }) => asker !== by)
			.map((ask) => ({ asker: ask.asker, delivery: { source: "ask", ask: ask.id, text: askAnswerText(ask) } })),
	);

	return written;
}

/** Drops the open ask `id` for the caller `by`, and gives it. An ask that is not open fails. */
export async function dropAsk(tx: Tx, id: number, by: string): Promise<Ask> {
	const { asks } = await tx.doc(Asks);
	const ask = knownAsk(asks, id);

	if (ask.state !== "open") throw new Error(`Ask ${ask.id} is ${ask.state}: only an open ask drops`);
	const dropped: Ask = { ...question(ask), state: "dropped", at: Date.now(), by };
	asks[asks.indexOf(ask)] = dropped;

	return Value.Clone(dropped);
}

/** Every ask, in ID order. */
export async function readAsks(reader: Pick<DocumentReader, "snapshot">, context: Context): Promise<AskList> {
	return { asks: Value.Clone((await reader.snapshot(Asks, context))?.asks ?? []) };
}

/** Serves `request` on the store of `harness`. */
export async function serveAsk(
	request: AskRequest,
	harness: Pick<Harness, "commit" | "snapshot">,
	context: Context,
): Promise<Replies["ask"]> {
	switch (request.action) {
		case "round":
			return { asks: await harness.commit((tx) => addAsks(tx, request.asks, request.caller), context) };
		case "answer":
			return { asks: await harness.commit((tx) => answerAsks(tx, request.answers, request.caller), context) };
		case "drop":
			return harness.commit((tx) => dropAsk(tx, request.id, request.caller), context);
		case "read":
			return knownAsk((await readAsks(harness, context)).asks, request.id);
		case "list":
			return { asks: (await readAsks(harness, context)).asks.filter(({ state }) => state === "open") };
	}
}

/** The ask `id` of `asks`. An ID of no ask fails with `Unknown ask: <id>`. */
function knownAsk(asks: readonly Ask[], id: number): Ask {
	const ask = asks.find((found) => found.id === id);

	if (ask === undefined) throw new Error(`Unknown ask: ${id}`);

	return ask;
}

/** The fields of `ask` without its state and its answer. */
function question({ id, title, view, options, asker, at, by }: Ask): Omit<OpenAsk, "state"> {
	const base: Omit<OpenAsk, "state"> = { id, title, asker, at, by };

	if (view !== undefined) base.view = view;

	if (options !== undefined) base.options = options;

	return base;
}
