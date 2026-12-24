// A run in the chat whose agent started it: one live line, and the run beside the chat.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { DESKTOP, ids, PHONE, type Viewport } from "@earendil-works/pi-roam/v1/testing";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import {
	type EntryRendererProps,
	EntryRenderers,
	type SessionSide,
	SessionSideProvider,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import type { RunDetail } from "../../../packages/workflows/verbs.ts";
import { type Headline, NewsEntry, RunEntry } from "../contract.ts";
import { type App, errorsOf, openApp } from "./page.tsx";

const chat = ids.session("chat");

const running = (startedAt: number): RunDetail => ({
	run: {
		key: "fix-1",
		workflow: "ship",
		title: "Fix the parser",
		folder: "/work",
		cwd: "/work",
		state: "running",
		startedAt,
	},
	steps: [{ id: 1, kind: "agent", label: "Write the code", state: "running", conversation: "17", startedAt }],
	log: [],
});

let app: App | undefined;

afterEach(async () => {
	await app?.close();
	app = undefined;
});

/** An entry, as the transcript of the chat draws it. */
function Entry({ entry }: Pick<EntryRendererProps<Headline | { key: string; session: string }>, "entry">) {
	const Render = useRegistry(EntryRenderers)?.get(entry.kind)?.value.component;

	return Render === undefined ? null : (
		<Render entry={entry} committed={undefined} session={chat} conversation={"1" as ConversationKey} />
	);
}

/** The chat with the entry of `run`, and what it opened beside itself. */
async function opened(viewport: Viewport, run = "fix-1") {
	const beside: { readonly value: unknown }[] = [];
	const open = (_entry: unknown, value: unknown) => void beside.push({ value });
	const side = { area: "chat", open } as SessionSide;

	app = await openApp({ detail: running(Date.now()), viewport });
	const { page } = app;

	const draw = () =>
		page.render(
			<SessionSideProvider value={side}>
				<Entry entry={{ kind: RunEntry.kind, data: { key: run, session: "run-session" } }} />
			</SessionSideProvider>,
		);

	draw();

	return { ...app, beside, draw };
}

const text = () => document.body.textContent ?? "";

it("shows a run as one line, which is live", async () => {
	const { page, setRun, shown } = await opened(DESKTOP);
	const line = await page.screen.findByRole("button", { name: /Fix the parser/ });
	const { run } = shown.detail;

	assert.match(line.textContent ?? "", /Working/);
	assert.equal(page.screen.getAllByRole("button").length, 1);
	assert.ok(!text().includes("Write the code"), "its steps are beside the chat");

	setRun({ ...shown.detail, run: { ...run, state: "waiting", question: { id: 1, text: "Which one?" } } });
	await waitFor(() => assert.match(text(), /needs your answer/i));
	setRun({ ...shown.detail, run: { ...run, state: "completed", endedAt: Date.now(), exit: 0, result: "All good" } });
	await waitFor(() => assert.match(text(), /Passed/));
	assert.doesNotMatch(text(), /needs your answer/i);
	assert.deepEqual(errorsOf(page), []);
});

it("says which step of how many the run is at, and no count while the rest is unknown", async () => {
	const { page, setRun, shown } = await opened(DESKTOP);
	const line = await page.screen.findByRole("button", { name: /Fix the parser/ });
	const { run } = shown.detail;

	setRun({ ...shown.detail, run: { ...run, phase: "the board", phaseNumber: 4 } });
	await waitFor(() => assert.match(line.textContent ?? "", /the board/));
	assert.doesNotMatch(line.textContent ?? "", /Step \d/);
	setRun({
		...shown.detail,
		run: { ...run, phase: "the board", phaseNumber: 4, next: ["review the branch", "judge"] },
	});
	await waitFor(() => assert.match(line.textContent ?? "", /Step 4 of 6/));
	assert.deepEqual(errorsOf(page), []);
});

it("opens the run beside the chat once by itself on a desktop, and at each press", async () => {
	const { page, beside, draw } = await opened(DESKTOP);

	await page.screen.findByRole("button", { name: /Fix the parser/ });
	await waitFor(() => assert.equal(beside.length, 1));
	assert.ok(JSON.stringify(beside[0]?.value).includes("fix-1"));

	// The chat draws the entry again, as when the person comes back to it.
	page.render(null);
	await waitFor(() => assert.ok(!text().includes("Fix the parser")));
	draw();
	const line = await page.screen.findByRole("button", { name: /Fix the parser/ });

	await delay(200);
	assert.equal(beside.length, 1);
	await page.user.click(line);
	assert.equal(beside.length, 2);
	assert.deepEqual(errorsOf(page), []);
});

it("never opens the run by itself on a phone", async () => {
	const { page, beside } = await opened(PHONE);
	const line = await page.screen.findByRole("button", { name: /Fix the parser/ });

	await delay(200);
	assert.equal(beside.length, 0);
	await page.user.click(line);
	assert.equal(beside.length, 1);
	assert.deepEqual(errorsOf(page), []);
});

it("says that a run is gone when the server does not know it", async () => {
	const { page } = await opened(DESKTOP, "gone");

	await page.screen.findByText(/gone/);
	assert.doesNotMatch(text(), /Trying again/);
	assert.deepEqual(errorsOf(page), []);
});

it("says in one line what a message about a run is", async () => {
	app = await openApp({ detail: running(Date.now()), viewport: DESKTOP });
	const { page } = app;
	const draw = (data: Headline) => page.render(<Entry entry={{ kind: NewsEntry.kind, data }} />);

	draw({ title: "Fix the parser", what: "end" });
	await page.screen.findByText("The run “Fix the parser” ended.");
	draw({ title: "Fix the parser", what: "question" });
	await page.screen.findByText("The run “Fix the parser” asks a question.");
	assert.doesNotMatch(text(), /ended/);
	assert.deepEqual(errorsOf(page), []);
});
