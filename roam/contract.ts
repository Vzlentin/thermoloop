// The names that the facets of the plugin share: the tools kind, the question of a run, and the remote objects.
import {
	arr,
	bool,
	int,
	lit,
	method,
	nul,
	obj,
	opt,
	participant,
	type Schema,
	Server,
	Session,
	SessionId,
	str,
	union,
	unknown,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ModelChoice, toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { RunView, VERBS, type VerbName, type Verbs } from "../workflows/verbs.ts";
import { messages } from "./messages.ts";
import { thermoloopPlugin } from "./plugin.ts";

export type VerbInput<V extends VerbName> = Parameters<Verbs[V]>[0];
export type VerbOutput<V extends VerbName> = Awaited<ReturnType<Verbs[V]>>;

/**
 * The schemas of a verb for Pi Roam. Both sides write plain JSON Schema, but each has its own copy of the package that
 * types it, so only the types need this.
 */
export function schemasOf<V extends VerbName>(verb: V) {
	const { input, output } = VERBS[verb];

	return {
		input: input as unknown as Schema<VerbInput<V>>,
		output: output as unknown as Schema<VerbOutput<V>>,
	};
}

const View = RunView as unknown as Schema<RunView>;

/** A start request on the wire. Chord takes no open object, so `Runs` checks it against the schema of the verb. */
export const StartInput = unknown() as Schema<VerbInput<"start">>;

function verbMethod<V extends VerbName>(verb: V) {
	const { input, output } = schemasOf(verb);

	return method(input, output);
}

/** The switches of the agent tools, one per verb, in the order of the Settings. */
export const VERB_SWITCHES = ["start", "list", "show", "answer", "stop"] as const satisfies readonly VerbName[];

/** The agent tools: one switch per verb. */
export const WorkflowsKind = thermoloopPlugin.thing("workflows", toolSwitches(VERB_SWITCHES, "Workflows"));

/** The runs, for the agents of a session (`workspace` is the session) and for an owner at any place. */
export const Runs = thermoloopPlugin.remote("runs", {
	version: 1,
	params: { workspace: WorkspaceId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		/**
		 * Starts the run in a session of its own, on `model` when it is given, else on the model of the session defaults.
		 * An agent gives as `shell` the machine that its bash works on, where the run then works, and nothing when it has no
		 * bash. A run of a person works on the machine that the sessions of the place start on.
		 */
		start: method(obj({ request: StartInput, model: opt(ModelChoice), shell: opt(str()) }), schemasOf("start").output),
		list: verbMethod("list"),
		show: verbMethod("show"),
		answer: verbMethod("answer"),
		stop: verbMethod("stop"),
		/** The session of the run `key`. */
		sessionOf: method(obj({ key: str() }), union([SessionId, nul()])),
	},
});

/** The verbs on the worker of a session, for the server alone. */
export const SessionRuns = thermoloopPlugin.remote("session-runs", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		/** `refused`: nothing started, and `why` says what to change. `empty`: the session has no run at all. */
		start: method(
			obj({ request: StartInput }),
			union([obj({ kind: lit("started"), run: View }), obj({ kind: lit("refused"), why: str(), empty: bool() })]),
		),
		show: verbMethod("show"),
		answer: verbMethod("answer"),
		stop: verbMethod("stop"),
	},
});

/** The index of the runs, for the worker of `session` alone, which reports the runs of its session. */
export const RunIndex = thermoloopPlugin.remote("run-index", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { report: method(obj({ runs: arr(View) }), nul()) },
});

/** The entry that shows a run live to people. `session` is the one of the run, when the entry is in another one. */
export const RunEntry = thermoloopPlugin.entry<{ key: string; session?: SessionId }>("run");

/** What people see of a message about a run, which is for the agent. The entry of the run has the rest. */
export type Headline = { readonly title: string; readonly what: "question" | "end" };

export const NewsEntry = thermoloopPlugin.entry<Headline>("news");

const DAY_MS = 86_400_000;

/** The question of a run, as a card in the session of the run and in the Inbox. */
export const RunQuestion = thermoloopPlugin.request("question", {
	version: 1,
	input: obj({ run: str(), question: int(), text: str() }),
	answer: obj({ text: str({ min: 1, max: 20_000 }) }),
	answeredBy: { atLeast: participant },
	raisedBy: "agents",
	workerRaise: true,
	// The task that raised the request takes the answer to the run. A notice would start a turn of the main agent.
	notice: false,
	lasts: 90 * DAY_MS,
	title: messages.message("questionTitle"),
	// For agents. The page shows `QuestionTitle` in its place.
	describe: ({ text }) => text,
});

/** The `report` of a completed run's result, else the result: a string as it is, any other value as JSON. */
export function reportOf(result: unknown): readonly string[] {
	if (result === undefined || result === null) return [];

	if (typeof result === "string") return [result];
	const { report } = result as { report?: unknown };

	if (Array.isArray(report) && report.every((line) => typeof line === "string")) return report;

	return [JSON.stringify(result)];
}
