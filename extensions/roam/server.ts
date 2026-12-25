// The plugin on the server: a session for each run, the index of the runs, the board, and the verbs, which go to the
// session of the run.
import {
	allow,
	checkValue,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	invalid,
	type Reference,
	Request,
	type SessionId,
	type Source,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import {
	admitOwner,
	callerOfPrincipal,
	ServerRuntime,
	serveRequestTypes,
	Things,
	thingServer,
	workspaceServer,
} from "@earendil-works/pi-roam/v1/server";
import { machineAnswer, machineAvailable } from "@earendil-works/pi-roam/v1/server/environments";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import {
	BoardKind,
	type Card,
	RunIndex,
	RunQuestion,
	RunRoom,
	Runs,
	RunsKind,
	SessionRuns,
	schemasOf,
	VERB_SWITCHES,
	WorkflowsKind,
} from "./contract.ts";
import { thermoloopPlugin } from "./plugin.ts";
import type { Principal, RootCtx } from "./principal.ts";
import { again } from "./server/again.ts";
import { BoardWork, serveBoardWork } from "./server/board.ts";
import { RunHomes, serveRunHomes } from "./server/homes.ts";
import { listOf } from "./server/run-list.ts";
import { RunStore, serveRunStore } from "./server/store.ts";

const Switches = thermoloopPlugin.thingValue(WorkflowsKind, "switches", switchesValue(VERB_SWITCHES));

/** The rows of a live query, all of them. */
const ALL = { first: 100_000 };

export default defineFacet((host, self) => {
	serveToolSwitches(host, WorkflowsKind, VERB_SWITCHES, Switches);
	serveRequestTypes(self, [RunQuestion]);
	serveRunStore(host);
	serveRunHomes(host);
	serveBoardWork(host);
	workspaceServer(host, RunRoom, {});
	thingServer(host, RunsKind, {
		implement: ({ self: thing }) => {
			const work = thing.get(BoardWork, {});

			return {
				runs: () => {
					const { lines, homes, landings, chats } = thing.get(RunStore, {});

					return thing.derive(
						[
							thing.liveQuery(lines.newest, {}, ALL),
							thing.liveQuery(homes.all, {}, ALL),
							thing.liveQuery(landings.all, {}, ALL),
							thing.liveQuery(chats.all, {}, ALL),
						],
						([runs, places, lands, from]) =>
							listOf(
								runs.rows.filter((line) => line !== null),
								places.rows,
								lands.rows,
								from.rows,
							),
					);
				},
				workflows: (input, ctx) => work.workflows(input, ctx),
				start: (input, ctx) => work.run(input, ctx),
			};
		},
	});

	thingServer(host, BoardKind, {
		implement: ({ self: thing }) => {
			const store = thing.get(RunStore, {});
			const work = thing.get(BoardWork, {});

			const checkProject = async ({ project }: Pick<Card, "project">, ctx: RootCtx) => {
				if (project !== undefined) await work.checkProject({ project }, ctx);
			};

			return {
				cards: () => thing.derive([thing.liveQuery(store.cards.all, {}, ALL)], ([{ rows }]) => rows),
				add: async (input, ctx) => {
					await checkProject(input, ctx);

					return store.add(input, ctx);
				},
				edit: async (input, ctx) => {
					await checkProject(input, ctx);

					return store.edit(input, ctx);
				},
				move: (input, ctx) => store.move(input, ctx),
				remove: (input, ctx) => store.remove(input, ctx),
				workflows: (input, ctx) => work.workflows(input, ctx),
				start: (input, ctx) => work.start(input, ctx),
				land: (input, ctx) => work.land(input, ctx),
				list: async (_input, ctx) => work.cardsFor({ session: agentsOf(ctx) }, ctx),
				update: async (update, ctx) => work.follow({ session: agentsOf(ctx), update }, ctx),
				ask: async (asked, ctx) => work.ask({ session: agentsOf(ctx), asked }, ctx),
			};
		},
	});

	contribute(host, thermoloopPlugin.id("settle"), (part) => {
		part.onLive(async (ctx) => {
			await (await ctx.get(BoardWork, {})).settle({}, ctx);
		});
	});

	self.contribute(SessionRemoved, async (session, ctx) => {
		await (await ctx.get(RunStore, {})).forget({ session }, ctx);
	});

	host.serve(
		RunIndex,
		({ session }, _principal, _admitted, serving) => {
			const store = serving.get(RunStore, {});

			return {
				report: ({ runs }, ctx) => store.report({ session, runs }, ctx),
				isHeld: (asked, ctx) => store.isHeld(asked, ctx),
				toPerson: (asked, ctx) => store.toPerson(asked, ctx),
			};
		},
		{
			admit: ({ session }, principal) =>
				constant(
					principal.kind === "worker" && principal.session === session
						? allow({})
						: deny("thermoloop: only a session reports its runs"),
				),
		},
	);

	host.serve(
		Runs,
		({ workspace }, principal, _admitted, serving) => {
			const runtime = serving.registry(ServerRuntime);
			const store = serving.get(RunStore, {});
			const homes = serving.get(RunHomes, {});

			/** Calls the session of the run `key`, as the server. */
			const inSession = async <T>(
				key: string,
				call: (runs: Reference<typeof SessionRuns>, root: RootCtx) => Promise<T>,
				ctx: RootCtx,
			): Promise<T> => {
				const session = await store.sessionOf({ key }, ctx);

				if (session === null) throw invalid("args", `no run ${key}`);

				return runtime.value.host.root(async (root) => call(await root.get(SessionRuns, { session }), root), ctx);
			};

			/** Reads from that session. A read is safe to do twice. */
			const readIn = <T>(
				key: string,
				read: (runs: Reference<typeof SessionRuns>, root: RootCtx) => Promise<T>,
				ctx: RootCtx,
			) => again(() => inSession(key, read, ctx), ctx);

			/** A person alone decides these: an agent can ask him, or give his answer with the verb. */
			const forPeople = () => {
				if (principal.kind === "worker")
					throw forbidden("thermoloop: only a person can do this, on the page of the run");
			};

			return {
				start: async ({ request, model, shell }, ctx) => {
					const problem = checkValue(schemasOf("start").input, request);

					if (problem !== undefined) throw invalid("args", `start: ${problem}`);

					const machine = principal.kind === "worker" ? await workplaceOf(principal, workspace, shell, ctx) : undefined;

					const home = {
						from: workspace,
						by: makerOf(principal),
						...(model === undefined ? {} : { model }),
						...(machine === undefined ? {} : { machine }),
					};

					return homes.start({ request, home }, ctx);
				},
				list: (input, ctx) => store.list(input, ctx),
				show: (input, ctx) => readIn(input.key, (runs, root) => runs.show(input, root), ctx),
				answer: async (input, ctx) => {
					if (
						principal.kind === "worker" &&
						(await store.isWithin({ key: input.key, session: principal.session }, ctx))
					) {
						throw forbidden(
							`the question of run ${input.key} is for a person: an agent of the run cannot answer it, nor one of a run above or below it`,
						);
					}

					return inSession(input.key, (runs, root) => runs.answer(input, root), ctx);
				},
				stop: (input, ctx) => inSession(input.key, (runs, root) => runs.stop(input, root), ctx),
				land: async ({ key }, ctx) => {
					forPeople();

					return homes.land({ key, by: makerOf(principal) }, ctx);
				},
				remove: async (input, ctx) => {
					forPeople();

					return homes.remove(input, ctx);
				},
				decline: async (input, ctx) => {
					forPeople();
					const request = await readIn(input.key, (runs, root) => runs.requestOf(input, root), ctx);

					if (request === null) {
						const held = { ...input, how: "decline" } as const;

						if (await inSession(input.key, (runs, root) => runs.letGo(held, root), ctx)) return null;
						throw invalid("args", "this question is not open");
					}

					const { decline } = await ctx.get(Request, { request });

					if (decline === undefined) throw forbidden("you cannot decline this question");
					await decline({}, ctx);

					return null;
				},
				asked: async (input, ctx) => {
					forPeople();

					return readIn(input.key, (runs, root) => runs.asked(input, root), ctx);
				},
				change: async ({ key }, ctx) => {
					forPeople();
					const land = await store.landFacts({ run: key }, ctx);

					return readIn(key, (runs, root) => runs.change({ key, land }, root), ctx);
				},
				patch: async ({ key, path }, ctx) => {
					forPeople();
					const land = await store.landFacts({ run: key }, ctx);

					return readIn(key, (runs, root) => runs.patch({ key, path, land }, root), ctx);
				},
			};
		},
		{
			// The agents of a session from their own session, and an owner from every place.
			admit: ({ workspace }, principal, admitting) => {
				if (principal.kind !== "worker") return admitOwner({}, principal, admitting);

				return constant(
					principal.session === workspace ? allow({}) : deny("thermoloop: a session starts runs from itself only"),
				);
			},
		},
	);
});

/** The session whose agents call. */
function agentsOf({ principal }: RootCtx): SessionId {
	if (principal?.kind !== "worker") throw forbidden("thermoloop: this is for the agents of a chat");

	return principal.session;
}

/**
 * The machine `shell`, where the bash of the agent that starts a run works. A run gives its commands to whoever starts
 * it, and `shell` is what the worker says, so its agents must hold Work there.
 */
async function workplaceOf(
	principal: Principal,
	session: WorkspaceId,
	shell: string | undefined,
	ctx: RootCtx,
): Promise<MachineId> {
	const caller = callerOfPrincipal(principal);
	// SAFETY: an id that is not the one of a machine has no answer.
	const machine = shell as MachineId | undefined;

	if (
		machine === undefined ||
		!machineAvailable(caller, await machineAnswer(await ctx.get(Things, {}), session, machine, caller, ctx))
	) {
		throw forbidden(
			"a run works on the machine that your bash works on, and you have no bash on that machine: ask a person to start it",
		);
	}

	return machine;
}

/** A person is the maker of the session and its Admin. For an agent the plugin makes it: agents may start runs freely. */
function makerOf(principal: Principal): Source {
	return principal.kind === "person"
		? { kind: "person", person: principal.person }
		: { kind: "plugin", plugin: thermoloopPlugin.name };
}
