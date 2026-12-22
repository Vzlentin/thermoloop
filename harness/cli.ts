#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { Value } from "typebox/value";
import { request } from "./client/client.ts";
import { cliCaller, HARNESS_HOST, PI_MODEL, PI_PROVIDER, PI_REASONING_LEVEL } from "./protocol/env.ts";
import { addHost, checkHost, hostDir, MAIN_HOST, readHosts } from "./protocol/hosts.ts";
import { errorMessage, isThinkingLevel } from "./protocol/requests.ts";
import { type ListTarget, parseHandle, type TargetRef } from "./protocol/target.ts";
import { Todo, TodoState } from "./protocol/todo.ts";
import { runQuery, runStop, runTodoTool, runTool, type TodoToolArgs, type ToolArgs, type ToolScope } from "./tool.ts";

function fail(message: string): never {
	throw new Error(message);
}

/** A command of the CLI: its lines in the usage, and what it runs. `host` is the `--host` value. */
type Command = {
	readonly usage: readonly string[];
	run(args: string[], host: string | undefined): Promise<void> | void;
};

function usage(): never {
	const lines = [...COMMANDS.values()].flatMap((command) => command.usage);

	fail(`Usage:
${lines.join("\n")}
Any command takes --host <name> before it; without it, the host is ${HARNESS_HOST}, then the cwd.`);
}

function valueAfter(args: string[], index: number, option: string): string {
	const value = args[index + 1];

	if (!value || value.startsWith("--")) fail(`${option} requires a value`);

	return value;
}

function thinkingLevel(value: string): ModelThinkingLevel {
	if (!isThinkingLevel(value)) fail(`Invalid thinking level: ${value}`);

	return value;
}

function spawnArgs(args: string[]): ToolArgs {
	const spawn: ToolArgs = { action: "spawn" };
	const prompts: string[] = [];
	const files: string[] = [];

	for (let i = 0; i < args.length; i += 2) {
		const option = args[i];

		switch (option) {
			case "--name":
				spawn.name = valueAfter(args, i, option);
				break;
			case "--provider":
				spawn.provider = valueAfter(args, i, option);
				break;
			case "--model":
				spawn.model = valueAfter(args, i, option);
				break;
			case "--thinking":
				spawn.thinking = thinkingLevel(valueAfter(args, i, option));
				break;
			case "--cwd":
				spawn.cwd = valueAfter(args, i, option);
				break;
			case "--tools":
				spawn.tools = valueAfter(args, i, option).split(",");
				break;
			case "--prompt":
				prompts.push(valueAfter(args, i, option));
				break;
			case "--file":
				files.push(valueAfter(args, i, option));
				break;
			default:
				fail(`Unknown spawn argument: ${option}`);
		}
	}

	return { ...spawn, prompts, files };
}

function sendArgs(args: string[]): ToolArgs {
	const [handle, ...rest] = args;

	if (!handle) usage();
	let followUp = false;
	const messageParts: string[] = [];

	for (const arg of rest) {
		if (arg === "--follow-up") followUp = true;
		else if (arg.startsWith("--")) fail(`Unknown send argument: ${arg}`);
		else messageParts.push(arg);
	}

	return { action: "send", handle, message: messageParts.join(" "), followUp };
}

function waitArgs(args: string[]): ToolArgs {
	const [handle, ...rest] = args;

	if (!handle) usage();

	if (rest.length === 0) return { action: "wait", handle };

	if (rest.length !== 2 || rest[0] !== "--timeout") usage();
	const timeout = Number(rest[1]);

	if (!Number.isInteger(timeout) || timeout <= 0) fail("--timeout must be a positive integer");

	return { action: "wait", handle, timeout };
}

/** The arguments of `status`: one handle. */
function handleArgs(action: "status", args: string[]): ToolArgs {
	const [handle] = args;

	if (args.length !== 1 || handle === undefined) usage();

	return { action, handle };
}

function renameArgs(args: string[]): ToolArgs {
	const [handle, name] = args;

	if (args.length !== 2 || handle === undefined || name === undefined) usage();

	return { action: "rename", handle, name };
}

function listArgs(args: string[]): ToolArgs {
	if (args.length !== 0) usage();

	return { action: "list" };
}

/** A call of the todo tool from the arguments of `todo`, with the list of its target option. */
type TodoCall = { readonly args: TodoToolArgs; readonly target: ListTarget };

function todoArgs(args: string[]): TodoCall {
	const words: string[] = [];
	let target: ListTarget | undefined;
	let text: string | undefined;

	for (let i = 0; i < args.length; i++) {
		const arg = args[i] ?? "";

		switch (arg) {
			case "--handle":
				target = onlyTarget(target, { handle: valueAfter(args, i, arg) });
				i++;
				break;
			case "--conversation":
				target = onlyTarget(target, { conversation: valueAfter(args, i, arg) });
				i++;
				break;
			case "--text":
				if (text !== undefined) usage();
				text = valueAfter(args, i, arg);
				i++;
				break;
			default:
				if (arg.startsWith("--")) fail(`Unknown todo argument: ${arg}`);
				words.push(arg);
		}
	}

	const [action = "list", ...rest] = words;
	let call: TodoCall["args"];

	switch (action) {
		case "list":
			if (rest.length !== 0 || text !== undefined) usage();
			call = { action };
			break;
		case "add":
			if (rest.length === 0 || text !== undefined) usage();
			call = { action, text: rest.join(" ") };
			break;
		case "set": {
			const [id, state] = rest;

			if (rest.length !== 2 || id === undefined || state === undefined) usage();
			call = { action, id: todoId(id), state: todoState(state) };

			if (text !== undefined) call.text = text;
			break;
		}

		default:
			usage();
	}

	return { args: call, target: target ?? {} };
}

/** `next`, the target of a todo option, when no option gave a target before. Otherwise it prints the usage. */
function onlyTarget(current: ListTarget | undefined, next: ListTarget): ListTarget {
	if (current !== undefined) usage();

	return next;
}

function todoId(value: string): number {
	const id = Number(value);

	if (!Value.Check(Todo.properties.id, id)) fail(`Invalid todo id: ${value}`);

	return id;
}

function todoState(value: string): TodoState {
	if (!Value.Check(TodoState, value)) fail(`Invalid todo state: ${value}`);

	return value;
}

/** Runs `todo` as a call of the todo tool, and prints its output. */
async function todoCommand(args: string[], host: string | undefined): Promise<void> {
	const call = todoArgs(args);
	const { text } = await runTodoTool(call.args, cliScope(host), call.target);

	process.stdout.write(text);
}

/** Adds the host `name` with the real path of `dir` to `hosts.json`. */
function createCommand(args: string[]): void {
	const [name, option, dir] = args;

	if (args.length !== 3 || name === undefined || option !== "--cwd" || dir === undefined) usage();

	process.stdout.write(`Created ${name} (${addHost(name, dir)})\n`);
}

function hostsCommand(args: string[]): void {
	if (args.length !== 0) usage();

	for (const [name, dir] of Object.entries(readHosts())) process.stdout.write(`${name}  ${dir}\n`);
	process.stdout.write(`${MAIN_HOST}\n`);
}

/**
 * Runs the host `name` in this process with Pi's models. It exits at once when another host runs. The name comes only
 * from `--host`, not from the env: a host can start from the shell of a child of another host.
 */
async function hostCommand(args: string[], name: string): Promise<void> {
	if (args.length !== 0) usage();

	const { createAgentSessionServices, ExtensionRunner, ModelRegistry, SessionManager } =
		await import("@earendil-works/pi-coding-agent");

	const { runHost } = await import("./host/run.ts");
	const cwd = hostDir(name);
	const { modelRuntime, resourceLoader } = await createAgentSessionServices({ cwd });
	const { extensions, runtime } = resourceLoader.getExtensions();

	const runner = new ExtensionRunner(
		extensions,
		runtime,
		cwd,
		SessionManager.inMemory(cwd),
		new ModelRegistry(modelRuntime),
	);

	runtime.createContext = () => runner.createContext();

	const host = await runHost({
		host: name,
		cwd,
		models: modelRuntime,
	});

	if (host === undefined) {
		process.stderr.write(`Another harness host runs (pid ${process.pid} exits)\n`);
		process.exit(0);
	}

	for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void host.close());
	await host.closed;
	process.exit(0);
}

/**
 * The target of `args`, `<handle>` or `--conversation <id>`, and the words after it. A first word that starts with
 * `--` is not a handle.
 */
function commandTarget(args: string[]): { ref: TargetRef; rest: string[] } {
	const [first, id, ...rest] = args;

	if (first === "--conversation" && id) return { ref: { conversation: id }, rest };

	if (first === undefined || first.startsWith("--")) usage();

	return { ref: { handle: first }, rest: args.slice(1) };
}

/**
 * What `harness query` reads, and the words after it: `--file <path>`, a Pi session file that resolves against the cwd
 * of this process, `conversation:<id>`, or what `commandTarget` takes.
 */
function queryTarget(args: string[]) {
	const [first, value, ...rest] = args;

	if (first === "--file" && value) return { ref: { file: resolve(value) }, rest };
	const handle = first === undefined ? undefined : parseHandle(first);

	return handle?.kind === "conversation"
		? { ref: { conversation: handle.id }, rest: args.slice(1) }
		: commandTarget(args);
}

/**
 * Prints the answer of the query model to a question about a conversation of the host, by handle,
 * `conversation:<id>` or `--conversation <id>`, or about a Pi session file of the host directory with `--file <path>`.
 */
async function queryCommand(args: string[], host: string | undefined): Promise<void> {
	const { ref, rest } = queryTarget(args);
	const question = rest.join(" ").trim();

	if (question === "") usage();
	const { text } = await runQuery(ref, question, cliScope(host));

	process.stdout.write(text);
}

/** Stops a child, or the child of the conversation `<id>` with `--conversation <id>`, and the children it spawned. */
async function stopCommand(args: string[], host: string | undefined): Promise<void> {
	const { ref, rest } = commandTarget(args);

	if (rest.length > 0) usage();
	const { text } = await runStop(ref, cliScope(host));

	process.stdout.write(text);
}

/**
 * The scope of a tool call of the CLI, to the host `host`. The caller is `PI_SESSION_ID`, or `cli` outside Pi. The
 * host gives a spawn the `subagentModel` and `subagentThinkingLevel` of Pi's global settings, else `PI_PROVIDER`,
 * `PI_MODEL` and `PI_REASONING_LEVEL`.
 */
function cliScope(host: string | undefined): ToolScope {
	return {
		caller: cliCaller(process.env),
		callKey: randomUUID(),
		provider: process.env[PI_PROVIDER],
		model: process.env[PI_MODEL],
		thinking: process.env[PI_REASONING_LEVEL] || "medium",
		cwd: process.cwd(),
		send: (message, signal) => request(message, { start: true, signal, host }),
		signal: undefined,
	};
}

/** A command that runs as a call of the `subagent` tool. */
function toolCommand(lines: readonly string[], parse: (args: string[]) => ToolArgs): Command {
	return {
		usage: lines,
		async run(args, host) {
			const { text } = await runTool(parse(args), cliScope(host));

			process.stdout.write(text);
		},
	};
}

/** The commands of the CLI, in the order of the usage. */
const COMMANDS: ReadonlyMap<string, Command> = new Map(
	Object.entries({
		spawn: toolCommand(
			[
				"  harness spawn [--name <name>] [--provider <provider>] [--model <model>] [--thinking <level>]",
				"    [--cwd <dir>] [--tools <names>] (--prompt <text> | --file <path>)...",
			],
			spawnArgs,
		),
		status: toolCommand(["  harness status <handle>"], (args) => handleArgs("status", args)),
		rename: toolCommand(["  harness rename <handle> <name>"], renameArgs),
		send: toolCommand(["  harness send <handle> [--follow-up] <message>"], sendArgs),
		wait: toolCommand(["  harness wait <handle> [--timeout <seconds>]"], waitArgs),
		stop: { usage: ["  harness stop (<handle> | --conversation <id>)"], run: stopCommand },
		list: toolCommand(["  harness list"], listArgs),
		query: {
			usage: ["  harness query (<handle> | --conversation <id> | --file <path>) <question>"],
			run: queryCommand,
		},
		todo: {
			usage: [
				"  harness todo [list | add <text> | set <id> <state> [--text <text>]]",
				"    [--handle <handle> | --conversation <id>]",
			],
			run: todoCommand,
		},
		host: { usage: [], run: (args, host) => hostCommand(args, checkHost(host ?? MAIN_HOST)) },
		create: { usage: ["  harness create <name> --cwd <dir>"], run: createCommand },
		hosts: { usage: ["  harness hosts"], run: hostsCommand },
	} satisfies Record<string, Command>),
);

/** Runs a command of the table. Any other word gives the usage. */
async function main(): Promise<void> {
	const all = process.argv.slice(2);
	// Only before the command, so a message or a prompt can contain the word.
	let host: string | undefined;

	if (all[0] === "--host") {
		host = valueAfter(all, 0, "--host");
		all.splice(0, 2);
	}

	const [command, ...args] = all;
	const known = command === undefined ? undefined : COMMANDS.get(command);

	if (known === undefined) usage();
	await known.run(args, host);
}

main().catch((cause: unknown) => {
	process.stderr.write(`${errorMessage(cause)}\n`);
	process.exitCode = 1;
});
