// The plugin on the worker of a session: the workflows in its harness, the agent tools of the runs and of the board, the
// verbs for the server, and the reports for the index of the runs.
import {
	allow,
	type Context,
	constant,
	contribute,
	defineFacet,
	deny,
	reportError,
	until,
	untilAborted,
} from "@earendil-works/pi-roam/v1";
import { CODEMODE_TOOL_NAME, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { MachineUploads } from "@earendil-works/pi-roam/v1/worker/environments";
import {
	HarnessPlugins,
	HeldThings,
	type OpenHarness,
	SessionHarness,
	SessionSettings,
	switchedTools,
	switchesTools,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import type { RunView } from "../workflows/verbs.ts";
import { BoardKind, RunIndex, SessionRuns, VERB_SWITCHES, WorkflowsKind } from "./contract.ts";
import { type Flows, flowsOf } from "./flows.ts";
import { thermoloopPlugin } from "./plugin.ts";
import { type Reports, reportRuns } from "./reports.ts";
import type { Sources } from "./sources.ts";
import { addsCard, DESCRIPTION, verbTools } from "./tools.ts";

/** The workflows of this worker, and the reports of its open harness. */
type Installed = { readonly flows: Flows; readonly reports: Reports; readonly open: OpenHarness };

/** Undefined while the harness is not open. */
const InstalledRuns = thermoloopPlugin.registry<Installed | undefined, Installed | undefined>("installed", {
	version: 1,
});

export default defineFacet((host, self) => {
	switchesTools(self, WorkflowsKind, { description: DESCRIPTION, names: VERB_SWITCHES, seed: "Workflows" });
	thingHarness(self, BoardKind, ([board]) => addsCard(board));
	host.serve(InstalledRuns, { compose: (table) => table[0]?.value });

	contribute(host, thermoloopPlugin.id("runs"), (part) => {
		const sources: Sources = {
			runtime: part.registry(WorkerRuntime),
			harness: part.registry(SessionHarness),
			settings: part.registry(SessionSettings),
			held: part.registry(HeldThings),
			uploads: part.registry(MachineUploads),
		};

		const flows = flowsOf(sources);
		const installed = part.writable<Installed | undefined>(undefined);

		part.contribute(HarnessPlugins, [flows.extension]);
		part.contribute(InstalledRuns, installed);
		switchedTools(part, WorkflowsKind, verbTools(sources));

		part.onLive(async (ctx) => {
			const open = await until(sources.harness, (now) => now !== undefined, ctx);

			if (open === undefined) return;
			const { host: worker, session } = sources.runtime.value;

			const reports = reportRuns(
				open.durable,
				flows.verbs,
				(runs) =>
					worker.root(async (root) => {
						await (await root.get(RunIndex, { session })).report({ runs }, root);
					}, ctx),
				ctx,
			);

			installed.set({ flows, reports, open });

			try {
				// A signal makes the harness work on, and then an agent needs its model and its tools.
				await open.ready(ctx);

				await worker
					.root((root) => flows.recheckQuestions(open.durable, root), ctx)
					.catch((error: unknown) => {
						ctx.abortSignal?.throwIfAborted();
						reportError("thermoloop: check the open questions", error, ctx);
					});
				await untilAborted(ctx);
			} finally {
				installed.set(undefined);
			}
		});
	});

	host.serve(
		SessionRuns,
		(_params, _principal, _admitted, serving) => {
			const runs = serving.registry(InstalledRuns);

			const installed = async (ctx: Context): Promise<Installed> => {
				const now = await until(runs, (value) => value !== undefined, ctx);

				if (now === undefined) throw new Error("the harness of this session is not open");

				// A verb can make the harness work on, and then an agent needs its model and its tools.
				await now.open.ready(ctx);

				return now;
			};

			/** Calls a verb. The index has what the answer tells before the caller has it. */
			const call = async <T>(verb: (now: Installed) => Promise<T>, ctx: Context): Promise<T> => {
				const now = await installed(ctx);
				const answer = await verb(now);

				await now.reports.flush();

				return answer;
			};

			return {
				start: ({ request }, ctx) =>
					call(async ({ flows, open }) => {
						const refused = async (why: string) => {
							const runs = await flows.verbs.list({ limit: 1 }, open.durable, ctx);

							return { kind: "refused" as const, why, empty: runs.length === 0 };
						};

						const missing = await missingTools(flows, open, ctx);

						if (missing.length > 0) return refused(`the session of the run has no tool ${missing.join(", ")}`);

						let run: RunView;

						try {
							run = await flows.verbs.start(request, open.durable, ctx);
						} catch (error) {
							ctx.abortSignal?.throwIfAborted();

							return refused(error instanceof Error ? error.message : String(error));
						}

						return { kind: "started" as const, run };
					}, ctx),
				show: (input, ctx) => call(({ flows, open }) => flows.verbs.show(input, open.durable, ctx), ctx),
				answer: (input, ctx) => call(({ flows, open }) => flows.verbs.answer(input, open.durable, ctx), ctx),
				stop: (input, ctx) => call(({ flows, open }) => flows.verbs.stop(input, open.durable, ctx), ctx),
				asked: ({ key }, ctx) => call(({ flows, open }) => flows.asked(key, open.durable, ctx), ctx),
				change: ({ key, land }, ctx) => call(({ flows, open }) => flows.change(key, land, open.durable, ctx), ctx),
				patch: ({ key, path, land }, ctx) =>
					call(({ flows, open }) => flows.patch(key, path, land, open.durable, ctx), ctx),
				requestOf: ({ key, question }, ctx) =>
					call(({ flows, open }) => flows.requestOf({ run: key, id: question }, open.durable, ctx), ctx),
				clean: ({ key }, ctx) => call(({ flows, open }) => flows.clean(key, open.durable, ctx), ctx),
			};
		},
		{
			// The server decided whom it acts for.
			admit: (_params, principal) =>
				constant(
					principal.kind === "server" ? allow({}) : deny("thermoloop: only the server reaches the runs of a session"),
				),
		},
	);
});

/** The tools that a run needs and that the session does not have. The wait for a session ends also when it is not ready. */
async function missingTools({ extension }: Flows, { durable }: OpenHarness, context: Context): Promise<string[]> {
	const { tools, callable } = await (await durable.root(context)).agent(context);
	const has = new Set([...tools, ...callable].map(({ name }) => name));

	return [CODEMODE_TOOL_NAME, ...(extension.tools ?? []).map(({ name }) => name)].filter((name) => !has.has(name));
}
