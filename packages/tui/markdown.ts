import {
	Markdown,
	sliceByColumn,
	stripTerminalSequences,
	styleText,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { Component, MarkdownTheme, TextAttributes } from "@earendil-works/pi-tui";
import { ink, muted, type Pen } from "./pen.ts";

/**
 * The mark of a code fence line. The theme paints a fence as this mark alone, so that the rendered rows can drop each
 * row that holds only the mark and keep the indented code.
 */
const FENCE_MARK = "\u{E000}";

/** The indent that pi-tui puts before each code line of a block. */
const CODE_INDENT = 2;

const ESC = "\x1b";

const BEL = "\x07";

/**
 * An OSC sequence. It has no width and no style, so a row that the rendered rows drop gives its OSC sequences to a
 * row next to it.
 */
const OSC = new RegExp(`${ESC}\\][^${BEL}]*${BEL}`, "g");

/** The OSC sequences of `line`, in order. */
function oscOf(line: string): string {
	return (line.match(OSC) ?? []).join("");
}

/** `line` without its OSC sequences. */
function withoutOsc(line: string): string {
	return line.replace(OSC, "");
}

function attributes(pen: () => Pen, attrs: TextAttributes): (text: string) => string {
	return (text) => styleText(text, attrs, pen().mode);
}

/** The color of one code line: `diff` blocks get theme marks (`+` success, `-` error, `@@` accent), others foreground. */
function codeLine(pen: Pen, line: string, lang?: string): string {
	if (lang !== "diff") return ink(pen, line, pen.palette.foreground);

	if (line.startsWith("+") && !line.startsWith("+++")) return ink(pen, line, pen.palette.marks.success);

	if (line.startsWith("-") && !line.startsWith("---")) return ink(pen, line, pen.palette.marks.error);

	if (line.startsWith("@@")) return ink(pen, line, pen.palette.marks.accent);

	return muted(pen, line);
}

/**
 * The code lines of a block in `width` columns. A long line wraps here, before pi-tui puts the block indent before
 * each row, so that its wrapped rows keep the indent of the block.
 */
function highlightCode(pen: Pen, width: number, code: string, lang?: string): string[] {
	const room = Math.max(1, width - CODE_INDENT);

	return code.split("\n").flatMap((line) => wrapTextWithAnsi(codeLine(pen, line, lang), room));
}

/** The Markdown theme in the system palette of `pen`, whose code wraps to `columns`. */
function markdownTheme(pen: () => Pen, columns: () => number): MarkdownTheme {
	return {
		heading: (text) => ink(pen(), text, pen().palette.marks.accent, { bold: true }),
		link: (text) => ink(pen(), text, pen().palette.marks.secondary, { underline: true }),
		linkUrl: (text) => muted(pen(), text),
		code: (text) => ink(pen(), text, pen().palette.marks.secondary),
		codeBlock: (text) => ink(pen(), text, pen().palette.foreground),
		codeBlockBorder: () => FENCE_MARK,
		highlightCode: (code, lang) => highlightCode(pen(), columns(), code, lang),
		quote: (text) => ink(pen(), text, pen().palette.foreground, { italic: true }),
		quoteBorder: (text) => muted(pen(), text),
		hr: (text) => muted(pen(), text),
		listBullet: (text) => ink(pen(), text, pen().palette.marks.accent),
		bold: attributes(pen, { bold: true }),
		italic: attributes(pen, { italic: true }),
		strikethrough: attributes(pen, { strikethrough: true }),
		underline: attributes(pen, { underline: true }),
	};
}

/** A cell boundary of a table row as pi-tui draws it: the outer borders are `│ ` and ` │`, the inner ones ` │ `. */
const CELL_GAP = 3;

/** A table that pi-tui drew: the widths of its columns, and how many rows it took. */
interface DrawnTable {
	readonly widths: readonly number[];
	readonly length: number;
}

/** The border of a table with columns of `widths`, from `left` through each `join` to `right`. */
function border(widths: readonly number[], left: string, join: string, right: string): string {
	return `${left}─${widths.map((width) => "─".repeat(width)).join(`─${join}─`)}─${right}`;
}

/** Whether `line` is a row of a table with columns of `widths`: `│` stands exactly at each border column. */
function isTableRow(line: string, widths: readonly number[]): boolean {
	const text = stripTerminalSequences(line);

	if (visibleWidth(text) !== widths.reduce((sum, width) => sum + width + CELL_GAP, 1)) return false;
	let column = 0;

	for (const width of [...widths, 0]) {
		if (sliceByColumn(text, column, 1) !== "│") return false;
		column += width + CELL_GAP;
	}

	return true;
}

/**
 * The table that pi-tui drew from `lines[start]`, or `undefined` when those rows are not one whole table: a top border,
 * rows whose borders stand at the columns of the top border, rules of the same columns, and the bottom border.
 */
function drawnTable(lines: readonly string[], start: number): DrawnTable | undefined {
	const top = withoutOsc(lines[start] ?? "");

	if (!/^┌─[─┬]*─┐$/.test(top)) return undefined;

	const widths = top
		.slice(2, -2)
		.split("─┬─")
		.map((cells) => cells.length);

	const rule = border(widths, "├", "┼", "┤");
	const bottom = border(widths, "└", "┴", "┘");

	if (top !== border(widths, "┌", "┬", "┐")) return undefined;

	for (let index = start + 1; index < lines.length; index += 1) {
		const line = withoutOsc(lines[index] ?? "");

		if (line === bottom) return { widths, length: index - start + 1 };

		if (line !== rule && !isTableRow(line, widths)) return undefined;
	}

	return undefined;
}

/**
 * The cells of a table row, with spaces between them and no borders. Each cell takes the space after it, so that it
 * keeps the sequences at its end, and then drops that space.
 */
function tableRow(line: string, widths: readonly number[]): string {
	let column = 2;

	return widths
		.map((width) => {
			const cell = sliceByColumn(line, column, width + 1).replace(/ $/, "");
			column += width + CELL_GAP;

			return cell;
		})
		.join("   ")
		.trimEnd();
}

/** The rows of a drawn table with one muted rule under the header and no other border. */
function openTable(pen: Pen, rows: readonly string[], widths: readonly number[]): string[] {
	const rule = rows.findIndex((line) => line.startsWith("├"));

	return rows.flatMap((line, index) => {
		if (index === rule)
			return [muted(pen, "─".repeat(widths.reduce((sum, width) => sum + width + CELL_GAP, -CELL_GAP)))];

		return line.startsWith("├") ? [] : [tableRow(line, widths)];
	});
}

/**
 * Tables with one muted rule under the header and no other border; rows that are not a whole table stay as they are.
 * The OSC sequences of the top border go to the first row of the table, and those of the bottom border to its last
 * row.
 */
function openTables(pen: Pen, lines: readonly string[]): string[] {
	const out: string[] = [];

	for (let index = 0; index < lines.length; index += 1) {
		const table = drawnTable(lines, index);

		if (table === undefined) {
			out.push(lines[index] ?? "");
			continue;
		}

		const bottom = index + table.length - 1;
		const rows = openTable(pen, lines.slice(index + 1, bottom), table.widths);
		const last = rows.length - 1;

		out.push(
			...rows.map(
				(row, at) =>
					(at === 0 ? oscOf(lines[index] ?? "") : "") + row + (at === last ? oscOf(lines[bottom] ?? "") : ""),
			),
		);
		index += table.length - 1;
	}

	return out;
}

/** Whether `line` is a code fence row: the fence mark alone. */
function isFence(line: string): boolean {
	return withoutOsc(line).trim() === FENCE_MARK;
}

/**
 * The rows without their code fence rows, each without its trailing spaces. The OSC sequences before the mark of a
 * dropped fence go to the next row, and those after it to the row before.
 */
function withoutFences(source: readonly string[]): string[] {
	const rows: string[] = [];
	let carried = "";

	for (const line of source) {
		if (!isFence(line)) {
			rows.push(carried + line.trimEnd());
			carried = "";
			continue;
		}

		const at = line.indexOf(FENCE_MARK);
		const after = oscOf(line.slice(at));

		carried += oscOf(line.slice(0, at));

		if (rows.length > 0) rows[rows.length - 1] += after;
		else carried += after;
	}

	if (carried.length > 0 && rows.length > 0) rows[rows.length - 1] += carried;

	return rows;
}

/**
 * Markdown text in the system palette as a pi-tui component, without outer padding. It holds a live pi-tui
 * `Markdown` component, and its rows show no code fence lines, keep the indent of code also on wrapped rows, and
 * show a table with one rule under the header.
 */
export class MarkdownText implements Component {
	readonly markdown: Markdown;
	private columns = 1;
	private source: readonly string[] | undefined;
	private lines: readonly string[] = [];
	private readonly pen: () => Pen;

	constructor(pen: () => Pen, text: string) {
		this.pen = pen;
		this.markdown = new Markdown(
			text,
			0,
			0,
			markdownTheme(pen, () => this.columns),
		);
	}

	setText(text: string): void {
		this.markdown.setText(text);
	}

	render(width: number): readonly string[] {
		const columns = Math.max(1, width);

		if (columns !== this.columns) {
			this.columns = columns;
			this.markdown.invalidate();
		}

		const source = this.markdown.render(columns);

		if (source === this.source) return this.lines;

		this.source = source;
		this.lines = openTables(this.pen(), withoutFences(source));

		return this.lines;
	}

	invalidate(): void {
		this.source = undefined;
		this.markdown.invalidate();
	}
}

/** Markdown rendered to `width` columns in the system palette, as `MarkdownText` renders it. */
export function markdownLines(pen: Pen, markdown: string, width: number): string[] {
	return [...new MarkdownText(() => pen, markdown).render(width)];
}
