import { agentCall } from "./agent.ts";
import type { Call, Caller } from "./call.ts";
import { runCall } from "./child.ts";
import { okCall, shCall } from "./command.ts";
import { inputCall } from "./question.ts";
import { sleepCall } from "./sleep.ts";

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
