import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { ToolExecutionApi, ToolExecutionResult, ToolPark, ToolRegistration } from "@earendil-works/pi-durable";
import { compile, int, obj, tuple } from "@earendil-works/pi-schema";
import type { Host } from "../host.ts";
import { type Call, errorOf, parse, TOOLS } from "./call.ts";

const Milliseconds = int({ minimum: 0 });
const Parameters = obj({ ms: Milliseconds });
const sleepArgs = compile(tuple([Milliseconds]));

/** Waits without a process. The end of the wait is fixed when it starts, so a restart does not make it longer. */
export function sleepTool({ durable }: Host): ToolRegistration {
	return durable.defineTool<typeof Parameters, JsonValue, number>({
		name: TOOLS.sleep,
		description: "Waits for a workflow script.",
		callers: ["tools"],
		replay: "safe",
		parameters: Parameters,
		async execute({ ms }, api) {
			const until = api.checkpoint ?? api.now() + ms;

			return api.now() < until ? { kind: "sleep", until, checkpoint: until } : { output: [] };
		},
	});
}

/**
 * Parks the call until `until`. pi-durable refuses a park that a wrap makes itself, and takes one that a wrapped tool
 * returned in the same call, so this one comes from the sleep tool.
 */
export async function sleepIn(
	api: ToolExecutionApi,
	until: number,
	context: Context,
): Promise<ToolExecutionResult | ToolPark> {
	const sleep = (await api.agent(context)).callable.find(({ name }) => name === TOOLS.sleep);

	if (sleep === undefined) throw new Error("the machine of the run does not answer, and this call cannot wait for it");

	return sleep.execute({ ms: Math.max(1, until - api.now()) }, { ...api, checkpoint: undefined }, context);
}

/** Whether a call that runs again was parked by `sleepIn`, and not by its own tool. */
export function sleptIn({ checkpoint }: Pick<ToolExecutionApi, "checkpoint">): boolean {
	return typeof checkpoint === "number";
}

export const sleepCall: Call = {
	step([given]) {
		const [ms] = parse("sleep", sleepArgs, [given]);

		return { kind: "sleep", label: `${ms} ms`, args: { ms }, settle: false };
	},
	nested: ({ args }) => ({ tool: TOOLS.sleep, args }),
	outcome: (result) => (result.isError ? { error: errorOf(result) } : { value: null }),
};
