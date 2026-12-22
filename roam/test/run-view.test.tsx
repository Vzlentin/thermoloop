// The view of a run on Pi Roam's page stand-ins: `Runs` is a stand-in of the test, whose `show` answers what the test
// sets.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { allow, BACKGROUND_CONTEXT as context, constant } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, type StandIn } from "@earendil-works/pi-roam/v1/testing/page";
import { OpenConversationProvider } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import type { RunDetail, RunView } from "../../workflows/verbs.ts";
import { Runs } from "../contract.ts";
import { RunScreen } from "../run-view.tsx";

const session = ids.session("run-session");
const KEY = "judge-12";
const T0 = Date.UTC(2025, 0, 1, 9, 0, 0);

const RUN: RunView = {
	key: KEY,
	workflow: "judge",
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
			conversation: "conv-review",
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

/** `Runs` at every place, as the server serves it to an owner. */
function runsStandIn(shown: Shown): StandIn {
	return {
		serve: (host, calls) =>
			host.serve(
				Runs,
				({ workspace }) => {
					const call = (method: string, args: unknown) => ({
						contract: Runs.name,
						params: { workspace },
						method,
						args,
					});

					return {
						show: async (input) => {
							calls.record(call("show", input));

							return shown.next(input.wait);
						},
						stop: async (input) => {
							calls.record(call("stop", input));
							shown.set({ ...shown.detail, run: { ...shown.detail.run, state: "stopped", endedAt: T0 + 200_000 } });

							return shown.detail.run;
						},
						start: (input, ctx) => calls.answer(call("start", input), ctx),
						list: (input, ctx) => calls.answer(call("list", input), ctx),
						answer: (input, ctx) => calls.answer(call("answer", input), ctx),
					};
				},
				{ admit: () => constant(allow({})) },
			),
	};
}

let page: PageStandIns | undefined;
let shown: Shown | undefined;

afterEach(async () => {
	shown?.release();
	await page?.close(context);
	page = undefined;
	shown = undefined;
});

/** The page with the view of the run, whose `show` answers `detail` first. `opened` gets each conversation opened. */
async function opened(detail: RunDetail, opened: string[] = []): Promise<{ page: PageStandIns; shown: Shown }> {
	shown = new Shown(detail);
	page = await pageStandIns({ serve: [runsStandIn(shown)], builtIns: ["things"] }, context);
	page.render(
		<OpenConversationProvider value={(conversation) => opened.push(conversation)}>
			<RunScreen session={session} run={KEY} />
		</OpenConversationProvider>,
	);

	return { page, shown };
}

const bodyText = () => document.body.textContent ?? "";

/** The button or link whose name contains `label`. */
function control(on: PageStandIns, label: string) {
	const named = new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

	return on.screen.queryByRole("button", { name: named }) ?? on.screen.queryByRole("link", { name: named });
}

it("shows the title, the state, the phase, each step with the time it took, and the open question", async () => {
	const { page: on } = await opened(DETAIL);

	await on.screen.findByText(RUN.title);
	const text = bodyText();

	assert.match(text, /review/);
	assert.match(text, /wait/i, "the state");

	for (const { label } of DETAIL.steps) assert.ok(text.includes(label), `the step ${label}`);
	assert.match(text, /2\s?m(in)?\s?5\s?s|2:05/, "the time of the agent step");
	assert.ok(text.includes("May I merge?"), "the question");
	assert.deepEqual(on.errors, []);
});

it("opens an agent step and a child run, and keeps a command quieter than an agent", async () => {
	const conversations: string[] = [];
	const { page: on } = await opened(DETAIL, conversations);

	await on.screen.findByText(RUN.title);
	assert.ok(control(on, "git fetch origin") === null, "a command opens nothing");
	assert.ok(
		on.screen.getByText(/git fetch origin/).closest("h1, h2, h3, h4, h5, h6") === null,
		"a command is no heading",
	);

	const moves = on.log.moves.length;
	const agent = control(on, "Review the diff");

	assert.ok(agent !== null, "an agent step opens");
	await on.user.click(agent);
	await waitFor(() =>
		assert.ok(
			conversations.includes("conv-review") || on.log.moves.slice(moves).some(({ to }) => to.includes("conv-review")),
			"the conversation of the agent opens",
		),
	);

	const child = control(on, "land calibre#12");

	assert.ok(child !== null, "a child run opens");
	const before = on.log.moves.length;

	await on.user.click(child);
	await waitFor(() =>
		assert.ok(
			on.log.moves.length > before ||
				on.log.calls.some(({ method, args }) => method === "show" && (args as { key: string }).key === "land-12"),
			"the child run opens",
		),
	);
	assert.deepEqual(on.errors, []);
});

const { question: _asked, ...goingOn } = RUN;
const RUNNING: RunDetail = { ...DETAIL, run: { ...goingOn, state: "running" }, steps: DETAIL.steps.slice(0, 3) };

it("follows the run live, and stops it while it goes on", async () => {
	const { page: on, shown: run } = await opened(RUNNING);

	await on.screen.findByText(RUN.title);
	run.set({ ...RUNNING, run: { ...RUNNING.run, phase: "fix the findings" } });
	await on.screen.findByText(/fix the findings/);

	await on.user.click(await on.screen.findByRole("button", { name: /stop/i }));
	await waitFor(() =>
		assert.ok(
			on.log.calls.some(({ method, args }) => method === "stop" && (args as { key: string }).key === KEY),
			"Stop calls stop",
		),
	);
	await on.screen.findByText(/stopped/i);
	await waitFor(() => assert.ok(on.screen.queryByRole("button", { name: /stop/i }) === null, "no Stop after the end"));
	assert.deepEqual(on.errors, []);
});

it("says the result of a run that ends, and no more Stop", async () => {
	const { page: on, shown: run } = await opened(RUNNING);

	await on.screen.findByRole("button", { name: /stop/i });
	run.set({
		...RUNNING,
		run: { ...RUNNING.run, state: "completed", endedAt: T0 + 300_000, result: "Merged calibre#12" },
	});
	await on.screen.findByText(/Merged calibre#12/);
	await waitFor(() => assert.ok(on.screen.queryByRole("button", { name: /stop/i }) === null, "no Stop after the end"));
	assert.deepEqual(on.errors, []);
});

it("says the report of a result", async () => {
	const result = { status: "pass", report: ["Merged calibre#12", "Two findings fixed"] };
	const { page: on } = await opened({ ...RUNNING, run: { ...RUNNING.run, state: "completed", endedAt: T0, result } });

	// Markdown keeps the last words of a line together in an element of their own.
	await waitFor(() => assert.match(bodyText(), /Merged calibre#12\s*Two findings fixed/));
	assert.ok(!bodyText().includes('"status"'), "the report, not the JSON of the result");
	assert.deepEqual(on.errors, []);
});

it("says the error of a run that failed, without Stop", async () => {
	const { page: on } = await opened({
		...RUNNING,
		run: { ...RUNNING.run, state: "failed", endedAt: T0 + 300_000, error: "the checks failed" },
	});

	await on.screen.findByText(/the checks failed/);
	assert.ok(on.screen.queryByRole("button", { name: /stop/i }) === null, "no Stop after a failure");
	assert.deepEqual(on.errors, []);
});
