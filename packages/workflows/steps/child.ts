import { compile, map, str, tuple, unknown } from "@earendil-works/pi-schema";
import { reach } from "../machine/machine.ts";
import { createRun } from "../run/create.ts";
import { addRun } from "../run/record.ts";
import { digest, isObject, toObject } from "../text.ts";
import { type Call, type Caller, parse, TOOLS, valueOf } from "./call.ts";

const runArgs = compile(tuple([str(), map(unknown())]));

/** A child run: a run of its own, whose engine is a step of its caller. */
export function runCall({ host, records, key, run, bundle, api, context }: Caller): Call {
	return {
		step([name, given = {}]) {
			const [workflow, args] = parse("run", runArgs, [name, given]);

			return { kind: "run", label: workflow, args: { workflow, args: toObject(args) }, settle: false };
		},
		async prepare({ args: { workflow, args } }, id) {
			const child = childKey(key, id);
			const known = await api.snapshot(records.Run, child, context);

			if (known !== undefined) {
				if (known.owner === api.taskId) return;
				throw new Error(`the key ${child} of the child run is taken`);
			}

			const record = await createRun(await reach(host, run.cwd, context), bundle, {
				key: child,
				workflow: typeof workflow === "string" ? workflow : JSON.stringify(workflow),
				args: isObject(args) ? args : {},
				cwd: run.cwd,
				startedAt: api.now(),
				parent: { key, run },
			});

			await api.commit(async (tx) => {
				await addRun(tx, records, child, record, async () => api.taskId);
				const step = (await tx.doc(records.Run, key, null)).steps.find((candidate) => candidate.id === id);

				if (step !== undefined) step.run = child;
			}, context);
		},
		nested: (_step, id) => ({ tool: TOOLS.run, args: { run: childKey(key, id) } }),
		outcome(result, _step, id) {
			const outcome = valueOf(result);

			// The error names the deepest run that failed.
			if (!("error" in outcome) || outcome.error.startsWith("child run ")) return outcome;

			return { error: `child run ${childKey(key, id)} failed: ${outcome.error}` };
		},
	};
}

/** The key of the child run that the step `id` of the run `parent` starts. */
function childKey(parent: string, id: number): string {
	const key = `${parent}.${id}`;

	return key.length <= 200 ? key : `${parent.slice(0, 160)}~${digest(key)}`;
}
