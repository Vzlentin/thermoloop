// The functions of a script that are plain JavaScript over the calls of the engine, and the program that a script
// runs as.
import { GONE_NAMES, goneText } from "./gone.ts";
import { programOf } from "./meta.ts";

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
