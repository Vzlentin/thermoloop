// The page of a run, which the person opens from Runs in the left bar.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { PageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor, within } from "@testing-library/dom";
import type { RunDetail, RunView } from "../../workflows/verbs.ts";
import type { RunRow } from "./doors.ts";
import { type App, ASKED, errorsOf, main, openApp, pressInBar, seen } from "./page.tsx";

const KEY = "judge-12";
const T0 = Date.UTC(2025, 0, 1, 9, 0, 0);

const RUN: RunView = {
	key: KEY,
	workflow: "ship",
	title: "Judge calibre#12",
	folder: "/work/project",
	cwd: "/work",
	state: "waiting",
	phase: "review",
	startedAt: T0,
	question: { id: 1, text: "May I merge?" },
};

const DETAIL: RunDetail = {
	run: RUN,
	steps: [
		{
			id: 1,
			kind: "sh",
			label: "git fetch origin",
			phase: "review",
			state: "done",
			startedAt: T0,
			endedAt: T0 + 1_000,
		},
		{
			id: 2,
			kind: "agent",
			label: "Review the diff",
			phase: "review",
			state: "done",
			conversation: "17",
			startedAt: T0 + 1_000,
			endedAt: T0 + 126_000,
		},
		{
			id: 3,
			kind: "run",
			label: "land calibre#12",
			phase: "review",
			state: "done",
			run: "land-12",
			startedAt: T0 + 126_000,
			endedAt: T0 + 130_000,
		},
		{ id: 4, kind: "input", label: "May I merge?", phase: "review", state: "running", startedAt: T0 + 130_000 },
	],
	log: [],
};

/** A judge that a run started, while its agent works. */
const CHILD: RunDetail = {
	run: { ...RUN, key: "judge-child", title: "A child", parent: KEY, phase: "judge" },
	steps: [
		{ ...DETAIL.steps[0]!, phase: "judge" },
		{ id: 2, kind: "agent", label: "judge", phase: "judge", state: "running", conversation: "18", startedAt: T0 },
	],
	log: [],
};

/** The child run of the third step. */
const LANDED: RunDetail = {
	run: { ...RUN, key: "land-12", title: "land calibre#12", parent: KEY },
	steps: [],
	log: [],
};

const { question: _asked, ...goingOn } = RUN;
const RUNNING: RunDetail = { ...DETAIL, run: { ...goingOn, state: "running" }, steps: DETAIL.steps.slice(0, 3) };

let app: App | undefined;

afterEach(async () => {
	await app?.close();
	app = undefined;
});

/** The page of the run, whose `show` answers `detail` first. `row` is what the list of runs has beside the view. */
async function opened(
	detail: RunDetail,
	row?: Parameters<App["setRun"]>[1],
	others: readonly RunDetail[] = [CHILD, LANDED],
): Promise<App> {
	app = await openApp({ detail, others, ...(row === undefined ? {} : { row }) });
	const { page } = app;

	await pressInBar(page, "Runs");
	await page.user.click(await page.screen.findByRole("link", { name: new RegExp(`^${detail.run.title}`) }));
	await page.screen.findByRole("heading", { name: detail.run.title });
	await page.screen.findByRole("heading", { name: "Steps" });

	return app;
}

const text = () => main().textContent ?? "";

/** The buttons of the page of the run with the name `name`. */
const buttons = (name: string) => within(main()).queryAllByRole("button", { name });

/** The keys of the runs for which the page called a method whose name has `word`. */
const called = (on: PageStandIns, word: RegExp) =>
	on.log.calls.filter(({ method }) => word.test(method)).map(({ args }) => (args as { key: string }).key);

/** Presses `name` in the question that a press on it opens. */
async function confirm(on: PageStandIns, name: string): Promise<string> {
	const dialog = await on.screen.findByRole("dialog");
	const asked = dialog.textContent ?? "";

	await on.user.click(within(dialog).getByRole("button", { name }));

	return asked;
}

it("says how the run is, with its question, and the answer goes to the run", async () => {
	const { page: on } = await opened(DETAIL);

	assert.match(text(), /needs your answer/i, "the state");
	assert.match(text(), /Home/, "the project");
	assert.match(text(), /ship/, "the workflow");
	assert.match(text(), /\d+h \d+m/, "the time");
	assert.match(text(), /Review the diff\s*2m 5s/, "the agent and its time");
	assert.ok(text().includes("May I merge?"), "the question");
	assert.ok(!text().includes("git fetch origin"), "no command that is done");
	assert.equal(buttons("Stop").length, 1);

	await on.user.type(within(main()).getByRole("textbox"), "Yes, merge it");
	await on.user.click(within(main()).getByRole("button", { name: "Answer" }));
	await waitFor(() =>
		assert.deepEqual(
			on.log.calls.filter(({ method }) => method === "answer").map(({ args }) => args),
			[{ key: KEY, question: 1, text: "Yes, merge it" }],
		),
	);
	assert.deepEqual(errorsOf(on), []);
});

it("declines the question once the person agrees to end the run, and shows none once the run goes on", async () => {
	const { page: on, setRun } = await opened(DETAIL);

	await on.user.click(within(main()).getByRole("button", { name: "Decline" }));
	assert.deepEqual(called(on, /decline/), [], "Decline asks first");
	assert.match(await confirm(on, "End the run"), /the run ends/i);
	await waitFor(() => assert.equal(on.log.calls.filter(({ method }) => /decline/.test(method)).length, 1));
	setRun(RUNNING);
	await waitFor(() => assert.ok(!text().includes("May I merge?")));
	assert.equal(buttons("Decline").length + buttons("Answer").length, 0);
	assert.deepEqual(errorsOf(on), []);
});

it("shows what was asked once the person opens it", async () => {
	const { page: on } = await opened(RUNNING);
	const fold = await within(main()).findByRole("button", { name: /asked/i });

	assert.equal(seen(main(), ASKED), 0);
	await on.user.click(fold);
	await waitFor(() => assert.equal(seen(main(), ASKED), 1));
	assert.deepEqual(errorsOf(on), []);
});

it("opens an agent beside the steps", async () => {
	const { page: on } = await opened(DETAIL);
	const conversations = () =>
		on.frames.holds().filter((hold) => hold.contract === AgentConversation.name && hold.params.includes('"17"'));

	assert.equal(conversations().length, 0);
	await on.user.click(within(main()).getByRole("button", { name: /Review the diff/ }));
	await waitFor(() => assert.ok(conversations().length > 0, "the page reads the conversation of the agent"));
	assert.ok(conversations()[0]?.params.includes("run-session"), "in the session of the run");
	// The width of the page decides whether both show, and a stand-in has no width.
	const hidden = true;

	assert.equal(within(main()).getAllByRole("heading", { name: RUN.title, hidden }).length, 1, "the run stays");
	assert.ok(within(main()).queryByRole("button", { name: /Review the diff/, hidden }) !== null, "its steps stay");
});

it("opens a child run in its place", async () => {
	const { page: on } = await opened(DETAIL);

	await on.user.click(within(main()).getByRole("button", { name: /land calibre#12/ }));
	await waitFor(() => assert.ok(called(on, /^show$/).includes("land-12")));
	assert.deepEqual(errorsOf(on), []);
});

const ENDED: RunDetail = {
	...DETAIL,
	run: {
		...goingOn,
		state: "completed",
		endedAt: T0 + 200_000,
		exit: 0,
		result: { status: "done", report: ["Ready to merge."], change: { repository: "/work/project", branch: "feat/x" } },
	},
	steps: DETAIL.steps.slice(0, 3),
};

it("offers neither Land nor Delete while the run goes on", async () => {
	await opened(RUNNING);
	assert.deepEqual([buttons("Stop").length, buttons("Land").length, buttons("Delete").length], [1, 0, 0]);
});

it("lands the branch that a run left, and then says that it is landed", async () => {
	const { page: on, setRun } = await opened(ENDED, { branch: "feat/x" });

	assert.deepEqual([buttons("Stop").length, buttons("Delete").length], [0, 1]);
	assert.doesNotMatch(text(), /landed/i);
	await on.user.click(within(main()).getByRole("button", { name: "Land" }));
	await waitFor(() => assert.deepEqual(called(on, /land/i), [KEY]));

	setRun(ENDED, { branch: "feat/x", landed: true });
	await waitFor(() => assert.match(text(), /landed/i));
	assert.deepEqual([buttons("Land").length, buttons("Delete").length], [0, 1]);
	assert.deepEqual(errorsOf(on), []);
});

/** What the list has of `ENDED`, whose branch the run `land-1` lands. */
const withLand = (land: Partial<RunRow>, more: Partial<RunRow> = {}): Partial<RunRow> => ({
	branch: "feat/x",
	lands: [
		{
			key: "land-1",
			workflow: "land",
			title: "land feat/x",
			state: "completed",
			startedAt: T0 + 210_000,
			endedAt: T0 + 220_000,
			session: ids.session("land-session"),
			folder: "/work/project",
			...land,
		},
	],
	...more,
});

it("says why a land stopped, and lands again", async () => {
	const says = "The check fell over: fix the branch.";
	const { page: on } = await opened(ENDED, withLand({ short: "stopped", says }));

	assert.equal(seen(main(), says), 1);
	assert.doesNotMatch(text(), /landed on main/i);
	assert.equal(buttons("Land").length, 0);
	await on.user.click(within(main()).getByRole("button", { name: "Land again" }));
	await waitFor(() => assert.deepEqual(called(on, /^land$/), [KEY]));
	assert.deepEqual(errorsOf(on), []);
});

it("shows the pull request of a land that is ready, and does not say that the branch is landed", async () => {
	const url = "https://github.com/o/r/pull/7";
	const { page: on } = await opened(ENDED, withLand({ says: `The pull request ${url} is ready.` }));

	assert.match(text(), /The pull request .* is ready\./);
	assert.equal(within(main()).getByRole("link", { name: url }).getAttribute("href"), url);
	assert.doesNotMatch(text(), /landed on main/i);
	assert.deepEqual(errorsOf(on), []);
});

it("says that a branch is landed and what is wrong, when main is red after the land", async () => {
	const says = "The CI of main failed after the merge.";
	const land = { short: "landed-red", says, landed: true };
	const { page: on } = await opened(ENDED, withLand(land, { landed: true }));

	assert.match(text(), /landed on main/i);
	assert.equal(seen(main(), says), 1);
	assert.equal(buttons("Land").length + buttons("Land again").length, 0);
	assert.deepEqual(errorsOf(on), []);
});

it("asks the question of a land on the page of its run, and the answer goes to the land", async () => {
	const { endedAt: _ended, ...waits } = withLand({ state: "waiting", says: "Land without CI?" }).lands![0]!;
	const land: RunDetail = {
		run: {
			...RUN,
			key: "land-1",
			workflow: "land",
			title: "land feat/x",
			question: { id: 3, text: "Land without CI?" },
		},
		steps: [],
		log: [],
	};
	const { page: on } = await opened(ENDED, { branch: "feat/x", lands: [waits] }, [land]);

	await waitFor(() => assert.equal(seen(main(), "Land without CI?"), 1));
	assert.deepEqual(
		["Land", "Land again", "Delete"].map((name) => buttons(name).length),
		[0, 0, 0],
	);
	await on.user.type(within(main()).getByRole("textbox"), "yes");
	await on.user.click(within(main()).getByRole("button", { name: "Answer" }));
	await waitFor(() =>
		assert.deepEqual(
			on.log.calls.filter(({ method }) => method === "answer").map(({ args }) => args),
			[{ key: "land-1", question: 3, text: "yes" }],
		),
	);
	assert.deepEqual(errorsOf(on), []);
});

it("offers no Land for a run that left no branch", async () => {
	const { change: _change, ...result } = ENDED.run.result as { change: unknown };

	await opened({ ...ENDED, run: { ...ENDED.run, result } });
	assert.deepEqual([buttons("Land").length, buttons("Delete").length], [0, 1]);
});

it("asks before it deletes a run, and says what goes", async () => {
	const { page: on } = await opened(ENDED, { branch: "feat/x" });

	await on.user.click(within(main()).getByRole("button", { name: "Delete" }));
	assert.deepEqual(called(on, /remove|delete/i), [], "Delete asks first");
	assert.match(await confirm(on, "Delete"), /worktree with changes that are not committed stays/i);
	await waitFor(() => assert.deepEqual(called(on, /remove|delete/i), [KEY]));
	assert.deepEqual(errorsOf(on), []);
});

it("leaves a command that failed to the commands, while the run goes on and after", async () => {
	const failed = { ...DETAIL.steps[0]!, state: "failed", error: "no pull request" } as const;
	const { page: on, shown, setRun } = await opened({ ...RUNNING, steps: [failed, ...DETAIL.steps.slice(1, 3)] });

	await on.screen.findByText(/Review the diff/);
	assert.ok(!text().includes("no pull request"));
	setRun({ ...shown.detail, run: { ...shown.detail.run, state: "completed", endedAt: T0 } });
	await on.user.click(await on.screen.findByRole("button", { name: /review/ }));
	await on.user.click(await on.screen.findByRole("button", { name: /1 command/ }));
	await on.screen.findByText(/no pull request/);
	assert.deepEqual(errorsOf(on), []);
});

it("shows each phase that is done as one line, which opens on its steps", async () => {
	const { page: on } = await opened({
		...DETAIL,
		steps: [
			...DETAIL.steps.slice(0, 2),
			{ id: 5, kind: "agent", label: "Fix it", phase: "fix", state: "running", startedAt: T0 + 130_000 },
		],
	});
	const phase = await on.screen.findByRole("button", { name: /review/ });

	assert.ok(text().includes("Fix it"), "the phase that works is open");
	assert.ok(!text().includes("Review the diff"), "a phase that is done is closed");
	await on.user.click(phase);
	await on.screen.findByText(/Review the diff/);
	await on.user.click(on.screen.getByRole("button", { name: /1 command/ }));
	await on.screen.findByText(/git fetch origin/);
	assert.deepEqual(errorsOf(on), []);
});

it("shows a phase, a child run and an agent of one name as one line, until there is more to show", async () => {
	const judge = { id: 7, kind: "run", label: "judge", phase: "judge", run: "judge-child", startedAt: T0 } as const;
	const steps = [{ ...DETAIL.steps[0]!, phase: "judge" }, { ...judge, state: "running" } as const];
	const { page: on, setRun } = await opened({ ...RUNNING, steps });
	const lines = () => on.screen.getAllByText("judge", { exact: true });

	await on.screen.findByRole("button", { name: /^judge/ });
	assert.equal(lines().length, 1);
	setRun({ ...RUNNING, steps: [...steps, { ...DETAIL.steps[1]!, phase: "judge" }] });
	await on.screen.findByText("Review the diff");
	await waitFor(() => assert.equal(lines().length, 2, "the phase and the agent"));
	assert.deepEqual(errorsOf(on), []);
});

it("follows the run live, and stops it while it goes on", async () => {
	const { page: on, shown, setRun } = await opened(RUNNING);

	await on.screen.findByText(RUN.title);
	setRun({ ...RUNNING, steps: [{ ...DETAIL.steps[1]!, phase: "fix the findings" }] });
	await on.screen.findByText(/fix the findings/);

	await on.user.click(await on.screen.findByRole("button", { name: "Stop" }));
	assert.deepEqual(called(on, /stop/), [], "Stop asks first");
	await confirm(on, "Stop");
	await waitFor(() => assert.deepEqual(called(on, /stop/), [KEY]));
	setRun(shown.detail);
	await on.screen.findByText(/stopped/i);
	await waitFor(() => assert.ok(on.screen.queryByRole("button", { name: /stop/i }) === null, "no Stop after the end"));
	assert.deepEqual(errorsOf(on), []);
});

it("says that the run waits for a machine that is away, by its name", async () => {
	const run = { ...RUNNING.run, waitsFor: "Studio" };
	const { page: on } = await opened({ ...RUNNING, run });

	await on.screen.findByText(RUN.title);
	assert.match(text(), /wait(s|ing) for Studio/i);
	assert.doesNotMatch(text(), /needs your answer/i);
	assert.ok(on.screen.queryByRole("button", { name: "Stop" }) !== null, "a run that waits can be stopped");
	assert.deepEqual(errorsOf(on), []);
});

it("says the result of a run that ends, and no more Stop", async () => {
	const { page: on, shown, setRun } = await opened(RUNNING);

	await on.screen.findByRole("button", { name: /stop/i });
	setRun({
		...RUNNING,
		run: { ...RUNNING.run, state: "completed", endedAt: T0 + 300_000, result: "Merged calibre#12" },
	});
	await on.screen.findByText(/Merged calibre#12/);
	await waitFor(() => assert.ok(on.screen.queryByRole("button", { name: /stop/i }) === null, "no Stop after the end"));
	assert.deepEqual(errorsOf(on), []);
});

it("says the report of a result, with its list", async () => {
	const result = { status: "done", report: ["judge 0.71", "  the first finding", "  the second one", "branch feat/x"] };
	const { page: on } = await opened({ ...RUNNING, run: { ...RUNNING.run, state: "completed", endedAt: T0, result } });

	await waitFor(() => assert.equal(main().querySelectorAll("li").length, 2));
	assert.deepEqual(
		[...main().querySelectorAll("li")].map(({ textContent }) => textContent?.trim()),
		["the first finding", "the second one"],
	);
	assert.match(text(), /Passed/);
	assert.match(text(), /branch feat\/x/);
	assert.ok(!text().includes('"status"'), "the report, not the JSON of the result");
	assert.deepEqual(errorsOf(on), []);
});

it("does not say Passed when the exit code of the result says no", async () => {
	const result = { status: "rejected", report: ["judge 0.71"] };
	const run = { ...RUNNING.run, state: "completed", endedAt: T0, result, exit: 1 } as const;
	const { page: on } = await opened({ ...RUNNING, run });

	await on.screen.findByText("Rejected");
	assert.ok(!text().includes("Passed"));
	assert.deepEqual(errorsOf(on), []);
});

it("says the error of a run that failed, without Stop", async () => {
	const { page: on } = await opened({
		...RUNNING,
		run: { ...RUNNING.run, state: "failed", endedAt: T0 + 300_000, error: "the checks failed" },
	});

	await waitFor(() => assert.match(text(), /Failed.*the checks failed/));
	assert.ok(on.screen.queryByRole("button", { name: /stop/i }) === null, "no Stop after a failure");
	assert.deepEqual(errorsOf(on), []);
});
