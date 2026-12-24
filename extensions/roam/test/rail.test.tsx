// Runs and Board in the left bar of the real coding app, the sessions of runs that it hides, and the links to them.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { targetPath } from "@earendil-works/pi-roam/v1/testing";
import { waitFor } from "@testing-library/dom";
import type { RunDetail } from "../../../packages/workflows/verbs.ts";
import {
	type App,
	bar,
	barLink,
	HOME,
	IN_APP,
	isSeen,
	main,
	openApp,
	PI,
	pressInBar,
	ROOM,
	RUN_SESSION,
	seen,
} from "./page.tsx";

const T0 = Date.UTC(2025, 0, 1, 9, 0, 0);

const run = (key: string, state: "waiting" | "running"): RunDetail => ({
	run: {
		key,
		workflow: "ship",
		title: `The title of ${key}`,
		folder: "/work",
		cwd: "/work",
		state,
		startedAt: T0,
		...(state === "waiting" ? { question: { id: 1, text: "Which one?" } } : {}),
	},
	steps: [],
	log: [],
});

let app: App | undefined;

afterEach(async () => {
	await app?.close();
	app = undefined;
});

it("has Runs, with the count of the runs that wait, and Board, below Search", async () => {
	app = await openApp({ detail: run("one", "waiting"), others: [run("two", "waiting"), run("three", "running")] });
	const { page, setRun } = app;
	const runs = await barLink("Runs");

	await waitFor(() => assert.match(runs.textContent ?? "", /^Runs\s*2$/));
	assert.match(bar().textContent ?? "", /Search.*Runs.*Board/);
	setRun(run("one", "running"));
	await waitFor(() => assert.match(runs.textContent ?? "", /^Runs\s*1$/));

	await pressInBar(page, "Runs");
	await page.screen.findByRole("heading", { name: "Runs" });

	for (const key of ["one", "two", "three"]) assert.ok(main().textContent?.includes(`The title of ${key}`), key);
	await pressInBar(page, "Board");
	await page.screen.findByRole("heading", { name: "Board" });
});

it("says in the row of a run which step of how many it is at, when the rest is known", async () => {
	const [counted, open] = [run("one", "running"), run("two", "running")];
	const at = { phase: "the board", phaseNumber: 4 };

	app = await openApp({
		detail: { ...counted, run: { ...counted.run, ...at, next: ["review the branch", "judge"] } },
		others: [{ ...open, run: { ...open.run, ...at } }],
	});
	const { page } = app;

	const row = async (key: string) => {
		await pressInBar(page, "Runs");

		return (await page.screen.findByRole("link", { name: new RegExp(`^The title of ${key}`) })).textContent ?? "";
	};

	assert.match(await row("one"), /Step 4 of 6/);
	assert.match(await row("two"), /the board/);
	assert.doesNotMatch(await row("two"), /Step \d/);
});

it("says in the row of a run that its land stopped", async () => {
	const { run: view, ...rest } = run("one", "running");

	app = await openApp({
		detail: { ...rest, run: { ...view, state: "completed", endedAt: T0 + 1_000, exit: 0, result: "Done." } },
		row: {
			branch: "feat/x",
			lands: [
				{
					key: "land-1",
					workflow: "land",
					title: "land feat/x",
					state: "completed",
					short: "refused",
					says: "The check fell over: fix the branch.",
					startedAt: T0 + 2_000,
					endedAt: T0 + 3_000,
					session: RUN_SESSION,
					folder: "/work",
				},
			],
		},
	});
	const { page } = app;

	await pressInBar(page, "Runs");
	assert.match((await page.screen.findByRole("link", { name: /^The title of one/ })).textContent ?? "", /Not landed/);
});

it("shows neither the place of the sessions of runs in a project, nor its sessions", async () => {
	app = await openApp({ detail: run("one", "running") });
	const { page } = app;

	await page.user.click(await page.screen.findByRole("button", { name: "Show what is in Home" }));
	await waitFor(() => assert.equal(seen(bar(), "A chat"), 1, "the project shows its chats"));
	// Pi Roam still lists the place: a list without it would prove nothing.
	await waitFor(() => assert.ok(document.querySelector(`[data-coding-item="${ROOM}"]`) !== null, "the row is there"));
	assert.equal(seen(bar(), "The room of the runs"), 0);
	assert.equal(seen(bar(), "The session of the run"), 0);
	assert.ok(isSeen(document.querySelector(`[data-coding-item="${HOME}"]`)!), "the project itself");
	assert.deepEqual([seen(bar(), "Runs"), seen(bar(), "Board")], [1, 1], "the buttons, and no row of the two pages");
});

// The Inbox and a search hit lead to a message in the main conversation, and other links to the session.
for (const [name, piece] of [
	["the session of a run", []],
	["a message in the session of a run", ["~c", "1", "~entry", "3"]],
] as const) {
	it(`goes from a link to ${name} to the page of the run`, async () => {
		const target = { kind: "workspace", workspace: RUN_SESSION } as const;

		app = await openApp({
			detail: run("one", "waiting"),
			address: targetPath([PI, HOME, ROOM, RUN_SESSION], target, IN_APP, piece),
		});
		const { page } = app;

		await page.screen.findByRole("heading", { name: "The title of one" });
		await page.screen.findByRole("heading", { name: "Steps" });
		assert.ok(!page.history.url.includes(RUN_SESSION), page.history.url);
		assert.ok(!page.history.urls().some((url) => url.includes(RUN_SESSION)), "Back does not lead there again");
	});
}
