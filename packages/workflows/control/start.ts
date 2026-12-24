// The start of a run that a person or an agent asks for. A key that has a run gives that run.
import { isAbsolute } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { Harness, TaskId, Tx } from "@earendil-works/pi-durable";
import { mergeRoles } from "../config.ts";
import { discardClone } from "../git/worktree.ts";
import type { Host } from "../host.ts";
import { found, reach, realFolder } from "../machine/machine.ts";
import { createRun } from "../run/create.ts";
import { addRun, type Records, type RunRecord } from "../run/record.ts";
import { loadBundle } from "../script/bundle.ts";
import { TOOLS } from "../steps/call.ts";
import { toObject } from "../text.ts";
import type { StartRequest } from "../verbs.ts";

/** Makes the run of `request` in the store, unless its key has one, and lets the harness go on with it. */
export async function startRun(
	host: Host,
	records: Records,
	request: StartRequest,
	harness: Harness,
	context: Context,
): Promise<void> {
	const { key, cwd } = request;

	if (!isAbsolute(cwd)) throw new Error(`cwd must be an absolute path: ${cwd}`);

	const exists = async () => {
		const run = await harness.snapshot(records.Run, key, context);

		if (run !== undefined) await checkFolder(host, key, run, cwd, context);

		return run !== undefined;
	};

	if (await exists()) return;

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
