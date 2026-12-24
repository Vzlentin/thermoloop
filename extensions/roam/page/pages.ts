// Where the pages of the runs and of the board are, and the data that they share: the runs and the names of the projects.
import { checkValue, type IdOf, PI_WORKSPACE, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp, Project } from "@earendil-works/pi-roam/v1/coding";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	type Destination,
	type Hold,
	type RouteShape,
	type Target,
	useLinks,
	usePageView,
	useRolePlaces,
	useThing,
	useThings,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useMemo } from "react";
import { goesOn } from "../../../packages/workflows/outcome.ts";
import { BoardKind, type RunLine, type RunRow, RunsKind } from "../contract.ts";

/** One run, with one of its agents or one file of its change open. */
export type RunSpot = { readonly key: string } & (
	| { readonly agent?: ConversationKey; readonly file?: undefined }
	| { readonly file: string; readonly agent?: undefined }
);

/** Comes before the path of a file, which has a piece for each folder. No agent has this key. */
const FILE = "file";

export const runRoute: RouteShape<RunSpot> = {
	parse: ([key, agent, ...inner]) => {
		if (key === undefined) return undefined;

		if (agent === undefined) return { value: { key }, inner };

		if (agent === FILE) {
			// A slash inside a piece would be another path.
			const isPath = inner.length > 0 && inner.every((name) => !name.includes("/"));

			return isPath ? { value: { key, file: inner.join("/") }, inner: [] } : undefined;
		}

		// SAFETY: the schema checked it.
		return checkValue(ConversationKey, agent) === undefined
			? { value: { key, agent: agent as ConversationKey }, inner }
			: undefined;
	},
	format: ({ key, agent, file }) =>
		file !== undefined ? [key, FILE, ...file.split("/")] : agent === undefined ? [key] : [key, agent],
};

/** The list of the runs or the board, or one run that was opened there. */
export const runsRoute: RouteShape<RunSpot | undefined> = {
	parse: (piece) => (piece.length === 0 ? { value: undefined, inner: [] } : runRoute.parse(piece)),
	format: (spot) => (spot === undefined ? [] : runRoute.format(spot)),
};

const INFO = ["info"] as const;
const RUNS = ["runs"] as const;

type Page = (Target & { readonly kind: "thing" }) | undefined;

/** The page of the runs, or of the board. Undefined while it loads, or for a person who may not see it. */
export const useRunsPage = (): Page => usePage(RunsKind);
export const useBoardPage = (): Page => usePage(BoardKind);

/** The id of Pi itself, which the dialogs of Pi Roam need: they do not take `PI_WORKSPACE`. Undefined while it loads. */
export function usePi(): WorkspaceId | undefined {
	const pi = useWorkspace(PI_WORKSPACE, INFO);

	return pi.kind === "ready" ? pi.held.data.info.workspace : undefined;
}

function usePage(kind: typeof RunsKind | typeof BoardKind): Page {
	const workspace = usePi();
	const things = useThings(PI_WORKSPACE, { kind });
	const thing = things.kind === "ready" ? things.rows[0]?.thing : undefined;

	return useMemo(
		() => (thing === undefined || workspace === undefined ? undefined : { kind: "thing", workspace, thing }),
		[thing, workspace],
	);
}

/** The pages open in the coding app, also from another app. */
export const IN_CODING = { kind: "app", app: CodingApp } as const satisfies Destination;

/** Where a run opens. */
export function runAt(spot: RunSpot | undefined): Destination {
	return { ...IN_CODING, piece: runsRoute.format(spot) };
}

/** The address of a run on the page of the runs, or on the board, whose way back goes there. */
export function useRunHref(on: "runs" | "board" = "runs"): (spot: RunSpot) => string | undefined {
	const page = usePage(on === "runs" ? RunsKind : BoardKind);
	const links = useLinks();

	return (spot) => (page === undefined ? undefined : links.href(page, runAt(spot)));
}

/** All runs, live. Undefined while they load, or for a person who may not see them. */
export function useRuns(): readonly RunRow[] | undefined {
	const page = useRunsPage();
	// SAFETY: the page of the runs is that thing.
	const thing = page?.thing as IdOf<typeof RunsKind> | undefined;

	const hold: Hold<(typeof RunsKind)["contract"], typeof RUNS> = useThing(
		RunsKind,
		page?.workspace ?? PI_WORKSPACE,
		thing,
		RUNS,
	);

	return hold.kind === "ready" ? hold.held.data.runs : undefined;
}

/** The last land of the branch of a run. */
export function landOf({ lands }: RunRow): RunLine | undefined {
	return lands?.at(-1);
}

/** Whether a land has something left to do for a run: also one that stopped after the merge, before its cleanup. */
export function canLand(run: RunRow): boolean {
	const land = landOf(run);

	if (land === undefined) return run.landed !== true;

	return !goesOn(land) && (land.landed !== true || (land.short !== undefined && land.short !== "landed-red"));
}

/**
 * How a land goes, or how it ended: the key of its word, whether it did not do all that it should, and the words that
 * say more, which a land that did all has not. A branch that an earlier land put on main stays landed.
 */
export function landingOf(land: RunLine, { landed }: Pick<RunRow, "landed">) {
	const on = goesOn(land);
	const isGood = land.state === "completed" && land.short === undefined;
	const isLanded = land.landed === true || landed === true;
	const word = on ? "landing" : isLanded ? "landed" : isGood ? "landReady" : "landStopped";
	const says = isLanded && isGood ? undefined : land.state === "running" ? land.phase : land.says;

	return { word, warns: !on && !isGood, says } as const;
}

/** What goes on for a run now: the land of its branch while that goes on, else the run itself. */
export function nowOf(run: RunRow): RunLine {
	const land = landOf(run);

	return land !== undefined && goesOn(land) ? land : run;
}

/**
 * Nobody needs the chat of the session of a run, or of a land. An address in one, as from the search and the Inbox, goes
 * on to the page of the run.
 */
export function ToRunPage(): null {
	const view = usePageView();
	const page = useRunsPage();
	const runs = useRuns();
	const links = useLinks();
	const at = view.kind === "app" || view.kind === "target" ? view.path.at(-1)?.workspace : undefined;
	const key = runs?.find(({ session, lands = [] }) => session === at || lands.some((land) => land.session === at))?.key;

	useEffect(() => {
		if (page !== undefined && key !== undefined) links.replace(page, runAt({ key }));
	}, [page, links, key]);

	return null;
}

export type Projects = readonly { readonly project: WorkspaceId; readonly name: string }[];

export function useProjects(): Projects {
	const places = useRolePlaces(PI_WORKSPACE, { containers: true });

	return useMemo(
		() =>
			places.kind === "ready"
				? places.rows
						.filter(({ kind }) => kind === Project.name)
						.map(({ workspace, name }) => ({ project: workspace, name }))
				: [],
		[places],
	);
}

/** The project of a run, or the name of its folder when it is in none. */
export function placeName(projects: Projects, { place, folder }: Pick<RunRow, "place" | "folder">): string {
	return projects.find(({ project }) => project === place)?.name ?? folder.split("/").at(-1) ?? folder;
}
