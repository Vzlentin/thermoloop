// What the main agent of the session of a run knows of its run, as a section of its prompt. The section has only what
// the run was asked: how the run is comes from the verb `show`.
import { agentTool, type RegistryValue, until } from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import * as Durable from "@earendil-works/pi-roam/v1/worker";
import type { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { defineRecords, type RunRecord, readRun } from "../workflows/record.ts";
import { WorkflowsKind } from "./contract.ts";
import { thermoloopPlugin } from "./plugin.ts";

/** How many characters of one argument the prompt has. */
const ARGUMENT_CHARS = 4_000;

// SAFETY: as in `flows.ts`, the two copies of pi-durable have the same types.
const records = defineRecords(Durable as unknown as Parameters<typeof defineRecords>[0]);

export function runSection(settings: RegistryValue<SessionSettings | undefined | null>): Durable.Extension {
	return Durable.defineExtension({
		name: thermoloopPlugin.id("run-section"),
		sections: [
			Durable.section("workflow_run", async ({ conversationId: asking, read }, context) => {
				const now = await until(settings, (value) => value !== undefined, context);

				// The agents of the run get their work from its script alone.
				if (now?.known !== true || asking !== conversationId(now.main)) return undefined;
				// SAFETY: as above.
				const store = read as unknown as Parameters<typeof readRun>[1];
				// The first run is the one that the session was made for, and the others are its child runs.
				const key = (await store.snapshot(records.Index, context))?.keys[0];

				return key === undefined ? undefined : textOf(key, await readRun(records, store, key, context));
			}),
		],
	});
}

function textOf(key: string, { workflow, title, folder, cwd, worktree, args }: Readonly<RunRecord>): string {
	const show = `tools.${agentTool(WorkflowsKind.name, "show")}(${JSON.stringify({ key })})`;

	const place =
		worktree === undefined ? `It works in ${cwd}.` : `It started from ${folder} and works in its worktree ${cwd}.`;

	return `This session belongs to the workflow run ${key} of ${workflow}: ${title}
A person who writes here talks about that run, also when they say "you". Its own agents do its work, and you see none of it. ${place}

What it was asked:
${Object.entries(args).map(argumentText).join("\n")}

Before you say how the run is or what it did, read \`await ${show}\`: its state, steps, question and result. When that does not say enough, look into its folder, for example with git log and git diff, and name its files by their absolute path. Edit nothing there while the run goes on. The person answers a question of the run on its card: you cannot.`;
}

function argumentText([name, value]: [string, unknown]): string {
	const text = typeof value === "string" ? value : JSON.stringify(value);

	return `- ${name}: ${text.length > ARGUMENT_CHARS ? `${text.slice(0, ARGUMENT_CHARS)} [cut]` : text}`;
}
