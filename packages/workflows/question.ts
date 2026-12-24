import type { Context } from "@earendil-works/chord/context";
import type { Harness, ToolRegistration } from "@earendil-works/pi-durable";
import { compile, int, obj, str, tuple } from "@earendil-works/pi-schema";
import { Host as Vm } from "psychoscript";
import { type Call, type Caller, parse, TOOLS, valueOf } from "./call.ts";
import type { Host, Question } from "./host.ts";
import { type Records, readRun } from "./record.ts";
import { labelOf, messageOf } from "./text.ts";

const inputArgs = compile(tuple([str()]));

/** Opens a question of a run, shows it, and waits for the signal that the verb `answer` sends. */
export function inputTool(host: Host, { Run, Answer }: Records): ToolRegistration {
	return host.durable.defineTool({
		name: TOOLS.input,
		description: "Asks a person a question of a workflow script.",
		callers: ["tools"],
		replay: "safe",
		parameters: obj({ run: str(), id: int(), text: str() }),
		structuredOutputSchema: str(),
		async execute({ run, id, text }, api, context) {
			const question = { run, id, text };

			const close = () =>
				api.commit(async (tx) => {
					const record = await tx.doc(Run, run, null);

					if (record.question?.id === id) delete record.question;
				}, context);

			const answer = await api.readSignal(Answer, "answer", context);

			if (answer?.kind === "value") {
				await close();

				try {
					await host.hideQuestion?.(question, context);
				} catch (error) {
					context.abortSignal?.throwIfAborted();
					// The answer counts, also when the question stays on a screen.
					api.diagnostic({ severity: "warn", message: `the question was not taken back: ${messageOf(error)}` });
				}

				if ("error" in answer.value) throw new Error(answer.value.error);

				return { output: [], structuredOutput: answer.value.text };
			}

			await api.commit(async (tx) => {
				(await tx.doc(Run, run, null)).question = { id, text, task: api.taskId };
			}, context);

			try {
				await host.showQuestion?.(question, api, context);
			} catch (error) {
				context.abortSignal?.throwIfAborted();
				await close();
				throw error;
			}

			return { kind: "sleep", signals: [Answer.key("answer")] };
		},
		async cancel(question, _api, context) {
			await host.hideQuestion?.(question, context);
		},
	});
}

/** Gives an open question its end, which the waiting step takes. */
export async function endQuestion(
	records: Records,
	harness: Harness,
	{ run: key, id }: Pick<Question, "run" | "id">,
	end: { text: string } | { error: string },
	context: Context,
): Promise<void> {
	await readRun(records, harness, key, context);

	await harness.commit(async (tx) => {
		const run = await tx.doc(records.Run, key, null);
		const open = run.question;

		if (open?.id !== id) throw new Error(`question ${id} of run ${key} is not open`);
		const sent = await tx.signal(open.task, records.Answer, "answer", end);

		if (sent !== "delivered") throw new Error(`question ${id} of run ${key} takes no answer: ${sent}`);
		delete run.question;
	}, context);
}

/** Only a root run can ask, one question at a time. */
export function inputCall({ records, key, run, api, context }: Caller): Call {
	return {
		step([given]) {
			const [text] = parse("input", inputArgs, [given]);

			if (text.trim() === "") throw Vm.fail("BadArguments", "input() needs a question that is not blank");

			return { kind: "input", label: labelOf(text), args: { text }, question: text, settle: false };
		},
		async prepare(_step, id) {
			if (run.parent !== undefined) {
				throw new Error(`input() in the child run ${key}: only a root run can ask the user`);
			}

			const steps = (await api.snapshot(records.Run, key, context))?.steps ?? [];
			const other = steps.find((step) => step.kind === "input" && step.state === "running" && step.id < id);

			if (other !== undefined) throw new Error(`the run waits for an answer to: ${other.label}`);
		},
		nested: ({ args }, id) => ({ tool: TOOLS.input, args: { ...args, run: key, id } }),
		outcome(result) {
			const outcome = valueOf(result);

			return "value" in outcome && typeof outcome.value === "string" ? { ...outcome, answer: outcome.value } : outcome;
		},
	};
}
