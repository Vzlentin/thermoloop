// The steps that the workflows bring themselves, as tools that only the engine calls: a command, a wait, a question.
import type { JsonValue } from "@earendil-works/chord/json";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { arr, int, obj, type Static, str, union } from "@earendil-works/pi-schema";
import type { Host } from "./host.ts";
import type { Records } from "./record.ts";

/** The names of the tools of a run. Code mode reaches a tool by its name, so each one is an identifier. */
export const TOOLS = {
	run: "workflow__run",
	sh: "workflow__sh",
	sleep: "workflow__sleep",
	input: "workflow__input",
} as const;

const Ran = obj({ code: int(), stdout: str(), stderr: str() });
export type Ran = Static<typeof Ran>;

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
		parameters: obj({ cmd: union([str(), arr(str(), { minItems: 1 })]), cwd: str() }),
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

/** Waits without a process. The end of the wait is fixed when it starts, so a restart does not make it longer. */
export function sleepTool({ durable }: Host): ToolRegistration {
	return durable.defineTool<ReturnType<typeof sleepArgs>, JsonValue, number>({
		name: TOOLS.sleep,
		description: "Waits for a workflow script.",
		callers: ["tools"],
		replay: "safe",
		parameters: sleepArgs(),
		async execute({ ms }, api) {
			const until = api.checkpoint ?? api.now() + ms;

			return api.now() < until ? { kind: "sleep", until, checkpoint: until } : { output: [] };
		},
	});
}

const sleepArgs = () => obj({ ms: int({ minimum: 0 }) });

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
			const answer = await api.readSignal(Answer, "answer", context);

			await api.commit(async (tx) => {
				const record = await tx.doc(Run, run, null);

				if (answer === undefined) record.question = { id, text, task: api.taskId };
				else if (record.question?.id === id) delete record.question;
			}, context);

			if (answer?.kind === "value") return { output: [], structuredOutput: answer.value.text };
			await host.showQuestion?.({ run, id, text }, api, context);

			return { kind: "sleep", signals: [Answer.key("answer")] };
		},
	});
}
