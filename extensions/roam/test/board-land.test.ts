// How a card follows the land of its branch.
import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { land, onlyCard, reviewed, toldOn, untilIn } from "./cards.ts";
import { landRun, removeModels, runRow, runRows, sessionsBelow } from "./doors.ts";
import { repositoryOf } from "./repository.ts";
import { eventually, onRoam } from "./roam-host.ts";

it("moves a card to Done with the sentence of a red main, when the land starts on the page of the run", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host);
		const { run = "" } = await reviewed(host, repository);

		await writeFile(join(host.cwd, "land-end"), "landed-red");
		await landRun(host, run);
		await untilIn(host, "done");
		assert.equal((await runRow(host, run)).lands?.at(-1)?.short, "landed-red");
		assert.ok((await toldOn(host)).includes("Landed."));
	}));

it("moves a card to Done when its branch is on main, with the land of the kit on the first model on offer", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host);

		await rm(join(host.cwd, ".workflows", "scripts", "land.js"));
		repository.git("commit", "-q", "-a", "-m", "chore: use the land of the kit");
		host.turns(() => ({ result: { commands: [], install: "" } }));
		const card = await reviewed(host, repository);

		await rm(join(host.configDir, "config.json"));
		await land(host, card);
		await untilIn(host, "done");
		assert.match(repository.git("log", "--format=%s", "main"), /^feat: do the work$/m);
		assert.deepEqual(repository.branches(), []);
		assert.equal((await runRows(host)).length, 1, "the land has no line of its own");
	}));

it("keeps a card in To review with the link when the land ends with a pull request", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host);
		const card = await reviewed(host, repository);

		await repository.landEnds("ready");
		await land(host, card);
		await eventually(
			() => toldOn(host),
			(told) => told.includes("https://github.com/o/r/pull/7"),
		);
		assert.equal((await onlyCard(host)).column, "review");
	}));

it("keeps a card in To review with the sentence of a land that stopped, and lands it again", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host);
		const card = await reviewed(host, repository);

		await repository.landEnds("refused");
		await land(host, card);
		await eventually(
			() => toldOn(host),
			(told) => told.includes("The check fell over: fix the branch, then land again."),
		);
		assert.equal((await onlyCard(host)).column, "review");

		await repository.landEnds("landed");
		await land(host, card);
		await untilIn(host, "done");
		assert.equal((await repository.lands()).length, 2);
	}));

it("says what to set when Land finds no model, and lands once there is one", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host);
		const card = await reviewed(host, repository);
		const config = join(host.configDir, "config.json");

		await repository.landEnds("landed");
		await rm(config);
		await removeModels(host);
		await assert.rejects(land(host, card), /No model is available: add a provider under Models in Home/);
		assert.equal((await onlyCard(host)).column, "review");
		assert.equal((await host.list()).length, 1, "no land started");
		assert.equal((await sessionsBelow(host, repository.project)).length, 1);

		// The model of the role `land` is enough.
		await writeFile(config, JSON.stringify({ roles: { land: { model: host.defaultModel } } }));
		await land(host, card);
		await untilIn(host, "done");
	}));
