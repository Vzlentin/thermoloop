import type { Color } from "@earendil-works/pi-tui";
import { ink, type Pen } from "./pen.ts";
import type { SystemPalette } from "./theme.ts";

/** The state that a row's 1-glyph gutter shows. */
export type Mark = "working" | "done" | "failed";

interface MarkStyle {
	readonly glyph: string;
	readonly color: (palette: SystemPalette) => Color;
	readonly bold: boolean;
}

const MARKS: Readonly<Record<Mark, MarkStyle>> = {
	working: { glyph: "●", color: (palette) => palette.marks.secondary, bold: false },
	done: { glyph: "✓", color: (palette) => palette.marks.success, bold: false },
	failed: { glyph: "✗", color: (palette) => palette.marks.error, bold: true },
};

/** A row behind its 1-column mark gutter and one space. */
export function markedRow(pen: Pen, mark: Mark, text: string): string {
	const style = MARKS[mark];

	return `${ink(pen, style.glyph, style.color(pen.palette), { bold: style.bold })} ${text}`;
}
