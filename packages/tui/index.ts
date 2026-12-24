import { applyImmutable, type Op } from "@earendil-works/chord/delta";
import type { ConversationView } from "@earendil-works/pi-durable";
import {
	type Component,
	Key,
	matchesKey,
	ProcessTerminal,
	ScrollView,
	type Terminal,
	VStack,
} from "@earendil-works/pi-tui";
import { processCopyText } from "./clipboard.ts";
import { type Command, Composer, commandOf } from "./composer.ts";
import { placeLine, resolveFrame } from "./density.ts";
import { ink, muted, type Pen } from "./pen.ts";
import { Branch } from "./place.ts";
import { statusLine } from "./status-line.ts";
import { startSystemTui } from "./theme.ts";
import { TranscriptView } from "./transcript-view.ts";
import { transcriptBlocks } from "./transcript.ts";
import { type Shown, shownOf } from "./view.ts";
import { collectBlocks, VisualCopy } from "./visual-copy.ts";

/**
 * A conversation that the screen shows and steers. `watch` gives the whole view first, then the ops of each change,
 * which `applyImmutable` of `@earendil-works/chord/delta` applies, until `signal` aborts. `send` steers a busy agent or
 * prompts an idle one, and `abort` stops its turn.
 */
export type Conversation = {
	readonly title: string;
	watch(signal: AbortSignal): AsyncIterable<ConversationView | readonly Op[]>;
	send(message: string): Promise<void>;
	abort(): Promise<void>;
};

const EMPTY: Shown = { messages: [], busy: false, tools: [], queued: [], place: {} };

/** The state of the screen: what the conversation shows now, the fold of the tools, and the notice under it. */
class Chat {
	shown = EMPTY;
	expanded = false;
	notice: { readonly text: string; readonly error: boolean } | undefined;
	readonly branch: Branch;
	readonly title: string;
	private readonly conversation: Conversation;
	private readonly changed: () => void;

	constructor(conversation: Conversation, changed: () => void) {
		this.conversation = conversation;
		this.title = conversation.title;
		this.changed = changed;
		this.branch = new Branch(changed);
	}

	/** Shows each item of the watch until `signal` aborts, and the error that ends the watch. */
	async follow(signal: AbortSignal): Promise<void> {
		let view: ConversationView | undefined;

		try {
			for await (const item of this.conversation.watch(signal)) {
				view = "conversation" in item ? item : applyImmutable(view, item);
				this.take(shownOf(view));
			}

			if (!signal.aborted) this.tell("The watch of the conversation ended", true);
		} catch (error) {
			if (!signal.aborted) this.tell(error instanceof Error ? error.message : String(error), true);
		}
	}

	/** Shows `shown`, and reads the branch again when the folder changed or a turn ended. */
	private take(shown: Shown): void {
		const before = this.shown;
		this.shown = shown;

		if (shown.place.cwd !== before.place.cwd || (before.busy && !shown.busy)) this.branch.read(shown.place.cwd);
		this.changed();
	}

	tell(text: string, error = false): void {
		this.notice = { text, error };
		this.changed();
	}

	toggleTools(): void {
		this.expanded = !this.expanded;
		this.changed();
	}

	/** Aborts the turn of a busy agent. */
	async abort(): Promise<void> {
		if (!this.shown.busy) {
			this.tell("The agent is not working");

			return;
		}

		await this.conversation.abort();
	}

	send(message: string): Promise<void> {
		return this.conversation.send(message);
	}

	/** Shows the error of `action`, a send or a command, as the notice. */
	try(action: Promise<void>): Promise<boolean> {
		return action.then(
			() => true,
			(error: unknown) => {
				this.tell(error instanceof Error ? error.message : String(error), true);

				return false;
			},
		);
	}
}

/** The transcript of the chat, built from its state at each render and placed in the frame of the pane. */
class ChatTranscript implements Component {
	readonly view = new TranscriptView();
	private readonly pen: () => Pen;
	private readonly chat: Chat;

	constructor(pen: () => Pen, chat: Chat) {
		this.pen = pen;
		this.chat = chat;
	}

	render(width: number): string[] {
		const frame = resolveFrame(width);
		this.view.update(this.pen(), frame, transcriptBlocks(this.chat.shown), this.chat.expanded);

		return this.view.render(frame.contentWidth).map((line) => placeLine(frame, line));
	}

	invalidate(): void {
		this.view.invalidate();
	}
}

/** A component of one or no rows that `line` draws in the content width of the frame. */
function placedLine(line: (width: number) => string | undefined): Component {
	return {
		render: (width) => {
			const frame = resolveFrame(width);
			const text = line(frame.contentWidth);

			return text === undefined ? [] : [placeLine(frame, text)];
		},
		invalidate: () => {},
	};
}

/** The composer, or Visual Copy in its place while it is open, so that the composer keeps its draft. */
class ComposerSlot implements Component {
	copy: VisualCopy | undefined;
	private readonly composer: Composer;

	constructor(composer: Composer) {
		this.composer = composer;
	}

	render(width: number): string[] {
		return this.copy?.render(width) ?? this.composer.render(width);
	}

	invalidate(): void {
		this.composer.invalidate();
	}
}

/** A short notice of what a copy put on the clipboard. */
function copiedNotice(text: string): string {
	const lines = text.split("\n");

	const preview =
		lines
			.find((line) => line.trim())
			?.trim()
			.slice(0, 60) ?? "";

	return `Copied ${lines.length} line${lines.length === 1 ? "" : "s"}: ${preview}`;
}

/** Runs `command` of the composer. */
async function runCommand(
	chat: Chat,
	command: Command,
	actions: { readonly quit: () => void; readonly copy: () => void },
): Promise<void> {
	switch (command) {
		case "expand":
			chat.toggleTools();

			return;
		case "abort":
			await chat.abort();

			return;
		case "vc":
			actions.copy();

			return;
		case "quit":
			actions.quit();
	}
}

/**
 * Shows `conversation` on `terminal`, the terminal of the process by default, until the user quits. The transcript
 * scrolls with the mouse wheel and the page keys and follows its end, and the composer and the status line stay at
 * the bottom. `enter` sends the draft or runs a command (`/expand`, `/abort`, `/quit`). `ctrl+o` folds or unfolds the
 * thinking and the tool calls. `escape` and `ctrl+c` clear the draft, or quit and leave the agent at work: only
 * `/abort` stops it. `escape` closes the autocomplete first. `/vc` opens Visual
 * Copy in place of the composer, which takes every key until it copies or closes. `copyText`, the clipboard of the
 * process by default, takes a copy or a mouse selection. When the screen ends, the transcript stays in the terminal
 * of the process. A given `terminal` belongs to another TUI, so its main screen stays as it was.
 */
export async function show(
	conversation: Conversation,
	options: { readonly terminal?: Terminal; readonly copyText?: (text: string) => Promise<void> } = {},
): Promise<void> {
	const terminal = options.terminal ?? new ProcessTerminal();
	const copyText = options.copyText ?? processCopyText((data) => terminal.write(data));
	const { tui, pen, stop } = startSystemTui(terminal, copyText);
	const chat = new Chat(conversation, () => tui.requestRender());
	const composer = new Composer(tui, pen);
	const slot = new ComposerSlot(composer);
	const content = new ChatTranscript(pen, chat);
	const transcript = new ScrollView(content, { follow: "end", primary: true });
	const quit = Promise.withResolvers<void>();
	const { editor } = composer;

	const notice = placedLine(() => {
		const shown = chat.notice;

		if (shown === undefined) return undefined;

		return shown.error ? ink(pen(), shown.text, pen().palette.marks.error) : muted(pen(), shown.text);
	});

	const dock = new VStack([
		{ component: notice, shrink: 1, minSize: 0 },
		{ component: slot, shrink: 1, minSize: 3 },
		{ component: placedLine((width) => statusLine(pen(), chat, width)), shrink: 1, minSize: 1 },
	]);

	tui.setLayoutRoot(
		new VStack([
			{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
			{ component: dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
		]),
	);

	const textWidth = (): number => resolveFrame(transcript.getContentWidth(tui.terminal.columns)).contentWidth;

	const openCopy = (): void => {
		const blocks = collectBlocks(content.view, textWidth());

		if (blocks.length === 0) {
			chat.tell("No agent messages to copy yet");

			return;
		}

		const copy = new VisualCopy({ view: content.view, scroll: transcript, width: textWidth }, pen, blocks, (text) => {
			copy.dispose();
			slot.copy = undefined;
			tui.requestRender();

			if (text === undefined) return;
			void copyText(text).then(
				() => chat.tell(copiedNotice(text)),
				(error: unknown) => chat.tell(`Copy failed: ${error instanceof Error ? error.message : String(error)}`, true),
			);
		});

		slot.copy = copy;
		tui.requestRender();
	};

	editor.onSubmit = (text) => {
		const draft = text.trim();

		if (draft.length === 0) return;
		editor.addToHistory(draft);
		transcript.scrollToEnd();
		chat.notice = undefined;
		const command = commandOf(draft);

		if (command !== undefined) {
			void chat.try(runCommand(chat, command, { quit: () => quit.resolve(), copy: openCopy }));

			return;
		}

		// A refused message comes back into an empty composer.
		void chat.try(chat.send(draft)).then((sent) => {
			if (!sent && editor.getText().length === 0) editor.setText(text);
		});
	};

	const keys: Component = {
		render: () => [],
		invalidate: () => {},
		handleInput: (data) => {
			if (slot.copy !== undefined) {
				slot.copy.handleInput(data);
				tui.requestRender();

				return;
			}

			const drafting = editor.getText().length > 0;

			if (matchesKey(data, Key.ctrl("c")) || (matchesKey(data, Key.escape) && !editor.isShowingAutocomplete())) {
				if (drafting) editor.setText("");
				else quit.resolve();
			} else if (matchesKey(data, Key.ctrl("o"))) chat.toggleTools();
			else editor.handleInput(data);

			tui.requestRender();
		},
	};

	tui.addChild(keys);
	tui.setFocus(keys);
	const watching = new AbortController();
	void chat.follow(watching.signal);

	try {
		await quit.promise;
	} finally {
		watching.abort();
		// Without `preserveScreen`, the alternate screen writes its document to the main screen when it stops.
		tui.setLayoutRoot(content);
		stop({ preserveScreen: options.terminal !== undefined });
	}
}
