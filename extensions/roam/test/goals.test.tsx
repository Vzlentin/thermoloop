// The goals of the board: cards that share a name, with how far they are and the time line of their runs.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { waitFor, within } from "@testing-library/dom";
import type { RunDetail } from "../../../packages/workflows/verbs.ts";
import type { Card } from "./doors.ts";
import { type App, errorsOf, HOME, main, openApp, pressInBar } from "./page.tsx";

const HOUR = 3_600_000;
const START = Date.now() - 10 * HOUR;

const DETAIL: RunDetail = {
	run: {
		key: "one",
		workflow: "ship",
		title: "Trees",
		folder: "/work",
		cwd: "/work",
		state: "completed",
		startedAt: START,
		endedAt: START + 3 * HOUR,
	},
	steps: [],
	log: [],
};

const card = (title: string, more: Partial<Card>): Card => ({
	id: title,
	title,
	text: "",
	project: HOME,
	column: "todo",
	order: 1,
	...more,
});

const CARDS = [
	card("Trees", { goal: "Faster forecasts", column: "done", run: "one" }),
	card("Solver", { goal: "Faster forecasts", order: 2 }),
	card("Read units", { order: 3 }),
];

let app: App | undefined;

afterEach(async () => {
	await app?.close();
	app = undefined;
});

async function opened(cards: readonly Card[]): Promise<App> {
	app = await openApp({ detail: DETAIL, cards });
	await pressInBar(app.page, "Board");
	await app.page.screen.findByText("Read units");

	return app;
}

it("shows the cards of a goal together, with how many are done and how long their runs worked", async () => {
	const { page } = await opened(CARDS);

	await page.user.click(within(main()).getByRole("button", { name: "Goals" }));
	const goal = within(await page.screen.findByRole("region", { name: "Faster forecasts" }));

	assert.deepEqual(
		goal.getAllByRole("listitem").map(({ textContent }) => textContent),
		["TreesDone", "SolverTo do"],
	);
	goal.getByText("1 of 2 done · 3 h of work");
	// Only a card with a run has a page to open.
	assert.deepEqual(
		goal.getAllByRole("link").map(({ textContent }) => textContent),
		["Trees"],
	);
	assert.ok(within(main()).queryByText("Read units") === null, "a card without a goal is in no goal");

	await page.user.click(within(main()).getByRole("button", { name: "Columns" }));
	await page.screen.findByText("Read units");
	assert.deepEqual(errorsOf(page), []);
});

it("offers no goals before a card has one", async () => {
	await opened([card("Read units", {})]);
	assert.ok(within(main()).queryByRole("button", { name: "Goals" }) === null);
});

it("keeps the goal of a card that the person changes", async () => {
	const on = await opened(CARDS);
	const { user, screen } = on.page;

	await user.click(within(main()).getByRole("button", { name: "Solver" }));
	const title = await screen.findByRole("textbox", { name: "Title" });

	await user.type(title, "s");
	await user.click(screen.getByRole("button", { name: "Save" }));
	await waitFor(() =>
		assert.deepEqual(
			on.page.log.calls.filter(({ method }) => method === "edit").map(({ args }) => args),
			[{ id: "Solver", title: "Solvers", text: "", project: HOME, goal: "Faster forecasts" }],
		),
	);
	assert.deepEqual(errorsOf(on.page), []);
});
