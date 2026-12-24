import type { Context } from "@earendil-works/chord/context";
import type { ToolExecutionApi, Wrap } from "@earendil-works/pi-durable";
import { compile, lit, map, obj, opt, str, tuple, unknown } from "@earendil-works/pi-schema";
import { Host as Vm } from "psychoscript";
import { roleOf } from "../config.ts";
import { AgentAnswer, type AgentCall, AgentDetails, type Host, TurnRefused } from "../host.ts";
import { reach } from "../machine/machine.ts";
import { endWait, machineIsBack, waitAfter } from "../run/away.ts";
import type { Records } from "../run/record.ts";
import { toJson, toObject } from "../text.ts";
import { type Call, type Caller, errorOf, parse, TOOLS } from "./call.ts";
import { sleepIn, sleptIn } from "./sleep.ts";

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

/** An answer that the record keeps: a string on one line of at most 40 characters. */
const SHORT = /^.{1,40}$/u;

/** The input of the task of the engine, which owns the call of an agent step. */
const EngineInput = compile(
	obj({ call: obj({ name: lit(TOOLS.run), arguments: obj({ run: str() }) }, { open: true }) }, { open: true }),
);

/**
 * Records the conversation that the agent tool of the host publishes on the step that runs it, while the engine is
 * parked. A turn starts only when the machine of the run answers, and until then its call waits. A call of the tool that
 * no run made is left as it is.
 */
export function agentWrap(host: Host, records: Records): Wrap {
	const { agentTool } = host;
	const { Run } = records;

	return {
		kind: "tool",
		tool: agentTool,
		wrap: (tool) => ({
			...tool,
			async execute(args, api, context) {
				const run = await runOf(api, context);

				if (run === undefined) return tool.execute(args, api, context);
				const waiter = { records, run, api, context };
				const key = api.callId.slice(api.callId.lastIndexOf("/") + 1);
				const checkpoint = sleptIn(api) ? undefined : api.checkpoint;
				let started = checkpoint !== undefined;

				try {
					if (!started) {
						// SAFETY: the engine makes the arguments, and the tool declares their schema.
						const { cwd, conversation } = args as AgentCall;
						const steps = (await api.snapshot(Run, run, context))?.steps ?? [];
						const known = steps.find((record) => record.key === key)?.conversation;

						// A turn whose new agent is known goes on without a look: a wait would hide that agent from a stop.
						if (known === undefined || conversation !== undefined) await reach(host, cwd, context);
						await machineIsBack(waiter);
						started = true;
					}

					return await tool.execute(
						args,
						{
							...api,
							checkpoint,
							async details(value, detailsContext) {
								await api.details(value, detailsContext);

								if (!agentDetails.check(value)) return;
								const { conversation } = value;

								await api.commit(async (tx) => {
									const step = (await tx.doc(Run, run, null)).steps.find((record) => record.key === key);

									if (step !== undefined) step.conversation = conversation;
								}, detailsContext);
							},
						},
						context,
					);
				} catch (error) {
					context.abortSignal?.throwIfAborted();

					if (started && !(error instanceof TurnRefused)) throw error;

					return sleepIn(api, await waitAfter(error, waiter), context);
				}
			},
			async cancel(args, api, context) {
				const run = await runOf(api, context);

				if (run !== undefined) await endWait({ records, run, api, context });
				await tool.cancel?.(args, sleptIn(api) ? { ...api, checkpoint: undefined } : api, context);
			},
		}),
	};
}

/** The run whose engine made the call, or undefined. */
async function runOf(api: ToolExecutionApi, context: Context): Promise<string | undefined> {
	const owner = (await api.getTask(api.taskId, context))?.owner;
	const input = owner === undefined ? undefined : (await api.getTask(owner, context))?.input;

	return EngineInput.check(input) ? input.call.arguments.run : undefined;
}

/**
 * One turn of an agent, with the model of the call, else of its role, else of the agent that started the run, else of
 * the host. The model and thinking level of that agent go together.
 */
export function agentCall({ host: { agentTool }, run: { cwd }, bundle: { config, caller } }: Caller): Call {
	return {
		step([given]) {
			const [options] = parse("agent", agentArgs, [given]);
			const { as = "default", prompt, schema, conversation } = options;
			const role = roleOf(config.roles ?? {}, as);
			const own = modelOf(role.model, options.provider, options.model);
			const starter = own === undefined ? caller : undefined;
			const model = own ?? starter?.model;
			const thinking = options.thinking ?? role.thinking ?? starter?.thinking;

			const call: AgentCall = {
				name: as,
				prompt,
				cwd,
				...(model === undefined ? {} : { model }),
				...(thinking === undefined ? {} : { thinking }),
				...(schema === undefined ? {} : { schema }),
				...(conversation === undefined ? {} : { conversation }),
			};

			return {
				kind: "agent",
				label: as,
				args: toObject(call),
				settle: true,
				...(conversation === undefined ? {} : { conversation }),
			};
		},
		nested: ({ args }) => ({ tool: agentTool, args }),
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

			return {
				value: { value: toJson(value), conversation },
				conversation,
				...(args.schema !== undefined && typeof value === "string" && SHORT.test(value) ? { answer: value } : {}),
			};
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
