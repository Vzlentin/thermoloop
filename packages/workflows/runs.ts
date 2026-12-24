// The verbs over the record of the runs.
import { isAbsolute } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { Harness, TaskId, Tx } from "@earendil-works/pi-durable";
import { loadBundle } from "./bundle.ts";
import { TOOLS } from "./call.ts";
import { mergeRoles } from "./config.ts";
import { withSignal } from "./context.ts";
import { createRun } from "./create.ts";
import type { Host } from "./host.ts";
import { found, reach, realFolder } from "./machine.ts";
import { endQuestion } from "./question.ts";
import { addRun, detailOf, type Records, type RunRecord, readRun, taskOf, viewOf } from "./record.ts";
import { toObject } from "./text.ts";
import type { StartRequest, VerbName, Verbs } from "./verbs.ts";
import { discardClone } from "./worktree.ts";

export function verbsOf(host: Host, records: Records): Pick<Verbs, VerbName> {
	const view = async (harness: Harness, key: string, context: Context) =>
		viewOf(records, harness, key, await readRun(records, harness, key, context), context);

	return {
		async start(request, harness, context) {
			const { key, cwd } = request;

			if (!isAbsolute(cwd)) throw new Error(`cwd must be an absolute path: ${cwd}`);

			const exists = async () => {
				const run = await harness.snapshot(records.Run, key, context);

				if (run !== undefined) await checkFolder(host, key, run, cwd, context);

				return run !== undefined;
			};

			if (await exists()) return view(harness, key, context);

			try {
				const { at, bundle, run } = await load(host, request, context);

				const added = await harness.commit(async (tx) => {
					const isNew = await addRun(tx, records, key, run, () => createCall(tx, host, key, cwd));

					if (isNew) await tx.doc(records.Bundle, key, bundle);

					return isNew;
				}, context);

				if (!added && run.worktree !== undefined) await discardClone(at, run.worktree);
				harness.resume();

				if (!added) await exists();
			} catch (error) {
				// Another start of the key can come first, and then its worktree is in the way of this one.
				if (!(await exists())) throw error;
			}

			return view(harness, key, context);
		},

		async list({ limit }, harness, context) {
			const { keys } = (await harness.snapshot(records.Index, context)) ?? { keys: [] };
			const newest = keys.toReversed().slice(0, limit);

			return Promise.all(newest.map((key) => view(harness, key, context)));
		},

		async show({ key, wait }, harness, context) {
			if (wait !== undefined) await waitWhileRunning(records, harness, key, wait, context);

			return detailOf(records, harness, key, await readRun(records, harness, key, context), context);
		},

		async answer({ key, question, text }, harness, context) {
			await endQuestion(records, harness, { run: key, id: question }, { text }, context);

			return view(harness, key, context);
		},

		async stop({ key }, harness, context) {
			const run = await readRun(records, harness, key, context);

			if (run.end === undefined) {
				if (run.parent !== undefined && run.task === undefined) throw new Error(`run ${key} is still starting`);
				await harness.abortTask(taskOf(run), context);
				await harness.waitForTask(taskOf(run), context);
			}

			return view(harness, key, context);
		},
	};
}

/** Throws when the run of `key` was started in another folder than `cwd`. */
async function checkFolder(
	host: Host,
	key: string,
	{ folder }: Readonly<RunRecord>,
	cwd: string,
	parent: Context,
): Promise<void> {
	if (folder === cwd) return;
	const { env, context } = await reach(host, folder, parent);

	if (folder !== found(await env.canonicalPath(cwd, context))) {
		throw new Error(`the key ${key} belongs to a run of ${folder}: take another key`);
	}
}

/** The bundle and the record of a new run. */
async function load(
	host: Host,
	{ key, workflow, script, args = {}, cwd, roles, caller }: StartRequest,
	context: Context,
) {
	const at = await reach(host, cwd, context);

	if ((await realFolder(at, cwd)) === undefined) throw new Error(`cwd is not a folder: ${cwd}`);
	const bundle = await loadBundle(host.kitDir, at, cwd);

	if (roles !== undefined) bundle.config.roles = mergeRoles(roles, bundle.config.roles ?? {});

	if (caller !== undefined) bundle.caller = caller;

	const run = await createRun(at, bundle, {
		key,
		workflow,
		...(script === undefined ? {} : { script }),
		args: toObject(args),
		cwd,
		startedAt: Date.now(),
	});

	return { at, bundle, run };
}

/**
 * A call of the engine that no model makes: a conversation of its own with an answer that calls code mode, whose
 * program calls the engine, and the task of that call. A host can refuse a direct call of a tool to a model, but not
 * one through code mode.
 */
async function createCall(
	tx: Tx,
	{ durable: { AssistantEntry, ToolTask, configure } }: Host,
	key: string,
	cwd: string,
): Promise<TaskId> {
	const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
	const code = `await tools.${TOOLS.run}(${JSON.stringify({ run: key })});`;
	const none = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

	const assistant = await tx.appendEntry(AssistantEntry, conversation.id, {
		model: [
			{
				role: "assistant",
				content: [{ type: "toolCall", id: "run", name: "codemode", arguments: { code } }],
				api: "workflows",
				provider: "workflows",
				model: "engine",
				usage: { ...none, totalTokens: 0, cost: { ...none, total: 0 } },
				stopReason: "toolUse",
				timestamp: Date.now(),
			},
		],
	});

	await configure(tx, conversation.id, { cwd });

	return tx.createTask(
		ToolTask,
		{ kind: "model", assistant: assistant.id, callId: "run" },
		{ ownership: { kind: "conversation" }, conversationId: conversation.id, background: true },
	);
}

/** Resolves when the run ends or asks a question, or after `ms` milliseconds. */
async function waitWhileRunning(
	{ Run }: Records,
	harness: Harness,
	key: string,
	ms: number,
	parent: Context,
): Promise<void> {
	const { context, cancel } = cancellable(parent);
	const changed = Promise.withResolvers<void>();

	const look = (run: Readonly<RunRecord>) => {
		if (run.end !== undefined || run.question !== undefined) changed.resolve();
	};

	const observation = await harness.observeDoc(
		Run,
		key,
		{
			advance(call) {
				if (call.kind === "value") look(call.value);
			},
			end: () => changed.resolve(),
		},
		context,
	);

	if (observation === undefined) return;
	look(observation.value);
	const timer = setTimeout(changed.resolve, ms);

	try {
		await Promise.race([changed.promise, harness.waitForTask(taskOf(observation.value), context)]);
	} finally {
		clearTimeout(timer);
		observation.detach();
		cancel();
	}
}

function cancellable(parent: Context): { readonly context: Context; readonly cancel: () => void } {
	const stop = new AbortController();
	const signals = parent.abortSignal === undefined ? [stop.signal] : [parent.abortSignal, stop.signal];

	return { context: withSignal(parent, AbortSignal.any(signals)), cancel: () => stop.abort() };
}
