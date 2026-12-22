// The verbs over the record of the runs.
import { stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { Harness, TaskId, Tx } from "@earendil-works/pi-durable";
import { loadBundle } from "./bundle.ts";
import { TOOLS } from "./call.ts";
import { mergeRoles } from "./config.ts";
import { createRun } from "./create.ts";
import type { Host } from "./host.ts";
import { addRun, detailOf, type Records, type RunRecord, readRun, taskOf, viewOf } from "./record.ts";
import { toObject } from "./text.ts";
import type { StartRequest, Verbs } from "./verbs.ts";
import { discardClone } from "./worktree.ts";

export function verbsOf(host: Host, records: Records): Verbs {
	const view = async (harness: Harness, key: string, context: Context) =>
		viewOf(harness, key, await readRun(records, harness, key, context), context);

	return {
		async start(request, harness, context) {
			const { key, cwd } = request;

			const exists = async () => {
				const run = await harness.snapshot(records.Run, key, context);

				if (run !== undefined) checkFolder(key, run, cwd);

				return run !== undefined;
			};

			if (await exists()) return view(harness, key, context);

			try {
				const { bundle, run } = await load(host, request);

				const added = await harness.commit(async (tx) => {
					const isNew = await addRun(tx, records, key, run, () => createCall(tx, host, key, cwd));

					if (isNew) await tx.doc(records.Bundle, key, bundle);

					return isNew;
				}, context);

				if (!added && run.worktree !== undefined) await discardClone(run.worktree);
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

			return detailOf(harness, key, await readRun(records, harness, key, context), context);
		},

		async answer({ key, question, text }, harness, context) {
			await readRun(records, harness, key, context);

			await harness.commit(async (tx) => {
				const run = await tx.doc(records.Run, key, null);
				const open = run.question;

				if (open?.id !== question) throw new Error(`question ${question} of run ${key} is not open`);
				const sent = await tx.signal(open.task, records.Answer, "answer", { text });

				if (sent !== "delivered") throw new Error(`question ${question} of run ${key} takes no answer: ${sent}`);
				delete run.question;
			}, context);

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
function checkFolder(key: string, { startedIn }: Readonly<RunRecord>, cwd: string): void {
	if (resolve(startedIn) !== resolve(cwd))
		throw new Error(`the key ${key} belongs to a run of ${startedIn}: take another key`);
}

/** The bundle and the record of a new run. */
async function load(host: Host, { key, workflow, script, args = {}, cwd, roles, caller }: StartRequest) {
	if (!isAbsolute(cwd)) throw new Error(`cwd must be an absolute path: ${cwd}`);

	if (!(await stat(cwd).catch(() => undefined))?.isDirectory()) throw new Error(`cwd is not a folder: ${cwd}`);
	const bundle = await loadBundle(host.kitDir, host.configDir, cwd);

	if (roles !== undefined) bundle.config.roles = mergeRoles(roles, bundle.config.roles ?? {});

	if (caller !== undefined) bundle.caller = caller;

	const run = await createRun(host, bundle, {
		key,
		workflow,
		...(script === undefined ? {} : { script }),
		args: toObject(args),
		cwd,
		startedAt: Date.now(),
	});

	return { bundle, run };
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

/** Chord's `withCancel`, by hand: shared code imports only types from Chord, because a host brings its own copy. */
function cancellable(parent: Context): { readonly context: Context; readonly cancel: () => void } {
	const stop = new AbortController();
	const signals = parent.abortSignal === undefined ? [stop.signal] : [parent.abortSignal, stop.signal];

	return {
		context: {
			abortSignal: AbortSignal.any(signals),
			telemetry: parent.telemetry,
			value: (key) => parent.value(key),
			toString: () => String(parent),
		},
		cancel: () => stop.abort(),
	};
}
