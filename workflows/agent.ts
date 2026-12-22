import type { Wrap } from "@earendil-works/pi-durable";
import { compile, lit, map, obj, opt, str, tuple, unknown } from "@earendil-works/pi-schema";
import { Host as Vm } from "psychoscript";
import { type Call, type Caller, errorOf, parse, TOOLS } from "./call.ts";
import { roleOf } from "./config.ts";
import { AgentAnswer, type AgentCall, AgentDetails, type Host } from "./host.ts";
import type { Records } from "./record.ts";
import { toJson, toObject } from "./text.ts";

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
			},
		}),
	};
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
