// The engine: a tool that runs the script of a run to its end. Each step that the script awaits is a nested call of a
// tool. While steps run and the script can do nothing, the call parks on their tasks, with the snapshot of the script
// as its checkpoint, and runs no code. A crash runs it again from the last checkpoint: a step has a key from its
// content, so the script finds the steps that it already started. While the machine of the run is away, the call sleeps
// instead, before the script, in it or after it.
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type {
	TaskId,
	ToolExecutionApi,
	ToolExecutionResult,
	ToolPark,
	ToolRegistration,
} from "@earendil-works/pi-durable";
import { arr, compile, obj, opt, str, unknown } from "@earendil-works/pi-schema";
import { Runtime, SnapshotError, toBytes, Host as Vm } from "psychoscript";
import { endWait, type Waiter, waitAfter } from "./away.ts";
import { type Bundle, renderPrompt } from "./bundle.ts";
import { type Call, type Outcome, parse, type Step, TOOLS } from "./call.ts";
import { callsOf } from "./calls.ts";
import { GONE_NAMES, goneText } from "./gone.ts";
import type { Host } from "./host.ts";
import { type Reach, reach, valueOf } from "./machine.ts";
import { programOf } from "./meta.ts";
import { type Phases, phasesAfter } from "./phases.ts";
import { wrap } from "./prelude.ts";
import type { Records, RunEnd, RunRecord, StepRecord } from "./record.ts";
import { checkResult } from "./result.ts";
import { digest, isObject, messageOf, toJson } from "./text.ts";
import { ensureWorktree, unlockWorktree, withChange, type Worktree } from "./worktree.ts";

/** What the script returned, once it is checked. */
type Returned = ReturnType<typeof checkResult>;

/** Where the run is. A machine that is away can hold it before the script starts and after it returned `value`. */
type Stage =
	| { at: "start" }
	/** The suspended script, in base64. */
	| { at: "script"; snapshot: string }
	| { at: "end"; value: Returned };

type Checkpoint = {
	stage: Stage;
	/** How many steps of each content the script started. */
	counts: { [digest: string]: number };
	/** Absent before the first phase. */
	phases?: Phases;
	/** How many lines of the log the script wrote. */
	logged: number;
};

type Api = ToolExecutionApi<JsonValue, Checkpoint>;

type Ended = ToolExecutionResult | Park;

type Program = ReturnType<ReturnType<typeof Runtime.make>["program"]>;

/** A step that the script waits for, as the snapshot of the script keeps it. */
type Started = { key: string; step: Step; phase: string | null };

type Result = { result: JsonValue } | { error: string };

type Park = ToolPark<Checkpoint>;

/** The script yields to the event loop only after it ran for at least this time. */
const SLICE_MS = 1;

/** How deep a value may nest between the script and a step: the most that the sandbox takes. */
const MAX_DEPTH = 256;

/** What a script gives to `phase` after the title. */
const phaseArgs = compile(obj({ next: opt(arr(str())) }));

const never = new Promise<never>(() => {});

export function runTool(host: Host, records: Records): ToolRegistration {
	const parameters = obj({ run: str() });

	return host.durable.defineTool<typeof parameters, JsonValue, Checkpoint>({
		name: TOOLS.run,
		description: "Runs the script of a workflow run. Only the workflows call it.",
		callers: ["tools"],
		replay: "safe",
		parameters,
		structuredOutputSchema: unknown(),
		async execute({ run: key }, api, context) {
			const run = await api.snapshot(records.Run, key, context);
			const task = await api.getTask(api.taskId, context);

			if (run === undefined || task?.owner !== run.owner) throw new Error(`${key} is not a run of this call`);
			const bundle = await api.snapshot(records.Bundle, run.root, context);

			if (bundle === undefined) throw new Error(`run ${key} has no bundle`);

			return new Execution(host, records, key, run, bundle, api, context).execute();
		},
	});
}

/** One execution of the engine, from the start or a checkpoint to the next park or the end. */
class Execution {
	readonly #host: Host;
	readonly #records: Records;
	readonly #key: string;
	readonly #run: Readonly<RunRecord>;
	readonly #bundle: Readonly<Bundle>;
	readonly #api: Api;
	readonly #context: Context;
	readonly #counts: { [digest: string]: number };
	#phases: Phases | undefined;
	#title: string | undefined;
	/** The lines of the log that the record does not have yet, and how many it has. */
	readonly #lines: string[] = [];
	#recorded: number;
	#program: Program | undefined;
	/** The tasks of the steps that run. */
	readonly #running = new Map<string, TaskId>();
	/** How many steps the engine starts or ends now. */
	#busy = 0;
	/** When the engine looks at the machine again, once a step cannot start because the machine is away. */
	#nextLook: number | undefined;
	/** Why the record says that the run must fail. */
	#mustFail: string | undefined;
	#watching = false;
	#over = false;
	/** An error of the engine, which the script cannot catch. */
	#failure: { readonly error: unknown } | undefined;
	readonly #stop = new AbortController();

	constructor(
		host: Host,
		records: Records,
		key: string,
		run: Readonly<RunRecord>,
		bundle: Readonly<Bundle>,
		api: Api,
		context: Context,
	) {
		this.#host = host;
		this.#records = records;
		this.#key = key;
		this.#run = run;
		this.#bundle = bundle;
		this.#api = api;
		this.#context = context;
		this.#counts = { ...api.checkpoint?.counts };
		this.#phases = api.checkpoint?.phases;
		this.#recorded = api.checkpoint?.logged ?? 0;
	}

	async execute(): Promise<Ended> {
		if (this.#run.end !== undefined) return ended(this.#key, this.#run, this.#run.end);

		if (this.#run.failure !== undefined) return this.#end({ error: this.#run.failure });
		let end: Result | Park;

		try {
			end = await this.#goOn(this.#api.checkpoint?.stage ?? { at: "start" });
		} catch (error) {
			this.#context.abortSignal?.throwIfAborted();
			end = { error: error instanceof SnapshotError ? outdated(error) : messageOf(error) };
		}

		return "kind" in end ? end : this.#end(end);
	}

	async #goOn(stage: Stage): Promise<Result | Park> {
		if (stage.at === "end") return this.#resultOf(stage.value);

		if (stage.at === "start") {
			try {
				await this.#prepare();
			} catch (error) {
				return this.#waitAfter(error, stage);
			}
		}

		const outcome = await this.#runScript(stage.at === "script" ? stage.snapshot : undefined);

		if (outcome.ok === "suspended") return this.#park(toBytes(outcome.state));

		return outcome.ok
			? this.#resultOf(checkResult(toJson(outcome.value)))
			: { error: scriptError(outcome.error.message) };
	}

	async #prepare(): Promise<void> {
		const { worktree, source, runDir } = this.#run;

		await this.#commit((run) => {
			run.task = this.#api.taskId;
		});
		const at = await this.#reach();

		valueOf(await at.env.createDir(runDir, { recursive: true }, at.context));

		if (worktree !== undefined) await this.#prepareWorktree(at, worktree);
		await endWait(this.#waiter());
		const program = Runtime.make().compile(programOf(source));

		// Compiled alone, an error of syntax has the line of the script. A script without a statement is valid.
		if (!program.ok && programOf(source).trim() !== "") throw new Error(program.error.message);
	}

	/** The script runs only after the record says that the worktree is whole, so nothing makes it again after that. */
	async #prepareWorktree(at: Reach, worktree: Worktree): Promise<void> {
		if (!worktree.ready) {
			await ensureWorktree(at, worktree);
			await this.#commit((run) => {
				if (run.worktree !== undefined) run.worktree.ready = true;
			});
		}

		await unlockWorktree(at, worktree);
	}

	/** The machine of the run. The worktree can still be missing, so this names the folder that the run started from. */
	#reach(): Promise<Reach> {
		return reach(this.#host, this.#run.folder, this.#context);
	}

	#waiter(): Waiter {
		return { records: this.#records, run: this.#key, api: this.#api, context: this.#context };
	}

	/** Sleeps at `stage` until the next look at the machine. Throws an error that is not of a machine that is away. */
	async #waitAfter(error: unknown, stage: Stage): Promise<Park> {
		this.#context.abortSignal?.throwIfAborted();

		return this.#sleep(await waitAfter(error, this.#waiter()), stage);
	}

	async #sleep(until: number, stage: Stage): Promise<Park> {
		return { kind: "sleep", until, checkpoint: await this.#checkpoint(stage) };
	}

	async #runScript(snapshot: string | undefined) {
		const runtime = Runtime.make({
			limits: { maxValueDepth: MAX_DEPTH },
			translate: { functions: "drop", promises: "await" },
			globals: () => this.#globals(),
		});

		this.#program =
			snapshot === undefined
				? runtime.program(wrap(this.#run.source, this.#bundle.lib))
				: runtime.resume(new Uint8Array(Buffer.from(snapshot, "base64")));
		const { abortSignal } = this.#context;
		const signal = abortSignal === undefined ? this.#stop.signal : AbortSignal.any([abortSignal, this.#stop.signal]);

		try {
			return await this.#program.run({ signal });
		} catch (error) {
			throw this.#failure === undefined ? error : this.#failure.error;
		} finally {
			this.#over = true;
		}
	}

	#globals(): Record<string, unknown> {
		const { cwd, runDir, args, prompts } = this.#run;
		const bundle = { prompts: { ...this.#bundle.prompts, ...prompts }, after: this.#bundle.after };

		const calls = callsOf({
			host: this.#host,
			records: this.#records,
			key: this.#key,
			run: this.#run,
			bundle: this.#bundle,
			api: this.#api,
			context: this.#context,
		});

		return {
			args,
			runId: this.#key,
			runDir,
			cwd,
			config: this.#bundle.config,
			Date: Vm.fn(unavailable("Date"), { constructible: true, properties: { now: Vm.fn(unavailable("Date.now")) } }),
			prompts: Object.fromEntries(
				Object.entries(bundle.prompts).map(([name, instructions]) => [name, promptOf(bundle, name, instructions)]),
			),
			phase: Vm.fn(([title, given]) => {
				const { next } = parse("phase", phaseArgs, { next: given });

				this.#phases = phasesAfter(this.#phases, String(title), next);
			}),
			log: Vm.fn(([line]) => {
				this.#lines.push(String(line));
			}),
			title: Vm.fn(([text]) => {
				this.#title = String(text);
			}),
			...Object.fromEntries(Object.entries(calls).map(([name, call]) => [name, this.#function(call)])),
		};
	}

	/** A function of the script whose work goes on while the script is suspended. */
	#function(call: Call) {
		return Vm.durableFn<Started>({
			start: (args) => {
				const step = call.step(args);
				const content = digest(JSON.stringify([step.kind, step.args]));
				const count = (this.#counts[content] ?? 0) + 1;

				this.#counts[content] = count;

				return { key: `${content}.${count}`, step, phase: this.#phases?.phase ?? null };
			},
			wait: async (started) => {
				this.#busy += 1;

				try {
					const outcome = await this.#advance(started, call);

					// The script is suspended before this could settle.
					if (outcome === undefined) return never;

					if (!("error" in outcome)) return outcome.value;

					if (!started.step.settle) throw Vm.fail("StepFailed", outcome.error);

					return outcome;
				} finally {
					this.#busy -= 1;
					this.#watch();
				}
			},
			// The end of the call aborts the steps that still run.
			cancel: () => undefined,
		});
	}

	/** Starts the step, or finds it. Gives its outcome, or undefined while it runs or waits to start. */
	async #advance(started: Started, call: Call): Promise<Outcome | undefined> {
		try {
			const outcome = await this.#outcomeOf(started, call);

			if (this.#mustFail !== undefined) throw new Error(this.#mustFail);

			return outcome;
		} catch (error) {
			this.#failure ??= { error };
			this.#stop.abort();

			return undefined;
		}
	}

	async #outcomeOf(started: Started, call: Call): Promise<Outcome | undefined> {
		const { key, step } = started;
		const recorded = await this.#begin(started);

		if (recorded === undefined) return undefined;
		const { id, state, error, conversation } = recorded;

		// The script already got this error, before a kill cut it off.
		if (state === "failed" && error !== undefined) {
			return conversation === undefined ? { error } : { error, conversation };
		}

		const refused = await this.#refusal(call, step, id);

		if (refused !== undefined) return this.#finish(key, { error: refused });

		// The engine sleeps soon, and starts the step after it.
		if (this.#nextLook !== undefined) return undefined;
		const { tool, args } = call.nested(step, id);
		const nested = await this.#api.executeTool(tool, args, this.#context, { key, wait: false });
		const task = await this.#api.getTask(nested.taskId, this.#context);

		if (task?.state.status !== "terminal") {
			this.#running.set(key, nested.taskId);

			return undefined;
		}

		return this.#finish(key, call.outcome(await nested.result(this.#context), step, id));
	}

	/** Records the step when it is new, and gives its record. The end of the script comes before a step that it left. */
	async #begin({ key, step, phase }: Started): Promise<StepRecord | undefined> {
		return this.#commit((run) => {
			const known = run.steps.find((record) => record.key === key);

			if (this.#over) return undefined;

			if (known !== undefined) return { ...known };

			const record: StepRecord = {
				id: run.steps.length + 1,
				key,
				kind: step.kind,
				label: step.label,
				state: "running",
				startedAt: this.#api.now(),
				...(phase === null ? {} : { phase }),
				...(step.conversation === undefined ? {} : { conversation: step.conversation }),
				...(step.question === undefined ? {} : { question: step.question }),
			};

			run.steps.push(record);

			return record;
		});
	}

	/** Why the step cannot start. While the machine is away it can start later, and `#nextLook` says when to try. */
	async #refusal(call: Call, step: Step, id: number): Promise<string | undefined> {
		try {
			await call.prepare?.(step, id);

			return undefined;
		} catch (error) {
			this.#context.abortSignal?.throwIfAborted();

			try {
				this.#nextLook = await waitAfter(error, this.#waiter());

				return undefined;
			} catch (final) {
				this.#context.abortSignal?.throwIfAborted();

				return messageOf(final);
			}
		}
	}

	async #finish(key: string, outcome: Outcome): Promise<Outcome> {
		this.#running.delete(key);

		await this.#commit((run) => {
			const step = run.steps.find((record) => record.key === key);

			if (step === undefined || step.state !== "running") return;
			step.endedAt = this.#api.now();

			if (outcome.answer !== undefined) step.answer = outcome.answer;

			if (outcome.conversation !== undefined) step.conversation = outcome.conversation;

			if ("error" in outcome) {
				step.state = "failed";
				step.error = outcome.error;
			} else {
				step.state = "done";
			}
		});

		return outcome;
	}

	/**
	 * Suspends the script once it only waits for steps. A script that computes yields to the event loop after each slice,
	 * so two turns of the loop that are both shorter than a slice show that it does not compute.
	 */
	#watch(): void {
		if (this.#watching) return;
		this.#watching = true;
		let last = performance.now();
		let quiet = 0;

		const look = () => {
			if (this.#over || this.#busy > 0 || (this.#running.size === 0 && this.#nextLook === undefined)) {
				this.#watching = false;

				return;
			}

			const now = performance.now();

			quiet = now - last < SLICE_MS ? quiet + 1 : 0;
			last = now;

			if (quiet < 2) {
				setImmediate(look);

				return;
			}

			this.#program?.suspend().catch((error: unknown) => {
				this.#failure ??= { error };
				this.#stop.abort();
			});
		};

		setImmediate(look);
	}

	async #park(state: Uint8Array): Promise<Park> {
		const stage: Stage = { at: "script", snapshot: Buffer.from(state).toString("base64") };

		// A step that ends in this sleep is seen at its end.
		if (this.#nextLook !== undefined) return this.#sleep(this.#nextLook, stage);
		await endWait(this.#waiter());

		return {
			kind: "wait",
			on: [...this.#running.values()],
			policy: "any",
			checkpoint: await this.#checkpoint(stage),
		};
	}

	async #checkpoint(stage: Stage): Promise<Checkpoint> {
		await this.#commit(() => {});

		return {
			stage,
			counts: this.#counts,
			...(this.#phases === undefined ? {} : { phases: this.#phases }),
			logged: this.#recorded,
		};
	}

	/** The end of a run whose script returned `value`. */
	async #resultOf(value: Returned): Promise<Result | Park> {
		const { worktree } = this.#run;

		if (worktree === undefined || !isObject(value)) return { result: value };

		try {
			return { result: await withChange(await this.#reach(), value, worktree) };
		} catch (error) {
			return this.#waitAfter(error, { at: "end", value });
		}
	}

	async #end(result: Result): Promise<Ended> {
		const end = await this.#commit((run) => {
			const recorded = { at: this.#api.now(), ...result };

			run.end = recorded;

			return recorded;
		});

		return ended(this.#key, this.#run, end);
	}

	/** Changes the record of the run, with what the script said since the last change. */
	#commit<T>(change: (run: RunRecord) => T): Promise<T> {
		return this.#api.commit(async (tx) => {
			const run = await tx.doc(this.#records.Run, this.#key, null);
			const lines = this.#lines.splice(0);

			// A line after the last one that this execution knows is from an execution that a crash cut off.
			run.log.splice(this.#recorded, run.log.length, ...lines);
			this.#recorded += lines.length;

			if (this.#phases !== undefined) {
				const { phase, phaseNumber, next } = this.#phases;

				run.phase = phase;
				run.phaseNumber = phaseNumber;

				// The record can have a list from an execution that a crash cut off.
				if (next === undefined) delete run.next;
				else run.next = [...next];
			}

			if (this.#title !== undefined) run.title = this.#title;
			this.#mustFail = run.failure;

			return change(run);
		}, this.#context);
	}
}

/** The result of the call of the engine. The script of the parent also gets the key of the run. */
function ended(key: string, { parent }: Readonly<RunRecord>, end: Readonly<RunEnd>): ToolExecutionResult {
	if (end.error !== undefined) {
		return { output: [], isError: true, diagnostics: [{ severity: "error", message: end.error }] };
	}

	const { result } = end;

	const withKey = parent !== undefined && isObject(result) ? { ...result, runId: key } : result;

	return { output: [], structuredOutput: withKey };
}

function promptOf(bundle: Pick<Bundle, "prompts" | "after">, name: string, instructions: string) {
	return Vm.fn(
		([inputs = {}]) => {
			for (const [input, value] of Object.entries(inputs)) {
				if (typeof value !== "string") throw Vm.fail("BadArguments", `prompt got bad arguments: ${input} is no string`);
			}

			return renderPrompt(bundle, name, inputs);
		},
		{ type: "async", idempotent: true, properties: { instructions } },
	);
}

function unavailable(name: string) {
	return () => {
		throw Vm.fail("Unavailable", `${name} is not available in workflow scripts`);
	};
}

/** The message of an error of the script, without the frames of the sandbox and the name `Error`. */
function scriptError(message: string): string {
	const text = message.replace(/(?:\n {4}at [^\n]*)+$/, "").replace(/^(?:Error|Uncaught):? /, "");
	const [, unknown = ""] = /(\w+) is not defined$/.exec(text) ?? [];

	return goneText(GONE_NAMES, unknown) ?? text;
}

function outdated(error: SnapshotError): string {
	return `the run waited under another version of the engine and cannot go on, start a new one: ${error.message}`;
}
