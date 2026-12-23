// The place of the sessions of runs, which a rule of the styles hides in the lists of the coding app. Each test first
// finds the item in the page, so it fails when Pi Roam draws the list in another way.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { targetPath } from "@earendil-works/pi-roam/v1/testing";
import { waitFor } from "@testing-library/dom";
import { type App, bar, HOME, IN_APP, isSeen, openApp, PI, ROOM, seen } from "./page.tsx";

const run = { key: "one", workflow: "ship", title: "A run", folder: "/work", cwd: "/work", startedAt: 1 } as const;

let app: App | undefined;

afterEach(async () => {
	await app?.close();
	app = undefined;
});

const opened = async () => {
	app = await openApp({
		detail: { run: { ...run, state: "running" }, steps: [], log: [] },
		address: targetPath([PI, HOME], { kind: "workspace", workspace: HOME }, IN_APP),
	});

	return app.page;
};

it("hides the place in the left bar, and not its project or a chat", async () => {
	await opened();

	// The address opens the project.
	const item = await waitFor(() => {
		const found = document.querySelector(`[data-coding-item="${ROOM}"]`);

		assert.ok(found !== null, "the left bar lists the place");

		return found;
	});

	assert.ok(!isSeen(item));
	assert.ok(isSeen(document.querySelector(`[data-coding-item="${HOME}"]`)!), "the project");
	assert.deepEqual([seen(bar(), "Home"), seen(bar(), "A chat"), seen(bar(), "Runs")], [1, 1, 1]);
});

it("hides the place in the choice of the project of a new chat", async () => {
	const page = await opened();

	for (const place of [HOME, ROOM]) page.behavior.setMakes(place, [SessionWorkspace.name]);

	const choice = await waitFor(() => {
		const found = document.querySelector<HTMLElement>(`button[data-coding-where="${HOME}"]`);

		assert.ok(found !== null, "the choice of the project");

		return found;
	});

	await page.user.click(choice);

	const item = await waitFor(() => {
		const found = document.querySelector('[data-command-row="The room of the runs"]');

		assert.ok(found !== null, "the choice lists the place");

		return found;
	});

	assert.ok(!isSeen(item));
	assert.ok(isSeen(document.querySelector('[data-command-row="Home"]')!), "the project");
});
