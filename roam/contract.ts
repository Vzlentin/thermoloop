// The names that the facets of the plugin share: the tools kind, the question of a run, and the remote objects.
import {
	admin,
	arr,
	bool,
	checkValue,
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

/** The workflow that a person starts when he chooses no other one. */
export const FIRST_WORKFLOW = "ship";

/** A workflow that a person can start with a text. */
export const Offer = obj({ name: str(), description: str() });
export type Offer = Static<typeof Offer>;

/** The workflows that take a text in `project`, in the order of the choice. */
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

/** What `patch` takes: a run, and the path of a file of its change. */
const FileOfRun = { key: str(), path: str() };

const Commit = str({ pattern: "^[0-9a-f]{40,64}$" });

/**
 * What the lands of a run did, from their results: `landed` is the change of the branch as main has it. A land that found
 * the branch on main does not know its `from`.
 */
export const LandFacts = obj({
	landed: opt(obj({ from: opt(Commit), to: Commit })),
	pull: opt(str({ pattern: "^https?://" })),
});
export type LandFacts = Static<typeof LandFacts>;

const ChangedFile = obj({
	path: str(),
	/** Its path before a rename. */
	previous: opt(str()),
	/** How many lines. 0 for a binary file. */
	added: int(),
	removed: int(),
	binary: opt(bool()),
});
export type ChangedFile = Static<typeof ChangedFile>;

/** What the branch of a run changes, or why nobody can read it now. */
export const RunChange = union([
	/** `title` is the first line of the message of the commit, and `text` the rest, as Markdown. */
	obj({ kind: lit("change"), title: str(), text: str(), files: arr(ChangedFile), pull: opt(str()) }),
	obj({ kind: lit("away"), machine: str() }),
	obj({ kind: lit("gone") }),
]);
export type RunChange = Static<typeof RunChange>;

/** The unified diff of one file. `cut`: it was too large, and its end is left out. */
export const FilePatch = obj({ text: str(), cut: bool(), binary: opt(bool()) });
export type FilePatch = Static<typeof FilePatch>;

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
		asked: method(RunKey, str()),
		/** What the branch of the run changes since it left main, or what of it was landed. */
		change: method(RunKey, RunChange),
		/** The diff of one file of that change. */
		patch: method(obj(FileOfRun), FilePatch),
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
		asked: method(RunKey, str()),
		/** As in `Runs`, with what the lands of the run did. */
		change: method(obj({ key: str(), land: LandFacts }), RunChange),
		patch: method(obj({ ...FileOfRun, land: LandFacts }), FilePatch),
		/** The request of an open question. */
		requestOf: method(obj({ key: str(), question: int() }), union([str<RequestId>(), nul()])),
		/** Removes the worktrees of the run, except those with uncommitted changes. Refused while the run goes on. */
		clean: method(RunKey),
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

export function goesOn({ state }: { readonly state: unknown }): boolean {
	return state === "running" || state === "waiting";
}

/** Why a run failed, without the keys of the child runs that it failed in. */
export function whyOf(error: string): string {
	return error.replace(/^(child run \S+ failed: )+/, "");
}

const Changed = obj({ change: obj({ repository: str(), branch: str() }) }, { open: true });

/** The branch that a run left, and its repository, from the result. */
export function changeOf(result: unknown): Static<typeof Changed>["change"] | undefined {
	return checkValue(Changed, result) === undefined ? (result as Static<typeof Changed>).change : undefined;
}

const Failed = obj({ failed: obj({ phase: str(), why: str() }) }, { open: true });

/** The phase that the result says did not pass, and why. The run can have gone on after it. */
export function failedOf(result: unknown): Static<typeof Failed>["failed"] | undefined {
	return checkValue(Failed, result) === undefined ? (result as Static<typeof Failed>).failed : undefined;
}

/** The status in the result of a run. */
export function statusOf(result: unknown): unknown {
	return (result as { status?: unknown } | null | undefined)?.status;
}

/** The report for a page or a list, which has the branch of the change beside it. */
export function shownReportOf(result: unknown): readonly string[] {
	const line = `branch ${changeOf(result)?.branch}`;

	return reportOf(result).filter((each) => each !== line);
}

/** The `report` of a completed run's result, else the result: a string as it is, any other value as JSON. */
export function reportOf(result: unknown): readonly string[] {
	if (result === undefined || result === null) return [];

	if (typeof result === "string") return [result];
	const { report } = result as { report?: unknown };

	if (Array.isArray(report) && report.every((line) => typeof line === "string")) return report;

	return [JSON.stringify(result)];
}
