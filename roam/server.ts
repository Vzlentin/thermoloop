// The plugin on the server: a session for each run, the index of the runs, and the verbs, which go to the session of
// the run.
import {
	allow,
	checkValue,
	constant,
	defineFacet,
	deny,
	invalid,
	type Reference,
	type Source,
} from "@earendil-works/p4/v1";
import { switchesValue } from "@earendil-works/p4/v1/harness";
import { admitOwner, ServerRuntime, serveRequestTypes } from "@earendil-works/p4/v1/server";
import { serveToolSwitches } from "@earendil-works/p4/v1/server/harness";
import { SessionRemoved } from "@earendil-works/p4/v1/server/sessions";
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
				start: async ({ request, model }, ctx) => {
					const problem = checkValue(schemasOf("start").input, request);

					if (problem !== undefined) throw invalid("args", `start: ${problem}`);
					const { key, workflow, cwd } = request;

					const { session, made } = await homes.take(
						{
							key,
							from: workspace,
							name: `${workflow}: ${key}`,
							cwd: cwd as never,
							by: makerOf(principal),
							...(model === undefined ? {} : { model }),
						},
						ctx,
					);

					const started = await inSession(key, (runs, root) => runs.start({ request }, root), ctx);

					if (started.kind === "started") return started.run;

					if (made) await homes.drop({ session }, ctx);
					throw invalid("args", started.why);
				},
				list: (input, ctx) => store.list(input, ctx),
				show: (input, ctx) => inSession(input.key, (runs, root) => runs.show(input, root), ctx),
				answer: (input, ctx) => inSession(input.key, (runs, root) => runs.answer(input, root), ctx),
				stop: (input, ctx) => inSession(input.key, (runs, root) => runs.stop(input, root), ctx),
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
