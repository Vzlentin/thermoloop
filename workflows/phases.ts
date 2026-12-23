// The phases of a run: which one it is in, how many began, and which ones follow.
import type { RunView } from "./verbs.ts";

/** Where a script is in its phases. Without `next`, nobody knows what follows. */
export type Phases = { phase: string; phaseNumber: number; next?: string[] };

/**
 * The phases after a script called `phase(title, next)`. `next` replaces the list of those to come. Without it, a
 * title of the list takes away its first match and those before it. The title of the current phase begins a new one only
 * when the list has it.
 */
export function phasesAfter(at: Phases | undefined, title: string, next: string[] | undefined): Phases {
	const index = at?.next?.indexOf(title) ?? -1;
	const rest = next ?? at?.next?.slice(index + 1);
	const begins = at?.phase !== title || index !== -1;

	return {
		phase: title,
		phaseNumber: (at?.phaseNumber ?? 0) + (begins ? 1 : 0),
		...(rest === undefined ? {} : { next: rest }),
	};
}

/** Which phase of how many a run that goes on is in, or undefined when the rest is unknown or will not come. */
export function countOf({
	state,
	phaseNumber,
	next,
}: Pick<RunView, "state" | "phaseNumber" | "next">): { step: number; total: number } | undefined {
	if ((state !== "running" && state !== "waiting") || phaseNumber === undefined || next === undefined) return undefined;

	return { step: phaseNumber, total: phaseNumber + next.length };
}
