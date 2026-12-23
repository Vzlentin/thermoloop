// The board on the real coding app: its columns on a desktop and on a phone, and its filter.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { PHONE } from "@earendil-works/pi-roam/v1/testing";
import { createEvent, fireEvent, waitFor, within } from "@testing-library/dom";
import type { RunDetail } from "../../workflows/verbs.ts";
import type { Card, Column, RunRow } from "./doors.ts";
import { type App, errorsOf, HOME, isSeen, main, openApp, pressInBar, RUN_SESSION, WORK } from "./page.tsx";

const DETAIL: RunDetail = {
	run: { key: "one", workflow: "ship", title: "A run", folder: "/work", cwd: "/work", state: "running", startedAt: 1 },
	steps: [],
	log: [],
};

const card = (title: string, column: Column, order: number, project = HOME): Card => ({
	id: title,
	title,
	text: "",
	project,
	column,
	order,
});

const CARDS = [
	card("Read units", "todo", 1000),
	card("Print a page", "todo", 2000, WORK),
	card("Round totals", "doing", 3000),
	card("Fix the menu", "review", 4000),
];

let app: App | undefined;

afterEach(async () => {
	await app?.close();
	app = undefined;
});

/** The titles of the cards that a person can see. */
const titles = () =>
	CARDS.filter(({ title }) => within(main()).queryAllByText(title).some(isSeen)).map(({ title }) => title);

async function opened(two: boolean): Promise<App> {
	app = await openApp({ detail: DETAIL, cards: two ? CARDS : CARDS.filter(({ project }) => project === HOME), two });
	await pressInBar(app.page, "Board");
	await app.page.screen.findByText("Read units");

	return app;
}

/** The control at the top of the board that has the name of a column and its count. */
function columnControl(name: string, count: number): HTMLElement {
	const found = [...main().querySelectorAll<HTMLElement>("button, a, [role=tab], [role=radio]")].filter(
		(each) => isSeen(each) && new RegExp(`^${name}\\s*${count}$`).test(each.textContent?.trim() ?? ""),
	);

	assert.equal(found.length, 1, `${name} ${count}`);

	return found[0]!;
}

it("shows all columns at once on a desktop", async () => {
	const { page } = await opened(true);

	assert.deepEqual(
		titles(),
		CARDS.map(({ title }) => title),
	);
	assert.deepEqual(errorsOf(page), []);
});

it("shows one column at a time on a phone, below the four names with their counts", async () => {
	const { page } = await opened(true);

	page.behavior.setViewport(PHONE);
	await waitFor(() => assert.deepEqual(titles(), ["Read units", "Print a page"]));
	columnControl("To do", 2);
	columnControl("Done", 0);

	await page.user.click(columnControl("Doing", 1));
	await waitFor(() => assert.deepEqual(titles(), ["Round totals"]));
	await page.user.click(columnControl("To review", 1));
	await waitFor(() => assert.deepEqual(titles(), ["Fix the menu"]));
	assert.deepEqual(errorsOf(page), []);
});

/** The controls of the board whose name says that they are about projects. */
const filters = () =>
	["combobox", "button", "radio", "tab"].flatMap((role) => within(main()).queryAllByRole(role, { name: /project/i }));

it("filters by project when there is more than one", async () => {
	const { page } = await opened(true);

	assert.equal(filters().length, 1);
	await page.user.click(filters()[0]!);
	const choices = await waitFor(() => {
		const found = ["option", "menuitem", "menuitemradio", "radio", "tab"].flatMap((role) =>
			page.screen.queryAllByRole(role, { name: "Work" }),
		);

		assert.equal(found.length, 1);

		return found;
	});

	await page.user.click(choices[0]!);
	await waitFor(() => assert.deepEqual(titles(), ["Print a page"]));
	assert.deepEqual(errorsOf(page), []);
});

it("has no filter with one project", async () => {
	await opened(false);
	assert.equal(filters().length, 0);
});

/** Opens the board with one card, whose run is as `run` and `row` say. */
async function openedCard(
	more: Partial<Card>,
	run: Partial<RunDetail["run"]> = {},
	row: Partial<RunRow> = {},
): Promise<App> {
	app = await openApp({
		detail: { ...DETAIL, run: { ...DETAIL.run, ...run } },
		row,
		cards: [{ ...card("Read units", "review", 1), ...more }],
	});
	await pressInBar(app.page, "Board");
	await app.page.screen.findByText("Read units");

	return app;
}

const onCard = () => within(within(main()).getByRole("article", { name: "Read units" }));

/** The words of the buttons of the card that start or land. */
const acts = () =>
	onCard()
		.queryAllByRole("button", { name: /^(Start|Land)/ })
		.map(({ textContent }) => textContent);

/** What the page asked of the board. */
const asked = ({ page }: App, name: string) =>
	page.log.calls.filter(({ method }) => method === name).map(({ args }) => args);

const ENDED = { state: "completed", endedAt: 2, exit: 0 } as const;

const landing = (more: Partial<RunRow>): Partial<RunRow> => ({
	branch: "ship/one",
	lands: [
		{
			key: "land-1",
			workflow: "land",
			title: "Land",
			state: "completed",
			startedAt: 3,
			endedAt: 4,
			session: RUN_SESSION,
			folder: "/work",
			...more,
		},
	],
});

it("starts ship with one press, and another workflow from the choice, ship first", async () => {
	const on = await openedCard({ column: "todo" });
	const { user, screen } = on.page;

	await user.click(onCard().getByRole("button", { name: "Start" }));
	await waitFor(() => assert.deepEqual(asked(on, "start"), [{ id: "Read units", workflow: "ship" }]));

	await user.click(onCard().getByRole("button", { name: "Choose the workflow" }));
	const choices = await screen.findAllByRole("menuitem");

	assert.deepEqual(
		choices.map(({ textContent }) => textContent),
		["shipBuild one piece.", "campaignBuild a goal in parts."],
	);
	assert.deepEqual(asked(on, "workflows")[0], { project: HOME });
	await user.click(choices[1]!);
	await waitFor(() => assert.deepEqual(asked(on, "start").at(-1), { id: "Read units", workflow: "campaign" }));
	assert.deepEqual(errorsOf(on.page), []);
});

it("adds a card, and saves an edited one before it starts", async () => {
	const on = await openedCard({ column: "todo" });
	const { user, screen } = on.page;

	await user.click(within(main()).getByRole("button", { name: "New card" }));
	await user.type(await screen.findByRole("textbox", { name: "Title" }), "Print");
	await user.type(screen.getByRole("textbox", { name: "Text" }), "On A4.");
	await user.click(screen.getByRole("button", { name: "Add" }));
	await waitFor(() => assert.deepEqual(asked(on, "add"), [{ title: "Print", text: "On A4.", project: HOME }]));

	await waitFor(() => assert.equal(screen.queryByRole("textbox", { name: "Title" }), null));
	await user.click(onCard().getByRole("button", { name: "Read units" }));
	await user.type(await screen.findByRole("textbox", { name: "Text" }), "3 km");
	const form = within(screen.getByRole("dialog"));

	await user.click(form.getByRole("button", { name: "Start" }));
	await waitFor(() => assert.equal(asked(on, "start").length, 1));
	assert.deepEqual(asked(on, "edit"), [{ id: "Read units", title: "Read units", text: "3 km", project: HOME }]);
	assert.deepEqual(errorsOf(on.page), []);
});

/** Drags the card `title` onto `target`, as a browser does: one transfer object for the whole drag. */
function drag(title: string, target: HTMLElement): void {
	const data = new Map<string, string>();
	const dataTransfer = {
		getData: (type: string) => data.get(type) ?? "",
		setData: (type: string, value: string) => data.set(type, value),
		get types() {
			return [...data.keys()];
		},
	};
	const send = (make: typeof createEvent.drop, to: HTMLElement) => {
		const event = make(to);

		// jsdom has no transfer object.
		Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
		fireEvent(to, event);
	};

	send(createEvent.dragStart, within(main()).getByRole("article", { name: title }));
	send(createEvent.dragOver, target);
	send(createEvent.drop, target);
}

it("moves a card that a person drags above another card or into a column, and not one dropped on itself", async () => {
	const on = await opened(true);
	const cardOf = (name: string) => within(main()).getByRole("article", { name });

	drag("Read units", cardOf("Read units"));
	drag("Print a page", cardOf("Read units"));
	await waitFor(() => assert.equal(asked(on, "move").length, 1));
	drag("Read units", within(main()).getByRole("region", { name: "Done" }));
	await waitFor(() => assert.equal(asked(on, "move").length, 2));
	assert.deepEqual(asked(on, "move"), [
		{ id: "Print a page", column: "todo", before: "Read units" },
		{ id: "Read units", column: "done" },
	]);
	assert.deepEqual(errorsOf(on.page), []);
});

it("opens the page of the run from its card, and offers nothing while the run goes on", async () => {
	const { page } = await openedCard({ column: "doing", run: "one" }, { phase: "implement" });

	assert.ok(onCard().getByText("implement"));
	assert.deepEqual(acts(), []);
	await page.user.click(onCard().getByRole("link", { name: /Working/ }));
	await page.screen.findByRole("heading", { name: "A run" });
});

it("says that the run of a card starts, and offers no second start", async () => {
	await openedCard({ column: "doing", run: "other", starting: true });
	assert.ok(onCard().getByText("Starting…"));
	assert.deepEqual(acts(), []);
});

for (const [name, more, run, row, says, offers] of [
	["a refused start", { column: "todo", refused: "No model is set." }, {}, {}, ["No model is set."], ["Start"]],
	[
		"a run that failed",
		{ run: "one" },
		{ state: "failed", endedAt: 2, error: "the checks fell over" },
		{},
		["Failed", "the checks fell over"],
		["Start again"],
	],
	["a run that was stopped", { run: "one" }, { state: "stopped", endedAt: 2 }, {}, ["Stopped"], ["Start again"]],
	[
		"a rejected run that left a branch",
		{ run: "one" },
		{ ...ENDED, exit: 1 },
		{ short: "rejected", says: "Two checks failed.", branch: "ship/one" },
		["Rejected", "Two checks failed."],
		["Start again", "Land"],
	],
	["a run that is ready", { run: "one" }, ENDED, { branch: "ship/one" }, ["Done"], ["Land"]],
	[
		"a land that stopped",
		{ run: "one" },
		ENDED,
		landing({ short: "stopped", says: "Fix the branch, then start land again." }),
		["Not landed", "Fix the branch, then start land again."],
		["Land again"],
	],
	["a land that goes on", { run: "one" }, ENDED, landing({ state: "running", phase: "ci" }), ["Landing on main"], []],
	[
		"a red main after the land",
		{ run: "one", column: "done" },
		ENDED,
		{ ...landing({ short: "landed-red", landed: true, says: "The CI of main is red." }), landed: true },
		["Landed on main", "The CI of main is red."],
		[],
	],
] as const) {
	it(`shows ${name} on its card, with what a person can do`, async () => {
		const { page } = await openedCard(more, run, row);

		for (const text of says) assert.ok(await onCard().findByText(text), text);
		assert.deepEqual(acts(), offers);
		assert.deepEqual(errorsOf(page), []);
	});
}

it("links the pull request of a land that is ready", async () => {
	const url = "https://github.com/o/r/pull/7";

	await openedCard({ run: "one" }, ENDED, landing({ says: `The pull request ${url} is ready.` }));
	assert.equal((await onCard().findByRole("link", { name: url })).getAttribute("href"), url);
	assert.ok(onCard().getByText("Ready to merge"));
	assert.deepEqual(acts(), ["Land again"]);
});
