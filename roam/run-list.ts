// The list of runs that people see, from the index of the runs. A run that lands the branch of another one is a part of
// that one.
import { checkValue, type SessionId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { RunView } from "../workflows/verbs.ts";
import { changeOf, LandFacts, type RunLine, type RunRow, shownReportOf, statusOf, whyOf } from "./contract.ts";

/** The most characters of a report or an error on a line. The page of the run has all of it. */
const SAYS_CHARS = 1_000;

/** The statuses of `land` after which nothing is left to land. */
const LANDED: readonly unknown[] = ["merged", "landed-red"];

/** Whether `view` is a land that came to its end with the branch on main. */
export function isLandDone(view: RunView): boolean {
	return view.workflow === "land" && LANDED.includes(statusOf(view.result));
}

/** Whether `view` is a land after which main has the branch. It can have stopped later, before its cleanup. */
export function hasLanded(view: RunView): boolean {
	const { onMain } = (view.result ?? {}) as { readonly onMain?: unknown };

	return isLandDone(view) || landFactsOf(view).landed !== undefined || (view.workflow === "land" && onMain === true);
}

/** What `view` did when it is a land. A field of another shape, as from a script of a project, counts for nothing. */
export function landFactsOf({ workflow, result }: RunView): LandFacts {
	if (workflow !== "land") return {};
	const { landed, pull } = (result ?? {}) as LandFacts;

	return {
		...(landed !== undefined && checkValue(LandFacts, { landed }) === undefined ? { landed } : {}),
		...(pull !== undefined && checkValue(LandFacts, { pull }) === undefined ? { pull } : {}),
	};
}

/** How the list shows a run. */
export function runLineOf(session: SessionId, view: RunView): RunLine {
	const { key, workflow, title, state, phase, phaseNumber, next, waitsFor, startedAt, endedAt, folder } = view;
	const { question, error, exit = 0 } = view;
	const status = statusOf(view.result);
	const says = question?.text ?? (error === undefined ? shownReportOf(view.result).join("\n") : whyOf(error));
	const branch = changeOf(view.result)?.branch;
	const { pull } = landFactsOf(view);

	return {
		key,
		workflow,
		title,
		state,
		startedAt,
		session,
		folder,
		...(exit !== 0 && typeof status === "string" ? { short: status } : {}),
		...(phase === undefined ? {} : { phase }),
		...(phaseNumber === undefined ? {} : { phaseNumber }),
		...(next === undefined ? {} : { next }),
		...(waitsFor === undefined ? {} : { waitsFor }),
		...(says === "" ? {} : { says: says.slice(0, SAYS_CHARS) }),
		...(endedAt === undefined ? {} : { endedAt }),
		...(branch === undefined ? {} : { branch }),
		...(hasLanded(view) ? { landed: true } : {}),
		...(pull === undefined ? {} : { pull }),
	};
}

/** The list from `lines`, the newest first, the places of the runs, and `landings`: each land with the run it lands. */
export function listOf(
	lines: readonly RunLine[],
	homes: readonly { readonly key: string; readonly place: WorkspaceId }[],
	landings: readonly { readonly land: string; readonly run: string }[],
): RunRow[] {
	const places = new Map(homes.map(({ key, place }) => [key, place]));
	const landsWhat = new Map(landings.map(({ land, run }) => [land, run]));
	const landsOf = Map.groupBy(lines, ({ key }) => landsWhat.get(key));

	return lines.flatMap((line) => {
		if (landsWhat.has(line.key)) return [];
		const place = places.get(line.key);
		const lands = landsOf.get(line.key)?.toReversed() ?? [];

		return [
			{
				...line,
				...(place === undefined ? {} : { place }),
				...(lands.length === 0 ? {} : { lands }),
				...(lands.some(({ landed }) => landed) ? { landed: true } : {}),
			},
		];
	});
}
