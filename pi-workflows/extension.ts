import { realpath } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { arr, compile, obj, opt, type Static, str } from "@earendil-works/pi-schema";
import { Box, Text } from "@earendil-works/pi-tui";
import { inheritedModel } from "../pi-agents/index.ts";
import { openConversation } from "../pi-agents/open.ts";
import { Typing } from "../pi-agents/typing.ts";
import { checkResult } from "../workflows/result.ts";
import { isObject, toJson } from "../workflows/text.ts";
import { type RunDetail, type RunView, type StartRequest, VERBS, type VerbName } from "../workflows/verbs.ts";
import { agentsOf } from "./cli/agents.ts";
import { runLine, stepLines } from "./cli/print.ts";
import { harnessDoor } from "./door.ts";

/** One optional field for each verb, with the input schema of that verb. A call gives exactly one. */
const Parameters = obj({
	start: opt(VERBS.start.input),
	list: opt(VERBS.list.input),
	show: opt(VERBS.show.input),
	answer: opt(VERBS.answer.input),
	stop: opt(VERBS.stop.input),
});

const Call = compile(Parameters);

// SAFETY: the keys of `VERBS` are the names of the verbs.
const VERB_NAMES = Object.keys(VERBS) as VerbName[];

const DESCRIPTION = `Start and follow workflow runs of this project. Give exactly one of ${VERB_NAMES.join(", ")}.
- start: a new run of \`workflow\` under a \`key\` that you make up. The same key gives the same run. It answers at once. When the run ends or asks a question, a message comes to this chat.
- list: the runs of all folders, newest first, each with the \`folder\` that started it. show: one run, with its steps and its log.
- answer: the open question of a run, with the words of the person.
- stop: ends a run.`;

/** The entry that records a run that this chat started. */
const STARTED = "workflow-run";
const Started = compile(obj({ key: str() }));

/**
 * The custom message that gives the end or a question of a run. `given` is `end`, or the id of the question, and
 * `shown` is what the person sees of it.
 */
const GIVEN = "workflow";
const Given = compile(obj({ key: str(), given: str(), shown: opt(arr(str())) }));

/** How long a `show` waits for the end or a question of a run: the most that the status line is late. */
const POLL_MS = 5000;

/** A step that runs for longer than this gets its time on the status line. */
const LONG_MS = 10 * 60_000;

/** How often the held messages look whether the person still types. */
const WAKE_MS = 1000;

/** The state of a run in words, after `<workflow> <key>`. */
const STATES: Readonly<Record<RunView["state"], string>> = {
	running: "runs",
	waiting: "asks a question",
	completed: "is done",
	failed: "failed",
	stopped: "was stopped",
};

/** The Pi extension of the workflows: the `workflow` tool, `/workflows`, and the runs that come back to their chat. */
export default function workflowsExtension(pi: ExtensionAPI): void {
	let chat: ChatRuns | undefined;
	const typing = new Typing();
	const end = (): void => {
		chat?.close();
		chat = undefined;
		typing.end();
	};

	pi.on("session_start", (_event, ctx) => {
		end();
		typing.begin(ctx);
		chat = new ChatRuns(pi, ctx, typing);
	});
	pi.on("session_shutdown", end);
	pi.on("input", () => typing.input());
	pi.on("agent_start", () => typing.start());
	pi.on("agent_settled", () => typing.settle());

	pi.registerTool({
		name: "workflow",
		label: "Workflow",
		description: DESCRIPTION,
		parameters: Parameters,
		async execute(_id, params: Static<typeof Parameters>, _signal, _onUpdate, ctx) {
			const verb = verbOf(params);
			const input = params.start === undefined ? params[verb] : startOf(params.start, pi, ctx);
			// SAFETY: Pi checked the input of the verb against its schema.
			const output = await harnessDoor.call(verb, input as never);

			if (params.start !== undefined) chat?.start(params.start.key);

			return { content: [{ type: "text", text: JSON.stringify(output) }], details: output };
		},
		// While the model writes the call, its arguments can be partial.
		renderCall: (args, theme) =>
			new Text(theme.fg("toolTitle", theme.bold(Call.check(args) ? callLine(args) : "workflow")), 0, 0),
		renderResult({ content, details }, _options, theme, { args, isError }) {
			const [text = ""] = content.flatMap((part) => (part.type === "text" ? [part.text] : []));

			if (isError || !Call.check(args)) return new Text(theme.fg("error", text.split("\n")[0] ?? ""), 0, 0);

			return new Text(theme.fg("muted", resultLine(verbOf(args), details)), 0, 0);
		},
	});

	pi.registerMessageRenderer(GIVEN, ({ details }, { outputPad }, theme) => {
		if (!Given.check(details) || details.shown === undefined) return undefined;
		const [head = "", ...rest] = details.shown;
		const box = new Box(outputPad, 1, (text) => theme.bg("customMessageBg", text));

		box.addChild(new Text([theme.fg("customMessageLabel", theme.bold(head)), ...rest].join("\n"), 0, 0));

		return box;
	});

	pi.registerCommand("workflows", {
		description: "Show the workflow runs of this project, and open an agent of one",
		async handler(_args, ctx) {
			const here = await realpath(ctx.cwd);
			const runs = (await harnessDoor.call("list", {})).filter(
				({ parent, folder }) => parent === undefined && folder === here,
			);

			if (runs.length === 0) {
				ctx.ui.notify("No workflow runs in this project", "info");

				return;
			}

			const keys = new Map(runs.map((run) => [runLine(run), run.key]));
			const chosen = await ctx.ui.select("Workflow runs of this project", [...keys.keys()]);
			const key = chosen === undefined ? undefined : keys.get(chosen);

			if (key === undefined) return;
			const detail = await harnessDoor.call("show", { key });
			const agents = await agentsOf(harnessDoor, detail);

			ctx.ui.notify([...stepLines(detail), ...outcomeLines(detail.run)].join("\n"), "info");

			if (agents.length === 0) return;

			const options = agents.map(({ title, state }) => `${title}  ${state}`);
			const agent = agents[options.indexOf((await ctx.ui.select("Open an agent", options)) ?? "")];

			if (agent !== undefined) await openConversation(ctx, agent.handle, agent.title);
		},
	});
}

/** The one verb that a call of the tool gives. */
function verbOf(params: Static<typeof Parameters>): VerbName {
	const verbs = VERB_NAMES.filter((verb) => params[verb] !== undefined);
	const [verb] = verbs;

	if (verb === undefined || verbs.length > 1) throw new Error(`give exactly one of ${VERB_NAMES.join(", ")}`);

	return verb;
}

/** What a call of the tool does, in words: `start ship slug-truncate`. */
function callLine(params: Static<typeof Parameters>): string {
	const { start, show, answer, stop } = params;

	if (start !== undefined) return `start ${start.workflow} ${start.key}`;

	if (answer !== undefined) return `answer ${answer.key}`;
	const key = (show ?? stop)?.key;

	return key === undefined ? "list the workflow runs" : `${show === undefined ? "stop" : "show"} ${key}`;
}

/** What the tool gave, in words: `ship slug-truncate runs`. */
function resultLine(verb: VerbName, details: unknown): string {
	// SAFETY: the details of a call are the output of its verb.
	if (verb === "list") return `${(details as RunView[]).length} workflow runs`;
	// SAFETY: as above.
	const run = verb === "show" ? (details as RunDetail).run : (details as RunView);

	return `${run.workflow} ${run.key} ${STATES[run.state]}`;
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

				void this.#give(key, String(id), questionText(run, id, text), [`${run.workflow} ${key} asks`, text]);
			}

			if (run.state !== "running" && run.state !== "waiting") {
				this.#open.delete(key);
				this.#showStatus();
				const lines = outcomeLines(run);

				void this.#give(key, "end", lines.join("\n"), lines);

				return;
			}

			this.#open.set(key, detail);
			this.#showStatus();

			// A `show` of a run that waits for an answer does not wait.
			if (run.state === "waiting") await pause(signal);
		}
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

/**
 * What came out of a run, in a few short lines: its state in words, then its question, or its result: the branch, the
 * score or the reason, and the findings.
 */
function outcomeLines(run: RunView): string[] {
	const { key, workflow, state, question, error } = run;
	const head = `${workflow} ${key} ${STATES[state]}`;

	if (state === "waiting") return [head, question?.text ?? ""];

	if (state === "failed") return [`${head}: ${error ?? "no reason"}`];

	if (state !== "completed") return [head];
	const result = checkResult(toJson(run.result));

	if (typeof result === "string") return [head, result];

	if (!isObject(result)) return result === null ? [head] : [head, JSON.stringify(result)];
	const { status, change, score, reason, findings } = result;
	const listed = Array.isArray(findings) ? findings.filter((finding) => typeof finding === "string") : [];
	const found = typeof findings === "string" ? findings.split("\n") : listed;

	return [
		status === undefined ? head : `${head}: ${status}`,
		...(change === undefined ? [] : [`branch ${change.branch}`]),
		...(score === undefined ? [] : [`score ${Math.round(score * 100)}%`]),
		...(typeof reason === "string" ? [`reason: ${reason}`] : []),
		...(found.length === 0 ? [] : ["findings:", ...found.map((finding) => `  ${finding}`)]),
	];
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
