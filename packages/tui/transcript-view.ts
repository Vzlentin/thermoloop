import type { Component } from "@earendil-works/pi-tui";
import type { Frame } from "./density.ts";
import { MarkdownText } from "./markdown.ts";
import type { Pen } from "./pen.ts";
import { blockLines, type LinesBlock } from "./transcript-render.ts";
import type { TranscriptBlock } from "./transcript.ts";

/** One block that a pure render function draws, as a pi-tui component. */
class BlockLines implements Component {
	pen: Pen;
	block: LinesBlock;
	frame: Frame;
	expanded: boolean;

	constructor(pen: Pen, block: LinesBlock, frame: Frame, expanded: boolean) {
		this.pen = pen;
		this.block = block;
		this.frame = frame;
		this.expanded = expanded;
	}

	render(width: number): string[] {
		return blockLines(this.pen, this.frame, this.block, this.expanded, width);
	}

	invalidate(): void {}
}

/**
 * One text of the assistant: a live pi-tui `Markdown` component that streams in place. `paint` styles its rows and
 * keeps their count, as Visual Copy paints its selection.
 */
export class AssistantText implements Component {
	readonly text: MarkdownText;
	pen: Pen;
	paint: ((lines: readonly string[]) => readonly string[]) | undefined;

	constructor(pen: Pen, markdown: string) {
		this.pen = pen;
		this.text = new MarkdownText(() => this.pen, markdown);
	}

	render(width: number): readonly string[] {
		const lines = this.text.render(width);

		return this.paint?.(lines) ?? lines;
	}

	invalidate(): void {
		this.text.invalidate();
	}
}

type TranscriptChild = BlockLines | AssistantText;

/** The child that shows `block`: `child` updated in place when it shows the same kind of block, else a new one. */
function childFor(
	child: TranscriptChild | undefined,
	pen: Pen,
	block: TranscriptBlock,
	frame: Frame,
	expanded: boolean,
): TranscriptChild {
	if (block.kind === "message" && block.role === "assistant") {
		if (!(child instanceof AssistantText)) return new AssistantText(pen, block.markdown);
		child.pen = pen;
		child.text.setText(block.markdown);

		return child;
	}

	if (!(child instanceof BlockLines)) return new BlockLines(pen, block, frame, expanded);
	child.pen = pen;
	child.block = block;
	child.frame = frame;
	child.expanded = expanded;

	return child;
}

/**
 * The transcript as a pi-tui component tree: one child per block, in order. `update` shows the blocks and keeps each
 * child that shows the same kind of block, so a streaming answer keeps its live `Markdown`. The transcript renders to
 * the whole `width` columns, with one blank line between blocks.
 */
export class TranscriptView implements Component {
	private readonly items: TranscriptChild[] = [];
	private pen: Pen | undefined;

	/** The children, one per block, in order. */
	get children(): readonly Component[] {
		return this.items;
	}

	/** Show `blocks` with `pen` in the `frame` of the pane, with the tools unfolded when `expanded`. */
	update(pen: Pen, frame: Frame, blocks: readonly TranscriptBlock[], expanded: boolean): void {
		if (this.pen !== undefined && (pen.palette !== this.pen.palette || pen.mode !== this.pen.mode)) {
			this.invalidate();
		}

		this.pen = pen;

		blocks.forEach((block, index) => {
			this.items[index] = childFor(this.items[index], pen, block, frame, expanded);
		});
		this.items.length = blocks.length;
	}

	render(width: number): string[] {
		const lines: string[] = [];

		for (const child of this.items) {
			const rendered = child.render(width);

			if (rendered.length === 0) continue;

			if (lines.length > 0) lines.push("");
			lines.push(...rendered);
		}

		return lines;
	}

	invalidate(): void {
		for (const child of this.items) child.invalidate();
	}
}
