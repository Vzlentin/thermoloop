// The view of a run on Pi Roam's page stand-ins, drawn by the renderer that the page of the plugin registers for the
// entry of a run. `Runs` is a stand-in of the test, whose `show` answers what the test sets.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { allow, BACKGROUND_CONTEXT as context, constant, invalid } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, type StandIn } from "@earendil-works/pi-roam/v1/testing/page";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { EntryRenderers, OpenConversationProvider } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor, within } from "@testing-library/dom";
import type { RunDetail, RunView } from "../../workflows/verbs.ts";
import { NewsEntry, RunEntry, Runs } from "../contract.ts";
import roamWeb from "../web.tsx";

const session = ids.session("run-session");
const KEY = "judge-12";
/** The key of a run whose session was removed. */
const GONE = "gone";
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

/** A judge that a run started, while its agent works. */
const CHILD: RunDetail = {
	run: { ...RUN, key: "judge-child", phase: "judge" },
	steps: [
		{ ...DETAIL.steps[0]!, phase: "judge" },
		{ id: 2, kind: "agent", label: "judge", phase: "judge", state: "running", conversation: "conv", startedAt: T0 },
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

							if (input.key === GONE) throw invalid("args", `no run ${input.key}`);

							return input.key === CHILD.run.key ? CHILD : shown.next(input.wait);
						},
						stop: async (input) => {
							calls.record(call("stop", input));
							shown.set({ ...shown.detail, run: { ...shown.detail.run, state: "stopped", endedAt: T0 + 200_000 } });

							return shown.detail.run;
						},
						start: (input, ctx) => calls.answer(call("start", input), ctx),
						list: (input, ctx) => calls.answer(call("list", input), ctx),
						answer: (input, ctx) => calls.answer(call("answer", input), ctx),
						sessionOf: (input, ctx) => calls.answer(call("sessionOf", input), ctx),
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

/** An entry, as a transcript draws it. */
function Entry({ kind, data }: { readonly kind: string; readonly data: Record<string, string> }) {
	const Render = useRegistry(EntryRenderers)?.get(kind)?.value.component;

	return Render === undefined ? null : (
		<Render entry={{ kind, data }} committed={undefined} session={session} conversation={"main" as ConversationKey} />
	);
}

/** The page with an entry, whose `show` answers `detail` first. `opened` gets each conversation opened. */
async function opened(
	detail: RunDetail,
	opened: string[] = [],
	entry: Parameters<typeof Entry>[0] = { kind: RunEntry.kind, data: { key: KEY } },
): Promise<{ page: PageStandIns; shown: Shown }> {
	shown = new Shown(detail);
	page = await pageStandIns(
		{
			serve: [runsStandIn(shown)],
			builtIns: ["things", "transcript", "preferences"],
			facets: [{ name: "vzlentin.thermoloop", facet: roamWeb }],
		},
		context,
	);
	page.render(
		<OpenConversationProvider value={(conversation) => opened.push(conversation)}>
			<Entry {...entry} />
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

it("says that the run needs an answer, and leaves the question and its commands to others", async () => {
	const { page: on } = await opened(DETAIL);

	await on.screen.findByText(RUN.title);
	const text = bodyText();

	assert.match(text, /needs your answer/i, "the state");
	assert.match(text, /review/, "the phase that works");
	assert.match(text, /Review the diff\s*2m 5s/, "the agent and its time");
	assert.ok(!text.includes("May I merge?"), "the card shows the question");
	assert.ok(!text.includes("git fetch origin"), "no command that is done");
	assert.deepEqual(on.errors, []);
});

it("opens an agent and a child run", async () => {
	const conversations: string[] = [];
	const { page: on } = await opened(DETAIL, conversations);

	await on.user.click(await on.screen.findByRole("button", { name: /Review the diff/ }));
	assert.deepEqual(conversations, ["conv-review"]);

	await on.user.click(on.screen.getByRole("button", { name: /land calibre#12/ }));
	await waitFor(() =>
		assert.ok(
			on.log.calls.some(({ method, args }) => method === "show" && (args as { key: string }).key === "land-12"),
		),
	);
	assert.deepEqual(on.errors, []);
});

it("leads to the session of the run from another chat, which cannot open its agents", async () => {
	const conversations: string[] = [];
	const { page: on } = await opened(DETAIL, conversations, {
		kind: RunEntry.kind,
		data: { key: KEY, session: "another-session" },
	});
	const title = await on.screen.findByRole("link", { name: RUN.title });

	assert.match(title.getAttribute("href") ?? "", /another-session/);
	assert.match(bodyText(), /Review the diff/);
	assert.ok(on.screen.queryByRole("button", { name: /Review the diff/ }) === null);
	assert.deepEqual(on.errors, []);
});

it("says that a run is gone when the server does not know it", async () => {
	const { page: on } = await opened(DETAIL, [], { kind: RunEntry.kind, data: { key: GONE, session: "removed" } });

	await on.screen.findByText(/gone/);
	assert.ok(!bodyText().includes("Trying again"));
	assert.deepEqual(on.errors, []);
});

it("says in one line what a message about a run is", async () => {
	const { page: on } = await opened(DETAIL, [], { kind: NewsEntry.kind, data: { title: RUN.title, what: "end" } });

	await on.screen.findByText(/Judge calibre#12.*ended/);
	assert.deepEqual(on.errors, []);
});

it("leaves a command that failed to the commands, while the run goes on and after", async () => {
	const failed = { ...DETAIL.steps[0]!, state: "failed", error: "no pull request" } as const;
	const { page: on, shown: run } = await opened({ ...RUNNING, steps: [failed, ...DETAIL.steps.slice(1, 3)] });

	await on.screen.findByText(/Review the diff/);
	assert.ok(!bodyText().includes("no pull request"));
	run.set({ ...run.detail, run: { ...run.detail.run, state: "completed", endedAt: T0 } });
	await on.user.click(await on.screen.findByRole("button", { name: /Steps/ }));
	await on.user.click(await on.screen.findByRole("button", { name: /review/ }));
	await on.user.click(await on.screen.findByRole("button", { name: /1 command/ }));
	await on.screen.findByText(/no pull request/);
	assert.deepEqual(on.errors, []);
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

	assert.ok(bodyText().includes("Fix it"), "the phase that works is open");
	assert.ok(!bodyText().includes("Review the diff"), "a phase that is done is closed");
	await on.user.click(phase);
	await on.screen.findByText(/Review the diff/);
	await on.user.click(on.screen.getByRole("button", { name: /1 command/ }));
	await on.screen.findByText(/git fetch origin/);
	assert.deepEqual(on.errors, []);
});

const { question: _asked, ...goingOn } = RUN;
const RUNNING: RunDetail = { ...DETAIL, run: { ...goingOn, state: "running" }, steps: DETAIL.steps.slice(0, 3) };

it("shows a phase, a child run and an agent of one name as one line, until there is more to show", async () => {
	const judge = { id: 7, kind: "run", label: "judge", phase: "judge", run: "judge-child", startedAt: T0 } as const;
	const steps = [{ ...DETAIL.steps[0]!, phase: "judge" }, { ...judge, state: "running" } as const];
	const { page: on, shown: run } = await opened({ ...RUNNING, steps });
	const lines = () => on.screen.getAllByText("judge", { exact: true });

	await on.screen.findByRole("button", { name: /^judge/ });
	assert.equal(lines().length, 1);
	run.set({ ...RUNNING, steps: [...steps, { ...DETAIL.steps[1]!, phase: "judge" }] });
	await on.screen.findByText("Review the diff");
	await waitFor(() => assert.equal(lines().length, 2, "the phase and the agent"));
	assert.deepEqual(on.errors, []);
});

it("follows the run live, and stops it while it goes on", async () => {
	const { page: on, shown: run } = await opened(RUNNING);

	await on.screen.findByText(RUN.title);
	run.set({ ...RUNNING, steps: [{ ...DETAIL.steps[1]!, phase: "fix the findings" }] });
	await on.screen.findByText(/fix the findings/);

	await on.user.click(await on.screen.findByRole("button", { name: "Stop" }));
	assert.ok(!on.log.calls.some(({ method }) => method === "stop"), "Stop asks first");
	const question = within(await on.screen.findByRole("dialog"));

	await on.user.click(question.getByRole("button", { name: "Stop" }));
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

it("says that the run waits for a machine that is away, by its name", async () => {
	const run = { ...RUNNING.run, waitsFor: "Studio" };
	const { page: on } = await opened({ ...RUNNING, run });

	await on.screen.findByText(RUN.title);
	assert.match(bodyText(), /wait(s|ing) for Studio/i);
	assert.doesNotMatch(bodyText(), /needs your answer/i);
	assert.ok(on.screen.queryByRole("button", { name: "Stop" }) !== null, "a run that waits can be stopped");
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

it("says the report of a result, with its list", async () => {
	const result = { status: "done", report: ["judge 0.71", "  the first finding", "  the second one", "branch feat/x"] };
	const { page: on } = await opened({ ...RUNNING, run: { ...RUNNING.run, state: "completed", endedAt: T0, result } });

	await waitFor(() => assert.equal(document.querySelectorAll("li").length, 2));
	assert.deepEqual(
		[...document.querySelectorAll("li")].map(({ textContent }) => textContent?.trim()),
		["the first finding", "the second one"],
	);
	assert.match(bodyText(), /Done/);
	assert.match(bodyText(), /branch feat\/x/);
	assert.ok(!bodyText().includes('"status"'), "the report, not the JSON of the result");
	assert.deepEqual(on.errors, []);
});

it("does not say Done when the exit code of the result says no", async () => {
	const result = { status: "rejected", report: ["judge 0.71"] };
	const run = { ...RUNNING.run, state: "completed", endedAt: T0, result, exit: 1 } as const;
	const { page: on } = await opened({ ...RUNNING, run });

	await on.screen.findByText("Rejected");
	assert.ok(!bodyText().includes("Done"));
	assert.deepEqual(on.errors, []);
});

it("says the error of a run that failed, without Stop", async () => {
	const { page: on } = await opened({
		...RUNNING,
		run: { ...RUNNING.run, state: "failed", endedAt: T0 + 300_000, error: "the checks failed" },
	});

	await waitFor(() => assert.match(bodyText(), /Failed.*the checks failed/));
	assert.ok(on.screen.queryByRole("button", { name: /stop/i }) === null, "no Stop after a failure");
	assert.deepEqual(on.errors, []);
});
