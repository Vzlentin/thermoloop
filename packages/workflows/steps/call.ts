// What a kind of step is to the engine. Each kind is a module of its own, with its call and the tool that it runs.
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { JsonObject, NestedToolExecutionResult, ToolExecutionApi } from "@earendil-works/pi-durable";
import { Host as Vm } from "psychoscript";
import type { Host } from "../host.ts";
import type { Records, RunRecord, StepRecord } from "../run/record.ts";
import type { Bundle } from "../script/bundle.ts";

/** The names of the tools of a run. Code mode reaches a tool by its name, so each one is an identifier. */
export const TOOLS = {
	run: "workflow__run",
	sh: "workflow__sh",
	sleep: "workflow__sleep",
	input: "workflow__input",
} as const;

/** The run whose script makes the calls, in one execution of the engine. */
export type Caller = {
	readonly host: Host;
	readonly records: Records;
	readonly key: string;
	readonly run: Readonly<RunRecord>;
	readonly bundle: Readonly<Bundle>;
	readonly api: ToolExecutionApi;
	readonly context: Context;
};

/** A step that a script asks for. It is a part of the snapshot of the script. */
export type Step = {
	kind: StepRecord["kind"];
	label: string;
	args: JsonObject;
	/** The conversation that an agent goes on with. */
	conversation?: string;
	/** What an `input` asks a person. */
	question?: string;
	/** A failure is the value `{ error }`, with the conversation of an agent, and not an error of the script. */
	settle: boolean;
};

/** What a script gets from a step, the conversation of an agent, and the answer that the record keeps. */
export type Outcome = ({ readonly value: JsonValue } | { readonly error: string }) & {
	readonly conversation?: string;
	readonly answer?: string;
};

/** A function of a script that makes a step. `id` is the number of the step in the record of the run. */
export type Call = {
	/** Checks the arguments of the script. */
	step(args: readonly unknown[]): Step;
	/** What the step needs before its tool runs. Its error fails the step. It runs again after a crash. */
	prepare?(step: Step, id: number): Promise<void>;
	/** The tool that the step runs. */
	nested(step: Step, id: number): { readonly tool: string; readonly args: JsonObject };
	outcome(result: NestedToolExecutionResult, step: Step, id: number): Outcome;
};

type Validator<T> = {
	check(value: unknown): value is T;
	errors(value: unknown): readonly { readonly path: string; readonly message: string }[];
};

export function parse<T>(name: string, validator: Validator<T>, args: unknown): T {
	if (validator.check(args)) return args;
	const [problem] = validator.errors(args);

	throw Vm.fail("BadArguments", `${name} got bad arguments: ${problem?.path} ${problem?.message}`);
}

/** The outcome of a tool whose output is the value for the script. */
export function valueOf(result: NestedToolExecutionResult): Outcome {
	return result.isError ? { error: errorOf(result) } : { value: result.structuredOutput ?? null };
}

export function errorOf({ diagnostics }: NestedToolExecutionResult): string {
	const errors = diagnostics.filter(({ severity }) => severity === "error").map(({ message }) => message);

	return errors.length === 0 ? "the step failed" : errors.join("\n");
}
