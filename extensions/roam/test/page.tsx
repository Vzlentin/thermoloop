// The real coding app of Pi Roam with the page of the plugin, on page stand-ins. The runs and the cards are those that
// the test sets.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import {
	type AnyKind,
	allow,
	BACKGROUND_CONTEXT as context,
	constant,
	type Contract,
	invalid,
	type JsonValue,
	memberNames,
	ticksOf,
} from "@earendil-works/pi-roam/v1";
import { CodingApp, Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, ids, targetPath, type Viewport } from "@earendil-works/pi-roam/v1/testing";
import {
	type PageStandIns,
	pageStandIns,
	type StandIn,
	type StandInValue,
	standIn,
	standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import { waitFor, within } from "@testing-library/dom";
import type { RunDetail, RunView } from "../../../packages/workflows/verbs.ts";
import { Runs } from "../contract.ts";
import roamWeb from "../web.tsx";
import { type Card, type FilePatch, pageKinds, roomKind, type RunChange, type RunRow, runsKind } from "./doors.ts";

export const PI = ids.workspace("pi");
export const HOME = ids.workspace("home");
export const WORK = ids.workspace("work");
export const ROOM = ids.workspace("room");

/** The session of the run of the test, in `ROOM`. */
export const RUN_SESSION = ids.session("run-session");

/** What the run of the test was asked. */
export const ASKED = "Read 3 km as one number.";

/** What a run changed, when the test does not say it. */
const CHANGE: RunChange = {
	kind: "change",
	title: "The change of the test",
	text: "",
	files: [{ path: "page.txt", added: 1, removed: 0 }],
};

/** The workflows that a card can start. */
const OFFERS = [
	{ name: "ship", description: "Build one piece." },
	{ name: "campaign", description: "Build a goal in parts." },
];

/** What `show` answers now. A `show` with `wait` of a running run waits for the next change, as the verb waits. */
class Shown {
	#detail: RunDetail;
	#waiting = new Set<() => void>();

	constructor(detail: RunDetail) {
		this.#detail = detail;
	}

	get detail(): RunDetail {
		return this.#detail;
	}

	set(next: RunDetail): void {
		this.#detail = next;
		this.release();
	}

	async next(wait: number | undefined): Promise<RunDetail> {
		if (wait !== undefined && this.#detail.run.state === "running") {
			await new Promise<void>((resolve) => this.#waiting.add(resolve));
		}

		return this.#detail;
	}

	/** Answers every `show` that waits. */
	release(): void {
		for (const resolve of this.#waiting) resolve();
		this.#waiting.clear();
	}
}

/** The line of a run in the list of runs, as the server makes it. */
function rowOf(run: RunView, more: Partial<RunRow> = {}): RunRow {
	const { key, workflow, title, state, phase, phaseNumber, next, waitsFor, startedAt, endedAt, folder } = run;
	const { question, error, exit = 0 } = run;
	const says = question?.text ?? error;
	const { status } = (run.result ?? {}) as { status?: string };

	return {
		key,
		workflow,
		title,
		state,
		startedAt,
		folder,
		session: RUN_SESSION,
		place: HOME,
		...(exit === 0 || status === undefined ? {} : { short: status }),
		...(phase === undefined ? {} : { phase }),
		...(phaseNumber === undefined ? {} : { phaseNumber }),
		...(next === undefined ? {} : { next }),
		...(waitsFor === undefined ? {} : { waitsFor }),
		...(says === undefined ? {} : { says }),
		...(endedAt === undefined ? {} : { endedAt }),
		...more,
	};
}

/** All methods of a contract, so that no test has to name them. */
function methodsOf(contract: Contract, answer: (method: string, args: unknown, ctx: never) => Promise<unknown>) {
	return Object.fromEntries(
		memberNames(contract).methods.map((method) => [method, (args: unknown, ctx: never) => answer(method, args, ctx)]),
	);
}

/** `Runs` at every place, as the server serves it to an owner. */
function runsStandIn(
	shown: Shown,
	{ others = [], othersRead, change = CHANGE, patches = {} }: Omit<AppOptions, "detail">,
): StandIn {
	return {
		serve: (host, calls) =>
			host.serve(
				Runs,
				({ workspace }) => {
					const answers: Readonly<Record<string, (input: never) => unknown>> = {
						show: async ({ key, wait }: { key: string; wait?: number }) => {
							const other = others.find(({ run }) => run.key === key);

							if (other !== undefined) {
								await othersRead;

								return other;
							}

							if (key !== shown.detail.run.key) throw invalid("args", `no run ${key}`);

							return shown.next(wait);
						},
						stop: () => {
							const { run } = shown.detail;

							shown.set({ ...shown.detail, run: { ...run, state: "stopped", endedAt: run.startedAt + 200_000 } });

							return shown.detail.run;
						},
						list: () => [shown.detail.run],
						answer: () => shown.detail.run,
						start: () => shown.detail.run,
						asked: () => ASKED,
						change: () => (typeof change === "function" ? change() : change),
						patch: ({ path }: { path: string }) => {
							const patch = patches[path];

							if (patch === undefined) throw invalid("args", `no file ${path}`);

							return patch;
						},
					};

					return methodsOf(Runs, async (method, args) => {
						calls.record({ contract: Runs.name, params: { workspace }, method, args });

						return (await answers[method]?.(args as never)) ?? null;
					}) as never;
				},
				{ admit: () => constant(allow({})) },
			),
	};
}

/** A thing whose member `member` shows `value`, and whose methods answer as the test says. */
function thingStandIn(kind: AnyKind, member: string, value: StandInValue<JsonValue>): StandIn {
	return standIn(kind, ({ self, answer }) => {
		const members = { ...methodsOf(kind.contract, answer), [member]: () => value.watch(self) };

		return members as never;
	});
}

export interface App {
	readonly page: PageStandIns;
	readonly shown: Shown;
	/** Shows another state of the run of the test, in the list too. */
	setRun(detail: RunDetail, more?: Partial<RunRow>): void;
	close(): Promise<void>;
}

export interface AppOptions {
	readonly detail: RunDetail;
	/** What the list of runs has of the run beside its view. */
	readonly row?: Partial<RunRow>;
	/** Other runs. */
	readonly others?: readonly RunDetail[];
	/** What each read of another run waits for. */
	readonly othersRead?: Promise<void>;
	/** What the run changed, and the diffs of its files by their paths. */
	readonly change?: RunChange | (() => RunChange | Promise<RunChange>);
	readonly patches?: Readonly<Record<string, FilePatch>>;
	readonly cards?: readonly Card[];
	/** The number of projects: "Home" alone when left out, and "Work" is the second. */
	readonly projects?: 0 | 1 | 2;
	/** Answers a call of the page in the place of the usual answer, unless it gives undefined. */
	readonly answer?: (method: string) => JsonValue | undefined;
	readonly viewport?: Viewport;
	/** The width of the board, which has no layout here. Left out, the one of the viewport. */
	readonly boardWidth?: number;
	readonly address?: string;
}

/** The page, as its frame draws it. */
function Page() {
	return <PageView current page={usePageView()} />;
}

/** Opens the app at its start, or at `address`. */
export async function openApp(options: AppOptions): Promise<App> {
	const { detail, row, others = [], cards = [], projects = 1, viewport = DESKTOP } = options;
	const shown = new Shown(detail);

	const rowsNow = (now: RunDetail, more = row) =>
		[
			rowOf(now.run, more),
			...others
				.filter(({ run }) => run.parent === undefined && !more?.lands?.some(({ key }) => key === run.key))
				.map(({ run }) => rowOf(run, { session: ids.session(run.key) })),
		] as never;

	const rows = standInValue<JsonValue>(rowsNow(detail));
	const runs = runsKind();
	const pages = pageKinds();
	const board = pages.find((kind) => kind !== runs);

	const session = {
		kind: SessionWorkspace.name,
		facts: { summary: { run: "idle", busy: 0, answeredAt: 0, main: "1" } },
	};

	const page = await pageStandIns(
		{
			as: { person: ids.person("anna"), name: "Anna", owner: true },
			tree: {
				workspace: PI,
				kind: ids.kind("pi.things.pi"),
				name: "Pi",
				role: "admin",
				makes: [Project.name],
				things: pages.map((kind) => ({
					thing: ids.thing(kind === runs ? "runs" : "board", kind),
					kind: kind.name,
					name: kind === runs ? "Runs" : "Board",
					ticks: ticksOf(kind.contract).map(({ name }) => name),
				})),
				children: [
					{
						workspace: HOME,
						kind: Project.name,
						name: "Home",
						children: [
							{
								workspace: ROOM,
								kind: roomKind().name,
								name: "The room of the runs",
								children: [{ ...session, workspace: RUN_SESSION, name: "The session of the run" }],
							},
							{ ...session, workspace: ids.workspace("chat"), name: "A chat" },
						],
					},
					{ workspace: WORK, kind: Project.name, name: "Work" },
				].slice(0, projects),
			},
			kinds: pages,
			workspaceKinds: [Project, SessionWorkspace, roomKind()],
			serve: [
				runsStandIn(shown, options),
				thingStandIn(runs, "runs", rows),
				...(board === undefined ? [] : [thingStandIn(board, "cards", standInValue<JsonValue>(cards as never))]),
			],
			builtIns: BUILT_INS,
			facets: [{ name: "vzlentin.thermoloop", facet: roamWeb }],
			address: options.address ?? targetPath([PI], { kind: "workspace", workspace: PI }, IN_APP),
			viewport,
			sizes: [{ selector: ".board", width: options.boardWidth ?? viewport.width }],
			answers: ({ method, contract }) =>
				options.answer?.(method) ??
				(method === "workflows"
					? OFFERS
					: contract === runs.contract.name && method === "start"
						? detail.run.key
						: null),
		},
		context,
	);

	addStyles();
	page.render(<Page />);

	return {
		page,
		shown,
		setRun(next, more) {
			rows.set(rowsNow(next, more));
			shown.set(next);
		},
		async close() {
			shown.release();
			await page.close(context);
		},
	};
}

/** The plugins of Pi Roam that draw the coding app and its chats. */
export const BUILT_INS = [
	"chrome",
	"coding",
	"commands",
	"layout",
	"mentions",
	"preferences",
	"search",
	"sessions",
	"subagents",
	"things",
	"transcript",
];

/** The face of the coding app in an address. */
export const IN_APP = { kind: "app", app: CodingApp } as const;

/** Adds the styles of the plugin, which the stand-ins leave out. They decide what a person sees. */
function addStyles(): void {
	const folder = new URL("../page/", import.meta.url);

	for (const file of readdirSync(folder).filter((name) => name.endsWith(".module.css"))) {
		const style = document.createElement("style");

		style.textContent = readFileSync(new URL(file, folder), "utf8");
		document.head.append(style);
	}
}

/** Whether a person can see an element, as far as the styles of the plugin and the page say. */
export function isSeen(element: Element): boolean {
	for (let at: Element | null = element; at !== null; at = at.parentElement) {
		const { display, visibility } = getComputedStyle(at);

		if (display === "none" || visibility === "hidden" || at.hasAttribute("hidden")) return false;
	}

	return true;
}

/** How many elements in `where` that a person can see have the words `text` and no other. */
export function seen(where: HTMLElement, text: string): number {
	const has = (element: Element) => element.textContent?.trim() === text;

	return [...where.querySelectorAll("*")].filter((each) => has(each) && ![...each.children].some(has) && isSeen(each))
		.length;
}

/** The errors of the page, without those of the objects of Pi Roam that no stand-in serves. */
export const errorsOf = ({ errors }: PageStandIns) =>
	errors.filter((error) => (error as { kind?: string }).kind !== "unbound_long");

/** The left bar of the app. */
export function bar(): HTMLElement {
	const found = document.querySelector("aside");

	assert.ok(found !== null, "the app has a left bar");

	return found;
}

/** The button Runs or Board of the left bar. The rows of the two pages come below it. */
export async function barLink(name: "Runs" | "Board"): Promise<HTMLElement> {
	await waitFor(bar);
	const [link] = await within(bar()).findAllByRole("link", { name: new RegExp(`^${name}`) });

	assert.ok(link);

	return link;
}

/** Presses Runs or Board in the left bar. */
export const pressInBar = async (on: PageStandIns, name: "Runs" | "Board") => on.user.click(await barLink(name));

/** The part of the app beside the left bar. */
export function main(): HTMLElement {
	const found = document.querySelector("main");

	assert.ok(found !== null, "the app has a main part");

	return found;
}
