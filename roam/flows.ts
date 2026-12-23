// The workflows as Pi Roam installs them in the harness of every session: the shared extension, with the agent tool and
// the questions of this host.
import { dirname, join } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import { awaitWithContext, type Context, type RequestId, until, withCancel } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import * as Durable from "@earendil-works/pi-roam/v1/worker";
import { type Host, type Machine, MachineAway, type Question } from "../workflows/host.ts";
import { workflows } from "../workflows/index.ts";
import { messageOf } from "../workflows/text.ts";
import type { VerbName } from "../workflows/verbs.ts";
import { AGENT_TOOL, agentTool, TaskEnd } from "./agent.ts";
import {
	type FilePatch,
	type LandFacts,
	LOOK_MS,
	type RunChange,
	type VerbInput,
	type VerbOutput,
} from "./contract.ts";
import type { RootCtx } from "./principal.ts";
import { questionsOf } from "./questions.ts";
import { recordsOf } from "./records.ts";
import { type Sources, settingsOf } from "./sources.ts";

/** The coding tools of Pi Roam, which work on the machine of the agent. */
const MACHINE_TOOLS = ["bash", "read", "edit", "write"];

/** The verbs over the harness of a session. */
export type SessionVerbs = {
	readonly [V in VerbName]: (input: VerbInput<V>, harness: Durable.Harness, context: Context) => Promise<VerbOutput<V>>;
};

/** The shared workflows, with the types of the pi-durable of Pi Roam. */
export type SharedFlows = {
	readonly extension: Durable.Extension;
	readonly verbs: SessionVerbs;
	failQuestion(
		question: Pick<Question, "run" | "id">,
		why: string,
		harness: Durable.Harness,
		context: Context,
	): Promise<void>;
};

export type Flows = Pick<SharedFlows, "extension" | "verbs"> & {
	/** Raises the open questions again that lost their requests while the session was in the archive. */
	recheckQuestions(harness: Durable.Harness, ctx: RootCtx): Promise<void>;
	/** The open request of a question, or null. */
	requestOf(
		question: Pick<Question, "run" | "id">,
		harness: Durable.Harness,
		context: Context,
	): Promise<RequestId | null>;
	/** What the run `key` was asked, as Markdown. */
	asked(key: string, harness: Durable.Harness, context: Context): Promise<string>;
	/** What the run `key` changed, and `land`, what its lands did. */
	change(key: string, land: LandFacts, harness: Durable.Harness, context: Context): Promise<RunChange>;
	/** The diff of the file `path` of that change. */
	patch(key: string, path: string, land: LandFacts, harness: Durable.Harness, context: Context): Promise<FilePatch>;
	/** Removes the worktrees of the run `key`, which ended or never started, except those with uncommitted changes. */
	clean(key: string, harness: Durable.Harness, context: Context): Promise<null>;
};

export function flowsOf(sources: Sources): Flows {
	const questions = questionsOf(sources, () => shared);
	const plugin = dirname(pluginFile("plugin.json"));

	const host = {
		durable: Durable,
		agentTool: AGENT_TOOL,
		machine: (folder: string, context: Context) => machineOf(sources, folder, context),
		machineTools: MACHINE_TOOLS,
		kitDir: join(plugin, "..", "kit"),
		showQuestion: questions.show,
		hideQuestion: questions.hide,
	};

	// SAFETY: the workflows and Pi Roam each have a copy of pi-durable with the same types. TypeScript tells the private
	// marks of the two copies apart, and the module that runs is the one of Pi Roam on both sides.
	const shared = workflows(host as unknown as Host) as unknown as SharedFlows;
	const { extension, verbs } = shared;
	const records = recordsOf((folder, context) => machineOf(sources, folder, context));

	return {
		verbs,
		recheckQuestions: questions.recheck,
		requestOf: questions.requestOf,
		...records,
		extension: {
			...extension,
			tools: [...(extension.tools ?? []), agentTool(sources)],
			tasks: [...(extension.tasks ?? []), questions.task, TaskEnd],
		},
	};
}

/**
 * The machine of the session, in `folder`. An error of it is what the person or the agent who starts a run reads. Pi
 * Roam gives no environment when the agents have no Work on the machine, and also when it has no connection to it: only
 * the first is an error that a run cannot wait for.
 */
async function machineOf(sources: Sources, folder: string, parent: Context): Promise<Machine> {
	const { harness, held, runtime, uploads } = sources;
	const { location } = await settingsOf(sources, parent);
	// The environment of an SSH host asks the server, which needs the host of the worker.
	const { context, cancel } = withCancel(Durable.withChordHost(runtime.value.host, parent));
	const timer = setTimeout(cancel, LOOK_MS);

	const workplace = (now: Sources["held"]["value"]) =>
		[...(now?.things.values() ?? [])]
			.flat()
			.find(({ thing, granted }) => thing === location?.machine && granted.has("work"));

	// A machine leaves the list for a moment when the worker loses its link to the server.
	const machine = workplace(
		await until(held, (now) => location === null || workplace(now) !== undefined, context).catch(() => undefined),
	);

	parent.abortSignal?.throwIfAborted();

	if (location === null || machine === undefined) {
		clearTimeout(timer);
		cancel();
		throw new Error("the session of the run cannot work on its machine: its agents need Work there");
	}

	try {
		const env = await harness.value?.env({ machine: location.machine, folder }, context);

		if (env === undefined) throw new Error("there is no connection to it");
		const home = await env.absolutePath("~", context);

		if (!home.ok) throw home.error;
		// The connection knows the home without the machine. Only a look at a file shows that the machine answers, and on a
		// silent link it does not end with the context.
		const look = await awaitWithContext(env.fileInfo(home.value, context), context);

		if (!look.ok) throw look.error;
		const { dir, session } = runtime.value;

		return {
			env,
			runsDir:
				machine.kind === ThisDevice.name
					? join(dir, "runs")
					: join(await uploads.value.folder(env, context), "..", "thermoloop", session, "runs"),
			configDir: join(home.value, ".config", "workflows"),
		};
	} catch (error) {
		parent.abortSignal?.throwIfAborted();
		// SAFETY: the reference of a thing has its name.
		const { name } = machine.ref as unknown as { readonly name: { readonly value: string } };
		const late = `no answer in ${LOOK_MS / 1000} seconds`;

		throw new MachineAway(name.value, context.abortSignal?.aborted === true ? late : messageOf(error));
	} finally {
		clearTimeout(timer);
		cancel();
	}
}
