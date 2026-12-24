import { join } from "node:path";
import {
	type AssistantMessage,
	type Message,
	type ModelThinkingLevel,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import {
	type AgentSession,
	createAgentSession,
	DefaultResourceLoader,
	type ExtensionUIContext,
	ModelRuntime,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { root, textOf } from "../../../packages/harness/test/helpers.ts";
import { MODELS, PROVIDER } from "../../../packages/workflows/test/protocol.ts";

/**
 * The provider, the model and the thinking level of a chat. The test process serves the chat's model, and the harness
 * host serves a model of the same name to the runs of the chat.
 */
export type ChatModel = { readonly provider: string; readonly id: string; readonly thinking: ModelThinkingLevel };

/** The model of the chat: the default model of the harness host. */
const CHAT: ChatModel = { provider: PROVIDER, id: MODELS[0], thinking: "off" };

/** The methods of the UI that only show what they get. */
const OTHERS = [
	"notify",
	"setWorkingMessage",
	"setWorkingVisible",
	"setWorkingIndicator",
	"setHiddenThinkingLabel",
	"setFooter",
	"setHeader",
	"setTitle",
	"pasteToEditor",
	"setEditorText",
	"addAutocompleteProvider",
	"setEditorComponent",
	"getEditorComponent",
	"setToolsExpanded",
];

/** The last message of one request of the chat's model. */
export type ChatTurn = { readonly role: Message["role"]; readonly text: string };

/** What a select of the UI got. */
export type Select = { readonly title: string; readonly options: readonly string[] };

/** A Pi chat in the test process, with the installed packages, in the folder of a harness host. */
export interface Chat {
	readonly session: AgentSession;
	readonly file: string;
	/** Each request of the chat's model, by its last message. */
	readonly turns: readonly ChatTurn[];
	/** The status texts and the widgets of the UI, by key, without the cleared ones. */
	readonly statuses: ReadonlyMap<string, string>;
	/** The selects of the UI, in order. */
	readonly selects: readonly Select[];
	/** Each text that the UI got, in order. */
	readonly shown: readonly string[];
	/** How many times the UI was asked to draw a component of its own. */
	readonly customs: number;
	/**
	 * What the chat's model does on a request: the arguments of a call of the `workflow` tool, or nothing for a text
	 * answer. A request after a tool result always gets a text answer.
	 */
	act(next: (turn: ChatTurn) => unknown): void;
	/** Which option a select of the UI takes. */
	choose(next: (select: Select) => string | undefined): void;
	/** Puts `text` in the editor, as the person types it. */
	type(text: string): void;
	/** The texts of the custom messages of the session. */
	messages(): string[];
	close(): Promise<void>;
}

export type ChatOptions = { readonly model?: ChatModel; readonly mode?: "rpc" | "tui" };

/** Opens a chat on `file`, or on a new session file, that runs on `model` in the mode `mode` of Pi. */
export async function openChat(
	cwd: string,
	file?: string,
	{ model = CHAT, mode = "rpc" }: ChatOptions = {},
): Promise<Chat> {
	const turns: ChatTurn[] = [];
	const statuses = new Map<string, string>();
	const selects: Select[] = [];
	const shown: string[] = [];
	let customs = 0;
	let editor = "";
	let act: (turn: ChatTurn) => unknown = () => undefined;
	let choose: (select: Select) => string | undefined = () => undefined;
	const faux = fauxProvider({ provider: model.provider, models: [{ id: model.id, reasoning: true }] });

	const respond = async (context: TranscriptContext): Promise<AssistantMessage> => {
		faux.appendResponses([respond]);
		const last = context.messages.at(-1);
		const turn: ChatTurn = { role: last?.role ?? "user", text: last === undefined ? "" : textOf(last) };

		turns.push(turn);
		const call = turn.role === "toolResult" ? undefined : await act(turn);

		if (call === undefined) return fauxAssistantMessage("ok");

		// SAFETY: the test gives the arguments of a tool call.
		return fauxAssistantMessage(fauxToolCall("workflow", call as Record<string, never>), { stopReason: "toolUse" });
	};

	faux.appendResponses([respond]);
	const agentDir = join(root, "agent");
	const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json") });

	modelRuntime.registerNativeProvider(faux.provider);
	const resourceLoader = new DefaultResourceLoader({ cwd, agentDir });

	await resourceLoader.reload();

	const sessionManager =
		file === undefined ? SessionManager.create(cwd, join(root, "sessions")) : SessionManager.open(file);

	const { session } = await createAgentSession({
		cwd,
		agentDir,
		modelRuntime,
		model: faux.getModel(),
		thinkingLevel: model.thinking,
		resourceLoader,
		sessionManager,
	});

	const record = (...values: unknown[]) => {
		for (const value of values.flat()) if (typeof value === "string") shown.push(value);
	};

	const shows = (...values: unknown[]): undefined => {
		record(...values);
	};

	const ui = {
		...Object.fromEntries(OTHERS.map((name) => [name, shows])),
		setStatus(key: string, text: string | undefined) {
			if (text === undefined) statuses.delete(key);
			else statuses.set(key, text);
		},
		setWidget(key: string, lines: readonly string[] | undefined) {
			if (lines === undefined) statuses.delete(key);
			else statuses.set(key, lines.join("\n"));
		},
		async select(title: string, options: string[]) {
			const select = { title, options };

			selects.push(select);
			record(title, options);

			return choose(select);
		},
		confirm: async (...values: unknown[]) => (record(...values), false),
		input: async (...values: unknown[]) => shows(...values),
		editor: async (...values: unknown[]) => shows(...values),
		custom: async () => void (customs += 1),
		onTerminalInput: () => () => {},
		getEditorText: () => editor,
		getAllThemes: () => [],
		getTheme: () => undefined,
		getToolsExpanded: () => false,
		setTheme: () => ({ success: false }),
		// SAFETY: a theme that colours nothing.
		theme: new Proxy(
			{},
			{
				get:
					() =>
					(...values: unknown[]) =>
						values.at(-1),
			},
		),
		// SAFETY: a UI that shows texts and dialogs and draws no component.
	} as unknown as ExtensionUIContext;

	await session.bindExtensions({ uiContext: ui, mode });

	return {
		session,
		get file() {
			return session.sessionFile ?? "";
		},
		turns,
		statuses,
		selects,
		shown,
		get customs() {
			return customs;
		},
		act(next) {
			act = next;
		},
		choose(next) {
			choose = next;
		},
		type(text) {
			editor = text;
		},
		messages: () =>
			session.sessionManager
				.getEntries()
				.flatMap((entry) =>
					entry.type === "custom_message"
						? [
								typeof entry.content === "string"
									? entry.content
									: textOf({ role: "user", content: entry.content, timestamp: 0 }),
							]
						: [],
				),
		async close() {
			await session.abort();
			await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			session.dispose();
		},
	};
}
