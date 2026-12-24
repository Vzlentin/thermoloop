// What a run came to: the one reading of the result that its script returned. No door reads a result itself. A page also
// loads this file, so it needs nothing of Node.
import { arr, bool, compile, obj, type Static, str } from "@earendil-works/pi-schema";
import { type LandFacts, Landed, PullUrl, type RunView } from "./verbs.ts";

const Change = obj({ repository: str(), branch: str() }, { open: true });
const Missed = obj({ phase: str(), why: str() }, { open: true });

/** The fields of a result that a door reads. A field of another form counts for nothing, as from a script of a project. */
const FIELDS = {
	status: compile(obj({ status: str() }, { open: true })),
	report: compile(obj({ report: arr(str()) }, { open: true })),
	change: compile(obj({ change: Change }, { open: true })),
	failed: compile(obj({ failed: Missed }, { open: true })),
	landed: compile(obj({ landed: Landed }, { open: true })),
	pull: compile(obj({ pull: PullUrl }, { open: true })),
	onMain: compile(obj({ onMain: bool() }, { open: true })),
};

export type Outcome = {
	/**
	 * `open`: it goes on. `good`: it did what it was asked. `short`: it came to its end and did not. `failed`: its script
	 * threw. `stopped`: a person stopped it.
	 */
	readonly kind: "open" | "good" | "short" | "failed" | "stopped";
	/** The status in the result. */
	readonly status?: string | undefined;
	/** The words for a person. */
	readonly report: readonly string[];
	/** Whether the script wrote no words, and `report` is its result as JSON. */
	readonly isRaw: boolean;
	/** Why it failed, without the keys of the child runs that it failed in. */
	readonly error?: string | undefined;
	/** The branch that the run left, in the main checkout of its repository. */
	readonly change?: Pick<Static<typeof Change>, "repository" | "branch"> | undefined;
	/** The phase that the result names as one that did not pass. The run can have gone on after it. */
	readonly missed?: Pick<Static<typeof Missed>, "phase" | "why"> | undefined;
};

export function goesOn({ state }: { readonly state: unknown }): boolean {
	return state === "running" || state === "waiting";
}

export function outcomeOf(run: Pick<RunView, "state" | "result" | "exit" | "error">): Outcome {
	const { result, error } = run;
	const change = changeOf(result);
	const words = wordsOf(result);

	return {
		kind: kindOf(run),
		status: FIELDS.status.check(result) ? result.status : undefined,
		report: words.lines,
		isRaw: words.isRaw,
		error: error === undefined ? undefined : whyOf(error),
		change,
		missed: FIELDS.failed.check(result) ? result.failed : undefined,
	};
}

/** The report for a door that shows the branch of the change beside it. */
export function bodyOf({ report, change }: Outcome): readonly string[] {
	return change === undefined ? report : report.filter((line) => line !== branchLine(change.branch));
}

/** Why a run or a step failed, without the keys of the child runs that it failed in. */
export function whyOf(error: string): string {
	return error.replace(/^(child run \S+ failed: )+/, "");
}

function kindOf({ state, exit = 0 }: Pick<RunView, "state" | "exit">): Outcome["kind"] {
	if (state === "running" || state === "waiting") return "open";

	return state === "completed" ? (exit === 0 ? "good" : "short") : state;
}

/** The branch that a run left, and its repository, from the result. */
export function changeOf(result: unknown): Outcome["change"] {
	return FIELDS.change.check(result) ? result.change : undefined;
}

/** The line of a report that names the branch of the change. */
export function branchLine(branch: string): string {
	return `branch ${branch}`;
}

/** The `report` of a result, else the result: a string as it is, any other value as JSON. */
function wordsOf(result: unknown): { readonly lines: readonly string[]; readonly isRaw: boolean } {
	if (result === undefined || result === null) return { lines: [], isRaw: false };

	if (typeof result === "string") return { lines: [result], isRaw: false };

	return FIELDS.report.check(result)
		? { lines: result.report, isRaw: false }
		: { lines: [JSON.stringify(result)], isRaw: true };
}

/** The statuses of `land` after which nothing is left to land. A run that ended before 0.10 can have `merged`. */
const LANDED: readonly (string | undefined)[] = ["landed", "landed-red", "merged"];

/** What a run of `land` did. */
export type Land = {
	/** Whether nothing is left to do. */
	readonly isDone: boolean;
	/** Whether main has the branch. The land can have stopped later, before its cleanup. */
	readonly onMain: boolean;
	readonly facts: LandFacts;
};

/** What `run` did when it is a land, else undefined. */
export function landOf({ workflow, result }: Pick<RunView, "workflow" | "result">): Land | undefined {
	if (workflow !== "land") return undefined;
	const isDone = FIELDS.status.check(result) && LANDED.includes(result.status);
	const landed = FIELDS.landed.check(result) ? result.landed : undefined;
	const pull = FIELDS.pull.check(result) ? result.pull : undefined;

	return {
		isDone,
		onMain: isDone || landed !== undefined || (FIELDS.onMain.check(result) && result.onMain),
		facts: { ...(landed === undefined ? {} : { landed }), ...(pull === undefined ? {} : { pull }) },
	};
}

/** What the lands of one branch did, the oldest first: each fact is that of the last one, a `landed` with `from` first. */
export function factsOf(lands: readonly Pick<RunView, "workflow" | "result">[]): LandFacts {
	const facts: { -readonly [K in keyof LandFacts]: LandFacts[K] } = {};

	for (const land of lands) {
		const { landed, pull } = landOf(land)?.facts ?? {};

		if (landed !== undefined && (landed.from !== undefined || facts.landed?.from === undefined)) facts.landed = landed;

		if (pull !== undefined) facts.pull = pull;
	}

	return facts;
}
