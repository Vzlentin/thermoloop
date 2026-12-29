// The process of the bare host: pi-durable on the SQLite file of its folder, with an agent tool on a fake provider. The
// test process, its parent, calls the verbs and decides the turns.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import * as durable from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { type ExecutionEnv, ExecutionError, err, FileError } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createBashTool } from "@earendil-works/pi-durable/tools";
import { compile } from "@earendil-works/pi-schema";
import { AgentAnswer, AgentCall, MachineAway, TurnRefused } from "../host.ts";
import { workflows } from "../index.ts";
import { type BareAnswer, type FromHost, MACHINE, MODELS, PROVIDER, SWITCHES, type ToHost } from "./protocol.ts";

const folder = process.argv[2] ?? "";
const turns = new Map<number, (answer: BareAnswer) => void>();
let lastTurn = 0;

function send(message: FromHost): void {
	process.send?.(message);
}

const aheadFile = join(folder, SWITCHES.ahead);

if (existsSync(aheadFile)) {
	const ahead = Number(readFileSync(aheadFile, "utf8"));
	const now = Date.now;

	Date.now = () => now() + ahead;
}

const LOST = "pi-env connection lost";
const isOn = (name: string) => existsSync(join(folder, name));

/** The environment of `MACHINE`. Its errors while the link is cut are those of a remote environment of pi-env. */
function machineEnv(cwd: string): ExecutionEnv {
	return new Proxy(new NodeExecutionEnv({ cwd }), {
		get(env, name) {
			const value: unknown = Reflect.get(env, name, env);

			if (typeof value !== "function") return value;

			return async (...args: unknown[]) => {
				if (name === "exec" && isOn(SWITCHES.broken)) return err(new ExecutionError("unknown", "broken"));

				if (name === "cleanup" || !isOn(SWITCHES.away)) return value.apply(env, args);

				return err(name === "exec" ? new ExecutionError("unknown", LOST) : new FileError("unknown", LOST));
			};
		},
	});
}

const faux = fauxProvider({ provider: PROVIDER, models: MODELS.map((id) => ({ id })) });
const models = createModels();

models.setProvider(faux.provider);

function promptOf({ messages }: TranscriptContext): string {
	const content = messages.findLast(({ role }) => role === "user")?.content ?? "";

	return typeof content === "string"
		? content
		: content.map((block) => ("text" in block ? String(block.text) : "")).join("");
}

/** What the bash call printed that the agent made in this turn, or undefined before one. */
function outputOf({ messages }: TranscriptContext): string | undefined {
	const last = messages.at(-1);

	if (last?.role !== "toolResult") return undefined;

	return last.content.map((block) => ("text" in block ? String(block.text) : "")).join("");
}

const agent = durable.defineTool<typeof AgentCall, { conversation: string }, { conversation: durable.ConversationId }>({
	name: "agent",
	description: "Runs one turn of an agent.",
	replay: "safe",
	parameters: AgentCall,
	structuredOutputSchema: AgentAnswer,
	async execute(call, api, context) {
		if (api.checkpoint === undefined) {
			if (isOn(SWITCHES.refused)) {
				appendFileSync(join(folder, "refusals"), "refused\n");
				throw new TurnRefused("the folder can't be placed");
			}

			const id = await api.commit(async (tx) => {
				const known = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0]?.id;
				const given = (await tx.conversation(Number(call.conversation) as durable.ConversationId))?.id;

				const conversation =
					known ?? given ?? (await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } })).id;

				const [provider = PROVIDER, modelId = MODELS[0]] = call.model?.split("/") ?? [];

				await durable.configure(tx, conversation, { model: { provider, modelId }, cwd: call.cwd });

				return conversation;
			}, context);

			await api.details({ conversation: String(id) }, context);
			const conversation = await api.conversation(id, context);

			await conversation?.submit(
				{
					type: "input",
					content: call.prompt,
					requestId: `turn-${api.taskId}`,
					notify: { taskId: api.taskId, key: "turn" },
				},
				context,
			);

			return { kind: "sleep", signals: [durable.SubmissionSettled.key("turn")], checkpoint: { conversation: id } };
		}

		const { conversation } = api.checkpoint;
		const settled = await api.readSignal(durable.SubmissionSettled, "turn", context);

		if (settled?.kind !== "value" || settled.value.answer === undefined) {
			throw new Error(`the agent gave no answer: ${JSON.stringify(settled)}`);
		}

		const { answer } = settled.value;
		const message = (await api.commit((tx) => tx.entry(answer), context))?.model?.[0];
		const blocks = message?.role === "assistant" ? message.content : [];
		const text = blocks.map((block) => (block.type === "text" ? block.text : "")).join("");
		const base = { conversation: String(conversation) };

		if (call.schema === undefined) return { output: [], structuredOutput: { ...base, text } };
		const result: JsonValue = JSON.parse(text);

		if (!compile(call.schema).check(result)) throw new Error("the answer does not match the schema");

		return { output: [], structuredOutput: { ...base, result } };
	},
	async cancel(_call, api, context) {
		if (api.checkpoint === undefined) return;
		await (await api.conversation(api.checkpoint.conversation, context))?.abort(context);
	},
});

const { extension, verbs } = workflows({
	durable,
	agentTool: agent.name,
	async machine(cwd) {
		if (isOn(SWITCHES.forbidden)) throw new Error("the agents have no Work there");

		if (isOn(SWITCHES.away)) throw new MachineAway(MACHINE, LOST);

		return { env: machineEnv(cwd), runsDir: join(folder, "runs"), configDir: join(folder, "config") };
	},
	machineTools: ["bash"],
	kitDir: fileURLToPath(new URL("../../kit", import.meta.url)),
	async showQuestion(question) {
		send({ kind: "shown", question });
	},
	async hideQuestion(question) {
		send({ kind: "hidden", question });
	},
});

const registry = durable.createRegistry();

registry.install(
	createCodemodeExtension({ models: false, sandbox: new CodemodeSandbox({ memoryLimitBytes: 64 * 1024 * 1024 }) }),
);

registry.install(extension);

registry.install(durable.defineExtension({ name: "agents", tools: [agent, createBashTool()] }));

const harness = await durable.Harness.open(
	await openNodeSqliteStorage(join(folder, "store.sqlite")),
	{
		models,
		registry,
		settings: { retry: { maxRetries: 5, baseDelayMs: 10 } },
		env: ({ cwd }) => machineEnv(cwd ?? folder),
	},
	context,
);

/** Gives the fake provider one answer more, which asks the test process. */
function expectTurn(): void {
	faux.appendResponses([
		async (transcript, _options, _state, { id }) => {
			expectTurn();
			const turn = ++lastTurn;
			const { promise, resolve } = Promise.withResolvers<BareAnswer>();

			turns.set(turn, resolve);
			send({
				kind: "turn",
				id: turn,
				turn: { prompt: promptOf(transcript), model: `${PROVIDER}/${id}`, output: outputOf(transcript) },
			});
			const answer = await promise;

			if ("fail" in answer) {
				return fauxAssistantMessage("", { stopReason: "error", errorMessage: answer.fail });
			}

			if ("bash" in answer) {
				return fauxAssistantMessage([fauxToolCall("bash", { command: answer.bash })], { stopReason: "toolUse" });
			}

			return fauxAssistantMessage("text" in answer ? answer.text : JSON.stringify(answer.result));
		},
	]);
}

function call(message: Extract<ToHost, { kind: "call" }>): Promise<unknown> {
	switch (message.verb) {
		case "start":
			return verbs.start(message.input, harness, context);
		case "list":
			return verbs.list(message.input, harness, context);
		case "show":
			return verbs.show(message.input, harness, context);
		case "answer":
			return verbs.answer(message.input, harness, context);
		case "stop":
			return verbs.stop(message.input, harness, context);
		case "asked":
			return verbs.asked(message.input, harness, context);
		case "change":
			return verbs.change(message.input, harness, context);
		case "patch":
			return verbs.patch(message.input, harness, context);
		case "clean":
			return verbs.clean(message.input, harness, context);
	}
}

process.on("message", (message: ToHost) => {
	if (message.kind === "answer") {
		turns.get(message.id)?.(message.answer);
		turns.delete(message.id);

		return;
	}

	if (message.kind === "idle") {
		send({ kind: "done", id: message.id, value: !harness.wake().active });

		return;
	}

	call(message).then(
		(value) => send({ kind: "done", id: message.id, value }),
		(error: unknown) => send({ kind: "failed", id: message.id, error: String(error) }),
	);
});

process.on("disconnect", () => process.exit());

expectTurn();

harness.resume();

send({ kind: "ready" });
