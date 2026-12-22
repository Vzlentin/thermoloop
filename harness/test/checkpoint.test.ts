import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import * as durable from "@earendil-works/pi-durable";
import {
	type ConversationId,
	createRegistry,
	type DocumentAddress,
	Harness,
	type Storage,
	type Tx,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { createAnswers } from "../children/respond.ts";
import { addAsks, Asks } from "../host/asks.ts";
import { ChildRecords } from "../host/records.ts";
import { addTodo, CallerTodos, ConversationTodos } from "../host/todo.ts";
import { queueAnswers, readUserAnswers, USER_ANSWERS_KIND } from "../host/user-answers.ts";
import { boundedReplay } from "../protocol/checkpoint.ts";
import { models, root, setUp, tearDown } from "./helpers.ts";

const context = BACKGROUND_CONTEXT;

const answers = createAnswers(durable);

/** A reader of the ask of `createAnswers`, with the same kind as its document. */
const AnswerSchema = durable.defineDoc<{ requestId?: string }>({
	kind: "harness.answer-schema",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	checkpointWhen: boundedReplay,
	initial: () => ({}),
});

/** The number of rounds of the test. The first round creates each document. */
const ROUNDS = 66;

beforeAll(setUp);

afterAll(tearDown);

/** The address of each document that a round writes, by a name for the test. */
function addresses(conversationId: ConversationId) {
	const session = { kind: "session" } as const;

	return {
		asks: { kind: Asks.definition.kind, scope: session },
		conversationTodos: { kind: ConversationTodos.definition.kind, scope: { kind: "conversation", conversationId } },
		callerTodos: { kind: CallerTodos.definition.kind, scope: session, key: "cli" },
		childRecords: { kind: ChildRecords.definition.kind, scope: session },
		userAnswers: { kind: USER_ANSWERS_KIND, scope: session },
		answerSchema: { kind: AnswerSchema.definition.kind, scope: { kind: "conversation", conversationId } },
	} satisfies Record<string, DocumentAddress>;
}

/** Writes each document of `addresses` once, in one commit. */
async function writeRound(harness: Harness, conversationId: ConversationId, round: number): Promise<void> {
	await harness.commit(async (tx) => {
		await addAsks(tx, [{ title: `ask ${round}` }], "cli");
		await addTodo(tx, { kind: "conversation", id: conversationId }, `todo ${round}`);
		await addTodo(tx, { kind: "caller", caller: "cli" }, `todo ${round}`);
		(await tx.doc(ChildRecords)).requests[`r${round}`] = "h";
		await queueAnswers(tx, [{ asker: "cli", delivery: { source: "ask", ask: round, text: "x" } }]);
		await answers.prepare(tx, conversationId, `r${round}`);
	}, context);
}

/** The deltas after the newest base of each document of `found`, by name. */
async function tails(storage: Storage, found: Record<string, DocumentAddress>): Promise<Record<string, number>> {
	const result: Record<string, number> = {};

	for (const [name, address] of Object.entries(found)) {
		const record = await storage.findDocument(address, "current", context);
		const stored = record === undefined ? undefined : await storage.document(record.id, "current", context);

		if (stored !== undefined) result[name] = stored.deltasSinceBase;
	}

	return result;
}

/** `value` for each name of `found`. */
function each(found: Record<string, DocumentAddress>, value: number): Record<string, number> {
	return Object.fromEntries(Object.keys(found).map((name) => [name, value]));
}

/** The number of items of each list document in `tx`. */
async function lengths(tx: Tx, conversationId: ConversationId): Promise<Record<string, number>> {
	return {
		asks: (await tx.doc(Asks)).asks.length,
		conversationTodos: (await tx.doc(ConversationTodos, conversationId)).todos.length,
		callerTodos: (await tx.doc(CallerTodos, "cli", null)).todos.length,
		childRecords: Object.keys((await tx.doc(ChildRecords)).requests).length,
	};
}

/** A harness over the store file `path`, with its storage. */
async function openStore(path: string): Promise<{ harness: Harness; storage: Storage }> {
	const storage = await openNodeSqliteStorage(path);

	return { harness: await Harness.open(storage, { models, registry: createRegistry() }, context), storage };
}

describe("the checkpoint rule of the documents of the harness store", () => {
	it("stores a change as a base when 64 deltas follow the newest base, and keeps each change", async () => {
		const path = join(await mkdtemp(join(root, "checkpoint-")), "store.sqlite");
		const { harness, storage } = await openStore(path);
		const conversationId = (await harness.root(context)).id;
		const found = addresses(conversationId);

		try {
			for (let round = 1; round < ROUNDS; round++) await writeRound(harness, conversationId, round);
			expect(await tails(storage, found)).toEqual(each(found, 64));
			await writeRound(harness, conversationId, ROUNDS);
			expect(await tails(storage, found)).toEqual(each(found, 0));
		} finally {
			await harness.close(context);
		}

		const reopened = (await openStore(path)).harness;

		try {
			expect(await reopened.commit((tx) => lengths(tx, conversationId), context)).toEqual({
				asks: ROUNDS,
				conversationTodos: ROUNDS,
				callerTodos: ROUNDS,
				childRecords: ROUNDS,
			});
			expect(await reopened.commit(async (tx) => (await tx.doc(AnswerSchema, conversationId)).requestId, context)).toBe(
				`r${ROUNDS}`,
			);
			expect((await readUserAnswers(reopened, context)).map((answer) => answer.id)).toEqual(
				Array.from({ length: ROUNDS }, (_, index) => index + 1),
			);
		} finally {
			await reopened.close(context);
		}
	});
});
