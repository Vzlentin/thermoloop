// The session that a run lives in. A session cannot have a key, so one object starts all runs, and the starts of one key
// one after the other: a start that is refused removes only a session that no other start uses.
import {
	invalid,
	method,
	obj,
	opt,
	SessionId,
	Source,
	type Static,
	sessionOf,
	Workspace,
	WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, OneThing, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { RunView, StartRequest } from "../workflows/verbs.ts";
import { SessionRuns, StartInput, schemasOf } from "./contract.ts";
import { thermoloopPlugin } from "./plugin.ts";
import type { RootCtx, ServerHost } from "./principal.ts";
import { RunStore } from "./store.ts";

const Home = obj({
	/** The session or the place that the run starts from. */
	from: WorkspaceId,
	by: Source,
	model: opt(ModelChoice),
});

export const RunHomes = thermoloopPlugin.local("run-homes", {
	version: 1,
	params: {},
	members: {
		/** Starts the run in the session of its key, which is a new one for a new key. A refused run leaves no session. */
		start: method(obj({ request: StartInput, home: Home }), schemasOf("start").output),
	},
});

export function serveRunHomes(host: ServerHost): void {
	host.serve(RunHomes, (_params, self) => {
		const store = self.get(RunStore, {});
		const runtime = self.registry(ServerRuntime);
		/** The last start of each key that has one now. */
		const starts = new Map<string, Promise<RunView>>();

		const asServer = <T>(call: (root: RootCtx) => Promise<T>, ctx: RootCtx) => runtime.value.host.root(call, ctx);

		const make = ({ key, workflow, cwd }: StartRequest, { from, by, model }: Static<typeof Home>, ctx: RootCtx) =>
			asServer(async (root) => {
				const { parent, hidden } = await placeOf(from, root);
				const { thing: machine } = await root.get(OneThing, { kind: ThisDevice.name });

				const { workspace } = await makeWorkspace(
					await root.get(Things, {}),
					SessionWorkspace,
					{
						workspace: parent,
						// The first report of the run gives it the title of the run.
						name: workflow.slice(0, 200),
						input: {
							// The workflows run on the machine of the server. The session checks the path.
							location: { kind: "folder", location: { machine: machine.value as never, folder: cwd as never } },
							...(model === undefined ? {} : { model }),
							...(hidden ? { shared: false } : {}),
						},
						by,
					},
					root,
				);

				const session = sessionOf(workspace);

				// Only the chat of an agent hears from the run.
				await store.claim({ key, session, from: by.kind === "person" ? parent : from }, root);

				return session;
			}, ctx);

		const drop = async (session: SessionId, ctx: RootCtx) => {
			await store.forget({ session }, ctx);

			await asServer(async (root) => {
				const { parent } = (await root.get(Workspace, { workspace: session })).info.value;

				if (parent === null) return;
				// The server has every tick.
				await withTicks(await root.get(Workspace, { workspace: parent }), "move")!.removeWorkspace(
					{ workspace: session },
					root,
				);
			}, ctx);
		};

		const start = async (request: StartRequest, home: Static<typeof Home>, ctx: RootCtx) => {
			const session = (await store.sessionOf({ key: request.key }, ctx)) ?? (await make(request, home, ctx));

			const started = await asServer(
				async (root) => (await root.get(SessionRuns, { session })).start({ request }, root),
				ctx,
			);

			if (started.kind === "started") return started.run;

			if (started.empty) await drop(session, ctx);
			throw invalid("args", started.why);
		};

		return {
			start: async ({ request, home }, ctx) => {
				const { key } = request;
				const next = () => start(request, home, ctx);
				const started = (starts.get(key) ?? Promise.resolve()).then(next, next);

				starts.set(key, started);

				try {
					return await started;
				} finally {
					if (starts.get(key) === started) starts.delete(key);
				}
			},
		};
	});
}

/** The project or place that a run from `from` goes to, and whether its session is private as the one it comes from. */
async function placeOf(
	from: WorkspaceId,
	root: RootCtx,
): Promise<{ readonly parent: WorkspaceId; readonly hidden: boolean }> {
	const info = (await root.get(Workspace, { workspace: from })).info.value;

	if (info.kind !== SessionWorkspace.name) return { parent: from, hidden: false };

	if (info.parent === null) throw invalid("args", `thermoloop: the session ${from} has no place`);

	return { parent: info.parent, hidden: info.present && info.private };
}
