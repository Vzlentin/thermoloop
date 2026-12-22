import type { JsonValue } from "@earendil-works/chord/json";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { compile, int, obj, tuple } from "@earendil-works/pi-schema";
import { type Call, errorOf, parse, TOOLS } from "./call.ts";
import type { Host } from "./host.ts";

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

export const sleepCall: Call = {
	step([given]) {
		const [ms] = parse("sleep", sleepArgs, [given]);

		return { kind: "sleep", label: `${ms} ms`, args: { ms }, settle: false };
	},
	nested: ({ args }) => ({ tool: TOOLS.sleep, args }),
	outcome: (result) => (result.isError ? { error: errorOf(result) } : { value: null }),
};
