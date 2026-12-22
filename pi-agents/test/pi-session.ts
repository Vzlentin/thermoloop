import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import type { Message } from "@earendil-works/pi-ai";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import {
	type AgentSession,
	createAgentSession,
	DefaultResourceLoader,
	type ExtensionUIContext,
	ModelRuntime,
	SessionManager,
	type Theme,
} from "@earendil-works/pi-coding-agent";
import { Text, TuiAltScreen } from "@earendil-works/pi-tui";
import { expect, it, vi } from "vite-plus/test";
import { connect } from "../../harness/client/client.ts";
import { setEntry } from "../../harness/protocol/entries.ts";
import { root, setUp, startHostProcess, tearDown } from "../../harness/test/helpers.ts";
import type { Turn } from "../../pi-workflows/test/harness-host.ts";
import { type FakeTerminal, fakeTerminal } from "../../tui/test/fake-terminal.ts";
import type { FakeAnswer } from "../../workflows/test/conformance.ts";
import { MODELS, PROVIDER } from "../../workflows/test/protocol.ts";
import { callText, reply, textOf } from "./fixtures/fake-provider.ts";

/** The folder of the package under test. */
export const PI_AGENTS = fileURLToPath(new URL("..", import.meta.url));

/** The harness entry that serves the fake model to the children of the host. */
const FAKE_MODEL = fileURLToPath(new URL("../../pi-workflows/test/fixtures/fake-model.ts", import.meta.url));

/** The chat of Pi on the fake terminal. */
export const CHAT_TEXT = "The chat of Pi";

/** The virtual model of a session, which the host does not know. */
const VIRTUAL_PROVIDER = "router";
const VIRTUAL_MODEL = "auto";

/** How long a test waits to see that nothing more comes. */
export const QUIET_MS = 3000;

/** The fake UI of the session: what the extension showed, and the editor of the user. */
export type FakeUi = {
	readonly context: ExtensionUIContext;
	/** The terminal of Pi, on which Pi's own TUI shows `CHAT_TEXT`. */
	readonly terminal: FakeTerminal;
	readonly notifications: string[];
	/** The titles and options of each select, in order. */
	readonly selects: { readonly title: string; readonly options: readonly string[] }[];
	/** Picks the option of a select. */
	choose: (options: readonly string[]) => string | undefined;
	/** The lines of the widgets that the extension shows now, without colours. */
	widgetText(): string;
	/** Puts `text` in the editor, as the user types it. */
	type(text: string): void;
	/** Submits the text of the editor, as the user presses Enter. */
	submit(): Promise<void>;
	/** Stops the TUI of Pi. */
	stop(): void;
};

/** A harness host process with the fake model, in temporary folders. */
export type FakeHost = {
	/** The folder of the sessions. */
	readonly cwd: string;
	/** Holds the turns of children whose prompt is `prompt` until the call of the function that it gives. */
	holdChild(prompt: string): () => void;
	/** Ends the host process with SIGKILL, and waits for its end. */
	kill(): Promise<void>;
	/** Starts the host process again. */
	restart(): Promise<void>;
};

/** A Pi session with the extension, on a harness host process with the fake model, in temporary folders. */
export type PiSession = FakeHost & {
	readonly session: AgentSession;
	readonly ui: FakeUi;
	/** What happened in the session, in order: `settled`, `start`, `<role>:<text>` and `custom:<type>:<text>`. */
	readonly timeline: string[];
	/** Holds the turns of the session whose last message is `said` until the call of the function that it gives. */
	holdSession(said: string): () => void;
	/** The texts of the `subagent-answer` messages of the session. */
	answers(): string[];
	/** Calls the `subagent` tool through the model of the session, and gives the text of its result. */
	call(args: Readonly<Record<string, unknown>>): Promise<string>;
};

/** A test on a host of its own. */
export function onHost(name: string, run: (host: FakeHost) => Promise<void>, timeout?: number): void {
	it(
		name,
		async () => {
			await setUp();
			const childHolds = new Map<string, Promise<void>>();

			const server = createServer(async (request, response) => {
				const turn: Turn = JSON.parse(await text(request));
				await childHolds.get(turn.prompt);
				const answer: FakeAnswer = { text: `Answer to ${turn.prompt}` };

				response.end(JSON.stringify(answer));
			});

			try {
				await once(server.listen(0, "127.0.0.1"), "listening");
				// SAFETY: a server on a port has an address.
				process.env.FAKE_MODEL_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
				setEntry("fake-model", FAKE_MODEL);
				await writeFile(
					join(root, "agent", "settings.json"),
					JSON.stringify({
						retry: { maxRetries: 5, baseDelayMs: 10 },
						defaultProvider: PROVIDER,
						defaultModel: MODELS[0],
					}),
				);
				const cwd = join(root, "work");
				await mkdir(cwd);
				(await startHostProcess()).close();

				await run({
					cwd,
					holdChild(prompt) {
						const { promise, resolve } = Promise.withResolvers<void>();
						childHolds.set(prompt, promise);

						return () => resolve();
					},
					kill,
					async restart() {
						(await startHostProcess()).close();
					},
				});
			} finally {
				await kill();
				server.closeAllConnections();
				server.close();
				await tearDown();
			}
		},
		timeout,
	);
}

/** How a test opens its Pi session. */
export type SessionOptions = {
	/** The mode of Pi: `tui` by default. */
	readonly mode?: "tui" | "rpc";
	/** Whether the session runs a virtual model that routes each request to the fake model. */
	readonly virtual?: boolean;
	/** The extensions that load after the package. */
	readonly extensions?: readonly string[];
};

/** A test with a Pi session of its own, which it ends as Pi quits. */
export function onPi(name: string, run: (pi: PiSession) => Promise<void>, options: SessionOptions = {}): void {
	onHost(name, async (host) => {
		const opened = await openSession(host.cwd, options);

		try {
			await run({ ...host, ...opened });
		} finally {
			opened.ui.stop();
			await opened.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			opened.session.dispose();
		}
	});
}

/** A session in `cwd` with the package as `pi -e` loads it, and a fake UI that is bound as in Pi's terminal. */
async function openSession(cwd: string, options: SessionOptions): Promise<Omit<PiSession, keyof FakeHost>> {
	const agentDir = join(root, "agent");
	const sessionHolds = new Map<string, Promise<void>>();
	const faux = fauxProvider({ provider: PROVIDER, models: MODELS.map((id) => ({ id })) });

	faux.setResponses(
		Array.from({ length: 500 }, () => async ({ messages }: { messages: Message[] }) => {
			const last = messages.at(-1);
			await sessionHolds.get(last === undefined ? "" : textOf(last));

			return reply(messages);
		}),
	);
	const modelRuntime = await ModelRuntime.create({
		authPath: join(agentDir, "auth.json"),
		modelsPath: join(agentDir, "models.json"),
	});
	modelRuntime.registerNativeProvider(faux.provider);

	if (options.virtual) {
		// A virtual model routes only to a model with credentials.
		await modelRuntime.setRuntimeApiKey(PROVIDER, "fake");
		modelRuntime.registerVirtualModel({
			provider: VIRTUAL_PROVIDER,
			id: VIRTUAL_MODEL,
			name: "Auto",
			route: () => ({ model: faux.getModel(), thinkingLevel: "off" }),
		});
	}
	const model = options.virtual ? modelRuntime.getModel(VIRTUAL_PROVIDER, VIRTUAL_MODEL) : faux.getModel();

	if (model === undefined) throw new Error("no virtual model");
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir,
		additionalExtensionPaths: [PI_AGENTS, ...(options.extensions ?? [])],
	});
	await resourceLoader.reload();
	const { errors } = resourceLoader.getExtensions();

	if (errors.length > 0) throw new Error(`pi-agents does not load: ${JSON.stringify(errors)}`);

	const { session } = await createAgentSession({
		cwd,
		agentDir,
		modelRuntime,
		model,
		resourceLoader,
		sessionManager: SessionManager.inMemory(cwd),
	});

	const timeline: string[] = [];

	session.subscribe((event) => {
		if (event.type === "agent_settled") timeline.push("settled");

		if (event.type === "agent_start") timeline.push("start");

		if (event.type !== "message_end") return;
		const { message } = event;

		timeline.push(
			message.role === "custom"
				? `custom:${message.customType}:${partsText(message.content)}`
				: `${message.role}:${"content" in message ? partsText(message.content) : ""}`,
		);
	});
	const ui = fakeUi(session);

	await session.bindExtensions({ uiContext: ui.context, mode: options.mode ?? "tui" });

	return {
		session,
		ui,
		timeline,
		holdSession(said) {
			const { promise, resolve } = Promise.withResolvers<void>();
			sessionHolds.set(said, promise);

			return () => resolve();
		},
		answers: () =>
			session.messages.flatMap((message) =>
				message.role === "custom" && message.customType === "subagent-answer" ? [partsText(message.content)] : [],
			),
		async call(args) {
			await session.prompt(callText(args));
			await session.waitForIdle();
			const result = session.messages.findLast((message) => message.role === "toolResult");

			if (result?.role !== "toolResult") throw new Error("no tool result");

			return partsText(result.content);
		},
	};
}

/** The text parts of `content`, joined. */
function partsText(content: string | readonly { readonly type: string; readonly text?: string }[]): string {
	return typeof content === "string" ? content : content.map((part) => part.text ?? "").join("");
}

/** A theme that colours nothing: each method gives its text. */
const PLAIN_THEME = new Proxy(
	{},
	{
		get:
			() =>
			(...args: unknown[]) =>
				args.findLast((arg) => typeof arg === "string") ?? "",
	},
) as Theme;

/** The widget content that `setWidget` takes. */
type WidgetContent = Parameters<ExtensionUIContext["setWidget"]>[1];

/** A UI of Pi's terminal, for `session`, that keeps what the extension shows. */
function fakeUi(session: AgentSession): FakeUi {
	const widgets = new Map<string, WidgetContent>();
	const inputs = new Set<(data: string) => unknown>();
	let editor = "";
	const terminal = fakeTerminal();
	const tui = new TuiAltScreen(terminal.terminal);

	tui.addChild(new Text(CHAT_TEXT));
	tui.start();

	const ui: Omit<FakeUi, "context"> = {
		terminal,
		stop: () => tui.stop(),
		notifications: [],
		selects: [],
		choose: () => undefined,
		widgetText: () =>
			[...widgets.values()]
				.flatMap((content) => {
					if (content === undefined) return [];

					if (Array.isArray(content)) return content;

					// SAFETY: the extension's component reads nothing of the terminal to render its lines.
					return content({} as never, PLAIN_THEME).render(120);
				})
				// oxlint-disable-next-line no-control-regex -- the colours of the terminal.
				.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ""))
				.join("\n")
				.trim(),
		type(text) {
			editor = text;

			for (const input of inputs) input(text.at(-1) ?? "\x7f");
		},
		async submit() {
			const text = editor;

			for (const input of inputs) input("\r");
			editor = "";
			await session.prompt(text);
		},
	};

	const noop = () => {};
	const context = {
		select: async (title: string, options: string[]) => {
			ui.selects.push({ title, options });

			return ui.choose(options);
		},
		confirm: async () => false,
		input: async () => undefined,
		notify: (message: string) => ui.notifications.push(message),
		onTerminalInput: (handler: (data: string) => unknown) => {
			inputs.add(handler);

			return () => inputs.delete(handler);
		},
		setStatus: noop,
		setWorkingMessage: noop,
		setWorkingVisible: noop,
		setWorkingIndicator: noop,
		setHiddenThinkingLabel: noop,
		setWidget: (key: string, content: WidgetContent) => widgets.set(key, content),
		setFooter: noop,
		setHeader: noop,
		setTitle: noop,
		custom: (factory: Parameters<ExtensionUIContext["custom"]>[0]) =>
			new Promise((resolve, reject) => {
				// SAFETY: the extension's component reads no key bindings.
				Promise.resolve(factory(tui, PLAIN_THEME, {} as never, resolve)).catch(reject);
			}),
		pasteToEditor: (text: string) => ui.type(editor + text),
		setEditorText: (text: string) => {
			editor = text;
		},
		getEditorText: () => editor,
		editor: async () => undefined,
		addAutocompleteProvider: noop,
		setEditorComponent: noop,
		getEditorComponent: () => undefined,
		theme: PLAIN_THEME,
		getAllThemes: () => [],
		getTheme: () => undefined,
		setTheme: () => ({ success: false, error: "No themes in the tests" }),
		getToolsExpanded: () => false,
		setToolsExpanded: noop,
	};

	// SAFETY: the context has every method of Pi's UI context.
	return Object.assign(ui, { context: context as unknown as ExtensionUIContext });
}

/** Waits until the session has `count` answers and is idle. */
export async function untilAnswers(pi: PiSession, count: number): Promise<void> {
	await vi.waitFor(
		() => {
			expect(pi.answers()).toHaveLength(count);
			expect(pi.session.isIdle).toBe(true);
		},
		{ timeout: 60_000, interval: 100 },
	);
}

/** The handle in the text of a spawn. */
export function spawnedHandle(text: string): string {
	const handle = /^Spawned (?:.* )?\(([a-z0-9]+)\)$/m.exec(text)?.[1];

	if (handle === undefined) throw new Error(`no handle in ${text}`);

	return handle;
}

export function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Kills the host, when one runs, and waits for its end. */
async function kill(): Promise<void> {
	const client = await connect({ start: false });

	if (client === undefined) return;
	process.kill(client.pid, "SIGKILL");
	client.close();
	while (runs(client.pid)) await sleep(10);
}

function runs(pid: number): boolean {
	try {
		return process.kill(pid, 0);
	} catch {
		return false;
	}
}
