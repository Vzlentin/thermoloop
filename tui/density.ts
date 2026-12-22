import { clip } from "./pen.ts";

/** How much a screen shows for the terminal width. */
type Density = "micro" | "standard" | "wide";

/** The narrowest Standard width. Below it is Micro, for narrow side splits of about 40 columns. */
const STANDARD_MIN_COLUMNS = 60;

/** The narrowest Wide width. Wide gets a 1-column outer margin on each side. */
const WIDE_MIN_COLUMNS = 100;

/** The density tier and the content width for one terminal width. */
export interface Frame {
	readonly density: Density;
	/** Blank columns on each side of the content. */
	readonly margin: number;
	readonly contentWidth: number;
}

/** Resolve the density tier for a terminal width. Only Wide has an outer margin. */
export function resolveFrame(columns: number): Frame {
	const width = Math.max(0, Math.floor(columns));
	const density: Density = width >= WIDE_MIN_COLUMNS ? "wide" : width >= STANDARD_MIN_COLUMNS ? "standard" : "micro";
	const margin = density === "wide" ? 1 : 0;

	return { density, margin, contentWidth: width - 2 * margin };
}

/** A content line placed in the frame: clipped to the content width, behind the left margin. */
export function placeLine(frame: Frame, line: string): string {
	const content = clip(line, frame.contentWidth);

	return content.length === 0 ? "" : " ".repeat(frame.margin) + content;
}
