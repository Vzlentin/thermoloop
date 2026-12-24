// The agent tool of the workflows. An agent is a subagent of the session of the run, so people see it in the Subagents
// bar and can write to it.
//
// The first turn is a call of the spawn tool. Pi Roam does not repeat that call after a restart, but the subagent goes
// on, so a call that was cut off waits for the subagent itself. The spawn call waits with a process, so this tool cuts
// it off when the subagent calls a tool: that call can wait for days. A later turn is an input to the conversation of
// the subagent and not a call of the send tool, because an input that settles wakes this call also after a restart.
import { BACKGROUND_CONTEXT, type Context, type JsonValue, until, withCancel } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId, conversationKey, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import {
	AssistantEntry,
	type ConversationId,
	defineTask,
	type EntryId,
	LiveDoc,
	type NestedToolExecutionResult,
	SubmissionSettled,
	type TaskId,
	type ToolExecutionApi,
	type ToolExecutionResult,
	type ToolPark,
	type ToolRegistration,
	type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import type { KnownSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { AgentAnswer, AgentCall, TurnRefused } from "../../../packages/workflows/host.ts";
import { thermoloopPlugin } from "../plugin.ts";
import { askForJson, type JsonObject, readJson, replySchema, replyValue } from "./answers.ts";
import { modelOf } from "./models.ts";
import { type Sources, settingsOf } from "./sources.ts";

/** In the namespace of the workflows, whose tools only the engine calls. */
export const AGENT_TOOL = "workflow__agent";

const SPAWN = "pi__subagents__tools__spawn";

/** In the error of a spawn whose folder the machine did not take. The error is a text, also for a lost link. */
const UNPLACED = " can't be placed: ";

/** The reply tool that Pi Roam gives a subagent with a schema. */
const REPLY = "reply";

/** The key of the signal that ends a later turn. */
const TURN = "turn";

/** How long a stop waits for the end of the spawn call that it cut off. */
const CUT_OFF_MS = 2_000;

type Details = { conversation: string };

type Checkpoint = { conversation: string };

type Api = ToolExecutionApi<Details, Checkpoint>;

/** What a turn came to, as the subagent tools say it. */
type Outcome = { readonly text?: string; readonly result?: JsonValue; readonly error?: string };

/** Ends when `task` does. A tool can park only on tasks of its own, and the one that sends the first prompt is not. */
export const TaskEnd = defineTask<{ task: TaskId }, { phase: "wait" | "end" }, null>({
	name: thermoloopPlugin.id("task-end"),
	version: 1,
	initial: () => ({ phase: "wait" }),
	phases: {
		wait: ({ input: { task } }, runtime, context) =>
			runtime.commit(() => ({ status: "waiting", on: [task], policy: "any", checkpoint: { phase: "end" } }), context),
		end: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context),
	},
	abort: (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

export function agentTool(sources: Sources): ToolRegistration {
	const tool: ToolRegistration<typeof AgentCall, Details, Checkpoint> = {
		name: AGENT_TOOL,
		description: "Runs one turn of an agent of a workflow script.",
		replay: "safe",
		parameters: AgentCall,
		structuredOutputSchema: AgentAnswer,
		async execute(args, api, context) {
			// SAFETY: the harness checked them against `AgentCall`, of which Pi Roam has a copy of the type.
			const call = args as AgentCall;

			return call.conversation === undefined
				? new FirstTurn(sources, call, api, context).run()
				: laterTurn(call, call.conversation, api, context);
		},
		async cancel(_call, { checkpoint }, context) {
			if (checkpoint === undefined) return;
			// SAFETY: `execute` wrote the key of a conversation.
			await stopAgent(sources, checkpoint.conversation as ConversationKey, context);
		},
	};

	// SAFETY: a registry holds the tools without the types of their arguments.
	return tool as unknown as ToolRegistration;
}

class FirstTurn {
	readonly #sources: Sources;
	readonly #call: AgentCall;
	readonly #api: Api;
	readonly #context: Context;
	/** Unique in the session, so it finds the subagent also after a restart. */
	readonly #name: string;
	/** The call of the spawn tool. */
	#spawned: TaskId | undefined;

	constructor(sources: Sources, call: AgentCall, api: Api, context: Context) {
		this.#sources = sources;
		this.#call = call;
		this.#api = api;
		this.#context = context;
		this.#name = `${call.name.slice(0, 150)} ${api.taskId}`;
	}

	async run(): Promise<ToolExecutionResult<Details> | ToolPark<Checkpoint>> {
		try {
			return await this.#spawn(1);
		} catch (error) {
			await this.#stopWhenAborted();
			throw error;
		}
	}

	/** Starts the subagent, or finds the call that did. An `attempt` that a restart cut off can have left no subagent. */
	async #spawn(attempt: number): Promise<ToolExecutionResult<Details> | ToolPark<Checkpoint>> {
		const api = this.#api;
		const args = await this.#spawnArgs();

		const spawned = await api.executeTool(SPAWN, args, this.#context, { key: `spawn-${attempt}`, wait: false });

		this.#spawned = spawned.taskId;

		if ((await api.getTask(spawned.taskId, this.#context))?.state.status !== "terminal") {
			const ended = spawned.result(this.#context);
			const conversation = await this.#registered(ended);

			if (conversation !== undefined) {
				await api.details({ conversation }, this.#context);

				// The harness is open while one of its tools runs.
				if (await this.#callsTool(conversation, ended)) {
					await this.#sources.harness.value!.durable.abortTask(spawned.taskId, this.#context);
				}
			}
		}

		const result = await spawned.result(this.#context);
		const conversation = conversationOf(await settingsOf(this.#sources, this.#context), this.#name);

		if (conversation === undefined) {
			const refused = `refused-${attempt}`;

			if (wasCutOff(result) || (await api.memo(refused, this.#context)) !== undefined) return this.#spawn(attempt + 1);
			const error = errorOf(result);

			if (!error.includes(UNPLACED)) throw new Error(error);
			await api.memo(refused, true, this.#context);
			throw new TurnRefused(error);
		}

		await api.details({ conversation }, this.#context);

		// SAFETY: the spawn tool with `wait` gives the outcome of the turn.
		const outcome = result.isError ? await this.#outcomeOf(conversation) : ((result.structuredOutput ?? {}) as Outcome);

		if ("kind" in outcome) return outcome;

		return answer(this.#call, conversation, outcome);
	}

	/** The arguments of the first attempt, which each repeat of the call must give again. */
	async #spawnArgs(): Promise<JsonObject> {
		const known = await this.#api.memo<JsonObject>("spawn", this.#context);

		if (known !== undefined) return known;
		const { prompt, cwd, schema } = this.#call;
		const model = await modelOf(this.#call, this.#sources, this.#api, this.#context);

		// SAFETY: the call came as JSON, and so did its schema.
		const args = {
			name: this.#name,
			task: prompt,
			wait: true,
			location: { folder: cwd },
			...(model === undefined ? {} : { model }),
			...(schema === undefined ? {} : { schema: replySchema(schema as JsonObject) }),
		};

		return this.#api.memo<JsonObject>("spawn", args, this.#context);
	}

	/** The conversation of the subagent once the session lists it, or undefined when the call ended before. */
	async #registered(ended: Promise<unknown>): Promise<ConversationKey | undefined> {
		const { context, cancel } = withCancel(this.#context);
		const registration = this.#registration(context);

		// The race can leave the wait, whose end is then of no interest.
		registration.catch(() => undefined);

		try {
			return await Promise.race([registration, ended.then(() => undefined)]);
		} finally {
			cancel();
		}
	}

	/** Resolves with true once the subagent calls a tool, or with false when the spawn call `ended` first. */
	async #callsTool(conversation: ConversationKey, ended: Promise<unknown>): Promise<boolean> {
		const { context, cancel } = withCancel(this.#context);
		const called = Promise.withResolvers<boolean>();

		const look = ({ tools = [] }: { readonly tools?: readonly unknown[] }) => {
			if (tools.length > 0) called.resolve(true);
		};

		try {
			const live = await this.#api.watchDoc(LiveDoc, conversationId(conversation), context);

			if (live !== undefined) {
				look(live.value);
				live.start(async (call) => {
					if (call.kind === "value") look(call.value);
				});
			}

			return await Promise.race([called.promise, ended.then(() => false)]);
		} finally {
			cancel();
		}
	}

	/**
	 * The outcome of the turn of a subagent whose spawn call was cut off, or the park until the turn ends. The latest
	 * answer of the subagent can be one to a person, so this takes the end of the task that sent it the prompt.
	 */
	async #outcomeOf(conversation: ConversationKey): Promise<Outcome | ToolPark<Checkpoint>> {
		const task = await this.#carrierOf(conversation);
		const carrier = await this.#api.getTask(task, this.#context);

		if (carrier?.state.status !== "terminal") {
			const ownership = { kind: "task", taskId: this.#api.taskId } as const;
			const end = await this.#api.createTask(TaskEnd, { task }, { ownership, key: "end" }, this.#context);

			return { kind: "wait", on: [end], policy: "any", checkpoint: { conversation } };
		}

		const { outcome } = carrier.state;

		if (outcome.status !== "completed") return { error: `the agent gave no answer: its turn is ${outcome.status}` };
		// SAFETY: the subagents of Pi Roam give this result to a spawn with `wait`.
		const { state, text, reply } = outcome.result as { state: string; text: string; reply?: JsonValue };

		if (state !== "answered") return { error: text };

		return reply === undefined ? { text } : { text, result: reply };
	}

	/** The task that sends the first prompt. It has the owner of the conversation, and lives where the spawn was called. */
	#carrierOf(conversation: ConversationKey): Promise<TaskId> {
		return this.#api.commit(async (tx) => {
			const owner = (await tx.conversation(conversationId(conversation)))?.owner?.taskId;
			let cursor: Parameters<Tx["scanTasks"]>[2];

			do {
				const page = await tx.scanTasks({ conversationId: this.#api.conversationId, order: "descending" }, 50, cursor);
				const carrier = page.items.find((task) => owner !== undefined && task.owner === owner);

				if (carrier !== undefined) return carrier.id;
				cursor = page.next;
			} while (cursor !== undefined);

			throw new Error("the agent has no first prompt");
		}, this.#context);
	}

	/**
	 * A stop can come before the call parks, and only a parked call gets `cancel`. The spawn call first makes the
	 * conversation of the subagent and the task that starts it, and then registers its name at the server, which can take
	 * long. So this looks for that task, once the spawn call can make none any more.
	 */
	async #stopWhenAborted(): Promise<void> {
		if (this.#context.abortSignal?.aborted !== true) return;
		const open = this.#sources.harness.value;

		// The end of the worker aborts the call too, but then the agent goes on after the restart.
		if (open === undefined || open.closing) return;
		const { durable } = open;
		const task = await durable.getTask(this.#api.taskId, BACKGROUND_CONTEXT).catch(() => undefined);

		if (task?.abortRequested !== true) return;

		if (this.#spawned !== undefined) {
			const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
			const timer = setTimeout(cancel, CUT_OFF_MS);

			await durable.waitForTask(this.#spawned, context).catch(() => undefined);
			clearTimeout(timer);
		}

		const conversation = await durable.commit((tx) => this.#madeConversation(tx), BACKGROUND_CONTEXT);

		if (conversation !== undefined) await stopAgent(this.#sources, conversation, BACKGROUND_CONTEXT);
	}

	/** The conversation that the spawn call made, also before the session lists it. Its first task has the name. */
	async #madeConversation(tx: Tx): Promise<ConversationKey | undefined> {
		const { conversationId: caller, taskId } = this.#api;
		let cursor: Parameters<Tx["scanTasks"]>[2];

		do {
			const page = await tx.scanTasks({ conversationId: caller, order: "descending" }, 50, cursor);

			for (const { id, input } of page.items) {
				if (id <= taskId) return undefined;
				// SAFETY: the subagents of Pi Roam give these fields to the task that starts one.
				const { name, to } = (input ?? {}) as { readonly name?: JsonValue; readonly to?: ConversationId };

				if (name === this.#name && to !== undefined) return conversationKey(to);
			}

			cursor = page.next;
		} while (cursor !== undefined);

		return undefined;
	}

	/** The conversation of the subagent once the session lists it. */
	async #registration(context: Context): Promise<ConversationKey | undefined> {
		const listed = (now: Sources["settings"]["value"]) =>
			now?.known === true ? conversationOf(now, this.#name) : undefined;

		return listed(await until(this.#sources.settings, (now) => listed(now) !== undefined, context));
	}
}

/** One more turn of a subagent, which keeps its model and its folder. A person can write to it, so the turn queues. */
async function laterTurn(
	{ prompt, schema }: AgentCall,
	conversation: string,
	api: Api,
	context: Context,
): Promise<ToolExecutionResult<Details> | ToolPark<Checkpoint>> {
	// SAFETY: an earlier answer of this tool gave the key.
	const id = conversationId(conversation as ConversationKey);

	if (api.checkpoint === undefined) {
		const author = {
			kind: "conversation",
			conversation: conversationKey(api.conversationId),
			name: "workflow",
		} as const;

		const agent = await api.conversation(id, context);

		if (agent === undefined) throw new Error(`this session has no agent with the conversation ${conversation}`);
		await api.details({ conversation }, context);

		// SAFETY: the call came as JSON, and so did its schema.
		const asked = schema === undefined ? prompt : `${prompt}\n\n${askForJson(schema as JsonObject)}`;

		await agent.submit(
			{
				...inputDraft(author, asked, []),
				whenBusy: "followUp",
				onAbort: "withdraw",
				requestId: `workflow:${api.taskId}`,
				notify: { taskId: api.taskId, key: TURN },
			},
			context,
		);

		return { kind: "sleep", signals: [SubmissionSettled.key(TURN)], checkpoint: { conversation } };
	}

	const settled = await api.readSignal(SubmissionSettled, TURN, context);

	if (settled?.kind !== "value") throw new Error("the turn of the agent has no end");
	const { status, answer: entry, reason, detail } = settled.value;

	if (status !== "done") throw new Error(`the agent failed: ${[reason, ...wordsOf(detail)].join(": ")}`);
	// SAFETY: a turn that is done has the entry of its answer.
	const text = await textOf(entry as EntryId, api, context);

	// SAFETY: the call came as JSON, and so did its schema.
	return result(conversation, schema === undefined ? { text } : { result: readJson(schema as JsonObject, text) });
}

/** The detail of a failure as text: its message, when it has one. */
function wordsOf(detail: JsonValue | undefined): string[] {
	if (detail === undefined) return [];

	if (typeof detail === "string") return [detail];
	const hasMessage = typeof detail === "object" && detail !== null && "message" in detail;

	return [hasMessage && typeof detail.message === "string" ? detail.message : JSON.stringify(detail)];
}

/** The words of an answer. An agent with a reply tool can call it at its end, and then they are the value as JSON. */
function textOf(answer: EntryId, api: Api, context: Context): Promise<string> {
	return api.commit(async (tx) => {
		const message = (await tx.entry(AssistantEntry, answer))?.model?.[0];
		const parts = message?.role === "assistant" ? message.content : [];
		const reply = parts.find((part) => part.type === "toolCall" && part.name === REPLY);

		if (reply?.type === "toolCall") return JSON.stringify(reply.arguments);

		return parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
	}, context);
}

/** The result of the tool. Without an answer it throws, and the details keep the conversation. */
function answer(call: AgentCall, conversation: ConversationKey, outcome: Outcome): ToolExecutionResult<Details> {
	if (outcome.error !== undefined) throw new Error(outcome.error);

	if (call.schema === undefined) return result(conversation, { text: outcome.text ?? "" });

	if (outcome.result === undefined) throw new Error("the agent gave no answer that matches the schema");

	// SAFETY: the call came as JSON, and so did its schema.
	return result(conversation, { result: replyValue(call.schema as JsonObject, outcome.result) });
}

function result(conversation: string, value: JsonObject): ToolExecutionResult<Details> {
	return { output: [], details: { conversation }, structuredOutput: { conversation, ...value } };
}

/** Ends the work of a subagent: its turn, and the task of the spawn that can still wait to start it. */
async function stopAgent({ harness }: Sources, conversation: ConversationKey, context: Context): Promise<void> {
	const durable = harness.value?.durable;

	if (durable === undefined) return;
	const id = conversationId(conversation);
	const owner = (await durable.commit((tx) => tx.conversation(id), context))?.owner;

	if (owner !== undefined) await durable.abortTask(owner.taskId, context);
	await (await durable.conversation(id, context))?.abort(context);
}

function conversationOf({ conversations }: KnownSettings, name: string): ConversationKey | undefined {
	return [...conversations].find(([, own]) => own.name === name)?.[0];
}

/** Whether a restart ended the call before it could say what it did. */
function wasCutOff({ diagnostics }: NestedToolExecutionResult): boolean {
	return diagnostics.some(({ code }) => code === "interrupted" || code === "abandoned");
}

function errorOf({ diagnostics }: NestedToolExecutionResult): string {
	const errors = diagnostics.filter(({ severity }) => severity === "error").map(({ message }) => message);

	return errors.length === 0 ? "the agent did not start" : errors.join("\n");
}
