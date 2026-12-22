// The questions of the runs as requests of Pi Roam. A task of its own raises the request and takes the answer to the
// run through the verb `answer`, so an answer also arrives after a restart. Only that task knows the request.
import { type Context, type RequestId, SessionRequestWrites, until } from "@earendil-works/p4/v1";
import { conversationId } from "@earendil-works/p4/v1/harness";
import {
	chord,
	defineDoc,
	defineTask,
	RequestSettled,
	raiseAsAgents,
	type TaskId,
	type TaskRuntime,
	type ToolExecutionApi,
	withRequestInvocation,
} from "@earendil-works/p4/v1/worker";
import type { Question } from "../workflows/host.ts";
import { RunQuestion } from "./contract.ts";
import type { SessionVerbs } from "./flows.ts";
import { thermoloopPlugin } from "./plugin.ts";
import type { Sources } from "./sources.ts";

type Asked = { run: string; id: number; text: string };

type State = { phase: "raise" } | { phase: "asked"; request: RequestId };

type Runtime = TaskRuntime<Asked, State, null, object>;

/** How long a question waits before it tries again to reach the server. */
const RETRY_MS = 10_000;

/** The task of each open question. */
const Asks = defineDoc<{ tasks: { [question: string]: TaskId } }>({
	kind: thermoloopPlugin.id("asks"),
	version: 1,
	scope: "session",
	initial: () => ({ tasks: {} }),
	checkpointWhen: () => true,
});

const keyOf = ({ run, id }: Question) => `${run}/${id}`;

export function questionsOf(sources: Sources, verbs: () => SessionVerbs) {
	/** Raises the request, or finds it: a repeat gives the same request. */
	const raise = async ({ run, id, text }: Asked, { taskId }: Runtime, context: Context) => {
		const settings = await until(sources.settings, (now) => now !== undefined, context);

		if (settings?.known !== true) throw new Error("this worker has no session");

		// The card goes to the main conversation, which is the one that a person sees when the session opens.
		const call = { conversationId: conversationId(settings.main), callId: `${run}/${id}`, taskId };

		return raiseAsAgents(
			RunQuestion,
			{ input: { run, question: id, text }, why: `The workflow run ${run} waits for an answer.` },
			withRequestInvocation(call, context),
		);
	};

	const task = defineTask<Asked, State, null>({
		name: thermoloopPlugin.id("ask"),
		version: 1,
		initial: () => ({ phase: "raise" }),
		phases: {
			async raise({ input }, runtime, context) {
				try {
					const { request } = await raise(input, runtime, context);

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
					await runtime.sleepUntil(runtime.now() + RETRY_MS, { phase: "raise" }, context);
				}
			},
			async asked({ input, state: { checkpoint } }, runtime, context) {
				const settled = await runtime.readSignal(RequestSettled, checkpoint.request, context);

				if (settled?.kind === "value" && settled.value.status === "resolved") {
					// SAFETY: Pi Roam checked the answer against the schema of the request.
					const { text } = settled.value.result as { text: string };

					try {
						await verbs().answer(
							{ key: input.run, question: input.id, text },
							// The harness is open while one of its tasks runs.
							sources.harness.value!.durable,
							context,
						);
					} catch (error) {
						context.abortSignal?.throwIfAborted();
						runtime.report(error);
					}
				}

				await end(runtime, "completed", context);
			},
		},
		async abort({ input, state: { checkpoint } }, runtime, context) {
			try {
				const request =
					checkpoint.phase === "asked" ? checkpoint.request : (await raise(input, runtime, context)).request;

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

	return { task, show, hide };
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
