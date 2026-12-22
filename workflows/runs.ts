// The verbs over the record of the runs.
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { type Context, withCancel } from "@earendil-works/chord/context";
import type { Harness, TaskId, Tx } from "@earendil-works/pi-durable";
import { checkPrompts, loadBundle } from "./bundle.ts";
import type { Host } from "./host.ts";
import { readMeta } from "./meta.ts";
import { placeRoot } from "./place.ts";
import { addRun, detailOf, type Records, type RunRecord, readRun, taskOf, viewOf } from "./record.ts";
import { TOOLS } from "./steps.ts";
import { toJson } from "./text.ts";
import type { StartRequest, Verbs } from "./verbs.ts";

export function verbsOf(host: Host, records: Records): Verbs {
	const view = async (harness: Harness, key: string, context: Context) =>
		viewOf(harness, key, await readRun(records, harness, key, context), context);

	return {
		async start(request, harness, context) {
			const { key, cwd } = request;

			if ((await harness.snapshot(records.Run, key, context)) === undefined) {
				const { bundle, run } = await load(host, request);

				await harness.commit(async (tx) => {
					const added = await addRun(tx, records, key, run, () => createCall(tx, host, key, cwd));

					if (added) await tx.doc(records.Bundle, key, bundle);
				}, context);
				harness.resume();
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

/** Reads and checks everything that a new run needs. */
async function load({ kitDir, configDir, runsDir }: Host, { key, workflow, script, args = {}, cwd }: StartRequest) {
	if (!isAbsolute(cwd)) throw new Error(`cwd must be an absolute path: ${cwd}`);

	if (!(await stat(cwd).catch(() => undefined))?.isDirectory()) throw new Error(`cwd is not a folder: ${cwd}`);
	const bundle = await loadBundle(kitDir, configDir, cwd);
	const source = script ?? (Object.hasOwn(bundle.scripts, workflow) ? bundle.scripts[workflow] : undefined);

	if (source === undefined) throw new Error(`no workflow ${workflow}`);
	checkPrompts(source, workflow, bundle.prompts);
	const meta = await readMeta(source, workflow);
	const given = Object.fromEntries(Object.entries(args).map(([name, value]) => [name, toJson(value)]));

	const run: Omit<RunRecord, "owner"> = {
		...(await placeRoot({ workflow, meta, args: given, cwd, key, runsDir })),
		workflow,
		source,
		root: key,
		prompts: {},
		startedAt: Date.now(),
		steps: [],
		log: [],
	};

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
	const { context, cancel } = withCancel(parent);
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
