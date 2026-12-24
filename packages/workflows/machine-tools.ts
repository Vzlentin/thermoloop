// The calls with which the agents of a run use its machine. While the machine is away they wait, as the steps do.
import type { Context } from "@earendil-works/chord/context";
import type { ToolExecutionApi, Wrap } from "@earendil-works/pi-durable";
import { endWait, machineIsBack, WaitedTooLong, waitAfter, waitOf } from "./away.ts";
import { TOOLS } from "./call.ts";
import type { Host } from "./host.ts";
import { reach } from "./machine.ts";
import type { Records } from "./record.ts";
import { sleepIn } from "./sleep.ts";

/**
 * Lets the machine tools of the host wait when an agent of a run calls them. A call that did not start runs once the
 * machine is back. One that was cut off then ends with an error, because a repeat could do its work twice: the agent
 * decides.
 */
export function machineWraps(host: Host, records: Records): Wrap[] {
	const { machineTools = [] } = host;

	if (machineTools.length === 0) return [];

	return [
		// pi-durable notes the parks of a tool only when a wrap is around it, and `sleepIn` needs the note.
		{ kind: "tool", tool: TOOLS.sleep, wrap: (tool) => ({ ...tool }) },
		...machineTools.map((name) => machineWrap(host, records, name)),
	];
}

function machineWrap(host: Host, records: Records, name: string): Wrap {
	return {
		kind: "tool",
		tool: name,
		wrap: (tool) => ({
			...tool,
			async execute(args, api, context) {
				const run = await runOf(records, api, context);

				if (run === undefined) return tool.execute(args, api, context);
				const waiter = { records, run: run.key, api, context };
				const cut = (await waitOf(waiter))?.cut;

				try {
					const { env } = await reach(host, run.cwd, context);

					if (cut === undefined) {
						await machineIsBack(waiter);

						return await tool.execute(
							args,
							{ ...api, env: api.env ?? env, wake: undefined, checkpoint: undefined },
							context,
						);
					}
				} catch (error) {
					context.abortSignal?.throwIfAborted();

					return sleepIn(api, await untilNextLook(error, waiter), context);
				}

				await endWait(waiter);
				throw new Error(`Tool ${name} was interrupted and may have partially run: ${cut}`);
			},
			async cancel(args, api, context) {
				const run = await runOf(records, api, context);

				if (run !== undefined) await endWait({ records, run: run.key, api, context });
				await tool.cancel?.(args, api, context);
			},
		}),
	};
}

/** `waitAfter`, which also stops the agent past the limit: it must not go on after its run failed. */
async function untilNextLook(
	error: unknown,
	waiter: Parameters<typeof waitAfter>[1] & { readonly api: ToolExecutionApi },
): Promise<number> {
	const { api, context } = waiter;

	try {
		return await waitAfter(error, waiter);
	} catch (final) {
		// The stop reaches this call too, and ends its wait for the stop.
		if (final instanceof WaitedTooLong) await (await api.conversation(api.conversationId, context))?.abort(context);
		throw final;
	}
}

/**
 * The run that has the calling conversation as one of its agents, or undefined. The first call of an agent can come
 * before its step has the conversation, and then the run is the one with such a step.
 */
async function runOf(
	{ Index, Run }: Records,
	api: ToolExecutionApi,
	context: Context,
): Promise<{ readonly key: string; readonly cwd: string } | undefined> {
	const { conversationId } = api;

	// A conversation that no task owns is the one of a person.
	if ((await api.commit((tx) => tx.conversation(conversationId), context))?.owner === undefined) return undefined;
	const { keys } = (await api.snapshot(Index, context)) ?? { keys: [] };
	const runs = await Promise.all(keys.map(async (key) => ({ key, run: await api.snapshot(Run, key, context) })));

	const agents = runs.flatMap(({ key, run }) =>
		run === undefined || run.end !== undefined
			? []
			: run.steps
					.filter(({ kind, state }) => kind === "agent" && state === "running")
					.map(({ conversation }) => ({ key, cwd: run.cwd, conversation })),
	);

	return (
		agents.find(({ conversation }) => conversation === String(conversationId)) ??
		agents.find(({ conversation }) => conversation === undefined)
	);
}
