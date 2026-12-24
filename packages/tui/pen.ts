import {
	backgroundAnsi,
	type Color,
	styleText,
	type TerminalColorMode,
	type TextAttributes,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import type { SystemPalette } from "./theme.ts";

/** The system palette and the color mode of the terminal that the screen draws with. */
export interface Pen {
	readonly palette: SystemPalette;
	readonly mode: TerminalColorMode;
}

/** Text in a foreground color, with optional attributes. */
export function ink(pen: Pen, text: string, color: Color, attributes: TextAttributes = {}): string {
	return styleText(text, { ...attributes, fg: color }, pen.mode);
}

/** Text in the muted mark color. */
export function muted(pen: Pen, text: string): string {
	return ink(pen, text, pen.palette.marks.muted);
}

/** A line clipped to `width` columns with an ellipsis. */
export function clip(line: string, width: number): string {
	return truncateToWidth(line, width, "…");
}

/** A line clipped to `width` columns and padded with spaces to exactly `width` columns. */
export function fitWidth(line: string, width: number): string {
	const clipped = clip(line, width);

	return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

/** The smallest gap between the left text and the right detail of a spread line. */
const SPREAD_GAP = 2;

/** The fewest left columns that a spread line keeps before it drops the right detail. */
const SPREAD_MIN_LEFT = 12;

/**
 * A line of `width` columns with `left` at the start and `right` aligned to the end. The left text clips to make
 * room for the right detail. When the left text would get too narrow, the right detail drops.
 */
export function spread(left: string, right: string, width: number): string {
	const rightWidth = visibleWidth(right);

	if (rightWidth === 0 || width - rightWidth - SPREAD_GAP < SPREAD_MIN_LEFT) return clip(left, width);

	return fitWidth(clip(left, width - rightWidth - SPREAD_GAP), width - rightWidth) + right;
}

const ESC = "\x1b";

/** One SGR sequence and its parameters. */
const SGR = new RegExp(`${ESC}\\[([\\d;:]*)m`, "g");

/** Whether SGR parameters reset or set the background: `0` or empty, `49`, `40`-`48`, or `100`-`107`. */
function touchesBackground(params: string): boolean {
	return params.split(";").some((param) => {
		const code = Number(param.split(":")[0] || "0");

		return code === 0 || (code >= 40 && code <= 49) || (code >= 100 && code <= 107);
	});
}

/**
 * Paint a full-width row on `bg` while keeping foreground styles intact. Where a span resets or sets the background,
 * the tint comes back at once.
 */
export function tintRow(pen: Pen, bg: Color, line: string, width: number): string {
	const tint = backgroundAnsi(bg, pen.mode);

	const row = fitWidth(line, width).replace(SGR, (sequence: string, params: string) =>
		touchesBackground(params) ? sequence + tint : sequence,
	);

	return `${tint}${row}${ESC}[49m`;
}
