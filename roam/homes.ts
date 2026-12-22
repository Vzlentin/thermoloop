// The session that a run lives in. A session cannot have a key, so one object makes them all: two starts with one key
// wait for the same session.
import {
	bool,
	invalid,
	method,
	obj,
	opt,
	SessionId,
	Source,
	sessionOf,
	str,
	TypedPath,
	Workspace,
	WorkspaceId,
	withTicks,
} from "@earendil-works/p4/v1";
import { ThisDevice } from "@earendil-works/p4/v1/environments";
import { ModelChoice } from "@earendil-works/p4/v1/harness";
import { makeWorkspace, OneThing, ServerRuntime, Things } from "@earendil-works/p4/v1/server";
import { SessionWorkspace } from "@earendil-works/p4/v1/sessions";
import { thermoloopPlugin } from "./plugin.ts";
import type { RootCtx, ServerHost } from "./principal.ts";
import { RunStore } from "./store.ts";

const HomeRequest = {
	key: str(),
	/** The session or the place that the run starts from. */
	from: WorkspaceId,
	name: str(),
	cwd: TypedPath,
	by: Source,
	model: opt(ModelChoice),
};

export const RunHomes = thermoloopPlugin.local("run-homes", {
	version: 1,
	params: {},
	members: {
		/** The session of the run, `made` when it had none. */
		take: method(obj(HomeRequest), obj({ session: SessionId, made: bool() })),
		/** Removes the session of a run that did not start. */
		drop: method(obj({ session: SessionId })),
	},
});

export function serveRunHomes(host: ServerHost): void {
	host.serve(RunHomes, (_params, self) => {
		const store = self.get(RunStore, {});
		const runtime = self.registry(ServerRuntime);
		const making = new Map<string, Promise<SessionId>>();

		const asServer = <T>(call: (root: RootCtx) => Promise<T>, ctx: RootCtx) => runtime.value.host.root(call, ctx);

		return {
			take: async ({ key, from, name, cwd, by, model }, ctx) => {
				const known = (await store.sessionOf({ key }, ctx)) ?? (await making.get(key));

				if (known !== undefined) return { session: known, made: false };

				const made = asServer(async (root) => {
					const { parent, hidden } = await placeOf(from, root);
					const { thing: machine } = await root.get(OneThing, { kind: ThisDevice.name });

					const { workspace } = await makeWorkspace(
						await root.get(Things, {}),
						SessionWorkspace,
						{
							workspace: parent,
							name: name.slice(0, 200),
							input: {
								// The workflows run on the machine of the server.
								location: { kind: "folder", location: { machine: machine.value as never, folder: cwd } },
								...(model === undefined ? {} : { model }),
								...(hidden ? { shared: false } : {}),
							},
							by,
						},
						root,
					);

					const session = sessionOf(workspace);

					await store.claim({ key, session }, root);

					return session;
				}, ctx);

				making.set(key, made);

				try {
					return { session: await made, made: true };
				} finally {
					making.delete(key);
				}
			},
			drop: async ({ session }, ctx) => {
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

				return null;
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
