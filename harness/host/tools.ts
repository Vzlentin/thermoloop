/** The `subagent` tool of the hosted conversations, whose calls run in the process of the host. */
import { defineExtension, defineTool, type Extension } from "@earendil-works/pi-durable";
import { Value } from "typebox/value";
import { runTool, type Send, TOOL_DESCRIPTION, ToolArgs, ToolOutput } from "../tool.ts";

/**
 * The extension with the `subagent` tool. The caller of a call is the ID of its conversation, which the depth limit and
 * the owner checks key on. A call that runs again after a restart has the same task, so its spawn or send has the same
 * request ID and does not repeat.
 */
export function subagentTool(send: Send): Extension {
	const tool = defineTool({
		name: "subagent",
		description: TOOL_DESCRIPTION,
		parameters: ToolArgs,
		structuredOutputSchema: ToolOutput,
		replay: "safe",
		executionMode: "sequential",
		async execute(args, api, context) {
			// pi-durable has validated the arguments, but its types do not narrow TypeBox enums.
			if (!Value.Check(ToolArgs, args)) throw new Error("Invalid subagent arguments");
			const { model, thinkingLevel, cwd } = await api.agent(context);

			const { text, data } = await runTool(args, {
				caller: String(api.conversationId),
				callKey: String(api.taskId),
				provider: model?.provider,
				model: model?.modelId,
				thinking: thinkingLevel,
				cwd,
				send,
				signal: context.abortSignal,
			});

			return { output: [{ type: "text", text }], structuredOutput: data };
		},
	});

	return defineExtension({ name: "pi-subagent", tools: [tool] });
}
