// How an agent gives an answer that matches a schema: through its reply tool, or as JSON in its text.
import type { JsonValue } from "@earendil-works/pi-roam/v1";
import { compile } from "@earendil-works/pi-schema";

export type JsonObject = { [key: string]: JsonValue };

/** The value in the arguments of a reply whose schema is not one of an object. */
const VALUE = "answer";

/** The schema of a reply, which is an object: the asked schema, or an object that holds its value. */
export function replySchema(schema: JsonObject): JsonObject {
	if (schema.type === "object") return schema;

	return { type: "object", required: [VALUE], additionalProperties: false, properties: { [VALUE]: schema } };
}

/** The value that a reply gives for the asked schema. */
export function replyValue(schema: JsonObject, reply: JsonValue): JsonValue {
	// SAFETY: a schema that is no object was asked for inside an object.
	return schema.type === "object" ? reply : ((reply as JsonObject)[VALUE] ?? null);
}

/** What a later turn tells the agent, whose reply tool has the schema of its first turn or is not there. */
export function askForJson(schema: JsonObject): string {
	return `Give your final answer as text: only the JSON that matches this JSON Schema, with no other words.\n${JSON.stringify(replySchema(schema))}`;
}

/** The value of a reply that an agent gave as text. */
export function readJson(schema: JsonObject, text: string): JsonValue {
	const fenced = /^```(?:json)?\n([\s\S]*?)\n?```$/.exec(text.trim());
	const validator = compile(replySchema(schema));
	let reply: JsonValue;

	try {
		reply = JSON.parse(fenced?.[1] ?? text);
	} catch {
		throw new Error("the answer of the agent does not match the schema: it is not JSON");
	}

	if (validator.check(reply)) return replyValue(schema, reply);
	const [problem] = validator.errors(reply);

	throw new Error(`the answer of the agent does not match the schema: ${problem?.path} ${problem?.message}`);
}
