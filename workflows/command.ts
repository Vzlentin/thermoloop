import type { JsonValue } from "@earendil-works/chord/json";
import type { NestedToolExecutionResult, ToolRegistration } from "@earendil-works/pi-durable";
import { arr, bool, compile, obj, opt, type Static, str, tuple, union } from "@earendil-works/pi-schema";
import { type Call, type Caller, errorOf, parse, type Step, TOOLS } from "./call.ts";
import type { Host } from "./host.ts";
import { failure, Ran } from "./process.ts";
import { labelOf, tailOf } from "./text.ts";

/** A text for `sh -c`, or a program with its arguments, which runs without a shell. */
const Command = union([str(), arr(str(), { minItems: 1 })]);
type Command = Static<typeof Command>;

const shArgs = compile(tuple([Command, obj({ settle: opt(bool()) })]));
const okArgs = compile(tuple([Command]));

/**
 * Runs a command in the environment of the host: a text with `sh -c`, a list without a shell. A command that a crash
 * cut off runs again.
 */
export function shTool({ durable }: Host): ToolRegistration {
	return durable.defineTool({
		name: TOOLS.sh,
		description: "Runs a command of a workflow script.",
		callers: ["tools"],
		replay: "safe",
		parameters: obj({ cmd: Command, cwd: str() }),
		structuredOutputSchema: Ran,
		outputLimits: { retain: "tail" },
		async execute({ cmd, cwd }, api, context) {
			if (api.env === undefined) throw new Error("this run has no environment for commands");
			const ran: Ran = { code: 0, stdout: "", stderr: "" };

			const result = await api.env.exec(
				typeof cmd === "string" ? ["sh", "-c", cmd] : cmd,
				{
					cwd,
					onOutput: (text, _context, { stream }) => {
						ran[stream] += text;
						api.output(text);
					},
				},
				context,
			);

			if (!result.ok) throw result.error;
			ran.code = result.value.exitCode;

			return { structuredOutput: ran };
		},
	});
}

export function shCall({ run: { cwd } }: Caller): Call {
	return {
		step([given, options = {}]) {
			const [cmd, { settle = false }] = parse("sh", shArgs, [given, options]);

			return stepOf(cmd, cwd, settle);
		},
		nested,
		outcome(result, { args: { cmd } }) {
			const ran = ranOf(result);

			if ("error" in ran) return ran;

			return ran.code === 0 ? { value: ran.stdout.replace(/\n$/, "") } : { error: errorOfCommand(cmd, ran) };
		},
	};
}

export function okCall({ run: { cwd } }: Caller): Call {
	return {
		step([given]) {
			const [cmd] = parse("ok", okArgs, [given]);

			return stepOf(cmd, cwd, false);
		},
		nested,
		outcome(result) {
			const ran = ranOf(result);

			return "error" in ran ? ran : { value: ran.code === 0 };
		},
	};
}

const nested = ({ args }: Step) => ({ tool: TOOLS.sh, args });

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

	return `sh exited with ${ran.code}: ${cmd}${stderr}`;
}
