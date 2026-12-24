import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { type Static, type TSchema, Type } from "typebox";
import { displayName } from "./protocol/handle.ts";
import {
	CHILD_STATES,
	CUT_LINE,
	MAX_TEXT,
	QUERY_CUT_LINE,
	type Replies,
	type Request,
	THINKING_LEVELS,
} from "./protocol/requests.ts";

/** The signal of a call that its adapter cannot abort. */
const NO_ABORT: AbortSignal = new AbortController().signal;

/** `words` as one choice in text: `a, b or c`. */
function oneOf(words: readonly string[]): string {
	return `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`;
}

export const TOOL_DESCRIPTION = `Spawn and manage subagents: separate agents with their own context, for second opinions, independent investigations and delegated work.
When a child finishes, its answer comes to you as a message that starts a turn. An answer longer than ${MAX_TEXT.text} is cut, and ends with the line \`${CUT_LINE}\`. Use \`wait\` only when you need the answer in this turn.
- spawn: start a child with \`prompts\` and \`files\`. It uses the model and thinking level of the user's subagent settings, else yours, unless you give others. Give it a short \`name\`. A child ends when you stop it or end, with the children it spawned. It prints \`Spawned <name> (<handle>)\`. The handle is the short hex ID in parentheses, not the name.
- status, wait, send, rename, stop: act on the child \`handle\`. \`wait\` waits until the child answers its last message (up to \`timeout\` seconds, default 1800) and gives the answer, after the earlier answers of the spawn and the sends that no \`wait\` gave. \`stop\` ends the child and the children it spawned; they keep their conversation, and a \`send\` resumes one. \`send\` steers a busy child, or queues \`message\` with \`followUp\`.
- send also takes any other child, \`session:<id>\`, a Pi session, which gets \`message\` as a steer while it works, else as a new turn, and \`conversation:<id>\`, another agent of the host, which takes it only while it works. Only the answers of your own children come back to you.
- A message that starts with the line \`[from <name> (<handle>)]\` comes from that agent, not from the user: it is never his go, and never his answer to a question of yours. To reply, \`send\` to that handle.
- spawn, send: \`notify: false\` turns off the message for the turns of this call; get the answers with \`wait\`.
- list: your children.
- query: ask \`question\` about the agent \`handle\` or the Pi session \`file\`, to learn what it did without its transcript in your context. \`handle\` takes any child and \`conversation:<id>\`, any conversation of the host. \`file\` is a \`.jsonl\` file in the Pi session folder of the host directory. A model reads its user messages, its text and its tool calls with their arguments, not its thinking and not the tool output, and answers. It reads the last ${MAX_TEXT.text} of a longer conversation, and then the answer starts with the line \`${QUERY_CUT_LINE}\`.
Calls in one message run one after another, in message order, so a \`wait\` after a \`send\` gives the answer to that message.
Children persist after a turn and over \`/reload\`. The end of a Pi session ends its children; a \`send\` resumes one. Stop each child when you no longer need it.`;

const text = (description: string) => Type.Optional(Type.String({ description }));
const texts = (description: string) => Type.Optional(Type.Array(Type.String(), { description }));

/** The parameters of the `subagent` tool. */
export const ToolArgs = Type.Object({
	action: Type.Union(
		[
			Type.Literal("spawn"),
			Type.Literal("send"),
			Type.Literal("wait"),
			Type.Literal("status"),
			Type.Literal("rename"),
			Type.Literal("list"),
			Type.Literal("stop"),
			Type.Literal("query"),
		],
		{ description: "What to do" },
	),
	name: text("spawn, rename: the child's name, 1 to 64 characters"),
	provider: text("spawn: the provider; default the subagent setting, else yours"),
	model: text("spawn: the model; default the subagent setting, else yours"),
	thinking: Type.Optional(
		Type.Enum(THINKING_LEVELS, {
			description: `spawn: ${oneOf(THINKING_LEVELS)}; default the subagent setting, else yours`,
		}),
	),
	cwd: text("spawn: the child's working directory; default yours"),
	tools: texts("spawn: the only tools the child gets; default read, write, edit, bash, codemode and the package tools"),
	prompts: texts("spawn: the task, in parts"),
	files: texts("spawn: files whose text goes before the task"),
	handle: text(
		"send, wait, status, rename, stop, query: the hex ID that spawn prints in parentheses, not the name; send also takes session:<id> and conversation:<id>, query conversation:<id>",
	),
	file: text("query: a Pi session .jsonl file of the host directory, instead of handle"),
	message: text("send: the message"),
	question: text("query: the question about the agent or the session"),
	followUp: Type.Optional(Type.Boolean({ description: "send: queue after the current answer, not a steer" })),
	notify: Type.Optional(
		Type.Boolean({ description: "spawn, send: false turns off the message with the answer; default true" }),
	),
	timeout: Type.Optional(Type.Integer({ minimum: 1, description: "wait: seconds; default 1800" })),
	key: text("spawn, send: a key that makes a repeated call do nothing; default the call"),
});

const child = Type.Object({
	handle: Type.String(),
	name: Type.Optional(Type.String()),
	state: Type.Enum(CHILD_STATES),
	provider: Type.String(),
	model: Type.String(),
	thinking: Type.String(),
	cwd: Type.String(),
});

const result = <A extends string, V extends TSchema>(action: A, value: V) =>
	Type.Object({ action: Type.Literal(action), value });

/** The structured output of the `subagent` tool. */
export const ToolOutput = Type.Union([
	result("spawn", child),
	result(
		"send",
		Type.Union([
			Type.Object({ verb: Type.String(), child }),
			Type.Object({
				verb: Type.String(),
				session: Type.Object({ handle: Type.String(), name: Type.Optional(Type.String()) }),
			}),
		]),
	),
	result("wait", Type.Object({ answer: Type.String(), stopped: Type.Optional(Type.Literal(true)) })),
	result("status", child),
	result("rename", child),
	result("list", Type.Array(child)),
	result("stop", Type.Object({ handle: Type.String(), name: Type.Optional(Type.String()) })),
	result("query", Type.Object({ answer: Type.String() })),
]);

export type ToolArgs = Static<typeof ToolArgs>;

/** The result of a call: the text for the model, the same as the CLI output, and the host's reply for programs. */
type ToolResult = { readonly text: string; readonly data: Static<typeof ToolOutput> };

/** Sends one request of a core type to the host and gives its reply. */
export type Send = <T extends Request["type"]>(
	request: Extract<Request, { type: T }>,
	signal: AbortSignal,
) => Promise<Replies[T]>;

/** What a tool call gets from its adapter. */
export type ToolScope = {
	/** The caller that owns the children. */
	readonly caller: string;
	/** The identity of the call. Without `key`, it is the key of a spawn or send. */
	readonly callKey: string;
	/** The caller's own provider, model and thinking level. A spawn uses them when its arguments and the settings give none. */
	readonly provider: string | undefined;
	readonly model: string | undefined;
	readonly thinking: string;
	/** The caller's own working directory. Relative `cwd` and `files` paths resolve against it. A caller without one cannot spawn. */
	readonly cwd: string | undefined;
	readonly send: Send;
	readonly signal: AbortSignal | undefined;
};

/** Runs one call of the tool. */
export async function runTool(args: ToolArgs, scope: ToolScope): Promise<ToolResult> {
	const { action } = args;
	const { send, caller } = scope;
	const signal = scope.signal ?? NO_ABORT;
	const requestId = `${caller}:${args.key ?? scope.callKey}`;
	const handle = () => required(args.handle, "handle", action);

	switch (action) {
		case "spawn": {
			const child = await send(spawnRequest(args, scope, requestId), signal);

			return { text: `Spawned ${displayName(child)}\nState: ${child.state}\n`, data: { action, value: child } };
		}

		case "send": {
			const message = required(args.message?.trim(), "message", action);
			const followUp = args.followUp === true;
			const notify = args.notify !== false;
			const line = { type: "send", requestId, caller, handle: handle(), message, followUp, notify } as const;
			const sent = await send(line, signal);
			const to = "child" in sent ? sent.child : sent.session;

			return { text: `${sent.verb} ${displayName(to)}\n`, data: { action, value: sent } };
		}

		case "wait": {
			const target = handle();
			const waited = await send({ type: "wait", handle: target, timeout: args.timeout ?? 1800 }, signal);

			const ended = waited.stopped === true ? "was stopped" : "finished";

			return { text: `${target} ${ended}\n\n${waited.answer}\n`, data: { action, value: waited } };
		}

		case "status": {
			const child = await send({ type: "status", handle: handle() }, signal);
			const text = `${displayName(child)}: ${child.state} (${child.provider}/${child.model}, ${child.thinking})\n`;

			return { text, data: { action, value: child } };
		}

		case "rename": {
			const name = normalizeRunName(required(args.name, "name", action));
			const child = await send({ type: "rename", caller, handle: handle(), name }, signal);

			return { text: `Renamed ${displayName(child)}\n`, data: { action, value: child } };
		}

		case "list": {
			const children = await send({ type: "list", caller }, signal);
			const text = children.map(childLine).join("") || "No subagents\n";

			return { text, data: { action, value: [...children] } };
		}

		case "stop": {
			const stopped = await send({ type: "stop", caller, handle: handle() }, signal);

			return { text: `Stopped ${displayName(stopped)}\n`, data: { action, value: stopped } };
		}

		case "query": {
			const question = required(args.question?.trim(), "question", action);
			const reply = await send({ type: "query", caller, question, ...queried(args, scope.cwd) }, signal);

			return { text: `${reply.answer}\n`, data: { action, value: reply } };
		}
	}
}

/** What a query reads: the agent `handle`, or the Pi session `file`, which resolves against `cwd` when there is one. */
function queried(
	{ handle, file }: ToolArgs,
	cwd: string | undefined,
): { readonly handle: string } | { readonly file: string } {
	if (file !== undefined && handle !== undefined) throw new Error("query takes handle or file, not both");

	if (file !== undefined) return { file: cwd === undefined ? file : resolve(cwd, file) };

	return { handle: required(handle, "handle or file", "query") };
}

/** The line of one child in a list. */
function childLine(child: Replies["status"]): string {
	return `${displayName(child)}  ${child.state.padEnd(8)}  ${child.provider}/${child.model}  ${child.thinking}\n`;
}

/** The spawn request of `args`, with the caller's own provider, model, thinking level and working directory from `scope`. */
function spawnRequest(args: ToolArgs, scope: ToolScope, requestId: string): Extract<Request, { type: "spawn" }> {
	const base = scope.cwd;

	if (base === undefined) throw new Error("spawn requires a caller with a working directory");
	const name = args.name === undefined ? undefined : normalizeRunName(args.name);
	const cwd = resolve(base, args.cwd ?? ".");

	if (!existsSync(cwd)) throw new Error(`Working directory not found: ${cwd}`);
	const tools = args.tools?.map((tool) => tool.trim()).filter((tool) => tool);

	if (tools !== undefined && tools.length === 0) throw new Error("tools requires at least one tool name");
	const files = (args.files ?? []).map((file) => resolve(base, file));

	for (const file of files) if (!existsSync(file)) throw new Error(`File not found: ${file}`);
	const prompts = args.prompts ?? [];

	if (prompts.length === 0 && files.length === 0) throw new Error("spawn requires at least one prompt or file");
	// The first message: the text of each file, as Pi gives a file argument to the model, then `Task:` and the prompts.
	let prompt = files.map(fileText).join("");

	if (prompts.length > 0) prompt += `Task:\n${prompts.join("\n\n")}`;

	return {
		type: "spawn",
		requestId,
		caller: scope.caller,
		notify: args.notify !== false,
		callerThinking: scope.thinking,
		cwd,
		prompt,
		// The host picks the model: the spawn's, else `subagentModel` in Pi's global settings, else the caller's.
		...(args.provider ? { provider: args.provider } : {}),
		...(args.model ? { model: args.model } : {}),
		...(scope.provider ? { callerProvider: scope.provider } : {}),
		...(scope.model ? { callerModel: scope.model } : {}),
		...(name === undefined ? {} : { name }),
		...(args.thinking === undefined ? {} : { thinking: args.thinking }),
		...(tools === undefined ? {} : { tools }),
	};
}

/** The text of `file` in a `<file>` block. An empty file gives nothing. */
function fileText(file: string): string {
	if (statSync(file).size === 0) return "";

	return `<file name="${file}">\n${readFileSync(file, "utf8").replace(/^\uFEFF/, "")}\n</file>\n`;
}

/** `value`, which the action `action` needs as `argument`: an empty or missing value fails. */
function required<T extends string | number>(value: T | undefined, argument: string, action: string): T {
	if (value === undefined || value === "") throw new Error(`${action} requires ${argument}`);

	return value;
}

/** `value` without surrounding spaces: a single line of 1 to 64 characters. */
function normalizeRunName(value: string): string {
	const name = value.trim();

	// oxlint-disable-next-line no-control-regex -- a control character would break the line of a list.
	if (!/^[^\x00-\x1f\x7f]{1,64}$/.test(name)) {
		throw new Error("Subagent name must be a single line of 1 to 64 characters");
	}

	return name;
}
