// Where a run works: its project, its machine, and the model of its agents there.
import { join } from "node:path";
import {
	awaitWithContext,
	callerKeyOf,
	invalid,
	until,
	withCancel,
	Workspace,
	WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { type MachineHost, type MachineKeep } from "@earendil-works/pi-roam/v1/server/environments";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type Config, roleOf } from "../../../packages/workflows/config.ts";
import { type Reach, valueOf } from "../../../packages/workflows/machine.ts";
import { messageOf } from "../../../packages/workflows/text.ts";
import { LOOK_MS, RunRoom } from "../contract.ts";
import { refusals } from "../messages.ts";
import type { RootCtx } from "../principal.ts";

/** The project or place that a run from `from` goes to, and whether its session is private as the one it comes from. */
export async function placeOf(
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
export async function machineOf(place: WorkspaceId, root: RootCtx): Promise<MachineId> {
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
export async function machineHost(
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
