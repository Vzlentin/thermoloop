// What each function of a script asks of the engine: the step that it makes, and the value that the script gets.
import type { JsonValue } from "@earendil-works/chord/json";
import type { JsonObject, NestedToolExecutionResult } from "@earendil-works/pi-durable";
import { arr, bool, compile, int, map, obj, opt, str, tuple, union, unknown } from "@earendil-works/pi-schema";
import { Host as Vm } from "psychoscript";
import { type Roles, roleOf } from "./config.ts";
import { failure } from "./git.ts";
import { AgentAnswer, type AgentCall, AgentDetails } from "./host.ts";
import type { StepRecord } from "./record.ts";
import type { Ran } from "./steps.ts";
import { labelOf, tailOf, toJson } from "./text.ts";

/** A step that a script asks for. It is a part of the snapshot of the script. */
export type Step = {
	kind: StepRecord["kind"];
	label: string;
	args: JsonObject;
	/** A failure is the value `{ error }`, with the conversation of an agent, and not an error of the script. */
	settle: boolean;
};

/** What a script gets from a step, and the conversation of an agent step. */
export type Outcome = ({ readonly value: JsonValue } | { readonly error: string }) & { readonly conversation?: string };

export type Call = {
	/** Checks the arguments of the script. */
	step(args: readonly unknown[]): Step;
	outcome(result: NestedToolExecutionResult, step: Step): Outcome;
};

type Settle = { readonly settle?: boolean | undefined };
const Settle = obj({ settle: opt(bool()) });
const Command = union([str(), arr(str(), { minItems: 1 })]);

const shArgs = compile(tuple([Command, Settle]));
const okArgs = compile(tuple([Command]));
const inputArgs = compile(tuple([str()]));
const sleepArgs = compile(tuple([int({ minimum: 0 })]));
const runArgs = compile(tuple([str(), map(unknown())]));

const agentArgs = compile(
	tuple([
		obj({
			as: opt(str({ minLength: 1 })),
			provider: opt(str()),
			model: opt(str()),
			thinking: opt(str({ minLength: 1 })),
			prompt: str({ minLength: 1 }),
			schema: opt(map(unknown())),
			conversation: opt(str()),
		}),
	]),
);

const agentAnswer = compile(AgentAnswer);
const agentDetails = compile(AgentDetails);

type Validator<T> = {
	check(value: unknown): value is T;
	errors(value: unknown): readonly { readonly path: string; readonly message: string }[];
};

function parse<T>(name: string, validator: Validator<T>, args: unknown): T {
	if (validator.check(args)) return args;
	const [problem] = validator.errors(args);

	throw Vm.fail("BadArguments", `${name} got bad arguments: ${problem?.path} ${problem?.message}`);
}

/** The calls of a run that works in `cwd` with the models of `roles`. */
export function callsOf(cwd: string, roles: Roles) {
	return {
		__agent: agentCall(cwd, roles),
		sh: {
			step([cmd, options = {}]) {
				const [command, { settle }] = parse<[string | string[], Settle]>("sh", shArgs, [cmd, options]);

				return shStep(command, cwd, settle);
			},
			outcome(result, { args: { cmd } }) {
				const ran = ranOf(result);

				if ("error" in ran) return ran;

				return ran.code === 0 ? { value: ran.stdout.replace(/\n$/, "") } : { error: shError(cmd, ran) };
			},
		},
		ok: {
			step: ([cmd]) => shStep(parse<[string | string[]]>("ok", okArgs, [cmd])[0], cwd),
			outcome(result) {
				const ran = ranOf(result);

				return "error" in ran ? ran : { value: ran.code === 0 };
			},
		},
		input: {
			step([question]) {
				const [text] = parse<[string]>("input", inputArgs, [question]);

				if (text.trim() === "") throw Vm.fail("BadArguments", "input() needs a question that is not blank");

				return { kind: "input", label: labelOf(text), args: { text }, settle: false };
			},
			outcome: valueOf,
		},
		sleep: {
			step([ms]) {
				const [time] = parse<[number]>("sleep", sleepArgs, [ms]);

				return { kind: "sleep", label: `${time} ms`, args: { ms: time }, settle: false };
			},
			outcome: (result) => (result.isError ? { error: errorOf(result) } : { value: null }),
		},
		run: {
			step([name, args = {}]) {
				const [workflow, values] = parse<[string, { [key: string]: unknown }]>("run", runArgs, [name, args]);

				return { kind: "run", label: workflow, args: { workflow, args: toJson(values) }, settle: false };
			},
			outcome: valueOf,
		},
	} satisfies Record<string, Call>;
}

function agentCall(cwd: string, roles: Roles): Call {
	return {
		step([given]) {
			const [options] = parse("agent", agentArgs, [given]);
			const { as = "default", prompt, schema, conversation } = options;
			const role = roleOf(roles, as);
			const thinking = options.thinking ?? role.thinking;
			const model = modelOf(role.model, options.provider, options.model);

			const call: AgentCall = {
				name: as,
				prompt,
				cwd,
				...(model === undefined ? {} : { model }),
				...(thinking === undefined ? {} : { thinking }),
				...(schema === undefined ? {} : { schema }),
				...(conversation === undefined ? {} : { conversation }),
			};

			return { kind: "agent", label: as, args: toObject(call), settle: true };
		},
		outcome(result, { args }) {
			const { details } = result;

			if (result.isError) {
				return {
					error: errorOf(result),
					...(agentDetails.check(details) ? { conversation: details.conversation } : {}),
				};
			}

			const answer = result.structuredOutput;

			if (!agentAnswer.check(answer)) return { error: "the agent tool gave an answer of another shape" };
			const value = args.schema === undefined ? answer.text : answer.result;

			if (value === undefined) return { error: "the agent gave no answer" };
			const { conversation } = answer;

			return { value: { value: toJson(value), conversation }, conversation };
		},
	};
}

/** The model of a role, with the provider and the model that the call gives in its place. */
function modelOf(
	role: string | undefined,
	provider: string | undefined,
	model: string | undefined,
): string | undefined {
	const slash = role?.indexOf("/") ?? -1;
	const from = provider ?? (role === undefined ? undefined : role.slice(0, slash));
	const id = model ?? (role === undefined ? undefined : role.slice(slash + 1));

	if (from !== undefined && id !== undefined) return `${from}/${id}`;

	if (from === undefined && (id === undefined || /^[^/]+\/./.test(id))) return id;

	throw Vm.fail(
		"BadArguments",
		id === undefined ? `the provider ${from} needs a model` : `the model ${id} needs a provider`,
	);
}

function toObject(value: object): JsonObject {
	return JSON.parse(JSON.stringify(value));
}

function shStep(cmd: string | string[], cwd: string, settle = false): Step {
	return { kind: "sh", label: labelOf(typeof cmd === "string" ? cmd : cmd.join(" ")), args: { cmd, cwd }, settle };
}

function ranOf(result: NestedToolExecutionResult): Ran | { readonly error: string } {
	if (result.isError) return { error: errorOf(result) };

	// SAFETY: the tool declares the schema of `Ran`, which its result was checked against.
	return result.structuredOutput as Ran;
}

function shError(cmd: JsonValue | undefined, ran: Ran): string {
	if (Array.isArray(cmd)) return failure(cmd.map(String), ran);
	const stderr = ran.stderr.trim() === "" ? "" : `\n${tailOf(ran.stderr.trim())}`;

	return `sh exited with ${ran.code}: ${cmd}${stderr}`;
}

function valueOf(result: NestedToolExecutionResult): Outcome {
	return result.isError ? { error: errorOf(result) } : { value: result.structuredOutput ?? null };
}

function errorOf({ diagnostics }: NestedToolExecutionResult): string {
	const errors = diagnostics.filter(({ severity }) => severity === "error").map(({ message }) => message);

	return errors.length === 0 ? "the step failed" : errors.join("\n");
}
