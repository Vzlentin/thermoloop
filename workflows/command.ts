import type { JsonValue } from "@earendil-works/chord/json";
import type { NestedToolExecutionResult, ToolRegistration } from "@earendil-works/pi-durable";
import { arr, bool, compile, obj, opt, type Static, str, tuple, union } from "@earendil-works/pi-schema";
import { endWait, machineIsBack, waitAfter } from "./away.ts";
import { type Call, type Caller, errorOf, parse, type Step, TOOLS } from "./call.ts";
import type { Host } from "./host.ts";
import { reach } from "./machine.ts";
import { exec, failure, Ran } from "./process.ts";
import type { Records } from "./record.ts";
import { labelOf, tailOf } from "./text.ts";

/** A text for `sh -c`, or a program with its arguments, which runs without a shell. */
const Command = union([str(), arr(str(), { minItems: 1 })]);

type Command = Static<typeof Command>;

const shArgs = compile(tuple([Command, obj({ settle: opt(bool()) })]));
const okArgs = compile(tuple([Command]));

/**
 * Runs a command in the environment of the host: a text with `sh -c`, a list without a shell. A command that a crash or
 * a lost link cut off runs again, once the machine answers.
 */
export function shTool(host: Host, records: Records): ToolRegistration {
	return host.durable.defineTool({
		name: TOOLS.sh,
		description: "Runs a command of a workflow script.",
		callers: ["tools"],
		replay: "safe",
		parameters: obj({ run: str(), cmd: Command, cwd: str() }),
		structuredOutputSchema: Ran,
		outputLimits: { retain: "tail" },
		async execute({ run, cmd, cwd }, api, context) {
			const waiter = { records, run, api, context };
			const argv = typeof cmd === "string" ? ["sh", "-c", cmd] : cmd;

			try {
				const at = await reach(host, cwd, context);

				await machineIsBack(waiter);
				const env = api.env ?? at.env;

				return { structuredOutput: await exec({ env, context }, argv, cwd, (text) => api.output(text)) };
			} catch (error) {
				context.abortSignal?.throwIfAborted();

				return { kind: "sleep", until: await waitAfter(error, waiter) };
			}
		},
		cancel: ({ run }, api, context) => endWait({ records, run, api, context }),
	});
}

export function shCall({ key, run: { cwd } }: Caller): Call {
	return {
		step([given, options = {}]) {
			const [cmd, { settle = false }] = parse("sh", shArgs, [given, options]);

			return stepOf(cmd, cwd, settle);
		},
		nested: nestedOf(key),
		outcome(result, { args: { cmd } }) {
			const ran = ranOf(result);

			if ("error" in ran) return ran;

			return ran.code === 0 ? { value: ran.stdout.replace(/\n$/, "") } : { error: errorOfCommand(cmd, ran) };
		},
	};
}

export function okCall({ key, run: { cwd } }: Caller): Call {
	return {
		step([given]) {
			const [cmd] = parse("ok", okArgs, [given]);

			return stepOf(cmd, cwd, false);
		},
		nested: nestedOf(key),
		outcome(result) {
			const ran = ranOf(result);

			return "error" in ran ? ran : { value: ran.code === 0 };
		},
	};
}

const nestedOf =
	(run: string) =>
	({ args }: Step) => ({ tool: TOOLS.sh, args: { ...args, run } });

function stepOf(cmd: Command, cwd: string, settle: boolean): Step {
	return { kind: "sh", label: labelOf(typeof cmd === "string" ? cmd : cmd.join(" ")), args: { cmd, cwd }, settle };
}

function ranOf(result: NestedToolExecutionResult): Ran | { readonly error: string } {
	if (result.isError) return { error: errorOf(result) };

	// SAFETY: the tool declares the schema of `Ran`, which its result was checked against.
	return result.structuredOutput as Ran;
}

function errorOfCommand(cmd: JsonValue | undefined, ran: Ran): string {
	if (Array.isArray(cmd)) return failure(cmd.map(String), ran);
	const stderr = ran.stderr.trim() === "" ? "" : `\n${tailOf(ran.stderr.trim())}`;

	return `sh exited with ${ran.code}: ${typeof cmd === "string" ? cmd : JSON.stringify(cmd)}${stderr}`;
}
