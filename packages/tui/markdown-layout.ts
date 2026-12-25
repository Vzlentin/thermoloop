import { compile, str } from "@earendil-works/pi-schema";
import { type Component, stripTerminalSequences } from "@earendil-works/pi-tui";
import type { MarkdownText } from "./markdown.ts";

// The internal members of the pi-tui Markdown component that the layout reads.

/** The arguments of the Markdown render methods that the layout passes on without reading them. */
type PassedOn = never[];

interface MarkdownNode extends Component {
	text: string;
	cachedTokens?: WeakRef<{ tokens: Token[] }>;
	renderBlock(block: { width: number }, ...rest: PassedOn): void;
	renderToken(token: Token, ...rest: PassedOn): string[];
}

/** A Markdown token, as Marked gives it. */
interface Token {
	type: string;
	raw: string;
	text?: string;
	tokens?: Token[];
	items?: Array<{ raw: string; tokens: Token[] }>;
}

/** The first and the last row, both included. */
export type Rows = readonly [number, number];

/**
 * A part of one Markdown text: a top-level element, a list item or a code block, with its rows in the text and its
 * Markdown source. `parent` is the index of the segment around it, such as the list item around a code block.
 */
export interface Segment {
	readonly rows: Rows;
	readonly raw: string;
	/** The code of a code block, without its fences. */
	readonly code?: string;
	/** The text of a blockquote, without its quote markers. */
	readonly quote?: string;
	readonly parent?: number;
}

const ESC = "\x1b";

const BEL = "\x07";

/** The marks around the rows of a block, with its ID and its start (s) or end (e). An OSC sequence has no width. */
const MARK = new RegExp(`${ESC}\\]vc;b(\\d+);([se])${BEL}`, "g");

function mark(id: number, edge: "s" | "e"): string {
	return `${ESC}]vc;b${id};${edge}${BEL}`;
}

const isString = compile(str()).check;

function isMarkdown(node: Component): node is MarkdownNode {
	return (
		"renderToken" in node &&
		node.renderToken instanceof Function &&
		"renderBlock" in node &&
		node.renderBlock instanceof Function &&
		"text" in node &&
		isString(node.text)
	);
}

/** The rows from the first row that shows text to the last one, or undefined when no row shows text. */
function textRows(lines: readonly string[]): Rows | undefined {
	const blank = (line: string): boolean => stripTerminalSequences(line).trim() === "";
	const first = lines.findIndex((line) => !blank(line));

	if (first === -1) return undefined;

	return [first, lines.findLastIndex((line) => !blank(line))];
}

/** The rows of a token list. Lists inside list items do not go through `renderToken`, so their rows come from their items. */
function spanOf(tokens: readonly Token[], rows: Map<Token, Rows>): Rows | undefined {
	let span: Rows | undefined;

	for (const token of tokens) {
		const found =
			rows.get(token) ??
			(token.items &&
				spanOf(
					token.items.flatMap((item) => item.tokens),
					rows,
				));

		if (found) span = span ? [Math.min(span[0], found[0]), Math.max(span[1], found[1])] : found;
	}

	return span;
}

function dedent(text: string): string {
	const lines = text.split("\n");
	const indentOf = (line: string): number => line.length - line.trimStart().length;
	const indent = Math.min(...lines.filter((line) => line.trim()).map(indentOf));

	return lines.map((line) => line.slice(Math.min(indent, indentOf(line)))).join("\n");
}

/**
 * Renders `markdown` in `width` columns once, with a mark around the rows of each block token, and gives its segments
 * in document order. The render goes through `MarkdownText`, so the rows are the rows that the transcript shows.
 */
export function markdownSegments(markdown: MarkdownText, width: number): Segment[] {
	const node: Component = markdown.markdown;

	if (!isMarkdown(node)) throw new Error("Visual Copy cannot read the pi-tui Markdown component");

	const ids = new Map<Token, number>();
	const renderToken = node.renderToken.bind(node);

	node.renderToken = (token, ...rest) => {
		const rendered = renderToken(token, ...rest);
		const rows = textRows(rendered);

		if (!rows) return rendered;
		const id = ids.get(token) ?? ids.size;
		ids.set(token, id);
		const marked = rendered.slice();
		marked[rows[0]] = mark(id, "s") + (marked[rows[0]] ?? "");
		marked[rows[1]] = (marked[rows[1]] ?? "") + mark(id, "e");

		return marked;
	};

	const renderBlock = node.renderBlock.bind(node);

	// pi-tui gives top-level blocks with the same source one render, and after an update of the text also one token.
	// A block with no valid width renders again for each copy, and a lex without the earlier blocks gives each its token.
	node.renderBlock = (block, ...rest) => {
		renderBlock(block, ...rest);
		block.width = -1;
	};

	Object.assign(node, { cachedTokens: undefined, lexedBlocks: undefined });

	let lines: readonly string[];

	try {
		markdown.invalidate();
		lines = markdown.render(width);
	} finally {
		Reflect.deleteProperty(node, "renderToken");
		Reflect.deleteProperty(node, "renderBlock");
		markdown.invalidate();
	}

	const starts = new Map<number, number>();
	const blockRows = new Map<number, Rows>();

	lines.forEach((line, row) => {
		for (const [, id, edge] of line.matchAll(MARK)) {
			if (edge === "s") starts.set(Number(id), row);
			else blockRows.set(Number(id), [starts.get(Number(id)) ?? row, row]);
		}
	});

	const rows = new Map<Token, Rows>();

	for (const [token, id] of ids) {
		const found = blockRows.get(id);

		if (found) rows.set(token, found);
	}

	const segments: Segment[] = [];

	const add = (span: Rows | undefined, segment: Omit<Segment, "rows">): boolean => {
		if (!span) return false;
		segments.push({ rows: span, ...segment, raw: segment.raw.trim() });

		return true;
	};

	const walk = (list: readonly Token[], top: boolean, parent?: number): void => {
		const within = parent === undefined ? {} : { parent };

		for (const token of list) {
			if (token.items) {
				for (const item of token.items) {
					add(spanOf(item.tokens, rows), { raw: item.raw, ...within });
					walk(item.tokens, false, segments.length - 1);
				}
			} else if (top || token.type === "code") {
				const code = token.type === "code" ? { code: dedent(token.text ?? "") } : {};
				// Marked removes one level of quote markers from the text of a blockquote.
				const quote = token.type === "blockquote" ? { quote: token.text?.trim() ?? "" } : {};

				add(rows.get(token), { raw: token.raw, ...code, ...quote, ...within });

				if (token.tokens) walk(token.tokens, false, segments.length - 1);
			} else if (token.tokens) {
				walk(token.tokens, false, parent);
			}
		}
	};

	walk(node.cachedTokens?.deref()?.tokens ?? [], true);

	if (segments.length === 0) add(textRows(lines), { raw: node.text });

	return segments;
}
