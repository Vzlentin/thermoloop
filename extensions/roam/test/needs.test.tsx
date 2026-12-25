// What the board says that needs the person, and what it leaves with the chat that drives the work.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { waitFor, within } from "@testing-library/dom";
import type { RunDetail } from "../../../packages/workflows/verbs.ts";
import type { Card, RunRow } from "./doors.ts";
import { type App, barLink, errorsOf, HOME, main, openApp, pressInBar } from "./page.tsx";

const CHAT = ids.workspace("chat");
const MINUTE = 60_000;

const CARD: Card = { id: "1", title: "Trees", text: "", project: HOME, column: "review", order: 1, run: "one" };

let app: App | undefined;

afterEach(async () => {
	await app?.close();
	app = undefined;
});

type Case = {
	readonly card?: Partial<Card>;
	readonly run?: Partial<RunDetail["run"]>;
	readonly row?: Partial<RunRow>;
	readonly cards?: readonly Card[];
};

/** Opens the board with one card, whose run ended 5 minutes ago without its goal, unless the case says something else. */
async function opened({ card, run, row, cards = [{ ...CARD, ...card }] }: Case): Promise<App> {
	const base = { key: "one", workflow: "ship", title: "A run", folder: "/work", cwd: "/work" } as const;
	const ended = { state: "completed", startedAt: 1, endedAt: Date.now() - 5 * MINUTE, exit: 1 } as const;

	app = await openApp({
		detail: { run: { ...base, ...ended, ...run }, steps: [], log: [] },
		row: { short: "rejected", ...row },
		cards,
	});
	await pressInBar(app.page, "Board");
	await app.page.screen.findByRole("heading", { name: "Board" });

	return app;
}

/** The lines of what needs the person. */
const needs = () =>
	within(main())
		.queryAllByRole("region", { name: "Needs you" })
		.flatMap((region) => within(region).getAllByRole("listitem"))
		.map(({ textContent }) => textContent);

const OPEN = { state: "waiting", endedAt: undefined, question: { id: 1, text: "Which one?" } } as never;
const LATE = { endedAt: Date.now() - 31 * MINUTE };
const note = (text: string, asks?: true) => ({ note: { text, from: CHAT, ...(asks === undefined ? {} : { asks }) } });

for (const [name, given, expected] of [
	["a run that ended, before its chat had 30 minutes", { row: { chat: CHAT } }, []],
	[
		"a run that ended 31 minutes ago, without a word of its chat",
		{ run: LATE, row: { chat: CHAT } },
		["Trees: Rejected"],
	],
	["a run that ended long ago, with a note of its chat", { run: LATE, row: { chat: CHAT }, card: note("On it.") }, []],
	["a run that ended and that the person started", {}, ["Trees: Rejected"]],
	["a note that asks", { row: { chat: CHAT }, card: note("Is blas fine?", true) }, ["Trees: Is blas fine?"]],
	["a question that the chat has", { run: OPEN, row: { short: undefined, chat: CHAT, held: true } as never }, []],
	[
		"a question that is for the person, also with a note",
		{ run: OPEN, row: { short: undefined, chat: CHAT } as never, card: note("On it.") },
		["Trees: Which one?"],
	],
	[
		"a question of a run without a card",
		{ run: OPEN, row: { short: undefined } as never, cards: [] },
		["A run: Which one?"],
	],
	["a card that is done", { card: { column: "done" } }, []],
	["a card that waits for its turn", { card: { column: "todo", run: undefined } as never }, []],
] as const satisfies readonly (readonly [string, Case, readonly string[]])[]) {
	it(`${expected.length === 0 ? "does not call the person for" : "calls the person for"} ${name}`, async () => {
		const { page } = await opened(given);

		if (expected.length === 0) await page.screen.findByText("Nothing needs you");
		await waitFor(() => assert.deepEqual(needs(), expected));
		assert.equal(page.screen.queryByText("Nothing needs you") === null, expected.length > 0);
		assert.deepEqual(errorsOf(page), []);
	});
}

it("says on a card what the chat says, and leads to that chat", async () => {
	const { page } = await opened({ card: note("A test on 120 seeds shows if that is luck.") });
	const said = await page.screen.findByRole("link", { name: "A test on 120 seeds shows if that is luck." });

	assert.match(said.getAttribute("href") ?? "", new RegExp(CHAT));
});

it("shows a failed run in red only when the person has to look at it", async () => {
	const failed = { state: "failed", error: "1.1% worse", ...LATE } as never;
	const row = { short: undefined, chat: CHAT } as never;
	const colored = () => within(main()).getByText("Failed").closest("[data-semantic]")?.getAttribute("data-semantic");

	await opened({ run: failed, row });
	assert.equal(colored(), "negative");
	await app?.close();
	await opened({ run: failed, row, card: note("On it.") });
	assert.equal(colored(), "neutral");
});

it("does not count a question that the chat has in the left bar, and says on the run who has it", async () => {
	const held = { short: undefined, chat: CHAT, held: true } as never;
	const { page } = await opened({ run: OPEN, row: held });

	assert.equal((await barLink("Runs")).textContent, "Runs");
	await pressInBar(page, "Runs");
	await page.screen.findByText("The chat has its question");
	assert.equal(page.screen.queryByText("Needs your answer"), null);
	assert.deepEqual(errorsOf(page), []);
});
