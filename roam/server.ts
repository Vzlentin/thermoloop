// The plugin on the server: a session for each run, the index of the runs, and the verbs, which go to the session of
// the run.
import {
	allow,
	checkValue,
	constant,
	defineFacet,
	deny,
	forbidden,
	invalid,
	type Reference,
	type Source,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { admitOwner, OneThing, ServerRuntime, serveRequestTypes } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { RunIndex, RunQuestion, Runs, SessionRuns, schemasOf, VERB_SWITCHES, WorkflowsKind } from "./contract.ts";
import { RunHomes, serveRunHomes } from "./homes.ts";
import { thermoloopPlugin } from "./plugin.ts";
import type { Principal, RootCtx } from "./principal.ts";
import { RunStore, serveRunStore } from "./store.ts";

const Switches = thermoloopPlugin.thingValue(WorkflowsKind, "switches", switchesValue(VERB_SWITCHES));

export default defineFacet((host, self) => {
	serveToolSwitches(host, WorkflowsKind, VERB_SWITCHES, Switches);
	serveRequestTypes(self, [RunQuestion]);
	serveRunStore(host);
	serveRunHomes(host);

	self.contribute(SessionRemoved, async (session, ctx) => {
		await (await ctx.get(RunStore, {})).forget({ session }, ctx);
	});

	host.serve(
		RunIndex,
		({ session }, _principal, _admitted, serving) => {
			const store = serving.get(RunStore, {});

			return { report: ({ runs }, ctx) => store.report({ session, runs }, ctx) };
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

			return {
				start: async ({ request, model, shell }, ctx) => {
					const problem = checkValue(schemasOf("start").input, request);

					if (problem !== undefined) throw invalid("args", `start: ${problem}`);

					if (principal.kind === "worker") {
						const { thing: machine } = await ctx.get(OneThing, { kind: ThisDevice.name });

						// A run gives its commands to whoever starts it.
						if (shell === undefined || shell !== machine.value) {
							throw forbidden(
								"a run works on the machine of the server, and you have no bash on that machine: ask a person to start it",
							);
						}
					}

					return homes.start(
						{ request, home: { from: workspace, by: makerOf(principal), ...(model === undefined ? {} : { model }) } },
						ctx,
					);
				},
				list: (input, ctx) => store.list(input, ctx),
				show: (input, ctx) => inSession(input.key, (runs, root) => runs.show(input, root), ctx),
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
				sessionOf: (input, ctx) => store.sessionOf(input, ctx),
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

/** A person is the maker of the session and its Admin. For an agent the plugin makes it: agents may start runs freely. */
function makerOf(principal: Principal): Source {
	return principal.kind === "person"
		? { kind: "person", person: principal.person }
		: { kind: "plugin", plugin: thermoloopPlugin.name };
}
