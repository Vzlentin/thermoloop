import { conversationHandle } from "../../../packages/harness/protocol/handle.ts";
import type { RunDetail, StepView } from "../../../packages/workflows/verbs.ts";
import type { Door } from "./door.ts";

/** An agent of a run, to open it. */
export type RunAgent = {
	readonly handle: string;
	/** The role and the workflow in words, as `implementer of ship slug-truncate`. */
	readonly title: string;
	readonly state: StepView["state"];
};

/**
 * The agents of the run of `detail` and of its child runs: those that work first, then the others, newest first. The
 * first one is the one to open. Each title names the workflow and the key of the run of `detail`.
 */
export async function agentsOf(door: Door, detail: RunDetail): Promise<RunAgent[]> {
	const { workflow, key } = detail.run;
	const newest = (await agentsInOrder(door, detail, `${workflow} ${key}`)).toReversed();

	return [...newest.filter(({ state }) => state === "running"), ...newest.filter(({ state }) => state !== "running")];
}

/** The agents of a run and of its child runs, in the order of their steps. */
async function agentsInOrder(door: Door, { steps }: RunDetail, root: string): Promise<RunAgent[]> {
	const agents: RunAgent[] = [];

	for (const { kind, label, state, conversation, run: child } of steps) {
		if (child !== undefined) agents.push(...(await agentsInOrder(door, await door.call("show", { key: child }), root)));

		if (kind === "agent" && conversation !== undefined) {
			agents.push({ handle: conversationHandle(conversation), title: `${label} of ${root}`, state });
		}
	}

	return agents;
}
