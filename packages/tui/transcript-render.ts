import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Frame } from "./density.ts";
import { markdownLines } from "./markdown.ts";
import { type Mark, markedRow } from "./marks.ts";
import { clip, ink, muted, type Pen, spread, tintRow } from "./pen.ts";
import type { ActivityGroupBlock, ActivityToolItem, AssistantTextBlock, TranscriptBlock } from "./transcript.ts";

/** The indent of unfolded thinking lines. */
const BODY_INDENT = 2;

/** The indent of unfolded tool output: under the tool name, after the mark gutter and the fold glyph. */
const TOOL_INDENT = 4;

function indentLines(lines: readonly string[], indent: number): string[] {
	const pad = " ".repeat(indent);

	return lines.map((line) => (line.length === 0 ? "" : pad + line));
}

/**
 * A terminal sequence: a string such as OSC up to its end on the same line, a CSI, or another escape. One that is cut
 * off matches as far as it goes. `stripTerminalSequences` of pi-tui knows only the sequences that pi-tui writes.
 */
const SEQUENCE = new RegExp(
	[
		"(?:\\x1b[\\]PX^_]|[\\x90\\x98\\x9d-\\x9f])[^\\x07\\x1b\\x9c\\n]*(?:\\x07|\\x1b\\\\|\\x9c)",
		"(?:\\x1b\\[|\\x9b)[0-?]*[ -/]*[@-~]?",
		"\\x1b[ -/]*[0-~]?",
	].join("|"),
	"g",
);

/** The control characters that a line cannot show. */
const CONTROL = /(?![\n\t])\p{Cc}/gu;

/**
 * Tool or thinking text as plain lines: terminal sequences and control characters stripped, tabs expanded, trailing
 * blank lines dropped. A carriage return ends a line, so each state of a progress bar has its own.
 */
function plainLines(text: string): string[] {
	const lines = text
		.replace(SEQUENCE, "")
		.replace(/\r*\n|\r+/g, "\n")
		.replace(CONTROL, "")
		.replaceAll("\t", "  ")
		.trimEnd()
		.split("\n");

	return lines.length === 1 && lines[0] === "" ? [] : lines;
}

function lastNonEmptyLine(text: string): string {
	return (
		plainLines(text)
			.map((line) => line.trim())
			.findLast((line) => line.length > 0) ?? ""
	);
}

/** A run of consecutive calls to one tool, which a folded turn shows as one line. */
interface ToolRun {
	readonly name: string;
	readonly count: number;
	/** Working while a call of the run works, else failed when a call failed, else done. */
	readonly mark: Mark;
	/** The command of the last call of the run, or of its last failed call. */
	readonly command: string;
}

/** Group consecutive calls to the same tool into runs, in order. */
function toolRuns(tools: readonly ActivityToolItem[]): ToolRun[] {
	const runs: ToolRun[] = [];

	for (const tool of tools) {
		const last = runs.at(-1);

		if (last === undefined || last.name !== tool.name) {
			runs.push({ name: tool.name, count: 1, mark: tool.mark, command: tool.command });
			continue;
		}

		const marks = new Set([last.mark, tool.mark]);
		const mark: Mark = marks.has("working") ? "working" : marks.has("failed") ? "failed" : "done";
		const command = mark === "failed" && last.mark === "failed" && tool.mark !== "failed" ? last.command : tool.command;

		runs[runs.length - 1] = { name: tool.name, count: last.count + 1, mark, command };
	}

	return runs;
}

/** The text of a tool line in `width` columns: the tool and its count, then the muted command, which clips first. */
function toolText(pen: Pen, head: string, command: string, width: number): string {
	const room = width - visibleWidth(head) - 2;
	const shown = command.length > 0 && room > 0 ? `  ${muted(pen, clip(command, room))}` : "";

	return clip(`${head}${shown}`, width);
}

/** One folded tool run: its mark, the tool with its count, and the command of its last call. */
function toolRunLine(pen: Pen, run: ToolRun, width: number): string {
	const head = run.count > 1 ? `${run.name} ×${run.count}` : run.name;

	return markedRow(pen, run.mark, toolText(pen, head, run.command, Math.max(1, width - 2)));
}

/** A user message: tinted full-width lines with 1-column inner padding. */
function userMessageLines(pen: Pen, markdown: string, width: number): string[] {
	const padX = width >= 6 ? 1 : 0;
	const rendered = markdownLines(pen, markdown, Math.max(1, width - padX * 2));
	const pad = " ".repeat(padX);

	return rendered.map((line) => tintRow(pen, pen.palette.surface, `${pad}${line}`, width));
}

/** One unfolded tool call: its mark, `▾`, the tool, its command, its line count, and its indented output. */
function expandedToolLines(pen: Pen, frame: Frame, tool: ActivityToolItem, width: number): string[] {
	const micro = frame.density === "micro";
	const output = plainLines(tool.output);
	const count = output.length === 0 ? "" : muted(pen, `${output.length} line${output.length === 1 ? "" : "s"}`);
	const room = Math.max(1, width - 2 - (count.length === 0 || micro ? 0 : visibleWidth(count) + 2));
	const left = toolText(pen, `▾ ${tool.name}`, tool.command, room);
	const text = micro ? left : spread(left, count, width - 2);
	const indent = micro ? BODY_INDENT : TOOL_INDENT;
	const wrapped = output.flatMap((line) => wrapTextWithAnsi(line, Math.max(1, width - indent)));

	return [markedRow(pen, tool.mark, text), ...indentLines(wrapped, indent)];
}

/**
 * The live line of a turn in progress when no tool call runs: the thinking that streams now, or `Working…`. A
 * running tool call is its own live line.
 */
function liveLines(pen: Pen, block: ActivityGroupBlock, width: number): string[] {
	if (!block.live || block.tools.some((tool) => tool.mark === "working")) return [];
	const snippet = block.liveThinking === undefined ? "" : lastNonEmptyLine(block.liveThinking);
	const label = block.liveThinking === undefined ? "Working…" : "Thinking…";
	const text = snippet.length > 0 ? `${label}  ${muted(pen, snippet)}` : label;

	return [markedRow(pen, "working", clip(text, Math.max(1, width - 2)))];
}

/** The folded line of the thoughts of a turn: `▸ Thought`, or `▸ Thought ×N`. */
function thoughtLine(pen: Pen, count: number, width: number): string[] {
	if (count === 0) return [];

	return [muted(pen, clip(count > 1 ? `▸ Thought ×${count}` : "▸ Thought", width))];
}

/** One unfolded thought: `▾ Thought` and its italic muted text. */
function thoughtLines(pen: Pen, thought: string, width: number): string[] {
	const wrapped = plainLines(thought).flatMap((line) => wrapTextWithAnsi(line, Math.max(1, width - BODY_INDENT)));

	const body = wrapped.map((line) =>
		line.length === 0 ? "" : " ".repeat(BODY_INDENT) + ink(pen, line, pen.palette.marks.muted, { italic: true }),
	);

	return [muted(pen, "▾ Thought"), ...body];
}

/**
 * An activity group:
 * - Folded: one `▸ Thought` line, then one line for each run of calls to one tool with the command of its last call
 *   (`✓ bash ×3  vp test`), then the live line of a turn in progress (`● Thinking…` or `● Working…`).
 * - Unfolded: every thought with its text, and every tool call with its command and its whole output.
 */
function activityLines(pen: Pen, frame: Frame, block: ActivityGroupBlock, expanded: boolean, width: number): string[] {
	if (!expanded) {
		return [
			...thoughtLine(pen, block.thoughts.length, width),
			...toolRuns(block.tools).map((run) => toolRunLine(pen, run, width)),
			...liveLines(pen, block, width),
		];
	}

	const sections = [
		...block.thoughts.map((thought) => thoughtLines(pen, thought, width)),
		...block.tools.map((tool) => expandedToolLines(pen, frame, tool, width)),
	];

	const lines = sections.flatMap((section, index) => (index === 0 ? section : ["", ...section]));

	return [...lines, ...liveLines(pen, block, width)];
}

/** A transcript block that a pure render function draws: every block but an assistant text. */
export type LinesBlock = Exclude<TranscriptBlock, AssistantTextBlock>;

/** The rows of one block in `width` columns, with the tools unfolded when `expanded`. */
export function blockLines(pen: Pen, frame: Frame, block: LinesBlock, expanded: boolean, width: number): string[] {
	switch (block.kind) {
		case "message":
			return userMessageLines(pen, block.markdown, width);
		case "activity":
			return activityLines(pen, frame, block, expanded, width);
		case "queued":
			return block.texts.map((text) => muted(pen, clip(`Queued  ${text.replace(/\s+/g, " ").trim()}`, width)));
		case "note":
			return wrapTextWithAnsi(block.text, Math.max(1, width)).map((line) =>
				block.tone === "error" ? ink(pen, line, pen.palette.marks.error, { bold: true }) : muted(pen, line),
			);
	}
}
