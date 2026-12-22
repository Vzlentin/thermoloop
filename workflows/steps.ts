// The steps that the workflows bring themselves, as tools that only the engine calls: a command, a wait, a question.
import type { JsonValue } from "@earendil-works/chord/json";
import type { ToolRegistration, Wrap } from "@earendil-works/pi-durable";
import { arr, compile, int, lit, obj, type Static, str, union } from "@earendil-works/pi-schema";
import { AgentDetails, type Host } from "./host.ts";
import type { Records } from "./record.ts";
import { messageOf } from "./text.ts";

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

const Details = compile(AgentDetails);

/** The input of the task of the engine, which owns the call of an agent step. */
const EngineInput = compile(
	obj({ call: obj({ name: lit(TOOLS.run), arguments: obj({ run: str() }) }, { open: true }) }, { open: true }),
);

/**
 * Records the conversation that the agent tool of the host publishes on the step that runs it, while the engine is
 * parked. A call of the tool that no run made is left as it is.
 */
export function agentWrap({ agentTool }: Host, { Run }: Records): Wrap {
	return {
		kind: "tool",
		tool: agentTool,
		wrap: (tool) => ({
			...tool,
			async execute(args, api, context) {
				const owner = (await api.getTask(api.taskId, context))?.owner;
				const input = owner === undefined ? undefined : (await api.getTask(owner, context))?.input;

				if (!EngineInput.check(input)) return tool.execute(args, api, context);
				const { run } = input.call.arguments;
				const key = api.callId.slice(api.callId.lastIndexOf("/") + 1);

				return tool.execute(
					args,
					{
						...api,
						async details(value, detailsContext) {
							await api.details(value, detailsContext);

							if (!Details.check(value)) return;
							const { conversation } = value;

							await api.commit(async (tx) => {
								const step = (await tx.doc(Run, run, null)).steps.find((record) => record.key === key);

								if (step !== undefined) step.conversation = conversation;
							}, detailsContext);
						},
					},
					context,
				);
			},
		}),
	};
}
