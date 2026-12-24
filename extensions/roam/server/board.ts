// What a person starts with a text, from a card or without one, and the land of a card.
import { dirname, join } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import {
	arr,
	BACKGROUND_CONTEXT,
	invalid,
	method,
	obj,
	reportError,
	type Static,
	str,
	Workspace,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections } from "@earendil-works/pi-roam/v1/server/environments";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { loadBundle } from "../../../packages/workflows/bundle.ts";
import { topLevel } from "../../../packages/workflows/git.ts";
import { readMeta } from "../../../packages/workflows/meta.ts";
import { messageOf } from "../../../packages/workflows/text.ts";
import { NewRun, Offer } from "../contract.ts";
import { refusals } from "../messages.ts";
import { thermoloopPlugin } from "../plugin.ts";
import type { RootCtx, ServerHost } from "../principal.ts";
import { keyOf, type Starting } from "./cards.ts";
import { RunHomes } from "./homes.ts";
import { modelFor, reachOf } from "./places.ts";
import { RunStore } from "./store.ts";
import { inTurn, type Turns } from "./turns.ts";

type Begin = Omit<Static<typeof NewRun>, "id"> & { readonly key: string };

export const BoardWork = thermoloopPlugin.local("board-work", {
	version: 1,
	params: {},
	members: {
		/** Refuses a place that is no project. */
		checkProject: method(obj({ project: WorkspaceId })),
		workflows: method(obj({ project: WorkspaceId }), arr(Offer)),
		/** Starts a run without a card, and gives its key. */
		run: method(NewRun, str()),
		/** Starts the run of a card. A start that is refused is on the card, with its reason. */
		start: method(obj({ id: str(), workflow: str() })),
		land: method(obj({ id: str() })),
		/** After a start of the server: ends each start that it cut off, and hears from the runs that ended meanwhile. */
		settle: method(obj({})),
	},
});

const PLUGIN = { kind: "plugin", plugin: thermoloopPlugin.name } as const;

export function serveBoardWork(host: ServerHost): void {
	host.serve(BoardWork, (_params, self) => {
		const store = self.get(RunStore, {});
		const homes = self.get(RunHomes, {});
		const runtime = self.registry(ServerRuntime);
		const connections = self.registry(MachineConnections);
		/** The last start of each card. */
		const starts: Turns = new Map();

		const asServer = <T>(call: (root: RootCtx) => Promise<T>, ctx: RootCtx | typeof BACKGROUND_CONTEXT) =>
			runtime.value.host.root(call, ctx);

		/** The folder of `project`, its machine, its config, and what a person can start there. */
		const look = async (project: WorkspaceId, root: RootCtx) => {
			const { location } = await nearestDefaults(project, root);

			if (location?.kind !== "folder") throw invalid("args", refusals.noFolder);
			const { machine, folder } = location.location;
			const at = await reachOf(connections.value, project, machine, root);

			if (at === undefined) throw invalid("args", refusals.noMachine);

			// The kit is in the same install as this plugin.
			const { scripts, config } = await loadBundle(
				join(dirname(pluginFile("plugin.json")), "../../packages/kit"),
				at,
				folder,
			);

			return { machine, folder, config, offers: await offersOf(scripts, (await topLevel(at, folder)) !== undefined) };
		};

		/** Starts `workflow` with `text` in the folder of `project`. */
		const begin = async ({ key, project, workflow, text }: Begin, root: RootCtx) => {
			const { machine, folder, config, offers } = await look(project, root);
			const offer = offers.find(({ name }) => name === workflow);

			if (offer === undefined) throw invalid("args", refusals.noWorkflow(workflow));
			const model = await modelFor(config, "*", project, root);
			const args = { [offer.argument]: text };

			await homes.start(
				{ request: { key, workflow, args, cwd: folder }, home: { from: project, by: PLUGIN, machine, ...model } },
				root,
			);
		};

		const runCard = async ({ id, title, text, project, key, workflow }: Starting, root: RootCtx) => {
			try {
				if (project === undefined) throw invalid("args", refusals.noProject);
				await begin({ key, project, workflow, text: `# ${title}\n\n${text}` }, root);
			} catch (error) {
				await store.refuse({ id, key, why: messageOf(error) }, root);
			}

			return null;
		};

		return {
			checkProject: ({ project }, ctx) =>
				asServer(async (root) => {
					const { kind } = (await root.get(Workspace, { workspace: project })).info.value;

					if (kind !== Project.name) throw invalid("args", `${project} is no project`);

					return null;
				}, ctx),
			workflows: ({ project }, ctx) =>
				asServer(async (root) => {
					const { offers } = await look(project, root);

					return offers.map(({ name, description }) => ({ name, description }));
				}, ctx),
			// The page can go away while a run starts.
			run: ({ id, text, project, workflow }) =>
				asServer(async (root) => {
					const key = keyOf(text, id);

					await begin({ key, project, workflow, text }, root);

					return key;
				}, BACKGROUND_CONTEXT),
			start: ({ id, workflow }) =>
				inTurn(starts, id, () =>
					asServer(async (root) => {
						const card = await store.begin({ id, workflow }, root);

						return card === null ? null : runCard(card, root);
					}, BACKGROUND_CONTEXT),
				),
			land: async ({ id }, ctx) => {
				const key = await store.runOf({ id }, ctx);

				if (key === null) throw invalid("args", refusals.noRun);

				return homes.land({ key, by: PLUGIN }, ctx);
			},
			settle: async (_args, ctx) => {
				const { starts: cut, runs } = await store.unsettled({}, ctx);

				await Promise.all([
					...cut.map((card) => inTurn(starts, card.id, () => asServer((root) => runCard(card, root), ctx))),
					...runs.map((key) =>
						homes.hear({ key }, ctx).catch((error: unknown) => {
							ctx.abortSignal?.throwIfAborted();
							reportError("thermoloop: hear from the run of a card", error, ctx);

							return null;
						}),
					),
				]);

				return null;
			},
		};
	});
}

/** The workflow that comes first, in a repository and in another folder. */
const FIRST = ["ship", "task"];

/**
 * The scripts with a description that take one text by its place. A folder that is in no Git repository has only those
 * that need no worktree.
 */
async function offersOf(scripts: Readonly<Record<string, string>>, isRepository: boolean) {
	const offers = await Promise.all(
		Object.entries(scripts).map(async ([name, source]) => {
			// One script that is wrong does not hide the others.
			const meta = await readMeta(source, name).catch(() => undefined);
			const [argument] = Object.entries(meta?.args ?? {}).find(([, { positional }]) => positional) ?? [];

			return meta?.description === undefined ||
				argument === undefined ||
				meta.args?.[argument]?.type !== "text" ||
				(meta.placement === "worktree" && !isRepository)
				? []
				: [{ name, description: meta.description, argument }];
		}),
	);

	const rank = ({ name }: { readonly name: string }) => (FIRST.includes(name) ? FIRST.indexOf(name) : FIRST.length);

	return offers.flat().sort((a, b) => rank(a) - rank(b));
}
