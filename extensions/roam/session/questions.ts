// The questions of the runs as requests of Pi Roam. A task of its own raises the request and takes the answer to the
// run through the verb `answer`, so an answer also arrives after a restart. Only that task knows the request. An archive
// of the session closes the request while the question stays open, and then the task raises another one. The chat whose
// agent started the run has the question first: the task raises no request until that chat lets go, or for too long.
import {
	type Context,
	obj,
	oneOf,
	type Reference,
	type RequestId,
	SessionRequests,
	SessionRequestWrites,
	until,
} from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import {
	chord,
	defineDoc,
	defineSignal,
	defineTask,
	type Harness,
	RequestSettled,
	raiseAsAgents,
	type TaskId,
	type TaskRuntime,
	type ToolExecutionApi,
	withRequestInvocation,
} from "@earendil-works/pi-roam/v1/worker";
import type { Question } from "../../../packages/workflows/host.ts";
import { messageOf } from "../../../packages/workflows/text.ts";
import { CHAT_FIRST_MINUTES, RunIndex, RunQuestion } from "../contract.ts";
import { thermoloopPlugin } from "../plugin.ts";
import type { RootCtx } from "../principal.ts";
import type { SharedFlows } from "./flows.ts";
import type { Sources } from "./sources.ts";

type Asked = { run: string; id: number; text: string };

/**
 * `until` is the end of the hold of the chat, once the task knows that a chat holds the question. `after` is the request that closed
 * while the question stayed open, and `failed` counts the tries since then.
 */
type State =
	| { phase: "held"; until?: number }
	| { phase: "raise"; failed: number; after?: RequestId }
	| { phase: "asked"; request: RequestId };

/** The chat lets go of a question: the person gets it, or it is declined. */
const LetGo = defineSignal({
	name: thermoloopPlugin.id("let-go"),
	version: 1,
	schema: obj({ how: oneOf("ask", "decline") }),
});

type Runtime = TaskRuntime<Asked, State, null, object>;

/** How long a question waits before it tries again to reach the server. */
const RETRY_MS = 10_000;

/**
 * How often it tries. Pi Roam also refuses a request while the plugin loads again, so one refusal is not the end. Each
 * wait keeps the worker of the session awake, so the tries have an end.
 */
const TRIES = 30;

/** The task of each open question. */
const Asks = defineDoc<{ tasks: { [question: string]: TaskId } }>({
	kind: thermoloopPlugin.id("asks"),
	version: 1,
	scope: "session",
	initial: () => ({ tasks: {} }),
	checkpointWhen: () => true,
});

const keyOf = ({ run, id }: Pick<Question, "run" | "id">) => `${run}/${id}`;

export function questionsOf(sources: Sources, flows: () => SharedFlows) {
	/** Calls the index of the runs. */
	const inIndex = <T>(call: (index: Reference<typeof RunIndex>, ctx: RootCtx) => Promise<T>, context: Context) =>
		chord(async (ctx) => call(await ctx.get(RunIndex, { session: sources.runtime.value.session }), ctx), context);

	/** Raises the request that follows `after`, or finds it: a repeat gives the same request. */
	const raise = async (
		{ run, id, text }: Asked,
		after: RequestId | undefined,
		{ taskId }: Runtime,
		context: Context,
	) => {
		const settings = await until(sources.settings, (now) => now !== undefined, context);

		if (settings?.known !== true) throw new Error("this worker has no session");

		// The card goes to the main conversation, which is the one that a person sees when the session opens.
		const callId = after === undefined ? `${run}/${id}` : `${run}/${id}/${after}`;
		const call = { conversationId: conversationId(settings.main), callId, taskId };

		return raiseAsAgents(
			RunQuestion,
			{ input: { run, question: id, text }, why: "" },
			withRequestInvocation(call, context),
		);
	};

	/** Gives the run the end of its question with `give`, and ends the task. */
	const finish = async (runtime: Runtime, give: (harness: Harness) => Promise<unknown>, context: Context) => {
		try {
			// The harness is open while one of its tasks runs.
			await give(sources.harness.value!.durable);
		} catch (error) {
			context.abortSignal?.throwIfAborted();
			runtime.report(error);
		}

		await end(runtime, "completed", context);
	};

	const task = defineTask<Asked, State, null>({
		name: thermoloopPlugin.id("ask"),
		version: 1,
		initial: () => ({ phase: "held" }),
		phases: {
			async held({ input, state: { checkpoint } }, runtime, context) {
				const { run, id } = input;
				const key = keyOf(input);
				const raised = { status: "running", checkpoint: { phase: "raise", failed: 0 } } as const;

				if (checkpoint.until === undefined) {
					const isHeld = await inIndex((index, ctx) => index.isHeld({ run, question: id }, ctx), context).catch(
						(error: unknown) => {
							context.abortSignal?.throwIfAborted();
							// The person can always have the question.
							runtime.report(error);

							return false;
						},
					);

					if (!isHeld) return runtime.commit(() => raised, context);
					const until = runtime.now() + CHAT_FIRST_MINUTES * 60_000;

					return runtime.commit(
						() => ({ status: "sleeping", until, signals: [LetGo.key(key)], checkpoint: { phase: "held", until } }),
						context,
					);
				}

				const letGo = await runtime.readSignal(LetGo, key, context);

				if (letGo?.kind !== "value" || letGo.value.how === "ask") return runtime.commit(() => raised, context);

				await finish(
					runtime,
					(harness) => flows().failQuestion(input, "the question was declined", harness, context),
					context,
				);
			},
			async raise({ input, state: { checkpoint } }, runtime, context) {
				try {
					const { run, id } = input;

					await inIndex((index, ctx) => index.toPerson({ run, question: id }, ctx), context);
					const { request } = await raise(input, checkpoint.after, runtime, context);

					await runtime.commit(
						() => ({
							status: "sleeping",
							signals: [RequestSettled.key(request)],
							checkpoint: { phase: "asked", request },
						}),
						context,
					);
				} catch (error) {
					context.abortSignal?.throwIfAborted();
					// The run can also take its answer without a request.
					runtime.report(error);
					const failed = checkpoint.failed + 1;

					if (failed < TRIES) {
						return runtime.sleepUntil(runtime.now() + RETRY_MS, { ...checkpoint, failed }, context);
					}

					await finish(
						runtime,
						(harness) =>
							flows().failQuestion(input, `the question was not shown: ${messageOf(error)}`, harness, context),
						context,
					);
				}
			},
			async asked({ input, state: { checkpoint } }, runtime, context) {
				const { request } = checkpoint;
				const settled = await runtime.readSignal(RequestSettled, request, context);

				if (settled?.kind !== "value") throw new Error(`the request ${request} has no end`);
				const { status, result } = settled.value;

				if (status === "closed") {
					return runtime.commit(
						() => ({ status: "running", checkpoint: { phase: "raise", failed: 0, after: request } }),
						context,
					);
				}

				const { verbs, failQuestion } = flows();

				await finish(
					runtime,
					(harness) => {
						if (status === "resolved") {
							// SAFETY: Pi Roam checked the answer against the schema of the request.
							const { text } = result as { text: string };

							return verbs.answer({ key: input.run, question: input.id, text }, harness, context);
						}

						const why = status === "declined" ? "the question was declined" : "the question expired";

						return failQuestion(input, why, harness, context);
					},
					context,
				);
			},
		},
		async abort({ input, state: { checkpoint } }, runtime, context) {
			if (checkpoint.phase === "held") return end(runtime, "aborted", context);

			try {
				const { request } =
					checkpoint.phase === "raise" ? await raise(input, checkpoint.after, runtime, context) : checkpoint;

				await chord(async (ctx) => {
					const { session } = sources.runtime.value;

					await (await ctx.get(SessionRequestWrites, { session })).withdraw({ request }, ctx);
				}, context);
			} catch (error) {
				context.abortSignal?.throwIfAborted();
				runtime.report(error);
			}

			await end(runtime, "aborted", context);
		},
	});

	const show = async (question: Question, api: ToolExecutionApi, context: Context): Promise<void> => {
		await api.commit(async (tx) => {
			const { tasks } = await tx.doc(Asks);
			const key = keyOf(question);

			if (tasks[key] !== undefined) return;
			const { run, id, text } = question;

			tasks[key] = await tx.createTask(
				task,
				{ run, id, text },
				{ ownership: { kind: "conversation" }, conversationId: api.conversationId, background: true },
			);
		}, context);
	};

	const hide = async (question: Question, context: Context): Promise<void> => {
		const durable = sources.harness.value?.durable;

		if (durable === undefined) return;
		const key = keyOf(question);
		const asked = (await durable.snapshot(Asks, context))?.tasks[key];

		if (asked === undefined) return;
		await durable.abortTask(asked, context);

		await durable.commit(async (tx) => {
			delete (await tx.doc(Asks)).tasks[key];
		}, context);
	};

	/**
	 * Tells the open questions which of their requests an archive of the session closed, because Pi Roam does not. It
	 * tells the task of a request each other end itself.
	 */
	const recheck = async (durable: Harness, ctx: RootCtx): Promise<void> => {
		const { tasks = {} } = (await durable.snapshot(Asks, ctx)) ?? {};
		const requests = await ctx.get(SessionRequests, { session: sources.runtime.value.session });

		for (const id of Object.values(tasks)) {
			// SAFETY: the document has only tasks of `ask`, whose checkpoints are of this type.
			const checkpoint = (await durable.getTask(id, ctx))?.state.checkpoint as State | undefined;

			if (checkpoint?.phase !== "asked") continue;
			const { request } = checkpoint;
			const { status } = await requests.read({ request }, ctx);

			if (status === "closed") await durable.signal(id, RequestSettled, request, { status }, ctx);
		}
	};

	/** The open request of a question. */
	const requestOf = async (question: Pick<Question, "run" | "id">, durable: Harness, context: Context) => {
		const task = (await durable.snapshot(Asks, context))?.tasks[keyOf(question)];
		const asked = task === undefined ? undefined : await durable.getTask(task, context);
		// SAFETY: as in `recheck`.
		const checkpoint = asked?.state.status === "terminal" ? undefined : (asked?.state.checkpoint as State | undefined);

		return checkpoint?.phase === "asked" ? checkpoint.request : null;
	};

	/** Ends the hold of a chat on a question. False when no chat holds it. */
	const letGo = async (
		question: Pick<Question, "run" | "id">,
		how: "ask" | "decline",
		durable: Harness,
		context: Context,
	): Promise<boolean> => {
		const key = keyOf(question);
		const task = (await durable.snapshot(Asks, context))?.tasks[key];

		if (task === undefined) return false;
		// SAFETY: as in `recheck`.
		const checkpoint = (await durable.getTask(task, context))?.state.checkpoint as State | undefined;

		return checkpoint?.phase === "held" && (await durable.signal(task, LetGo, key, { how }, context)) === "delivered";
	};

	return { task, show, hide, recheck, requestOf, letGo };
}

function end(runtime: Runtime, status: "completed" | "aborted", context: Context): Promise<void> {
	return runtime.commit(
		() => ({
			status: "terminal",
			outcome: status === "completed" ? { status, result: null } : { status },
		}),
		context,
	);
}
