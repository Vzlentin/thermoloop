import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { arr, int, map, obj, oneOf, opt, type Static, str, unknown } from "@earendil-works/pi-schema";
import { ModelName, Roles } from "./host.ts";

const Key = str({ minLength: 1, maxLength: 200, description: "The run's key. The same key is the same run." });

export const StartRequest = obj({
	key: Key,
	workflow: str({
		minLength: 1,
		description:
			"A workflow of the project or of the kit. An unknown name, such as `?`, starts nothing and lists them with their args",
	}),
	/** The program itself, for a workflow that is no file. */
	script: opt(str({ minLength: 1 })),
	args: opt(map(unknown())),
	cwd: str({ minLength: 1, description: "The folder that the run works in" }),
	/** The roles of this run, over those of config.json, field by field. */
	roles: opt(Roles),
	/** The model and thinking level of the agent that starts the run. They apply under the roles. */
	caller: opt(obj({ model: ModelName, thinking: opt(str({ minLength: 1 })) })),
});
export type StartRequest = Static<typeof StartRequest>;

export const StepView = obj({
	id: int({ minimum: 1 }),
	kind: oneOf(["agent", "sh", "input", "run", "sleep"]),
	label: str(),
	phase: opt(str()),
	state: oneOf(["running", "done", "failed"]),
	/** The conversation of an agent step, to open it. */
	conversation: opt(str()),
	/** The whole question of an `input` step, whose `label` is its first line, cut. */
	question: opt(str()),
	/**
	 * The whole answer to the question of an `input` step. For an agent that answered by a schema: what it said, when that
	 * is a short string on one line, such as `SHIP`.
	 */
	answer: opt(str()),
	/** The key of a child run. */
	run: opt(str()),
	startedAt: int(),
	endedAt: opt(int()),
	error: opt(str()),
});
export type StepView = Static<typeof StepView>;

export const RunView = obj({
	key: Key,
	workflow: str(),
	title: str(),
	/** The real path of the folder that the run started from. */
	folder: str(),
	/** The folder that the run works in: its worktree, or `folder`. */
	cwd: str(),
	/** `waiting`: a question is open. `failed`: the script threw. A script that returned is `completed`, whatever its status. */
	state: oneOf(["running", "waiting", "completed", "failed", "stopped"]),
	phase: opt(str()),
	/** How many phases began, with the current one. */
	phaseNumber: opt(int({ minimum: 1 })),
	/** The phases to come, as the script said them. Empty: nothing follows. Absent: nobody knows what follows. */
	next: opt(arr(str())),
	startedAt: int(),
	endedAt: opt(int()),
	question: opt(obj({ id: int({ minimum: 1 }), text: str() })),
	/** The name of the machine that a `running` run waits for, while a call of the run, its agents or its child runs does. */
	waitsFor: opt(str()),
	/** What the script returned. */
	result: opt(unknown()),
	/** The exit code of a completed run, from `meta.exit` by the status of its result. */
	exit: opt(int()),
	error: opt(str()),
	/** The key of the run that started this one. */
	parent: opt(str()),
});
export type RunView = Static<typeof RunView>;

export const RunDetail = obj({ run: RunView, steps: arr(StepView), log: arr(str()) });
export type RunDetail = Static<typeof RunDetail>;

/**
 * The five verbs. Every door (CLI, tool, button) validates against `input` and calls `Verbs`, and adds nothing of its
 * own.
 */
export const VERBS = {
	start: { input: StartRequest, output: RunView },
	list: { input: obj({ limit: opt(int({ minimum: 1 })) }), output: arr(RunView) },
	/** With `wait`, answers once the run is no longer `running`, or after that many milliseconds. */
	show: { input: obj({ key: Key, wait: opt(int({ minimum: 1 })) }), output: RunDetail },
	/** Refuses a question that is not open, so an answer never reaches a later question. */
	answer: { input: obj({ key: Key, question: int({ minimum: 1 }), text: str({ minLength: 1 }) }), output: RunView },
	stop: { input: obj({ key: Key }), output: RunView },
} as const;

export type VerbName = keyof typeof VERBS;

export type Verbs = {
	readonly [V in VerbName]: (
		input: Static<(typeof VERBS)[V]["input"]>,
		harness: Harness,
		context: Context,
	) => Promise<Static<(typeof VERBS)[V]["output"]>>;
};
