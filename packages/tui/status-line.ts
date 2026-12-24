import { basename } from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import { clip, fitWidth, ink, muted, type Pen } from "./pen.ts";
import type { Shown } from "./view.ts";

/** What the status line shows. */
export interface StatusSource {
	readonly title: string;
	readonly shown: Shown;
	readonly branch: { readonly name: string | undefined };
	readonly expanded: boolean;
}

/**
 * One part of the status line, how it is painted, and when it drops: the lowest rank drops first, and `undefined`
 * never drops.
 */
interface StatusPart {
	readonly text: string;
	readonly paint: (text: string) => string;
	readonly dropRank?: number;
}

/** The separator of the parts of one side of the status line. */
const SEPARATOR = " · ";

/** The smallest gap between the left side and the right side of the status line. */
const GAP = 2;

/** A token count in short form: `950`, `24k`, or `1.2M`. */
function shortTokens(tokens: number): string {
	if (tokens < 1000) return String(tokens);

	if (tokens < 1_000_000) return `${Math.round(tokens / 1000)}k`;

	return `${(tokens / 1_000_000).toFixed(1)}M`;
}

/** A part when it has text, else none. */
function part(paint: (text: string) => string, text: string | undefined, dropRank?: number): StatusPart[] {
	if (text === undefined || text.length === 0) return [];

	return [dropRank === undefined ? { text, paint } : { text, paint, dropRank }];
}

function sideWidth(parts: readonly StatusPart[]): number {
	return visibleWidth(parts.map((each) => each.text).join(SEPARATOR));
}

/** The width of a status line with `left` and `right`, with the gap between them when both have parts. */
function lineWidth(left: readonly StatusPart[], right: readonly StatusPart[]): number {
	return sideWidth(left) + sideWidth(right) + (left.length > 0 && right.length > 0 ? GAP : 0);
}

/**
 * Drop the part with the lowest drop rank from `left` or `right` until the line fits `width`, or until only the
 * parts that never drop stay.
 */
function fitParts(left: StatusPart[], right: StatusPart[], width: number): void {
	while (lineWidth(left, right) > width) {
		const ranked = [...left, ...right].filter((each) => each.dropRank !== undefined);

		const lowest = ranked.reduce<StatusPart | undefined>(
			(min, each) => (min === undefined || (each.dropRank ?? 0) < (min.dropRank ?? 0) ? each : min),
			undefined,
		);

		if (lowest === undefined) return;

		for (const side of [left, right]) {
			const index = side.indexOf(lowest);

			if (index >= 0) side.splice(index, 1);
		}
	}
}

/**
 * The status line under the composer: where the agent is on the left (folder, branch, title), and the agent on the
 * right (model, effort, context use, state). When the line is too narrow, parts drop in a fixed order: `expanded`,
 * the effort, the model, the context use, the branch, the folder, then the title. The state never drops.
 */
export function statusLine(pen: Pen, source: StatusSource, width: number): string {
	const { place, busy } = source.shown;
	const quiet = (text: string): string => muted(pen, text);
	const secondary = (text: string): string => ink(pen, text, pen.palette.marks.secondary);

	const left = [
		...part(quiet, place.cwd === undefined ? undefined : basename(place.cwd), 5),
		...part(quiet, source.branch.name, 4),
		...part(quiet, source.title, 6),
	];

	const right = [
		...part(quiet, place.model, 2),
		...part(quiet, place.effort, 1),
		...part(quiet, place.contextTokens === undefined ? undefined : `ctx ${shortTokens(place.contextTokens)}`, 3),
		...part(quiet, source.expanded ? "expanded" : undefined, 0),
		...part(busy ? secondary : quiet, busy ? "working" : "idle"),
	];

	fitParts(left, right, width);

	const leftText = left.map((each) => each.paint(each.text)).join(quiet(SEPARATOR));
	const rightText = right.map((each) => each.paint(each.text)).join(quiet(SEPARATOR));

	return clip(fitWidth(leftText, Math.max(0, width - visibleWidth(rightText))) + rightText, width);
}
