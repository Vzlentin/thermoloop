// The names that the facets of the plugin share: the tools kind, the question of a run, and the remote objects.
import {
	admin,
	arr,
	bool,
	int,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	participant,
	type RequestId,
	type Schema,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
	unknown,
	viewer,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ModelChoice, toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { ALL_VERBS, type AnyVerbName, RunView, type VerbName, type Verbs } from "../../packages/workflows/verbs.ts";
import { messages } from "./messages.ts";
import { thermoloopPlugin } from "./plugin.ts";

export type VerbInput<V extends AnyVerbName> = Parameters<Verbs[V]>[0];

export type VerbOutput<V extends AnyVerbName> = Awaited<ReturnType<Verbs[V]>>;

/**
 * A schema of the workflows for Pi Roam. Both sides write plain JSON Schema, but each has its own copy of the package
 * that types it, so only the types need this.
 */
export function roamSchema<T>(schema: unknown): Schema<T> {
	// SAFETY: a schema is the same JSON in both copies. The callers name the type that the workflows derive from it.
	return schema as Schema<T>;
}

/** The schemas of a verb for Pi Roam. */
export function schemasOf<V extends AnyVerbName>(verb: V) {
	const { input, output } = ALL_VERBS[verb];

	return {
		input: roamSchema<VerbInput<V>>(input),
		output: roamSchema<VerbOutput<V>>(output),
	};
}

const View = roamSchema<RunView>(RunView);

/** A start request on the wire. Chord takes no open object, so `Runs` checks it against the schema of the verb. */
export const StartInput = roamSchema<VerbInput<"start">>(unknown());

function verbMethod<V extends AnyVerbName>(verb: V) {
	const { input, output } = schemasOf(verb);

	return method(input, output);
}

/** The switches of the agent tools, one per verb, in the order of the Settings. */
export const VERB_SWITCHES = ["start", "list", "show", "answer", "stop"] as const satisfies readonly VerbName[];

/** The agent tools: one switch per verb. */
export const WorkflowsKind = thermoloopPlugin.thing("workflows", toolSwitches(VERB_SWITCHES, "Workflows"));

/** A run on one line, from the index of the runs. */
const Line = {
	key: str(),
	workflow: str(),
	title: str(),
	state: oneOf("running", "waiting", "completed", "failed", "stopped"),
	/** The status of a completed run that did not do what it was asked for. */
	short: opt(str()),
	phase: opt(str()),
	/** How many phases began, and those to come when the script said them. */
	phaseNumber: opt(int()),
	next: opt(arr(str())),
	/** The machine that the run waits for. */
	waitsFor: opt(str()),
	/** The question, the error or the report. */
	says: opt(str()),
	startedAt: int(),
	endedAt: opt(int()),
	session: SessionId,
	folder: str(),
	/** The branch that the run left. */
	branch: opt(str()),
	/** Whether that branch, or the one that a land got, is on main. */
	landed: opt(bool()),
	/** The URL of the pull request of a land. */
	pull: opt(str()),
};

export const RunLine = obj(Line);

export type RunLine = Static<typeof RunLine>;

/** A run that a person started, or an agent for him. */
export const RunRow = obj({
	...Line,
	/** The project of the run, or Pi. */
	place: opt(WorkspaceId),
	/** The runs that land its branch, the newest last. They have no line of their own. */
	lands: opt(arr(RunLine)),
});

export type RunRow = Static<typeof RunRow>;

/** A workflow that a person can start with a text. */
export const Offer = obj({ name: str(), description: str() });

export type Offer = Static<typeof Offer>;

/** The workflows that take a text and can run in the folder of `project`. The first one is what a bare Start starts. */
const workflows = method(obj({ project: WorkspaceId }), arr(Offer));

/** The most characters of a card. */
export const CARD_CHARS = { title: 200, text: 20_000 } as const;

/** A run that a person starts without a card. */
export const NewRun = obj({
	/** The same one for each press of one form, so two presses give one run. */
	id: str({ pattern: "^[0-9a-f-]{36}$" }),
	text: str({ min: 1, max: CARD_CHARS.text }),
	project: WorkspaceId,
	workflow: str(),
});

/** The page of all runs, and of each one. One thing in Pi, so it has an address that the coding app shows. */
export const RunsKind = thermoloopPlugin.thing("run-list", {
	version: 1,
	/** The newest first. */
	state: { runs: arr(RunRow) },
	methods: {
		workflows,
		/** Starts a run and gives its key. */
		start: method(NewRun, str()),
	},
	ticks: {
		read: { label: messages.message("tickRuns"), for: "people", gives: ["runs"], atLeast: admin },
		write: {
			label: messages.message("tickRunsWrite"),
			for: "people",
			gives: ["read", "workflows", "start"],
			atLeast: admin,
		},
	},
	seed: { name: "Runs", input: {} },
});

export const RunsView = thermoloopPlugin.view("runs");

/**
 * The place of the sessions of runs, one in each project, which the page hides. The settings of the project come down to
 * it. Only the plugin makes one.
 */
export const RunRoom = thermoloopPlugin.workspace("run-room", { leaf: false, input: obj({}) });

export const COLUMNS = ["todo", "doing", "review", "done"] as const;
export const Column = oneOf(...COLUMNS);

export type Column = Static<typeof Column>;

const CardText = {
	title: str({ min: 1, max: CARD_CHARS.title }),
	text: str({ max: CARD_CHARS.text }),
	/** Left out until the person knows it. A start needs one. */
	project: opt(WorkspaceId),
};

const CardId = { id: str() };

/** A card of the board, whose text is what its run is asked. */
export const Card = obj({
	...CardId,
	...CardText,
	column: Column,
	order: int(),
	/** The key of its run. */
	run: opt(str()),
	/** The run has its key, and the index does not have it yet. */
	starting: opt(bool()),
	/** Why the last start started nothing. */
	refused: opt(str()),
});

export type Card = Static<typeof Card>;

/** What changes a card alone, and reaches nothing else. */
export const CARD_CHANGES = {
	add: method(obj(CardText)),
	edit: method(obj({ ...CardId, ...CardText })),
	/** Puts the card in `column`, above the card `before`, or last. */
	move: method(obj({ ...CardId, column: Column, before: opt(str()) })),
	remove: method(obj(CardId)),
} as const;

/** The arguments of the agent tool that adds a card. */
export const NewCard = obj(CardText);

/** The board: one for all projects. An agent can only add a card. */
export const BoardKind = thermoloopPlugin.thing("board", {
	version: 1,
	state: { cards: arr(Card) },
	methods: {
		...CARD_CHANGES,
		workflows,
		start: method(obj({ ...CardId, workflow: str() })),
		/** Lands the branch of the run of the card. */
		land: method(obj(CardId)),
	},
	ticks: {
		read: { label: messages.message("tickBoard"), for: "people", gives: ["cards", "workflows"], atLeast: admin },
		write: {
			label: messages.message("tickBoardWrite"),
			for: "people",
			gives: ["read", "add", "edit", "move", "remove", "start", "land"],
			atLeast: admin,
		},
		addCard: { label: messages.message("tickBoardAdd"), for: "agents", gives: ["add"], atLeast: viewer },
	},
	seed: { name: "Board", input: {} },
});

export const BoardView = thermoloopPlugin.view("board");

const RunKey = obj({ key: str() });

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
		// For people alone:
		/** Lands the branch that the run left, on the machine of the run. A land that goes on is not started twice. */
		land: method(RunKey),
		/** Removes a run that ended, with its lands, its session, and its worktree unless that has uncommitted changes. */
		remove: method(RunKey),
		/** Declines the request of the open question, as on its card. */
		decline: method(obj({ key: str(), question: int() })),
		/** What the run was asked, as Markdown. */
		asked: verbMethod("asked"),
		/** What the branch of the run changes since it left main, or what of it was landed. */
		change: method(RunKey, schemasOf("change").output),
		/** The diff of one file of that change. */
		patch: method(obj({ key: str(), path: str() }), schemasOf("patch").output),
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
		asked: verbMethod("asked"),
		change: verbMethod("change"),
		patch: verbMethod("patch"),
		clean: verbMethod("clean"),
		/** The request of an open question. */
		requestOf: method(obj({ key: str(), question: int() }), union([str<RequestId>(), nul()])),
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

/** The line of a run in the chat whose agent started it. */
export const RunEntry = thermoloopPlugin.entry<{ key: string }>("run");

/** What people see of a message about a run, which is for the agent. */
export type Headline = { readonly title: string; readonly what: "question" | "end" };

export const NewsEntry = thermoloopPlugin.entry<Headline>("news");

/** How long a look at a machine waits for its answer. A new connection can take longer, and the next look then has it. */
export const LOOK_MS = 15_000;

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
