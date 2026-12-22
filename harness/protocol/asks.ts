/** The asks: the questions that an agent or a program puts to the user, and their answers. */
import { type Static, Type } from "typebox";

/** The ID of an ask: its place in the list, 1, 2, 3 and so on. */
export const LocalId = Type.Integer({ minimum: 1 });

/** A text with at least one character that is not white space. */
const Text = Type.String({ pattern: "\\S" });

/** The key of an option: one lowercase letter. */
const OptionKey = Type.String({ pattern: "^[a-z]$" });

/** The question of an ask: its title, a text that explains it, in Markdown, and the options of its answer. */
const AskQuestion = {
	title: Text,
	view: Type.Optional(Text),
	options: Type.Optional(Type.Array(Type.Object({ key: OptionKey, label: Text }), { minItems: 1 })),
};

/** The input of a new ask. Its option keys are unique. */
export const AskInput = Type.Refine(
	Type.Object(AskQuestion),
	({ options = [] }) => new Set(options.map(({ key }) => key)).size === options.length,
	() => "must have unique option keys",
);

export type AskInput = Static<typeof AskInput>;

/** The exact words of the user in an answer. */
const Words = Type.Array(Text, { minItems: 1 });

/** The fields of an answer that the user gave in his own words, with the label that he gave it. */
const OwnAnswer = { answer: Type.Literal("own"), label: Text, words: Type.Optional(Words) };

/** The fields of an answer that takes the key of an option. */
const KeyAnswer = { answer: OptionKey, label: Type.Optional(Text), words: Type.Optional(Words) };

const AskFields = {
	id: LocalId,
	...AskQuestion,
	/** The caller that wrote the ask, which gets the answer. */
	asker: Type.String(),
	/** The time of the last change, in epoch milliseconds, and the caller of that change. */
	at: Type.Integer({ minimum: 0 }),
	by: Type.String(),
};

/** A question to the user, in one of its states: `open`, then `answered` or `dropped`. */
export const Ask = Type.Union([
	Type.Object({ ...AskFields, state: Type.Literal("open") }),
	Type.Object({ ...AskFields, state: Type.Literal("answered"), ...OwnAnswer }),
	Type.Object({ ...AskFields, state: Type.Literal("answered"), ...KeyAnswer }),
	Type.Object({ ...AskFields, state: Type.Literal("dropped") }),
]);

export type Ask = Static<typeof Ask>;

/** The input of an answer of the ask `id`. */
const AnswerInput = Type.Union([
	Type.Object({ id: LocalId, ...OwnAnswer }),
	Type.Object({ id: LocalId, ...KeyAnswer }),
]);

export type AnswerInput = Static<typeof AnswerInput>;

/** The answers of one write, one or more, each of another ask. */
export const AnswerInputs = Type.Refine(
	Type.Array(AnswerInput, { minItems: 1 }),
	(answers) => new Set(answers.map(({ id }) => id)).size === answers.length,
	() => "must answer each ask once",
);

/** A list of asks, in ID order. */
export const AskList = Type.Object({ asks: Type.Array(Ask) });

export type AskList = Static<typeof AskList>;

/**
 * The line of `ask`: its ID and its title, then `open`, its answer and the label of the answer, or `dropped`, joined
 * with ` · `. The label of an option wins over the label of the answer.
 */
function askLine(ask: Ask): string {
	const head = `${ask.id} · ${ask.title}`;

	if (ask.state !== "answered") return `${head} · ${ask.state}`;
	const option = ask.options?.find(({ key }) => key === ask.answer);
	const label = option?.label ?? ask.label;

	return label === undefined ? `${head} · ${ask.answer}` : `${head} · ${ask.answer} · ${label}`;
}

/** The text of the answered ask `ask`: its line, then each of the words of the user on its own line. */
export function askAnswerText(ask: Ask): string {
	const words = ask.state === "answered" ? (ask.words ?? []) : [];

	return [askLine(ask), ...words].map((line) => `${line}\n`).join("");
}
