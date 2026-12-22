/**
 * Schema answers: the `respond` tool, its `answer_schema` section and its reminders, in the `harness-answer`
 * extension.
 */
import type { Context } from "@earendil-works/chord/context";
import { copyJson, type JsonValue } from "@earendil-works/chord/json";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import * as durable from "@earendil-works/pi-durable";
import type { ConversationId, HookApi, JsonObject, SubmissionId, Tx } from "@earendil-works/pi-durable";
import { compile } from "@earendil-works/pi-schema";
import { formats } from "@earendil-works/pi-schema/formats";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { errorMessage, Json } from "../protocol/requests.ts";
import { boundedReplay } from "./checkpoint.ts";

/**
 * The user message that asks again for a `respond` call after an answer of a `schema` ask without one. A reminder is
 * known by its exact text, so a user prompt with the same text counts as one.
 */
export const REMINDER = "Answer with the respond tool, as the schema in answer_schema says.";

/** The refusal of a `respond` call outside the run of a schema ask. */
const NO_STRUCTURED_ANSWER = "This turn asks for no structured answer.";

/** How many reminders one turn submission gets before its ask fails. */
const MAX_REMINDERS = 2;

/**
 * The JSON Schema of the current ask of a conversation, the request ID and the submission of the turn that sends
 * it, and the answers that `respond` checked and saved, by request ID. The schema is absent for an ask without one.
 */
type AnswerState = {
	schema?: JsonObject;
	requestId?: string;
	submission?: SubmissionId;
	answers: Record<string, JsonValue>;
};

const AnswerDoc = durable.defineDoc<AnswerState>({
	kind: "harness.answer-schema",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	checkpointWhen: boundedReplay,
	initial: () => ({ answers: {} }),
});

/**
 * Saves a schema ask's answer, checked against the schema, and ends the turn. Only a schema ask offers it, and only
 * the run of the ask's own input can save it: a run of an earlier input refuses it.
 */
const respond = durable.defineTool({
	name: "respond",
	description: "Give the answer of this turn in the structured form the prompt asks for. This ends the turn.",
	parameters: Type.Object({
		answer: Type.Unknown({
			description: "The answer value itself, in the form the prompt asks for. Do not give its JSON text as a string.",
		}),
	}),
	callers: ["model"],
	deferred: true,
	execute: async (args, api, context) => {
		const result = await api.commit(async (tx): Promise<{ refused: true } | { error?: string }> => {
			const doc = await tx.doc(AnswerDoc, api.conversationId);
			const { schema, requestId } = doc;
			const { run } = await tx.doc(durable.LiveDoc, api.conversationId);

			if (schema === undefined || requestId === undefined || !isRunOfAsk(doc, run)) return { refused: true };

			if (!Value.Check(Json, args.answer)) return { error: "The answer must be a JSON value." };

			try {
				doc.answers[requestId] = checkedAnswer(schema, args.answer);
			} catch (error) {
				return { error: errorMessage(error) };
			}

			return {};
		}, context);

		if ("refused" in result) {
			return { isError: true, output: [{ type: "text", text: NO_STRUCTURED_ANSWER }] };
		}

		if (result.error !== undefined) return { isError: true, output: [{ type: "text", text: result.error }] };

		return { output: [{ type: "text", text: "Answer recorded." }], control: { terminate: true } };
	},
});

/**
 * Saves the number of reminders at the end of the request as the memo `reminders` of the generation, for a schema
 * ask only. A continuation starts a new generation, so each generation counts the reminders of its turn again from
 * its messages. A compaction in the turn can summarize reminders away and reset the count. Each reset needs a
 * compaction, so the turn still ends.
 */
const countReminders = async (
	request: { readonly messages: readonly Message[] },
	api: HookApi,
	context: Context,
): Promise<undefined> => {
	const doc = await api.snapshot(AnswerDoc, api.conversationId, context);

	if (doc?.schema !== undefined) await api.memo("reminders", remindersAtEnd(request.messages), context);

	return undefined;
};

/**
 * A reminder to call `respond`, when a schema ask got a complete answer without one and has reminders left. Only
 * the run of the ask's own input gets it.
 */
const remind = async (answer: AssistantMessage, api: HookApi, context: Context) => {
	const doc = await api.snapshot(AnswerDoc, api.conversationId, context);

	if (doc?.schema === undefined || doc.requestId === undefined) return undefined;
	const live = await api.snapshot(durable.LiveDoc, api.conversationId, context);

	if (!isRunOfAsk(doc, live?.run)) return undefined;

	if (Object.hasOwn(doc.answers, doc.requestId) || !complete(answer.stopReason)) return undefined;
	const count = (await api.memo<number>("reminders", context)) ?? 0;

	return count < MAX_REMINDERS ? ({ kind: "continue", continue: REMINDER } as const) : undefined;
};

/** The extension with `respond`. The host installs it, and the library selects it for each child. */
export const answerExtension = durable.defineExtension({
	name: "harness-answer",
	tools: [respond],
	hooks: [durable.hook(durable.GenerationTask, { beforeRequest: countReminders, onYield: remind })],
	sections: [
		durable.section("answer_schema", async ({ read, conversationId }, context) => {
			const schema = (await read.snapshot(AnswerDoc, conversationId, context))?.schema;

			return schema && `The answer of respond must match this JSON Schema:\n${JSON.stringify(schema)}`;
		}),
	],
});

/**
 * Makes `requestId`, admitted as `submission`, the current ask of `id`, with `schema` or without one, and offers
 * `respond` to the model only with a schema. It reads documents only, so it can follow the admission in its commit.
 */
export async function setAsk(
	tx: Tx,
	id: ConversationId,
	requestId: string,
	submission: SubmissionId,
	schema: JsonObject | undefined,
): Promise<void> {
	const doc = await tx.doc(AnswerDoc, id);

	if (schema === undefined) delete doc.schema;
	else doc.schema = schema;
	doc.requestId = requestId;
	doc.submission = submission;
	const agent = await tx.doc(durable.AgentDoc, id);
	const { name } = respond;
	const tools = agent.modelTools;
	const offered = Array.isArray(tools) ? tools : (tools?.add ?? []);

	if (offered.includes(name) === (schema !== undefined)) return;
	const add = schema === undefined ? offered.filter((tool) => tool !== name) : [...offered, name];
	const remove = Array.isArray(tools) ? undefined : tools?.remove?.filter((tool) => tool !== name);
	agent.modelTools = Array.isArray(tools) ? add : remove === undefined ? { add } : { remove, add };
}

/** The answer that `respond` saved in the turn `requestId` of `id`, if any. */
export async function answerValue(tx: Tx, id: ConversationId, requestId: string): Promise<JsonValue | undefined> {
	const { answers } = await tx.doc(AnswerDoc, id);

	// A copy, because the draft is not readable after the commit.
	return Object.hasOwn(answers, requestId) ? copyJson(answers[requestId]) : undefined;
}

/** True when an answer with `stopReason` reached its end; any other answer is cut. */
export function complete(stopReason: string): boolean {
	return stopReason === "stop" || stopReason === "toolUse";
}

/** Whether `run` answers the current ask of `doc`: a run of an earlier input does not. */
function isRunOfAsk(
	{ submission }: AnswerState,
	run: { readonly inputs: readonly SubmissionId[] } | undefined,
): boolean {
	return submission !== undefined && run !== undefined && run.inputs.includes(submission);
}

/** The number of reminders at the end of `messages`, counting back to the first other user message. */
function remindersAtEnd(messages: readonly Message[]): number {
	let count = 0;

	for (const message of messages.toReversed()) {
		if (message.role !== "user") continue;
		const { content } = message;

		const text = Array.isArray(content)
			? content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")
			: content;

		if (text !== REMINDER) break;
		count++;
	}

	return count;
}

/**
 * `answer` checked against `schema`, with no conversion of its values. A string answer that does not match and is the
 * JSON text of an object or an array counts as that value, because a model can send it as its JSON text.
 */
function checkedAnswer(schema: JsonObject, answer: JsonValue): JsonValue {
	const validator = compile(schema, { formats, unresolvedRefs: "reject" });

	if (validator.check(answer)) return answer;
	const value = containerIn(answer) ?? answer;
	const errors = validator.errors(value);

	if (errors.length === 0) return value;

	throw new Error(
		`The answer does not match the schema:\n${errors.map(({ path, message }) => `  - ${path || "root"}: ${message}`).join("\n")}`,
	);
}

/** The object or the array whose JSON text `answer` is, if any. */
function containerIn(answer: JsonValue): JsonValue | undefined {
	if (typeof answer !== "string") return undefined;

	try {
		const value: JsonValue = JSON.parse(answer);

		return value instanceof Object ? value : undefined;
	} catch {
		return undefined;
	}
}
