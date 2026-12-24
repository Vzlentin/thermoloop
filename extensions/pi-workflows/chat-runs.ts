// The runs that one chat started, as the person and the agent of the chat see them: live above the editor while they go
// on, and a message for each question and for the end.
import { setTimeout as sleep } from "node:timers/promises";
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { arr, compile, obj, opt, str } from "@earendil-works/pi-schema";
import { headOf, type News, newsOf, questionText } from "../../packages/workflows/news.ts";
import { bodyOf, goesOn, outcomeOf } from "../../packages/workflows/outcome.ts";
import type { RunDetail, RunView } from "../../packages/workflows/verbs.ts";
import type { Typing } from "../pi-agents/typing.ts";
import { changeLines, countText, durationOf } from "./cli/print.ts";
import { harnessDoor } from "./door.ts";

/** The entry that records a run that this chat started. */
const STARTED = "workflow-run";
const Started = compile(obj({ key: str() }));

/**
 * The custom message that gives the end or a question of a run. `given` is `end`, or the id of the question, and
 * `shown` is what the person sees of it.
 */
export const GIVEN = "workflow";
export const Given = compile(obj({ key: str(), given: str(), shown: opt(arr(str())) }));

/** How long a `show` waits for the end or a question of a run: the most that the view above the editor is late. */
const POLL_MS = 5000;

/** A step that runs for longer than this gets its time in the view. */
const LONG_MS = 10 * 60_000;

/** How often the held messages look whether the person still types. */
const WAKE_MS = 1000;

/** Pi draws ten lines of a widget at most, and a run takes two. */
const MOST_RUNS = 4;

/** How many of the last phases a run shows. A review can have many rounds. */
const MOST_PHASES = 5;

/** Follows the runs that one chat started, posts their ends and questions once, and shows the open ones. */
export class ChatRuns {
	readonly #pi: ExtensionAPI;
	readonly #ctx: ExtensionContext;
	readonly #closed = new AbortController();
	/** `<key> <given>` of each message that the chat has. */
	readonly #given = new Set<string>();
	readonly #followed = new Set<string>();
	/** The last view of each open run. */
	readonly #open = new Map<string, RunDetail>();
	readonly #typing: Typing;

	constructor(pi: ExtensionAPI, ctx: ExtensionContext, typing: Typing) {
		this.#pi = pi;
		this.#ctx = ctx;
		this.#typing = typing;
		const timer = setInterval(() => typing.wake(), WAKE_MS);

		timer.unref();
		this.#closed.signal.addEventListener("abort", () => clearInterval(timer), { once: true });
		const started: string[] = [];

		for (const entry of ctx.sessionManager.getEntries()) {
			if (entry.type === "custom_message" && entry.customType === GIVEN && Given.check(entry.details)) {
				this.#given.add(`${entry.details.key} ${entry.details.given}`);
			}

			if (entry.type === "custom" && entry.customType === STARTED && Started.check(entry.data)) {
				started.push(entry.data.key);
			}
		}

		for (const key of started) if (!this.#given.has(`${key} end`)) void this.#follow(key);
	}

	start(key: string): void {
		if (this.#followed.has(key)) return;
		this.#pi.appendEntry(STARTED, { key });
		void this.#follow(key);
	}

	close(): void {
		this.#closed.abort();
	}

	async #follow(key: string): Promise<void> {
		const { signal } = this.#closed;

		if (this.#followed.has(key)) return;
		this.#followed.add(key);
		let before: RunView | undefined;

		while (!signal.aborted) {
			const detail = await harnessDoor.call("show", { key, wait: POLL_MS }).catch(() => undefined);

			if (signal.aborted) return;

			if (detail === undefined) {
				await pause(signal);
				continue;
			}

			const { run } = detail;

			for (const news of newsOf(before, run)) void this.#tell(run, news);
			before = run;

			if (goesOn(run)) this.#open.set(key, detail);
			else this.#open.delete(key);
			this.#show();

			if (!goesOn(run)) return;

			// A `show` of a run that waits for an answer does not wait.
			if (run.state === "waiting") await pause(signal);
		}
	}

	async #tell(run: RunView, news: News): Promise<void> {
		if (news.what === "end") {
			const lines = await endLines(run);

			// The agent gets the message in the role of the person.
			return this.#give(run.key, "end", `A workflow run says, not the person: ${lines.join("\n")}`, lines);
		}

		const { id, text } = news;
		const answer = JSON.stringify({ answer: { key: run.key, question: id, text: "<the words of the person>" } });

		return this.#give(run.key, String(id), questionText(run, news, `Answer it with his words: workflow ${answer}`), [
			`${run.workflow} ${run.key} asks`,
			text,
		]);
	}

	/**
	 * Posts `text` as a message that starts a turn, unless the chat has it, once the person does not type. The person
	 * sees `shown`.
	 */
	async #give(key: string, given: string, text: string, shown: readonly string[]): Promise<void> {
		if (this.#given.has(`${key} ${given}`)) return;
		this.#given.add(`${key} ${given}`);

		if (!(await this.#typing.hold([])) || this.#closed.signal.aborted) return;
		this.#pi.sendMessage(
			{ customType: GIVEN, content: text, display: true, details: { key, given, shown: [...shown] } },
			{ triggerTurn: true, deliverAs: "followUp" },
		);
	}

	#show(): void {
		const { ui } = this.#ctx;
		const runs = [...this.#open.values()];
		const lines = runs.slice(0, MOST_RUNS).flatMap((detail) => liveLines(detail, ui.theme));

		if (runs.length > MOST_RUNS) lines.push(ui.theme.fg("dim", `and ${runs.length - MOST_RUNS} more: /workflows`));
		ui.setWidget("workflows", lines.length === 0 ? undefined : lines);
	}
}

/** How a run ended, in words, with its report, and what it changed on which branch. A question for one that waits. */
export async function endLines(run: RunView): Promise<string[]> {
	const outcome = outcomeOf(run);
	const { error, change } = outcome;
	const lines = [error === undefined ? headOf(run) : `${headOf(run)}: ${error}`];

	if (run.question !== undefined) return [...lines, run.question.text];
	lines.push(...bodyOf(outcome));

	if (change === undefined) return lines;
	const changed = await harnessDoor.call("change", { key: run.key }).catch(() => undefined);

	if (changed?.kind === "change") lines.push("", ...changeLines(changed));

	return [...lines, `on branch ${change.branch}`];
}

/** The run on one line, and its phases on the next one. */
function liveLines({ run, steps }: RunDetail, theme: Theme): string[] {
	const count = countText(run);
	const newest = steps.filter(({ state }) => state === "running").at(-1);
	const ran = newest === undefined ? 0 : Date.now() - newest.startedAt;

	const facts = [
		...(count === undefined ? [] : [count]),
		...(run.state === "waiting" ? [theme.fg("warning", "asks a question")] : []),
		...(ran > LONG_MS && run.state === "running" ? [`${newest?.label} running for ${Math.floor(ran / 60_000)}m`] : []),
		durationOf({ startedAt: run.startedAt, endedAt: Date.now() }).trim(),
	];

	const began: string[] = [];

	// A phase can come again, as the judge after a fix.
	for (const phase of [...steps.map((step) => step.phase), run.phase]) {
		if (phase !== undefined && phase !== began.at(-1)) began.push(phase);
	}

	const phases = [
		...began.map((phase, index) =>
			index === began.length - 1 ? theme.fg("accent", `◉ ${phase}`) : theme.fg("success", `✓ ${phase}`),
		),
		...(run.next ?? []).map((phase) => theme.fg("dim", `○ ${phase}`)),
	];

	const from = Math.max(0, Math.min(began.length - 1, phases.length - MOST_PHASES));
	const row = phases.slice(from, from + MOST_PHASES).join("  ");

	return [`${theme.bold(run.workflow)} ${run.key} · ${facts.join(" · ")}`, ...(row === "" ? [] : [`  ${row}`])];
}

/** Waits for the next look at a run. */
async function pause(signal: AbortSignal): Promise<void> {
	await sleep(POLL_MS, undefined, { signal }).catch(() => {});
}
