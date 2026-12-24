/**
 * An entry with tasks of its own, as the workflows have them: requests of the entry start a task in the root
 * conversation, and wait for its end. `fixture.ask` asks a child that its task owns one question, and completes with
 * the answer. With `noModel`, the spec of the child names no model. `fixture.park` sleeps on a signal that never comes,
 * for at most `ms` milliseconds when it has them.
 */
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { Conversation, Harness, TaskId } from "@earendil-works/pi-durable";
import { Type } from "typebox";
import type { EntryHandles } from "../../host/entries.ts";

type AskInput = { cwd: string; prompt: string; noModel?: boolean };

export default function tasksEntry({ durable, children, place }: EntryHandles) {
	const Never = durable.defineSignal({ name: "fixture.never", version: 1, schema: {} });
	let harness: Harness;
	let root: Conversation;
	/** The conversation of the child of each task, once it is open. */
	const opened = new Map<TaskId, PromiseWithResolvers<string>>();

	const childOf = (id: TaskId) => {
		const child = opened.get(id) ?? Promise.withResolvers<string>();
		opened.set(id, child);

		return child;
	};

	const Ask = durable.defineTask<AskInput, { phase: "ask" }, string>({
		name: "fixture.ask",
		version: 1,
		initial: () => ({ phase: "ask" }),
		phases: {
			ask: async ({ input }, runtime, context) => {
				const owner = { kind: "task", taskId: runtime.taskId, conversation: runtime.conversationId } as const;
				const model = input.noModel === true ? {} : { provider: "faux", model: "faux-1" };
				const spec = { root: "fixture", ...model, cwd: input.cwd };
				const child = await children.open(place, owner, `fixture:${runtime.taskId}`, spec, context);
				childOf(runtime.taskId).resolve(`conversation:${child.id}`);
				const answer = await child.ask({ type: "input", content: input.prompt, requestId: "q" }, context);

				await runtime.commit(
					() => ({
						status: "terminal",
						outcome:
							answer.status === "ok"
								? { status: "completed", result: answer.text }
								: { status: "failed", error: { message: answer.reason } },
					}),
					context,
				);
			},
		},
		abort: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});

	const Park = durable.defineTask<{ ms?: number }, { phase: "sleep" | "done" }, null>({
		name: "fixture.park",
		version: 1,
		initial: () => ({ phase: "sleep" }),
		phases: {
			sleep: ({ input }, runtime, context) =>
				runtime.commit(
					() => ({
						status: "sleeping",
						signals: [Never.key("go")],
						...(input.ms === undefined ? {} : { until: runtime.now() + input.ms }),
						checkpoint: { phase: "done" },
					}),
					context,
				),
			done: (_task, runtime, context) =>
				runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context),
		},
		abort: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});

	const started = { ownership: { kind: "conversation" }, background: true } as const;
	const passive = () => false;
	const ById = Type.Object({ id: Type.Unsafe<TaskId>(Type.Number()) });

	const request = <S extends object>(
		type: string,
		schema: S,
		handle: (line: never, options: { readonly signal: AbortSignal }) => Promise<unknown>,
	) => ({ type, schema, passive, handle });

	return {
		extensions: [durable.defineExtension({ name: "fixture-tasks", tasks: [Ask, Park] })],
		requests: [
			request("fixture.ask", Type.Object({ input: Type.Object({ cwd: Type.String() }) }), (line: { input: AskInput }) =>
				root.commit((tx) => tx.createTask(Ask, line.input, started), BACKGROUND_CONTEXT),
			),
			request("fixture.park", Type.Object({ input: Type.Object({}) }), (line: { input: { ms?: number } }) =>
				root.commit((tx) => tx.createTask(Park, line.input, started), BACKGROUND_CONTEXT),
			),
			request("fixture.child", ById, async (line: { id: TaskId }) => ({
				child: await childOf(line.id).promise,
				root: `conversation:${root.id}`,
			})),
			request("fixture.state", ById, async (line: { id: TaskId }) => {
				return (await harness.getTask(line.id, BACKGROUND_CONTEXT))?.state ?? null;
			}),
			request("fixture.outcome", ById, async (line: { id: TaskId }, { signal }) => {
				await harness.waitForTask(line.id, withAbortSignal(signal, BACKGROUND_CONTEXT));
				const state = (await harness.getTask(line.id, BACKGROUND_CONTEXT))?.state;

				return state?.status === "terminal" ? state.outcome : null;
			}),
		],
		open: async (host: { readonly harness: Harness }) => {
			harness = host.harness;
			root = await harness.root(BACKGROUND_CONTEXT);
		},
		close: async () => {},
	};
}
