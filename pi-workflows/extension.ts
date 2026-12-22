import { setTimeout as sleep } from "node:timers/promises";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { compile, obj, opt, type Static, str } from "@earendil-works/pi-schema";
import { inheritedModel } from "../pi-agents/index.ts";
import { type RunDetail, type RunView, type StartRequest, VERBS, type VerbName } from "../workflows/verbs.ts";
import { outcomeOf, runLine, showLines } from "./cli/print.ts";
import { harnessDoor } from "./door.ts";

/** One optional field for each verb, with the input schema of that verb. A call gives exactly one. */
const Parameters = obj({
	start: opt(VERBS.start.input),
	list: opt(VERBS.list.input),
	show: opt(VERBS.show.input),
	answer: opt(VERBS.answer.input),
	stop: opt(VERBS.stop.input),
});

// SAFETY: the keys of `VERBS` are the names of the verbs.
const VERB_NAMES = Object.keys(VERBS) as VerbName[];

const DESCRIPTION = `Start and follow workflow runs of this project. Give exactly one of ${VERB_NAMES.join(", ")}.
- start: a new run of \`workflow\` under a \`key\` that you make up. The same key gives the same run. It answers at once. When the run ends or asks a question, a message comes to this chat.
- list: the runs of the project, newest first. show: one run, with its steps and its log.
- answer: the open question of a run, with the words of the person.
- stop: ends a run.`;

/** The entry that records a run that this chat started. */
const STARTED = "workflow-run";
const Started = compile(obj({ key: str() }));

/** The custom message that gives the end or a question of a run. `given` is `end`, or the id of the question. */
const GIVEN = "workflow";
const Given = compile(obj({ key: str(), given: str() }));

/** How long a `show` waits for the end or a question of a run: the most that the status line is late. */
const POLL_MS = 5000;

/** A step that runs for longer than this gets its time on the status line. */
const LONG_MS = 10 * 60_000;

/** The Pi extension of the workflows: the `workflow` tool, `/workflows`, and the runs that come back to their chat. */
export default function workflowsExtension(pi: ExtensionAPI): void {
	let chat: ChatRuns | undefined;

	pi.on("session_start", (_event, ctx) => {
		chat?.close();
		chat = new ChatRuns(pi, ctx);
	});
	pi.on("session_shutdown", () => {
		chat?.close();
		chat = undefined;
	});

	pi.registerTool({
		name: "workflow",
		label: "Workflow",
		description: DESCRIPTION,
		parameters: Parameters,
		async execute(_id, params: Static<typeof Parameters>, _signal, _onUpdate, ctx) {
			const verbs = VERB_NAMES.filter((verb) => params[verb] !== undefined);
			const [verb] = verbs;

			if (verb === undefined || verbs.length > 1) throw new Error(`give exactly one of ${VERB_NAMES.join(", ")}`);
			const input = params.start === undefined ? params[verb] : startOf(params.start, pi, ctx);
			// SAFETY: Pi checked the input of the verb against its schema.
			const output = await harnessDoor.call(verb, input as never);

			if (params.start !== undefined) chat?.start(params.start.key);

			return { content: [{ type: "text", text: JSON.stringify(output) }], details: output };
		},
	});

	pi.registerCommand("workflows", {
		description: "Show the workflow runs of this project, and the steps and the question of one",
		async handler(_args, ctx) {
			const runs = (await harnessDoor.call("list", {})).filter(({ parent }) => parent === undefined);

			if (runs.length === 0) {
				ctx.ui.notify("No workflow runs in this project", "info");

				return;
			}

			const keys = new Map(runs.map((run) => [runLine(run), run.key]));
			const chosen = await ctx.ui.select("Workflow runs", [...keys.keys()]);
			const key = chosen === undefined ? undefined : keys.get(chosen);

			if (key !== undefined) ctx.ui.notify(showLines(await harnessDoor.call("show", { key })).join("\n"), "info");
		},
	});
}

/** The runs that one chat started: it follows them, posts their ends and questions once, and shows the open ones. */
class ChatRuns {
	readonly #pi: ExtensionAPI;
	readonly #ctx: ExtensionContext;
	readonly #closed = new AbortController();
	/** `<key> <given>` of each message that the chat has. */
	readonly #given = new Set<string>();
	readonly #followed = new Set<string>();
	/** The last view of each open run. */
	readonly #open = new Map<string, RunDetail>();

	constructor(pi: ExtensionAPI, ctx: ExtensionContext) {
		this.#pi = pi;
		this.#ctx = ctx;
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

		while (!signal.aborted) {
			const detail = await harnessDoor.call("show", { key, wait: POLL_MS }).catch(() => undefined);

			if (signal.aborted) return;

			if (detail === undefined) {
				await pause(signal);
				continue;
			}

			const { run } = detail;

			if (run.question !== undefined) {
				const { id, text } = run.question;

				this.#give(key, String(id), questionText(run, id, text));
			}

			if (run.state !== "running" && run.state !== "waiting") {
				this.#open.delete(key);
				this.#showStatus();
				this.#give(key, "end", endText(run));

				return;
			}

			this.#open.set(key, detail);
			this.#showStatus();

			// A `show` of a run that waits for an answer does not wait.
			if (run.state === "waiting") await pause(signal);
		}
	}

	/** Posts `text` as a message that starts a turn, unless the chat has it. */
	#give(key: string, given: string, text: string): void {
		if (this.#given.has(`${key} ${given}`)) return;
		this.#given.add(`${key} ${given}`);
		this.#pi.sendMessage(
			{ customType: GIVEN, content: text, display: true, details: { key, given } },
			{ triggerTurn: true, deliverAs: "followUp" },
		);
	}

	#showStatus(): void {
		const runs = [...this.#open.values()].map(statusOf);

		this.#ctx.ui.setStatus("workflows", runs.length === 0 ? undefined : runs.join(" · "));
	}
}

/** `start` with the model and thinking level of the chat as its caller, in place of a caller that the agent gave. */
function startOf({ caller: _given, ...start }: StartRequest, pi: ExtensionAPI, ctx: ExtensionContext): StartRequest {
	const { provider, model, thinking } = inheritedModel(pi, ctx);

	return provider === undefined || model === undefined
		? start
		: { ...start, caller: { model: `${provider}/${model}`, thinking } };
}

function questionText(run: RunView, id: number, text: string): string {
	const answer = JSON.stringify({ answer: { key: run.key, question: id, text: "<the words of the person>" } });

	return `Workflow run ${run.key} (${run.workflow}) asks question ${id}:\n${text}\n\nShow the question to the person. Answer it with his words: workflow ${answer}`;
}

function endText(run: RunView): string {
	const { output, note } = outcomeOf(run);

	return [`Workflow run ${runLine(run)}`, ...output, ...note].join("\n");
}

/** `<workflow> <phase>`, and how long the newest running step has run, when that is long. */
function statusOf({ run, steps }: RunDetail): string {
	const words = [run.workflow, ...(run.phase === undefined ? [] : [run.phase])];

	if (run.state === "waiting") return [...words, "asks a question"].join(" ");
	const newest = steps.filter(({ state }) => state === "running").at(-1);
	const ran = newest === undefined ? 0 : Date.now() - newest.startedAt;

	return ran > LONG_MS ? [...words, `running for ${Math.floor(ran / 60_000)}m`].join(" ") : words.join(" ");
}

/** Waits for the next look at a run. */
async function pause(signal: AbortSignal): Promise<void> {
	await sleep(POLL_MS, undefined, { signal }).catch(() => {});
}
