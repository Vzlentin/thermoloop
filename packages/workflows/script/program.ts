// The program that a script runs as: the functions that are plain JavaScript over the calls of the engine, the lib of the
// kit and the source. Also what its errors say to a person, who knows only the source.
import { Runtime } from "psychoscript";
import { GONE_NAMES, goneText } from "../gone.ts";
import { programOf } from "../meta.ts";

const PRELUDE = `
const __unavailable = (name) => () => { throw new Error(name + " is not available"); };
const __Math = Object.freeze(Object.defineProperties({}, {
	...Object.getOwnPropertyDescriptors(Math),
	random: { value: __unavailable("Math.random") },
}));
const session = (options = "default") => {
	const { key, ...agent } = typeof options === "string" ? { as: options } : (options ?? {});
	let conversation;
	let last = Promise.resolve();
	return {
		ask: (prompt, { schema, settle } = {}) => {
			const turn = last.then(async () => {
				const answer = await __agent({ ...agent, prompt: await prompt, schema, conversation });
				conversation = answer.conversation ?? conversation;
				if (answer.error === undefined) return answer.value;
				if (settle) return { error: answer.error };
				throw new Error(answer.error);
			});
			last = turn.catch(() => undefined);
			return turn;
		},
	};
};
const agent = (prompt, { schema, settle, ...options } = {}) => session(options).ask(prompt, { schema, settle });
const parallel = (thunks) => Promise.all(thunks.map((thunk) => thunk()));
const pipeline = (items, ...stages) =>
	Promise.all(items.map((item) => stages.reduce(async (value, stage) => stage(await value), item)));
const __gone = (text) => () => { throw new Error(text); };
const pastRuns = __gone(${JSON.stringify(goneText(GONE_NAMES, "pastRuns"))});
const harness = __gone(${JSON.stringify(goneText(GONE_NAMES, "harness"))});
const __todo = __gone(${JSON.stringify(goneText(GONE_NAMES, "todo"))});
const todo = Object.freeze({ add: __todo, set: __todo, list: __todo });
`;

/**
 * The program of a script: the prelude, then the lib of the kit, then the script as the body of a function. Each is in
 * a scope of its own, so a name of the script takes the place of the same name of the others.
 */
export function wrap(source: string, lib: string): string {
	return `${PRELUDE}return await (async () => {
const Math = __Math;
const crypto = undefined;
${lib}
return await (async () => {
${programOf(source)}
})();
})();`;
}

/** Throws for an error of syntax. The source is compiled alone, so the error has the line of the script. */
export function checkSyntax(source: string): void {
	const own = programOf(source);
	const program = Runtime.make().compile(own);

	// A script without a statement is valid.
	if (!program.ok && own.trim() !== "") throw new Error(program.error.message);
}

/** The message of an error of the script, without the frames of the sandbox and the name `Error`. */
export function scriptError(message: string): string {
	const text = message.replace(/(?:\n {4}at [^\n]*)+$/, "").replace(/^(?:Error|Uncaught):? /, "");
	const [, unknown = ""] = /(\w+) is not defined$/.exec(text) ?? [];

	return goneText(GONE_NAMES, unknown) ?? text;
}
