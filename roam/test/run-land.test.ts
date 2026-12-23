// The land of a run that a person starts from the page of the run.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { withoutBash } from "./chats.ts";
import { landRun, removeRun, runRow, runRows, sessionsBelow, answerRun } from "./doors.ts";
import { holdGit, openRepository, repositoryOf } from "./repository.ts";
import { eventually, onRoam, type RoamHost } from "./roam-host.ts";
import { openStudio } from "./studio.ts";

const keysOf = async (host: RoamHost) => (await runRows(host)).map(({ key }) => key).sort();

it("lands the branch of a run on the machine of the run, for a person in a project without bash", () =>
	onRoam(async (host) => {
		const studio = await openStudio(host);
		const { landEnds, lands } = await openRepository(studio.cwd, studio.project);

		await mkdir(join(studio.home, ".config", "workflows"), { recursive: true });
		await writeFile(
			join(studio.home, ".config", "workflows", "config.json"),
			JSON.stringify({ roles: { "*": { model: host.defaultModel } } }),
		);
		await withoutBash(host, studio.project);
		await landEnds("merged");
		await host.start({ key: "far", workflow: "ship", args: { item: "Work" }, cwd: studio.cwd }, studio.project);
		await answerRun(host, "far", "done");
		assert.equal((await runRow(host, "far")).branch, "ship/far");
		assert.notEqual((await runRow(host, "far")).landed, true);

		await landRun(host, "far");
		await eventually(
			() => runRow(host, "far"),
			({ landed }) => landed === true,
		);
		assert.deepEqual(await lands(), ["studio ship/far"]);
		assert.deepEqual(await keysOf(host), ["far"], "the land has no line of its own");
	}));

it("does not say that a run is landed when its land stops", () =>
	onRoam(async (host) => {
		const { project, landEnds, lands } = await repositoryOf(host);

		await landEnds("stopped");
		await host.start({ key: "stays", workflow: "ship", args: { item: "Work" }, cwd: host.cwd }, project);
		await answerRun(host, "stays", "done");
		await landRun(host, "stays");
		await eventually(host.list, (runs) => runs.some((run) => run.workflow === "land" && run.state === "completed"));
		assert.equal((await lands()).length, 1);
		assert.notEqual((await runRow(host, "stays")).landed, true);
	}));

it("starts one land for two presses, lands again after a stop, and deletes the lands with their run", () =>
	onRoam(async (host) => {
		const { project, landEnds, lands } = await repositoryOf(host);

		const landEnded = (count: number) =>
			eventually(
				() => runRow(host, "twice"),
				({ lands: all = [] }) => all.length === count && all.every(({ endedAt }) => endedAt !== undefined),
			);

		await landEnds("stopped");
		await host.start({ key: "twice", workflow: "ship", args: { item: "Work" }, cwd: host.cwd }, project);
		await answerRun(host, "twice", "done");
		await Promise.all([landRun(host, "twice"), landRun(host, "twice")]);
		const [stopped] = (await landEnded(1)).lands ?? [];

		assert.equal(stopped?.short, "stopped");
		assert.equal(stopped?.says, "The check fell over: fix the branch, then land again.");
		assert.equal((await lands()).length, 1);

		await landEnds("ready");
		await landRun(host, "twice");
		const ready = await landEnded(2);

		assert.match(ready.lands?.at(-1)?.says ?? "", /https:\/\/github.com\/o\/r\/pull\/7/);
		assert.notEqual(ready.landed, true);

		await writeFile(join(host.cwd, "land-end"), "landed-red");
		await landRun(host, "twice");
		const red = await landEnded(3);

		assert.equal(red.landed, true);
		assert.equal(red.lands?.at(-1)?.short, "landed-red");
		await assert.rejects(landRun(host, "twice"), /on main already/);
		assert.equal((await sessionsBelow(host, project)).length, 4);

		await removeRun(host, "twice");
		assert.deepEqual(await sessionsBelow(host, project), []);
		assert.deepEqual(await host.list(), []);
	}));

it("leaves no land without its run when Land and Delete come at once, in either order", () =>
	onRoam(async (host) => {
		const { project, landEnds } = await repositoryOf(host);

		const refused = async (press: Promise<unknown>) =>
			press.then(
				() => undefined,
				(error: unknown) => String(error),
			);

		await landEnds("stopped");

		for (const key of ["land-first", "delete-first"]) {
			await host.start({ key, workflow: "ship", args: { item: "Work" }, cwd: host.cwd }, project);
			await answerRun(host, key, "done");
		}

		const [land, remove] = await Promise.all([
			refused(landRun(host, "land-first")),
			refused(removeRun(host, "land-first")),
		]);

		const [removeFirst, landLate] = await Promise.all([
			refused(removeRun(host, "delete-first")),
			refused(landRun(host, "delete-first")),
		]);

		// Which press comes first is for the server. The later one is refused, unless the land has ended by then.
		for (const [landed, removed] of [
			[land, remove],
			[landLate, removeFirst],
		]) {
			if (landed !== undefined) assert.match(landed, /left no branch/);

			if (removed !== undefined) assert.match(removed, /goes on: stop it first/);
			assert.ok(landed === undefined || removed === undefined, "one of the two is done");
		}

		await eventually(host.list, (runs) => runs.every(({ endedAt }) => endedAt !== undefined));
		const rows = await runRows(host);

		const kept = [
			...(remove === undefined ? [] : ["land-first"]),
			...(removeFirst === undefined ? [] : ["delete-first"]),
		];

		assert.deepEqual(rows.map(({ key }) => key).sort(), kept.sort(), "a land has no line of its own");
		assert.ok(rows.every(({ lands = [] }) => lands.length === 1));
		assert.equal((await host.list()).length, 2 * kept.length);
		assert.equal((await sessionsBelow(host, project)).length, 2 * kept.length);
	}));

it("deletes a run whose land has a session and never started, after a server stop", () =>
	onRoam(async (host) => {
		const { project } = await repositoryOf(host);
		const { hold, held, release } = await holdGit(join(host.cwd, "..", "bin"));

		await host.start({ key: "cut", workflow: "ship", args: { item: "Work" }, cwd: host.cwd }, project);
		await answerRun(host, "cut", "done");
		await hold();
		// The land has its session, and its start waits for Git.
		const land = landRun(host, "cut").catch(() => undefined);

		await eventually(held, (now) => now);
		await host.restartServer();
		await land;
		await release();

		const sessions = await sessionsBelow(host, project);

		assert.ok(
			sessions.some(({ name }) => name === "land"),
			"the land has a session",
		);
		assert.equal(sessions.length, 2);
		assert.deepEqual(
			(await host.list()).map(({ key }) => key),
			["cut"],
			"the land never started",
		);
		assert.equal((await runRow(host, "cut")).lands, undefined);

		await removeRun(host, "cut");
		assert.deepEqual(await sessionsBelow(host, project), []);
		assert.deepEqual(await host.list(), []);
		assert.deepEqual(await keysOf(host), []);
	}));
