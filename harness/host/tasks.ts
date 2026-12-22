/**
 * The tasks that clients start in the host: the tasks of the entries, as background tasks of the root
 * conversation, by the client's key.
 */
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Conversation, Extension, Harness, Task, TaskId } from "@earendil-works/pi-durable";
import * as durable from "@earendil-works/pi-durable";
import { boundedReplay } from "../protocol/checkpoint.ts";
import type { Request, TaskInfo } from "../protocol/requests.ts";

const context = BACKGROUND_CONTEXT;

/** The task ID of each `start` key. A key is never removed. */
type StartedTaskIds = { tasks: Record<string, TaskId<JsonValue>> };

/** The tasks that `start` created, by client key. Clients that read the store file find the task of a key here. */
const StartedTasks = durable.defineDoc<StartedTaskIds>({
	kind: "harness.tasks",
	version: 1,
	scope: "session",
	checkpointWhen: boundedReplay,
	initial: () => ({ tasks: {} }),
});

/** What the task requests use of the host. */
export type TaskHost = {
	readonly harness: Harness;
	/** The root conversation, which owns the started tasks. */
	readonly root: Conversation;
	/** The tasks that `start` can create: the tasks of the entries. */
	readonly startable: Extension;
	/** Aborted when the connection of the request closes. */
	readonly signal: AbortSignal;
};

/**
 * Starts the task of `request.key` once, as a background task of the root conversation. The key is written in the
 * commit that creates the task, so a start after a crash finds it. A repeat for a known key refuses another kind than
 * the task's, and a version that the loaded definition does not have, as a first start does.
 */
export async function startTask(host: TaskHost, request: Extract<Request, { type: "start" }>): Promise<TaskInfo> {
	await host.root.commit(async (tx) => {
		const state = await tx.doc(StartedTasks);
		const known = startedTaskId(state, request.key);

		if (known !== undefined) {
			const record = await tx.task(known);

			if (record !== undefined && record.kind !== request.kind) {
				throw new Error(`The task ${request.key} is a ${record.kind} task, not ${request.kind}`);
			}
		}

		const task = startableTask(host.startable, request.kind);

		if (request.version !== undefined && task.definition.version !== request.version) {
			throw new Error(`This host has version ${task.definition.version} of ${request.kind}, not ${request.version}`);
		}

		if (known !== undefined) return;
		state.tasks[request.key] = await tx.createTask(task, request.input, {
			ownership: { kind: "conversation" },
			background: true,
		});
	}, context);

	return taskInfo(host.harness, request.key);
}

/** The ID of the task that `start` created for `key` in `started`, or nothing for a key that no `start` gave. */
function startedTaskId(started: Readonly<StartedTaskIds> | undefined, key: string): TaskId<JsonValue> | undefined {
	return started !== undefined && Object.hasOwn(started.tasks, key) ? started.tasks[key] : undefined;
}

/** The info of the task that `start` created for `key`. */
export async function taskInfo(harness: Harness, key: string): Promise<TaskInfo> {
	const id = await taskId(harness, key);
	const record = await harness.getTask(id, context);

	if (record === undefined) throw new Error(`Missing task ${id}`);

	const info: TaskInfo = { key, id, kind: record.kind, version: record.version, status: record.state.status };

	return record.state.status === "terminal" ? { ...info, outcome: record.state.outcome } : info;
}

/** Waits until the task of `key` is terminal, or the connection closes, and gives its info with the outcome. */
export async function waitTask(host: TaskHost, key: string): Promise<TaskInfo> {
	await host.harness.waitForTask(await taskId(host.harness, key), withAbortSignal(host.signal, context));

	return taskInfo(host.harness, key);
}

/** Aborts the task of `key`. The abort reaches the conversations that the task owns, and their turns. */
export async function abortTask(harness: Harness, key: string): Promise<TaskInfo> {
	await harness.abortTask(await taskId(harness, key), context);

	return taskInfo(harness, key);
}

/** The ID of the task that `start` created for `key`. */
async function taskId(harness: Harness, key: string): Promise<TaskId<JsonValue>> {
	const id = startedTaskId(await harness.snapshot(StartedTasks, context), key);

	if (id === undefined) throw new Error(`Unknown task: ${key}`);

	return id;
}

/** The task of `kind` in `startable`. The entries give erased tasks, so this is where they get the type of `createTask`. */
function startableTask(startable: Extension, kind: string): Task<JsonValue, { phase: string }, JsonValue, object> {
	const task = startable.tasks?.find((found) => found.definition.name === kind);

	if (task === undefined) throw new Error(`Unknown task kind: ${kind}`);

	// SAFETY: `AnyTask` is a `Task` with its types erased. The store keeps the input, the phase state and the result of
	// every task as JSON.
	return task as Task<JsonValue, { phase: string }, JsonValue, object>;
}
