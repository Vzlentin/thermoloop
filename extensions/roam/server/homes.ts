// The session that a run lives in. A session cannot have a key, so one object starts and removes all runs, and those of
// one key one after the other: a start that is refused removes only a session that no other start uses.
import { join } from "node:path";
import {
	int,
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
	Workspace,
	WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections } from "@earendil-works/pi-roam/v1/server/environments";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { readConfig } from "../../../packages/workflows/config.ts";
import { changeOf } from "../../../packages/workflows/outcome.ts";
import { messageOf } from "../../../packages/workflows/text.ts";
import type { StartRequest } from "../../../packages/workflows/verbs.ts";
import { RunRoom, SessionRuns, StartInput, schemasOf } from "../contract.ts";
import { thermoloopPlugin } from "../plugin.ts";
import type { RootCtx, ServerHost } from "../principal.ts";
import { again } from "./again.ts";
import { machineHost, machineOf, modelFor, placeOf, reachOf } from "./places.ts";
import { RunStore } from "./store.ts";
import { inTurn, type Turns } from "./turns.ts";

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
		/** Gives the person the open question of the run `key`, which a chat holds. */
		ask: method(obj({ key: str(), question: int() })),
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
			ask: async ({ key, question }, ctx) => {
				const session = await store.sessionOf({ key }, ctx);
				const asked = { key, question, how: "ask" } as const;

				if (session === null || !(await callSession(session, (runs, root) => runs.letGo(asked, root), ctx))) {
					throw invalid("args", "this question is not open, or the person has it already");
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
