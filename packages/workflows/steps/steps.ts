// The kinds of step that a script can take. Each kind is a module of its own, with its function and the tool that it runs.
import type { ToolRegistration, Wrap } from "@earendil-works/pi-durable";
import type { Host } from "../host.ts";
import type { Records } from "../run/record.ts";
import { agentCall, agentWrap } from "./agent.ts";
import type { Call, Caller } from "./call.ts";
import { runCall } from "./child.ts";
import { okCall, shCall, shTool } from "./command.ts";
import { machineWraps } from "./machine-tools.ts";
import { inputCall, inputTool } from "./question.ts";
import { sleepCall, sleepTool } from "./sleep.ts";

/** What the steps need in the registry of the host: their tools, and the wraps of the tools that the host has. */
export function stepTools(
	host: Host,
	records: Records,
): { readonly tools: ToolRegistration[]; readonly wraps: Wrap[] } {
	return {
		tools: [shTool(host, records), sleepTool(host), inputTool(host, records)],
		wraps: [agentWrap(host, records), ...machineWraps(host, records)],
	};
}

/** The functions of a script that make a step, by name. The prelude puts `agent` and `session` over `__agent`. */
export function callsOf(caller: Caller): Readonly<Record<string, Call>> {
	return {
		__agent: agentCall(caller),
		sh: shCall(caller),
		ok: okCall(caller),
		input: inputCall(caller),
		sleep: sleepCall,
		run: runCall(caller),
	};
}
