import {
	type Component,
	decodeKittyPrintable,
	matchesKey,
	type ScrollView,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { placeLine, resolveFrame } from "./density.ts";
import { markdownSegments, type Rows, type Segment } from "./markdown-layout.ts";
import { clip, ink, muted, type Pen, tintRow } from "./pen.ts";
import { AssistantText, type TranscriptView } from "./transcript-view.ts";

/**
 * A selectable part of an assistant text: a segment of its Markdown, with its rows at the width of the transcript when
 * Visual Copy opened, and the index of its message.
 */
export interface Block extends Omit<Segment, "parent"> {
	readonly owner: AssistantText;
	readonly segment: number;
	readonly message: number;
	/** The index of the block around it, such as the list item around a code block. */
	readonly container?: number;
}

/** The transcript that Visual Copy selects in: its tree, its scroll view, and the width of its texts now. */
export interface Transcript {
	readonly view: TranscriptView;
	readonly scroll: ScrollView;
	readonly width: () => number;
}

/** What a key does in Visual Copy. */
type Action =
	| "down"
	| "up"
	| "top"
	| "bottom"
	| "nextMessage"
	| "prevMessage"
	| "range"
	| "messageRange"
	| "copy"
	| "copyRaw"
	| "back";

/** The keys and what they do, for the status line, most needed first: a narrow line drops them from the end. */
const HINTS: ReadonlyArray<readonly [string, string]> = [
	["y", "copy"],
	["esc", "exit"],
	["j/k", "block"],
	["{/}", "msg"],
	["v", "range"],
	["V", "msg range"],
	["Y", "copy raw"],
];

/** The rows that Visual Copy keeps between a selected block and the edge of the view. */
const MARGIN = 2;

/** What the key `data` does, or undefined when it does nothing. */
function action(data: string): Action | undefined {
	const key = decodeKittyPrintable(data) ?? data;

	if (matchesKey(data, "escape")) return "back";

	if (key === "y" || matchesKey(data, "enter") || matchesKey(data, "ctrl+c")) return "copy";

	if (key === "Y") return "copyRaw";

	if (key === "j" || matchesKey(data, "down")) return "down";

	if (key === "k" || matchesKey(data, "up")) return "up";

	if ("}]J".includes(key) || matchesKey(data, "shift+down")) return "nextMessage";

	if ("{[K".includes(key) || matchesKey(data, "shift+up")) return "prevMessage";

	if (key === "g" || matchesKey(data, "home")) return "top";

	if (key === "G" || matchesKey(data, "end")) return "bottom";

	if (key === "v") return "range";

	if (key === "V") return "messageRange";

	return undefined;
}

/** The first row of each assistant text in the rendered transcript, which puts one blank row between two children. */
function ownerRows(view: TranscriptView, width: number): Map<Component, number> {
	const found = new Map<Component, number>();
	let row = 0;

	for (const child of view.children) {
		const height = child.render(width).length;

		if (height === 0) continue;

		if (row > 0) row += 1;
		found.set(child, row);
		row += height;
	}

	return found;
}

/** The blocks of the assistant texts of `view` in `width` columns, in the order of the transcript. */
export function collectBlocks(view: TranscriptView, width: number): Block[] {
	const blocks: Block[] = [];
	let message = 0;

	for (const owner of view.children) {
		if (!(owner instanceof AssistantText)) continue;
		const first = blocks.length;

		markdownSegments(owner.text, width).forEach(({ parent, ...segment }, index) => {
			blocks.push({
				owner,
				segment: index,
				message,
				...segment,
				...(parent === undefined ? {} : { container: first + parent }),
			});
		});

		if (blocks.length > first) message += 1;
	}

	return blocks;
}

/**
 * Visual Copy over the transcript: the user moves through the blocks of the assistant texts and copies one block or a
 * range of them. It shows its status line in place of the composer, and paints the selection on the rows of the
 * transcript. It gives the Markdown that the user chose to `done`, or undefined when the user leaves.
 */
export class VisualCopy implements Component {
	private cursor: number;
	private anchor: number | undefined;
	private pendingReveal = true;
	private cache: { readonly width: number; readonly rows: ReadonlyArray<Rows | undefined> } | undefined;
	private readonly owners: ReadonlySet<AssistantText>;
	private readonly transcript: Transcript;
	private readonly pen: () => Pen;
	private readonly blocks: readonly Block[];
	private readonly done: (markdown: string | undefined) => void;

	/** `blocks` has at least one block. The cursor starts on the last one. */
	constructor(
		transcript: Transcript,
		pen: () => Pen,
		blocks: readonly Block[],
		done: (markdown: string | undefined) => void,
	) {
		this.transcript = transcript;
		this.pen = pen;
		this.blocks = blocks;
		this.done = done;
		this.cursor = blocks.length - 1;
		this.cache = { width: transcript.width(), rows: blocks.map((block) => block.rows) };
		this.owners = new Set(blocks.map((block) => block.owner));

		for (const owner of this.owners) owner.paint = (lines) => this.paint(owner, lines);
	}

	/** Takes the paint off the transcript, and scrolls it back to its end, where `/vc` left it. */
	dispose(): void {
		for (const owner of this.owners) owner.paint = undefined;

		this.transcript.scroll.scrollToEnd();
	}

	/** The block at `index`, which the cursor or the anchor gives, so it exists. */
	private block(index: number): Block {
		const block = this.blocks[index];

		if (!block) throw new Error(`Visual Copy has no block ${index}`);

		return block;
	}

	/** The rows of each block in its assistant text, at the width of the transcript now. */
	private rows(): ReadonlyArray<Rows | undefined> {
		const width = this.transcript.width();

		if (this.cache?.width !== width) {
			const segments = new Map<AssistantText, Segment[]>();

			const rows = this.blocks.map((block) => {
				const found = segments.get(block.owner) ?? markdownSegments(block.owner.text, width);
				segments.set(block.owner, found);

				return found[block.segment]?.rows;
			});

			this.cache = { width, rows };
		}

		return this.cache.rows;
	}

	/** The first and the last block of the selection. */
	private selection(): Rows {
		const anchor = this.anchor ?? this.cursor;

		return [Math.min(anchor, this.cursor), Math.max(anchor, this.cursor)];
	}

	handleInput(data: string): void {
		const act = action(data);

		if (act === undefined) return;

		if (act === "copy" || act === "copyRaw") {
			this.done(this.copied(act === "copyRaw"));

			return;
		}

		if (act === "back" && this.anchor === undefined) {
			this.done(undefined);

			return;
		}

		this.act(act);
	}

	/**
	 * The Markdown of the selection. Only one code block gives its code without its fences, and only one blockquote
	 * gives its text without its quote markers, unless `raw`. A nested block is already in the text of its container.
	 */
	private copied(raw: boolean): string {
		const [from, to] = this.selection();
		const first = this.block(from);
		const plain = raw || from !== to ? undefined : (first.code ?? first.quote);

		return (
			plain ??
			this.blocks
				.slice(from, to + 1)
				.flatMap((block) => (block.container === undefined || block.container < from ? [block.raw] : []))
				.join("\n\n")
		);
	}

	private act(act: Exclude<Action, "copy" | "copyRaw">): void {
		const last = this.blocks.length - 1;
		const { message } = this.block(this.cursor);
		const messageStart = (at: number): number => this.blocks.findIndex((block) => block.message === at);
		const nextMessage = this.blocks.findIndex((block) => block.message > message);

		switch (act) {
			case "back":
			case "range":
				this.anchor = this.anchor === undefined && act === "range" ? this.cursor : undefined;
				break;
			case "down":
				this.cursor = Math.min(this.cursor + 1, last);
				break;
			case "up":
				this.cursor = Math.max(this.cursor - 1, 0);
				break;
			case "nextMessage":
				this.cursor = nextMessage === -1 ? last : nextMessage;
				break;
			case "prevMessage": {
				const start = messageStart(message);
				this.cursor = this.cursor > start || message === 0 ? start : messageStart(message - 1);
				break;
			}

			case "top":
				this.cursor = 0;
				break;
			case "bottom":
				this.cursor = last;
				break;
			case "messageRange":
				this.anchor = messageStart(message);
				this.cursor = nextMessage === -1 ? last : nextMessage - 1;
		}

		this.pendingReveal = true;
	}

	/** Paints the background of the selected rows of `owner`, to the width of the transcript. */
	private paint(owner: AssistantText, lines: readonly string[]): readonly string[] {
		const rows = this.rows();
		const [from, to] = this.selection();
		let span: Rows | undefined;

		for (let index = from; index <= to; index++) {
			const found = rows[index];

			if (this.blocks[index]?.owner !== owner || !found) continue;
			span = span ? [Math.min(span[0], found[0]), Math.max(span[1], found[1])] : found;
		}

		if (!span) return lines;
		const pen = this.pen();
		const width = this.transcript.width();

		// The blocks of a range follow each other, so each row between the first and the last one is selected.
		return lines.map((line, row) =>
			row < span[0] || row > span[1] ? line : tintRow(pen, pen.palette.selection, line, width),
		);
	}

	/** Scrolls the transcript so that it shows the rows of the cursor block. */
	private reveal(): void {
		const { view, scroll, width } = this.transcript;
		const block = this.block(this.cursor);
		const rows = this.rows()[this.cursor];
		const at = ownerRows(view, width()).get(block.owner);

		if (!rows || at === undefined) return;
		const top = at + rows[0] - MARGIN;
		const bottom = at + rows[1] + MARGIN;

		if (top < scroll.scrollTop || bottom - top + 1 > scroll.viewportHeight) {
			scroll.scrollTo(Math.max(0, top), { disableFollow: true });
		} else if (bottom >= scroll.scrollTop + scroll.viewportHeight) {
			scroll.scrollTo(bottom - scroll.viewportHeight + 1, { disableFollow: true });
		}
	}

	/** The status line: a border, the mode and the place of the cursor with the hints at the right, and a border. */
	render(width: number): string[] {
		if (this.pendingReveal) {
			this.pendingReveal = false;
			this.reveal();
		}

		const pen = this.pen();
		const frame = resolveFrame(width);
		const block = this.block(this.cursor);
		const inMessage = this.blocks.filter((other) => other.message === block.message);
		const messages = this.block(this.blocks.length - 1).message + 1;

		const label =
			this.anchor === undefined
				? ink(pen, " COPY ", pen.palette.marks.accent, { bold: true })
				: ink(pen, ` VISUAL ${Math.abs(this.cursor - this.anchor) + 1} `, pen.palette.marks.secondary, {
						bold: true,
					});

		const place = muted(
			pen,
			`msg ${block.message + 1}/${messages} · block ${inMessage.indexOf(block) + 1}/${inMessage.length}`,
		);

		const left = `${label} ${place}`;
		const room = frame.contentWidth;
		const hints = HINTS.map(([key, does]) => ink(pen, key, pen.palette.marks.accent) + muted(pen, ` ${does}`));
		let count = hints.length;

		while (count > 2 && visibleWidth(left) + 3 + visibleWidth(hints.slice(0, count).join(" · ")) > room) count -= 1;
		const right = hints.slice(0, count).join(muted(pen, " · "));
		const gap = " ".repeat(Math.max(2, room - visibleWidth(left) - visibleWidth(right) - 1));
		const border = ink(pen, "─".repeat(room), pen.palette.marks.accent);

		return [border, clip(left + gap + right, room), border].map((line) => placeLine(frame, line));
	}

	invalidate(): void {}
}
