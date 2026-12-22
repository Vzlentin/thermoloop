// The engine: a tool that runs the script of a run to its end. Each step that the script awaits is a nested call of a
// tool. While steps run and the script can do nothing, the call parks on their tasks, with the snapshot of the script
// as its checkpoint, and runs no code. A crash runs it again from the last checkpoint: a step has a key from its
// content, so the script finds the steps that it already started.
import { mkdir } from "node:fs/promises";
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type {
	TaskId,
	ToolExecutionApi,
	ToolExecutionResult,
	ToolPark,
	ToolRegistration,
} from "@earendil-works/pi-durable";
import { obj, str, unknown } from "@earendil-works/pi-schema";
import { Runtime, SnapshotError, toBytes, Host as Vm } from "psychoscript";
import { type Bundle, renderPrompt } from "./bundle.ts";
import { type Call, callsOf, type Outcome, type Step } from "./calls.ts";
import type { Host } from "./host.ts";
import { programOf, readMeta } from "./meta.ts";
import { placeChild, runDirOf } from "./place.ts";
import { wrap } from "./prelude.ts";
import { addRun, type Records, type RunEnd, type RunRecord } from "./record.ts";
import { TOOLS } from "./steps.ts";
import { digest, messageOf, toJson } from "./text.ts";
import { ensureWorktree, withChange } from "./worktree.ts";

type Checkpoint = {
	/** The suspended script, in base64. */
	snapshot: string;
	/** How many steps of each content the script started. */
	counts: { [digest: string]: number };
	phase: string | null;
	/** How many lines of the log the script wrote. */
	logged: number;
};

type Api = ToolExecutionApi<JsonValue, Checkpoint>;
type Ended = ToolExecutionResult | ToolPark<Checkpoint>;
type Program = ReturnType<ReturnType<typeof Runtime.make>["program"]>;

/** A step that the script waits for, as the snapshot of the script keeps it. */
type Started = { key: string; step: Step; phase: string | null };

type Result = { result: JsonValue } | { error: string };

/** The script yields to the event loop only after it ran for at least this time. */
const SLICE_MS = 1;

/** How deep a value may nest between the script and a step: the most that the sandbox takes. */
const MAX_DEPTH = 256;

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
	#phase: string | null;
	#title: string | undefined;
	/** The lines of the log that the record does not have yet, and how many it has. */
	readonly #lines: string[] = [];
	#recorded: number;
	#program: Program | undefined;
	/** The tasks of the steps that run. */
	readonly #running = new Map<string, TaskId>();
	/** How many steps the engine starts or ends now. */
	#busy = 0;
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
		this.#phase = api.checkpoint?.phase ?? null;
		this.#recorded = api.checkpoint?.logged ?? 0;
	}

	async execute(): Promise<Ended> {
		if (this.#run.end !== undefined) return ended(this.#key, this.#run, this.#run.end);
		let end: Result;

		try {
			if (this.#api.checkpoint === undefined) await this.#prepare();
			const outcome = await this.#runScript();

			if (outcome.ok === "suspended") return await this.#park(toBytes(outcome.state));
			end = outcome.ok
				? { result: await this.#resultOf(outcome.value) }
				: { error: scriptError(outcome.error.message) };
		} catch (error) {
			this.#context.abortSignal?.throwIfAborted();
			end = { error: error instanceof SnapshotError ? outdated(error) : messageOf(error) };
		}

		return this.#end(end);
	}

	async #prepare(): Promise<void> {
		const { worktree, source } = this.#run;

		await this.#commit((run) => {
			run.task = this.#api.taskId;
		});
		await mkdir(this.#runDir, { recursive: true });

		if (worktree !== undefined) await ensureWorktree(worktree);
		const program = Runtime.make().compile(programOf(source));

		// Compiled alone, an error of syntax has the line of the script. A script without a statement is valid.
		if (!program.ok && programOf(source).trim() !== "") throw new Error(program.error.message);
	}

	get #runDir(): string {
		return runDirOf({ runsDir: this.#host.runsDir, key: this.#key });
	}

	async #runScript() {
		const runtime = Runtime.make({
			limits: { maxValueDepth: MAX_DEPTH },
			translate: { functions: "drop", promises: "await" },
			globals: () => this.#globals(),
		});

		const { checkpoint } = this.#api;

		this.#program =
			checkpoint === undefined
				? runtime.program(wrap(this.#run.source, this.#bundle.lib))
				: runtime.resume(new Uint8Array(Buffer.from(checkpoint.snapshot, "base64")));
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
		const { cwd, args, prompts } = this.#run;
		const bundle = { prompts: { ...this.#bundle.prompts, ...prompts }, after: this.#bundle.after };
		const calls = Object.entries(callsOf(cwd, this.#bundle.config.roles ?? {}));

		return {
			args,
			runId: this.#key,
			runDir: this.#runDir,
			cwd,
			Date: Vm.fn(unavailable("Date"), { constructible: true, properties: { now: Vm.fn(unavailable("Date.now")) } }),
			prompts: Object.fromEntries(
				Object.entries(bundle.prompts).map(([name, instructions]) => [name, promptOf(bundle, name, instructions)]),
			),
			phase: Vm.fn(([title]) => {
				this.#phase = String(title);
			}),
			log: Vm.fn(([line]) => {
				this.#lines.push(String(line));
			}),
			title: Vm.fn(([text]) => {
				this.#title = String(text);
			}),
			...Object.fromEntries(calls.map(([name, call]) => [name, this.#function(call)])),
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

				return { key: `${content}.${count}`, step, phase: this.#phase };
			},
			wait: async (started) => {
				this.#busy += 1;

				try {
					const outcome = await this.#advance(started, call);

					// The script is suspended before this could settle.
					if (outcome === undefined) return never;

					if (!("error" in outcome)) return outcome.value;

					if (!started.step.settle) throw Vm.fail("StepFailed", outcome.error);

					return { error: outcome.error };
				} finally {
					this.#busy -= 1;
					this.#watch();
				}
			},
			// The end of the call aborts the steps that still run.
			cancel: () => undefined,
		});
	}

	/** Starts the step, or finds it. Gives its outcome, or undefined while it runs. */
	async #advance(started: Started, call: Call): Promise<Outcome | undefined> {
		const { key, step } = started;

		try {
			const id = await this.#begin(started);

			if (id === undefined) return undefined;
			const refused = await this.#refusal(id, step);

			if (refused !== undefined) return await this.#finish(key, { error: refused });
			const { tool, args } = this.#nested(id, step);
			const nested = await this.#api.executeTool(tool, args, this.#context, { key, wait: false });
			const task = await this.#api.getTask(nested.taskId, this.#context);

			if (task?.state.status !== "terminal") {
				this.#running.set(key, nested.taskId);

				return undefined;
			}

			const outcome = call.outcome(await nested.result(this.#context), step);

			return await this.#finish(key, step.kind === "run" ? childOutcome(this.#childKey(id), outcome) : outcome);
		} catch (error) {
			this.#failure ??= { error };
			this.#stop.abort();

			return undefined;
		}
	}

	/** Records the step when it is new, and gives its number. The end of the script comes before a step that it left. */
	async #begin({ key, step, phase }: Started): Promise<number | undefined> {
		const { conversation } = step.args;

		return this.#commit((run) => {
			const known = run.steps.find((record) => record.key === key);

			if (this.#over) return undefined;

			if (known !== undefined) return known.id;
			const id = run.steps.length + 1;

			run.steps.push({
				id,
				key,
				kind: step.kind,
				label: step.label,
				state: "running",
				startedAt: this.#api.now(),
				...(phase === null ? {} : { phase }),
				...(typeof conversation === "string" ? { conversation } : {}),
			});

			return id;
		});
	}

	/** Why the step cannot start, after the work that a question and a child run need before their call. */
	async #refusal(id: number, step: Step): Promise<string | undefined> {
		if (step.kind === "input") return this.#refusedQuestion(id);

		if (step.kind !== "run") return undefined;

		try {
			await this.#addChild(id, step);

			return undefined;
		} catch (error) {
			this.#context.abortSignal?.throwIfAborted();

			return messageOf(error);
		}
	}

	async #refusedQuestion(id: number): Promise<string | undefined> {
		if (this.#run.parent !== undefined) {
			return `input() in the child run ${this.#key}: only a root run can ask the user`;
		}

		const run = await this.#api.snapshot(this.#records.Run, this.#key, this.#context);
		const other = run?.steps.find((step) => step.kind === "input" && step.state === "running" && step.id < id);

		return other === undefined ? undefined : `the run waits for an answer to: ${other.label}`;
	}

	async #addChild(id: number, { args: { workflow, args } }: Step): Promise<void> {
		const key = this.#childKey(id);
		const known = await this.#api.snapshot(this.#records.Run, key, this.#context);

		if (known !== undefined) {
			if (known.owner === this.#api.taskId) return;
			throw new Error(`the key ${key} of the child run is taken`);
		}

		const name = String(workflow);
		const source = Object.hasOwn(this.#bundle.scripts, name) ? this.#bundle.scripts[name] : undefined;

		if (source === undefined) throw new Error(`no workflow ${name}`);
		const { root, cwd, prompts } = this.#run;
		const { runsDir } = this.#host;

		const placed = await placeChild(
			{ workflow: name, meta: await readMeta(source, name), args: toObject(args), cwd, key, runsDir },
			this.#bundle,
		);

		const child = {
			...placed,
			workflow: name,
			source,
			root,
			parent: this.#key,
			prompts: { ...prompts, ...placed.prompts },
			startedAt: this.#api.now(),
			steps: [],
			log: [],
		};

		await this.#api.commit(async (tx) => {
			await addRun(tx, this.#records, key, child, async () => this.#api.taskId);
			const record = (await tx.doc(this.#records.Run, this.#key, null)).steps.find((step) => step.id === id);

			if (record !== undefined) record.run = key;
		}, this.#context);
	}

	/** The key of the child run that the step `id` starts. */
	#childKey(id: number): string {
		const key = `${this.#key}.${id}`;

		return key.length <= 200 ? key : `${this.#key.slice(0, 160)}~${digest(key)}`;
	}

	/** The tool of the step, with its arguments. */
	#nested(id: number, { kind, args }: Step) {
		switch (kind) {
			case "agent":
				return { tool: this.#host.agentTool, args };
			case "input":
				return { tool: TOOLS.input, args: { ...args, run: this.#key, id } };
			case "run":
				return { tool: TOOLS.run, args: { run: this.#childKey(id) } };
			case "sh":
			case "sleep":
				return { tool: TOOLS[kind], args };
		}
	}

	async #finish(key: string, outcome: Outcome): Promise<Outcome> {
		this.#running.delete(key);

		await this.#commit((run) => {
			const step = run.steps.find((record) => record.key === key);

			if (step === undefined || step.state !== "running") return;
			step.endedAt = this.#api.now();

			if ("error" in outcome) {
				step.state = "failed";
				step.error = outcome.error;
			} else {
				step.state = "done";

				if (outcome.conversation !== undefined) step.conversation = outcome.conversation;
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
			if (this.#over || this.#busy > 0 || this.#running.size === 0) {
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

	async #park(snapshot: Uint8Array): Promise<Ended> {
		await this.#commit(() => {});

		return {
			kind: "wait",
			on: [...this.#running.values()],
			policy: "any",
			checkpoint: {
				snapshot: Buffer.from(snapshot).toString("base64"),
				counts: this.#counts,
				phase: this.#phase,
				logged: this.#recorded,
			},
		};
	}

	async #resultOf(value: unknown): Promise<JsonValue> {
		const { worktree } = this.#run;
		const result = toJson(value);

		return worktree === undefined ? result : withChange(result, worktree);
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

			if (this.#phase !== null) run.phase = this.#phase;

			if (this.#title !== undefined) run.title = this.#title;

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

	const withKey =
		parent !== undefined && result !== null && typeof result === "object" && !Array.isArray(result)
			? { ...result, runId: key }
			: result;

	return { output: [], structuredOutput: withKey };
}

/** The error of a child run names the deepest run that failed. */
function childOutcome(key: string, outcome: Outcome): Outcome {
	if (!("error" in outcome) || outcome.error.startsWith("child run ")) return outcome;

	return { error: `child run ${key} failed: ${outcome.error}` };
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
	return message.replace(/(?:\n {4}at [^\n]*)+$/, "").replace(/^(?:Error|Uncaught):? /, "");
}

function outdated(error: SnapshotError): string {
	return `the run waited under another version of the engine and cannot go on, start a new one: ${error.message}`;
}

function toObject(value: JsonValue | undefined): { [key: string]: JsonValue } {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}
