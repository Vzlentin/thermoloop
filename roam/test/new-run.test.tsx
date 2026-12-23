// The page of all runs, and the form that starts a run without a card.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { invalid } from "@earendil-works/pi-roam/v1";
import { waitFor, within } from "@testing-library/dom";
import type { RunDetail } from "../../workflows/verbs.ts";
import { type App, type AppOptions, errorsOf, main, openApp, pressInBar, WORK } from "./page.tsx";

const DETAIL: RunDetail = {
	run: { key: "one", workflow: "ship", title: "A run", folder: "/work", cwd: "/work", state: "running", startedAt: 1 },
	steps: [],
	log: [],
};

let app: App | undefined;

afterEach(async () => {
	await app?.close();
	app = undefined;
});

/** Opens the form of a new run. */
async function openForm(more: Partial<AppOptions> = {}): Promise<App> {
	app = await openApp({ detail: DETAIL, ...more });
	const { user, screen } = app.page;

	await pressInBar(app.page, "Runs");
	await user.click(await within(main()).findByRole("button", { name: "New run" }));
	await screen.findByRole("textbox", { name: "What to do" });

	return app;
}

/** What the page asked to start. */
const starts = ({ page }: App) =>
	page.log.calls.filter(({ method }) => method === "start").map(({ args }) => args as Record<string, string>);

it("starts a run in the project of the last one, and opens its page", async () => {
	const on = await openForm({ projects: 2, row: { place: WORK } });
	const { user, screen } = on.page;
	const form = within(screen.getByRole("dialog"));

	assert.equal(form.getByRole("combobox", { name: "Project" }).textContent, "Work");
	assert.equal(form.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled, true, "there is no text");
	await user.type(form.getByRole("textbox", { name: "What to do" }), "Read 3 km as one number.");
	await user.click(form.getByRole("button", { name: "Choose the workflow" }));
	await user.click(await screen.findByRole("menuitem", { name: /^campaign/ }));
	await screen.findByRole("heading", { name: "A run" });
	const [{ id: _id, ...asked } = {}, ...others] = starts(on);

	assert.deepEqual(asked, { text: "Read 3 km as one number.", project: WORK, workflow: "campaign" });
	assert.deepEqual(others, []);
	assert.equal(screen.queryByRole("dialog"), null);
	assert.deepEqual(errorsOf(on.page), []);
});

it("keeps the text when the start is refused, and says why", async () => {
	let refused = false;
	const on = await openForm({
		answer: (method) => {
			if (method !== "start" || refused) return undefined;
			refused = true;
			throw invalid("args", "No model is available.");
		},
	});
	const { user, screen } = on.page;
	const form = within(screen.getByRole("dialog"));

	await user.type(form.getByRole("textbox", { name: "What to do" }), "Fix it");
	await user.click(form.getByRole("button", { name: "Start" }));
	await form.findByText(/No model is available/);
	assert.equal(form.getByRole<HTMLTextAreaElement>("textbox", { name: "What to do" }).value, "Fix it");
	await user.click(form.getByRole("button", { name: "Start" }));
	await screen.findByRole("heading", { name: "A run" });
	const [first, second] = starts(on);

	assert.equal(first?.id, second?.id, "each press has the same id");
});

it("asks for the project at Start when there is none", async () => {
	const on = await openForm({ projects: 0 });
	const { user, screen } = on.page;

	await user.type(screen.getByRole("textbox", { name: "What to do" }), "Fix it");
	await user.click(screen.getByRole("button", { name: "Start" }));
	assert.deepEqual(
		(await screen.findAllByRole("menuitem")).map(({ textContent }) => textContent),
		["New project…"],
	);
	await waitFor(() => assert.deepEqual(starts(on), []));
});
