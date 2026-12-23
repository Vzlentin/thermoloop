// The session that a run lives in. A session cannot have a key, so one object starts and removes all runs, and those of
// one key one after the other: a start that is refused removes only a session that no other start uses.
import { join } from "node:path";
import {
	awaitWithContext,
	callerKeyOf,
	invalid,
	method,
	obj,
	opt,
	type Reference,
	SessionId,
	Source,
	type Static,
	sessionOf,
	str,
	until,
	withCancel,
	Workspace,
	WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, OneThing, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, type MachineHost, type MachineKeep } from "@earendil-works/pi-roam/v1/server/environments";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type Config, readConfig, roleOf } from "../workflows/config.ts";
import { type Reach, valueOf } from "../workflows/machine.ts";
import { messageOf } from "../workflows/text.ts";
import type { StartRequest } from "../workflows/verbs.ts";
import { again } from "./again.ts";
import { changeOf, LOOK_MS, RunRoom, SessionRuns, StartInput, schemasOf } from "./contract.ts";
import { refusals } from "./messages.ts";
import { thermoloopPlugin } from "./plugin.ts";
import type { RootCtx, ServerHost } from "./principal.ts";
import { RunStore } from "./store.ts";

const Home = obj({
	/** The session or the place that the run starts from. */
	from: WorkspaceId,
	by: Source,
	model: opt(ModelChoice),
	/** The machine that the run works on. Left out for the one that the sessions of the place start on. */
	machine: opt(MachineId),
});

export const RunHomes = thermoloopPlugin.local("run-homes", {
	version: 1,
	params: {},
	members: {
		/** Starts the run in the session of its key, which is a new one for a new key. A refused run leaves no session. */
		start: method(obj({ request: StartInput, home: Home }), schemasOf("start").output),
		/** Lands the branch that the run `key` left, on its machine. */
		land: method(obj({ key: str(), by: Source })),
		/** Asks the session of the run `key` how the run is, so that the index has it. */
		hear: method(obj({ key: str() })),
		/** Removes the run `key`, which ended, with its lands. A run that still has something to do stays whole. */
		remove: method(obj({ key: str() })),
	},
});

export function serveRunHomes(host: ServerHost): void {
	host.serve(RunHomes, (_params, self) => {
		const store = self.get(RunStore, {});
		const runtime = self.registry(ServerRuntime);
		const connections = self.registry(MachineConnections);
		/** The last work of each key, and of each place that gets a room, that goes on now. */
		const keys: Turns = new Map();
		const places: Turns = new Map();

		const asServer = <T>(call: (root: RootCtx) => Promise<T>, ctx: RootCtx) => runtime.value.host.root(call, ctx);

		const callSession = <T>(
			session: SessionId,
			call: (runs: Reference<typeof SessionRuns>, root: RootCtx) => Promise<T>,
			ctx: RootCtx,
		) => asServer(async (root) => call(await root.get(SessionRuns, { session }), root), ctx);

		/** The room of `place`, which is a new one for its first run. */
		const roomOf = (place: WorkspaceId, root: RootCtx): Promise<WorkspaceId> =>
			inTurn(places, place, async () => {
				const { children } = await root.get(Workspace, { workspace: place });
				const known = (await until(children, () => true, root)).rows.find(({ kind }) => kind === RunRoom.name);

				if (known !== undefined) return known.workspace;
				const by = { kind: "plugin", plugin: thermoloopPlugin.name } as const;
				const asked = { workspace: place, name: "Runs", input: {}, by };

				return (await makeWorkspace(await root.get(Things, {}), RunRoom, asked, root)).workspace;
			});

		const make = ({ key, workflow, cwd }: StartRequest, home: Static<typeof Home>, ctx: RootCtx) =>
			asServer(async (root) => {
				const { from, by, model } = home;
				const { place, hidden } = await placeOf(from, root);
				const machine = home.machine ?? (await machineOf(place, root));

				// A machine that is not there is for the session to refuse.
				await machineHost(connections.value, place, machine, root);

				const { workspace } = await makeWorkspace(
					await root.get(Things, {}),
					SessionWorkspace,
					{
						workspace: await roomOf(place, root),
						// The first report of the run gives it the title of the run.
						name: workflow.slice(0, 200),
						input: {
							// The session checks the path on the machine.
							location: { kind: "folder", location: { machine, folder: cwd } },
							...(model === undefined ? {} : { model }),
							...(hidden ? { shared: false } : {}),
						},
						by,
					},
					root,
				);

				const session = sessionOf(workspace);

				// Only the chat of an agent hears from the run.
				await store.claim({ key, session, from: by.kind === "person" ? place : from, home: { place, machine } }, root);

				return session;
			}, ctx);

		/** Pi Roam also tells the index of a session that is gone, so a stop in between leaves nothing. */
		const drop = async (session: SessionId, ctx: RootCtx) => {
			await asServer(async (root) => {
				const { parent } = (await root.get(Workspace, { workspace: session })).info.value;

				if (parent === null) return;
				// The server has every tick.
				await withTicks(await root.get(Workspace, { workspace: parent }), "move")!.removeWorkspace(
					{ workspace: session },
					root,
				);
			}, ctx);
			await store.forget({ session }, ctx);
		};

		const start = async (request: StartRequest, home: Static<typeof Home>, ctx: RootCtx) => {
			const session = (await store.sessionOf({ key: request.key }, ctx)) ?? (await make(request, home, ctx));

			const started = await callSession(session, (runs, root) => runs.start({ request }, root), ctx);

			if (started.kind === "started") return started.run;

			if (started.empty) await drop(session, ctx);
			throw invalid("args", started.why);
		};

		/** The machine of a run in `session`, where its land works, and the model that this land needs beside the config. */
		const landingOn = (
			{ session, machine: known }: { readonly session: SessionId; readonly machine?: MachineId },
			repository: string,
			ctx: RootCtx,
		): Promise<Pick<Static<typeof Home>, "machine" | "model">> =>
			asServer(async (root) => {
				const { place } = await placeOf(session, root);
				const machine = known ?? (await machineOf(place, root));
				const at = await reachOf(connections.value, place, machine, root);

				// A machine that is not there is for the session to refuse.
				if (at === undefined) return { machine };

				const config = await readConfig(at, join(repository, ".workflows")).catch((error: unknown) => {
					root.abortSignal?.throwIfAborted();
					throw invalid("args", messageOf(error));
				});

				return { machine, ...(await modelFor(config, "land", place, root)) };
			}, ctx);

		return {
			start: ({ request, home }, ctx) => inTurn(keys, request.key, () => start(request, home, ctx)),
			// In the turn of the run too, so that a delete of the run sees the land.
			land: ({ key, by }, ctx) =>
				inTurn(keys, key, async () => {
					const run = await store.find({ key }, ctx);
					const change = changeOf(run?.view?.result);

					if (run === null || change === undefined) throw invalid("args", `the run ${key} left no branch`);
					const { branch, repository } = change;
					const landing = await landingOn(run, repository, ctx);
					const land = await store.nextLand({ run: key }, ctx);
					const request = { key: land, workflow: "land", args: { branch }, cwd: repository };
					const home = { from: run.session, by, ...landing };

					await inTurn(keys, land, () => start(request, home, ctx));

					return null;
				}),
			hear: async ({ key }, ctx) => {
				const session = await store.sessionOf({ key }, ctx);

				if (session !== null) {
					await again(() => callSession(session, (runs, root) => runs.show({ key }, root), ctx), ctx);
				}

				return null;
			},
			remove: ({ key }, ctx) =>
				inTurn(keys, key, async () => {
					const run = await store.find({ key }, ctx);

					if (run === null) return null;
					const gone = [...(await store.landsOf({ run: key }, ctx)), { key, session: run.session }];

					for (const each of gone) {
						await callSession(each.session, (runs, root) => runs.clean({ key: each.key }, root), ctx);
					}

					for (const { session } of gone) await drop(session, ctx);

					return null;
				}),
		};
	});
}

export type Turns = Map<string, Promise<unknown>>;

/** Does `work` after the last work of `key` in `turns`, also when that one failed. */
export async function inTurn<T>(turns: Turns, key: string, work: () => Promise<T>): Promise<T> {
	const turn = (turns.get(key) ?? Promise.resolve()).then(work, work);

	turns.set(key, turn);

	try {
		return await turn;
	} finally {
		if (turns.get(key) === turn) turns.delete(key);
	}
}

/** The project or place that a run from `from` goes to, and whether its session is private as the one it comes from. */
async function placeOf(
	from: WorkspaceId,
	root: RootCtx,
): Promise<{ readonly place: WorkspaceId; readonly hidden: boolean }> {
	const info = (await root.get(Workspace, { workspace: from })).info.value;

	if (info.kind !== SessionWorkspace.name) return { place: from, hidden: false };

	if (info.parent === null) throw invalid("args", `thermoloop: the session ${from} has no place`);
	const above = (await root.get(Workspace, { workspace: info.parent })).info.value;
	const place = above.kind === RunRoom.name ? above.parent : null;

	return { place: place ?? info.parent, hidden: info.present && info.private };
}

/** The machine that the sessions of `place` start on. */
async function machineOf(place: WorkspaceId, root: RootCtx): Promise<MachineId> {
	const { location } = await nearestDefaults(place, root);

	if (location !== null) return location.kind === "folder" ? location.location.machine : location.machine;

	// SAFETY: this device is a machine.
	return (await root.get(OneThing, { kind: ThisDevice.name })).thing.value as MachineId;
}

/**
 * The model for the session of a run in `place` when neither `config` nor the settings give the agents of `role` one. It
 * is the one that a new chat there gets: the first on offer, by the rule of `firstOffered`, which Pi Roam has only for
 * pages. Refuses when no model is on offer.
 */
export async function modelFor(
	config: Config,
	role: string,
	place: WorkspaceId,
	root: RootCtx,
): Promise<{ readonly model?: ModelChoice }> {
	if (roleOf(config.roles ?? {}, role).model !== undefined) return {};

	if ((await nearestDefaults(place, root)).model !== null) return {};
	const models = await root.get(SessionModels, { workspace: place, agents: "new" });

	await until(models.complete, (complete) => complete, root);
	const rows = (await withTicks(models, "worker")?.list({}, root)) ?? [];
	// The nearest provider is the last one.
	const row = rows.findLast((each) => each.models.length > 0);
	const first = row?.models[0];

	if (row === undefined || first === undefined) throw invalid("args", refusals.noModel);

	return { model: { provider: row.provider, model: first.model, thinking: "medium" } };
}

/** What reads the files of the workflows on `machine`, or undefined when the machine is not there. */
export async function reachOf(
	connections: MachineKeep,
	workspace: WorkspaceId,
	machine: MachineId,
	root: RootCtx,
): Promise<Omit<Reach, "runsDir"> | undefined> {
	const host = await machineHost(connections, workspace, machine, root);

	if (host === undefined) return undefined;
	// The home that the run gets, which reads the config there too.
	const home = valueOf(await host.env.absolutePath("~", root));

	// SAFETY: the workflows and Pi Roam each have a copy of the same types.
	return { env: host.env, configDir: join(home, ".config", "workflows"), context: root } as unknown as Omit<
		Reach,
		"runsDir"
	>;
}

/** The host of `machine`, or undefined when the machine is not there. Refuses when the machine does not answer. */
async function machineHost(
	connections: MachineKeep,
	workspace: WorkspaceId,
	machine: MachineId,
	root: RootCtx,
): Promise<MachineHost | undefined> {
	const things = await root.get(Things, {});
	const asked = { workspace, thing: machine, callerKey: callerKeyOf({ kind: "server" }) };
	const known = await things.answerOf(asked, root);

	if (known === null) return undefined;
	const { context, cancel } = withCancel(root);
	const timer = setTimeout(cancel, LOOK_MS);

	try {
		const host = await connections.reach(machine, known.kind, context);
		// The host can be one of a connection that is lost: only a look at a file tells, and on a silent link it does not
		// end with the context.
		const look = host && (await awaitWithContext(host.env.fileInfo(host.home, context), context));

		if (look?.ok === false) throw look.error;

		return host;
	} catch (error) {
		root.abortSignal?.throwIfAborted();
		const late = context.abortSignal?.aborted === true;
		const why = late ? `no answer in ${LOOK_MS / 1000} seconds` : messageOf(error);

		throw invalid("args", `the machine ${known.name} does not answer: ${why}`);
	} finally {
		clearTimeout(timer);
		cancel();
	}
}
