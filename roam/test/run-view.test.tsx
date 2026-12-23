// The page of a run, which the person opens from Runs in the left bar.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { PageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor, within } from "@testing-library/dom";
import type { RunDetail, RunView, StepView } from "../../workflows/verbs.ts";
import type { RunRow } from "./doors.ts";
import { type App, ASKED, errorsOf, isSeen, main, openApp, pressInBar, seen } from "./page.tsx";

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

	await on.user.click(await within(main()).findByRole("button", { name: /land calibre#12/ }));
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
	await on.user.click(await on.screen.findByRole("button", { name: /1 command/ }));
	await on.screen.findByText(/no pull request/);
	assert.deepEqual(errorsOf(on), []);
});

/** The part of the page below the heading `name`. */
function block(name: string): HTMLElement {
	const found = within(main()).getByRole("heading", { name }).closest("section");

	assert.ok(found !== null, `the page has a part ${name}`);

	return found;
}

/** The words of the page without those of the steps, whose phases say that they are done or failed. */
const besideSteps = () => text().replace(block("Steps").textContent ?? "", "");

/** The phases: the items of the list of the steps, without those of the lists inside it. */
function phases(): HTMLElement[] {
	const tree = block("Steps").querySelector("ul, ol");

	assert.ok(tree !== null, "the steps are a list");

	return [...tree.children].filter((each): each is HTMLElement => each.tagName === "LI");
}

/** What the line of `item` says, also to a screen reader, without what is below it. */
function said(item: HTMLElement): string {
	const line = item.cloneNode(true) as HTMLElement;

	for (const list of line.querySelectorAll("ul, ol")) list.remove();
	const labels = [...line.querySelectorAll("[aria-label]")].map((each) => each.getAttribute("aria-label"));

	return [line.textContent, ...labels].join(" ");
}

/** The items below `item`, at any depth, that a person can see. */
const below = (item: HTMLElement) => [...item.querySelectorAll("li")].filter(isSeen);

/** The one item below `item` whose line says `name`. */
function itemOf(item: HTMLElement, name: string): HTMLElement {
	const found = below(item).filter((each) => said(each).includes(name));

	assert.equal(found.length, 1, `one line ${name} in ${item.textContent}`);

	return found[0]!;
}

/** The button of the line of a phase, which folds it. */
function foldOf(item: HTMLElement): HTMLElement {
	const found = [...item.querySelectorAll("button")].find((button) => button.closest("li") === item);

	assert.ok(found, `a button in ${item.textContent}`);

	return found;
}

const MINUTE = 60_000;

/** An agent of the phase `phase` that worked from the minute `from` to the minute `to`, or that works. */
const agentStep = (id: number, label: string, phase: string, from: number, to?: number): StepView => ({
	id,
	kind: "agent",
	label,
	phase,
	conversation: `${100 + id}`,
	startedAt: T0 + from * MINUTE,
	...(to === undefined ? { state: "running" } : { state: "done", endedAt: T0 + to * MINUTE }),
});

/** A child run of the phase `phase` that ended. */
const childStep = (id: number, label: string, phase: string, run: string): StepView => ({
	id,
	kind: "run",
	label,
	phase,
	run,
	state: "done",
	startedAt: T0,
	endedAt: T0 + 9 * MINUTE,
});

/** A run in its second phase of four. */
const TREE: RunDetail = {
	run: { ...RUNNING.run, phase: "write the page", phaseNumber: 2, next: ["review the branch", "judge"] },
	steps: [
		{ ...DETAIL.steps[0]!, phase: "check the goal" },
		agentStep(2, "planner", "check the goal", 0, 8),
		agentStep(3, "implementer", "write the page", 8),
	],
	log: [],
};

it("says which step of how many the run is at, and no count while the rest is unknown", async () => {
	const { next: _next, ...unknown } = TREE.run;
	const { page: on, setRun } = await opened({ ...TREE, run: unknown });

	assert.doesNotMatch(text(), /Step \d/);
	setRun({ ...TREE, run: { ...TREE.run, phaseNumber: 4 } });
	await waitFor(() => assert.match(text(), /Step 4 of 6/));
	assert.deepEqual(errorsOf(on), []);
});

it("draws the phases as a list, each with its state in words, and those to come without a time or a button", async () => {
	const { page: on, setRun } = await opened(TREE);
	const names = ["check the goal", "write the page", "review the branch", "judge"];

	await waitFor(() => assert.equal(phases().length, names.length));
	for (const [index, name] of names.entries()) assert.ok(said(phases()[index]!).includes(name), name);
	const [ended, current, ...toCome] = phases().map(said);

	assert.match(ended!, /done/i);
	assert.match(ended!, /8m/);
	assert.match(current!, /works now/i);
	for (const line of toCome) {
		assert.match(line, /to come/i);
		assert.doesNotMatch(line, /\d+(s|m|h)\b/);
	}
	for (const item of phases().slice(2)) assert.equal(item.querySelectorAll("button, time").length, 0);

	itemOf(phases()[0]!, "planner");
	itemOf(phases()[1]!, "implementer");

	const { next: _next, ...run } = TREE.run;
	const failed = { ...TREE.steps[2]!, state: "failed", endedAt: T0 + 9 * MINUTE } as const;

	setRun({
		...TREE,
		run: { ...run, state: "failed", endedAt: T0 + 9 * MINUTE, error: "it fell over" },
		steps: [...TREE.steps.slice(0, 2), failed],
	});
	await waitFor(() => assert.match(said(phases()[1]!), /failed/i));
	assert.doesNotMatch(said(phases()[1]!), /works now/i);
	assert.match(said(phases()[0]!), /done/i);
	assert.deepEqual(errorsOf(on), []);
});

it("draws a phase that began and has no step yet as the one that works", async () => {
	const run = { ...TREE.run, phase: "review the branch", phaseNumber: 3, next: ["judge"] };
	const steps = [...TREE.steps.slice(0, 2), agentStep(3, "implementer", "write the page", 8, 9)];

	await opened({ ...TREE, run, steps });
	await waitFor(() => assert.equal(phases().length, 4));
	assert.match(said(phases()[1]!), /done/i);
	assert.match(said(phases()[2]!), /works now.*review the branch/i);
	assert.match(said(phases()[3]!), /to come/i);
});

it("draws the rounds of a child review as branches with their agents, below its phase", async () => {
	const [first, second] = ["review, round 1", "review, round 2"];
	const review: RunDetail = {
		run: { ...TREE.run, key: "loop", title: "The review", parent: KEY, state: "completed", endedAt: T0 + 9 * MINUTE },
		steps: [
			agentStep(1, "reviewer", first, 0, 3),
			agentStep(2, "implementer", second, 3, 6),
			agentStep(3, "reviewer", second, 6, 9),
		],
		log: [],
	};
	const steps = [
		childStep(1, "thermoloop", "review the branch", "loop"),
		agentStep(2, "critic", "review the branch", 9, 10),
		agentStep(3, "judge", "judge the branch", 10),
	];
	const run = { ...TREE.run, phase: "judge the branch", next: [] };
	const { page: on } = await opened({ run, steps, log: [] }, undefined, [review]);

	await waitFor(() => itemOf(phases()[0]!, second));
	const [reviewed] = phases();

	assert.equal(phases().length, 2, "a round is no phase of the run");
	assert.equal(itemOf(itemOf(reviewed!, first), "reviewer").textContent?.includes("3m 0s"), true, "with its time");
	itemOf(itemOf(reviewed!, second), "implementer");
	itemOf(itemOf(reviewed!, second), "reviewer");
	assert.equal(itemOf(reviewed!, "critic").closest("ul, ol")?.closest("li"), reviewed, "an agent of the phase itself");
	assert.deepEqual(errorsOf(on), []);
});

it("says why a child run failed when none of its agents did, with what it did below it", async () => {
	const failed: RunDetail = {
		run: { ...TREE.run, key: "loop", parent: KEY, state: "failed", endedAt: T0 + 9 * MINUTE, error: "git fell over" },
		steps: [agentStep(1, "reviewer", "review, round 1", 0, 3)],
		log: [],
	};
	const step = childStep(1, "thermoloop", "review the branch", "loop");
	const steps = [
		{ ...step, state: "failed", error: "child run loop failed: git fell over" } as const,
		agentStep(2, "implementer", "write the page", 9),
	];
	const { page: on } = await opened({ ...TREE, steps }, undefined, [failed]);

	await waitFor(() => itemOf(phases()[0]!, "reviewer"));
	const line = itemOf(phases()[0]!, "thermoloop");

	assert.match(said(line), /failed/i);
	assert.ok(said(line).includes("git fell over"));
	assert.ok(!said(line).includes("child run loop"), "without the key of the child run");
	itemOf(itemOf(line, "review, round 1"), "reviewer");
	assert.deepEqual(errorsOf(on), []);
});

it("shows two turns of one conversation in one phase as one line, and what a reviewer said beside it", async () => {
	const turns = (id: number, phase: string, answer: string): StepView[] => [
		{ ...agentStep(id, "reviewer", phase, 0, 1), answer, conversation: phase },
		// The findings come in a turn of their own, which has no short answer.
		{ ...agentStep(id + 1, "reviewer", phase, 1, 2), conversation: phase },
	];
	const { page: on } = await opened({
		...TREE,
		steps: [
			...turns(1, "first look", "FIX"),
			...turns(3, "second look", "SHIP"),
			agentStep(5, "implementer", "write the page", 2),
		],
	});

	await waitFor(() => itemOf(phases()[0]!, "reviewer"));
	const [asked, approved, current] = [phases()[0]!, phases()[1]!, phases()[2]!];

	assert.match(said(itemOf(asked, "reviewer")), /asked for changes/);
	assert.match(said(itemOf(asked, "reviewer")), /2m 0s/, "the time of both turns");
	assert.match(said(itemOf(approved, "reviewer")), /approved/);
	assert.doesNotMatch(said(itemOf(current, "implementer")), /approved|asked for changes/);
	assert.deepEqual(errorsOf(on), []);
});

it("shows what a judge said, from the status of its child run", async () => {
	const judge = (key: string, status: string): RunDetail => ({
		run: {
			...CHILD.run,
			key,
			workflow: "judge",
			state: "completed",
			endedAt: T0 + 9 * MINUTE,
			exit: status === "judged" ? 0 : 1,
			result: { status, report: ["The words of the judge."] },
		},
		steps: [agentStep(1, "judge", "judge", 0, 9)],
		log: [],
	});
	const { page: on } = await opened(
		{
			...TREE,
			steps: [
				childStep(1, "judge", "judge", "judge-1"),
				agentStep(2, "implementer", "fix what was found", 9, 10),
				childStep(3, "judge", "judge", "judge-2"),
				agentStep(4, "implementer", "write the page", 10),
			],
		},
		undefined,
		[judge("judge-1", "rejected"), judge("judge-2", "judged")],
	);
	const words = (index: number) => phases()[index]?.textContent ?? "";

	await waitFor(() => assert.match(words(0), /asked for changes/));
	await waitFor(() => assert.match(words(2), /approved/));
	assert.doesNotMatch(words(0), /approved/);
	assert.doesNotMatch(words(1), /approved|asked for changes/);
	assert.doesNotMatch(words(2), /asked for changes/);
	assert.deepEqual(errorsOf(on), []);
});

it("opens a small tree whole, and folds and unfolds a phase that ended, also with the keyboard", async () => {
	const { page: on } = await opened(TREE);
	const isOpen = (open: boolean) =>
		waitFor(() => {
			const [ended, current] = phases();

			assert.equal(below(ended!).length > 0, open);
			assert.equal(foldOf(ended!).getAttribute("aria-expanded"), String(open));
			assert.ok(below(current!).length > 0, "the phase that works stays open");
		});

	await isOpen(true);
	await on.user.click(foldOf(phases()[0]!));
	await isOpen(false);
	await on.user.click(foldOf(phases()[0]!));
	await isOpen(true);
	foldOf(phases()[0]!).focus();
	await on.user.keyboard("{Enter}");
	await isOpen(false);
	await on.user.keyboard("{Enter}");
	await isOpen(true);
	assert.deepEqual(errorsOf(on), []);
});

it("opens a large tree with only the current phase open", async () => {
	const ended = Array.from({ length: 10 }, (_, phase) =>
		["planner", "implementer", "reviewer", "critic"].map((label, index) =>
			agentStep(phase * 4 + index + 1, label, `part ${phase}`, phase, phase + 1),
		),
	);
	const { page: on } = await opened({
		...TREE,
		steps: [...ended.flat(), agentStep(41, "implementer", "write the page", 10)],
	});
	const open = () =>
		phases()
			.filter((item) => below(item).length > 0)
			.map((item) => phases().indexOf(item));

	await waitFor(() => assert.deepEqual(open(), [ended.length]));
	await on.user.click(foldOf(phases()[3]!));
	await waitFor(() => assert.deepEqual(open(), [3, ended.length]));
	assert.equal(below(phases()[3]!).length, 4);
	assert.deepEqual(errorsOf(on), []);
});

it("keeps the commands of a phase that ended in one quiet line, which opens", async () => {
	const { page: on } = await opened(TREE);
	const commands = await on.screen.findByRole("button", { name: /1 command/ });

	assert.ok(!text().includes("git fetch origin"));
	await on.user.click(commands);
	await on.screen.findByText(/git fetch origin/);
	assert.deepEqual(errorsOf(on), []);
});

it("shows a phase, a child run and an agent of one name as one line, until there is more to show", async () => {
	const judge = { id: 7, kind: "run", label: "judge", phase: "judge", run: "judge-child", startedAt: T0 } as const;
	const steps = [{ ...DETAIL.steps[0]!, phase: "judge" }, { ...judge, state: "running" } as const];
	const run = { ...RUNNING.run, phase: "judge" };
	const { page: on, setRun } = await opened({ ...RUNNING, run, steps });
	const lines = () => on.screen.getAllByText("judge", { exact: true });

	await on.screen.findByRole("button", { name: /judge/ });
	assert.equal(lines().length, 1);
	setRun({ ...RUNNING, run, steps: [...steps, { ...DETAIL.steps[1]!, phase: "judge" }] });
	await on.screen.findByText("Review the diff");
	await waitFor(() => assert.equal(lines().length, 2, "the phase and the agent"));
	assert.deepEqual(errorsOf(on), []);
});

it("follows the run live, and stops it while it goes on", async () => {
	const { page: on, shown, setRun } = await opened(RUNNING);

	await on.screen.findByText(RUN.title);
	setRun({
		...RUNNING,
		run: { ...RUNNING.run, phase: "fix the findings" },
		steps: [{ ...DETAIL.steps[1]!, phase: "fix the findings" }],
	});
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

	const items = () => [...block("Result").querySelectorAll("li")];

	await waitFor(() => assert.equal(items().length, 2));
	assert.deepEqual(
		items().map(({ textContent }) => textContent?.trim()),
		["the first finding", "the second one"],
	);
	assert.match(besideSteps(), /Passed/);
	assert.match(text(), /branch feat\/x/);
	assert.ok(!text().includes('"status"'), "the report, not the JSON of the result");
	assert.deepEqual(errorsOf(on), []);
});

it("does not say Passed when the exit code of the result says no", async () => {
	const result = { status: "rejected", report: ["judge 0.71"] };
	const run = { ...RUNNING.run, state: "completed", endedAt: T0, result, exit: 1 } as const;
	const { page: on } = await opened({ ...RUNNING, run });

	await on.screen.findByText("Rejected");
	assert.ok(!besideSteps().includes("Passed"));
	assert.deepEqual(errorsOf(on), []);
});

it("says the error of a run that failed, without Stop", async () => {
	const { page: on } = await opened({
		...RUNNING,
		run: { ...RUNNING.run, state: "failed", endedAt: T0 + 300_000, error: "the checks failed" },
	});

	await waitFor(() => assert.match(besideSteps(), /Failed.*the checks failed/));
	assert.ok(on.screen.queryByRole("button", { name: /stop/i }) === null, "no Stop after a failure");
	assert.deepEqual(errorsOf(on), []);
});
