import type { Context } from "@earendil-works/chord/context";
import type { Harness, ToolRegistration } from "@earendil-works/pi-durable";
import type { Child, Failure, Spec } from "../harness/children/library.ts";
import type { EntryHandles } from "../harness/host/entries.ts";
import { AgentAnswer, AgentCall } from "../workflows/host.ts";
import { isObject, toObject } from "../workflows/text.ts";

/**
 * The agent tool of the workflows. Its agents belong to the host, so they outlive whoever started the run. A
 * conversation that goes on keeps the model, the thinking level, the tools and the folder that it started with.
 */
export function agentTool({ durable, children, place }: EntryHandles, opened: Promise<Harness>): ToolRegistration {
	const ownerIn = async (context: Context) => ({ kind: "detached", root: await (await opened).root(context) }) as const;

	const find = async (id: string, context: Context): Promise<Child> => {
		const child = await children.find(place, await ownerIn(context), { id }, context);

		if (child === undefined) throw new Error(`no conversation ${id}`);

		return child;
	};

	return durable.defineTool<typeof AgentCall, { conversation: string }, string>({
		name: "workflow__agent",
		description: "Runs one turn of an agent of a workflow script.",
		callers: ["tools"],
		replay: "safe",
		parameters: AgentCall,
		structuredOutputSchema: AgentAnswer,
		async execute(call, api, context) {
			if (api.checkpoint === undefined) {
				const child =
					call.conversation === undefined
						? await children.open(
								place,
								await ownerIn(context),
								`workflow:${api.taskId}:${call.name}`,
								specOf(call),
								context,
							)
						: await find(call.conversation, context);
				const conversation = String(child.id);

				await api.details({ conversation }, context);

				// pi-durable calls `cancel` only for a call that has parked, then also after a crash.
				return { kind: "sleep", until: api.now(), checkpoint: conversation };
			}

			const conversation = api.checkpoint;
			const child = await find(conversation, context);
			const input = { type: "input", content: call.prompt, requestId: `workflow:${api.taskId}` } as const;

			if (call.schema === undefined) {
				const answer = await child.ask(input, context);

				if (answer.status === "failed") throw new Error(reasonOf(answer));

				return { output: [], structuredOutput: { conversation, text: answer.text } };
			}

			const answer = await child.ask(input, context, { schema: toObject(call.schema) });

			if (answer.status === "failed") throw new Error(reasonOf(answer));

			return { output: [], structuredOutput: { conversation, result: answer.value } };
		},
		async cancel(_call, api, context) {
			if (api.checkpoint !== undefined) await (await find(api.checkpoint, context)).close(context);
		},
	});
}

function specOf({ model, thinking, tools, cwd }: AgentCall): Spec {
	const slash = model?.indexOf("/") ?? -1;

	return {
		root: "workflows",
		// The turn of an agent is its answer, so it has no subagents that could answer after it.
		limit: 1,
		cwd,
		...(model === undefined ? {} : { provider: model.slice(0, slash), model: model.slice(slash + 1) }),
		...(thinking === undefined ? {} : { thinking }),
		// The list of a child also has to name the tool that takes the answer of a schema.
		...(tools === undefined ? {} : { tools: [...tools, "respond"] }),
	};
}

function reasonOf(failure: Failure): string {
	switch (failure.reason) {
		case "cut":
			return `the answer was cut: ${failure.errorMessage ?? failure.stopReason}`;
		case "no-respond":
			return "the agent gave no answer in the form of the schema";
		case "unanswered": {
			const { cause, detail } = failure;
			const message = isObject(detail) ? detail.message : detail;

			return `the agent gave no answer: ${typeof message === "string" ? message : cause}`;
		}
	}
}
