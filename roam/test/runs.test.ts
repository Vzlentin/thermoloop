// The list of runs, and what a person does with a run there: land it and delete it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	idOf,
	ThingsList,
	until,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { Runs } from "../contract.ts";
import { go, makeProject, makeSession, TOOLS, withoutBash } from "./chats.ts";
import {
	askedOf,
	changeOf,
	declineRun,
	landRun,
	onRunsAsAgent,
	patchOf,
	removeRun,
	type RunChange,
	runRow,
	runRows,
	sessionsBelow,
} from "./doors.ts";
import { holdGit, openRepository, type Repository, repositoryOf } from "./repository.ts";
import { eventually, onRoam, type RoamHost } from "./roam-host.ts";
import { openStudio } from "./studio.ts";

const inline = (cwd: string, key: string, script: string) => ({ key, workflow: "test", script, cwd });

/** Resolves once the run is in `state`. */
const untilState = (host: RoamHost, key: string, state: string) =>
	eventually(
		() => host.show(key),
		({ run }) => run.state === state,
	);

/** Answers the question of a run, and resolves once it ended. */
async function answer(host: RoamHost, key: string, text: string): Promise<void> {
	const { run } = await untilState(host, key, "waiting");

	await host.answer(key, run.question?.id ?? 0, text);
	await eventually(
		() => host.show(key),
		(detail) => detail.run.endedAt !== undefined,
	);
}

const keysOf = async (host: RoamHost) => (await runRows(host)).map(({ key }) => key).sort();

/** The place right above a workspace. */
const placeOf = ({ asOwner }: RoamHost, workspace: WorkspaceId) =>
	asOwner(async (ctx) => (await ctx.get(Workspace, { workspace })).info.value.parent);

it("lists the runs that a person and the agent of a chat started, and not their child runs", () =>
	onRoam(async (host) => {
		const { project } = await repositoryOf(host, { child: "return 1;" });
		const chat = await makeSession(host, project);
		const theirs = inline(host.cwd, "theirs", "return 2;");

		host.turns(({ prompt }) =>
			prompt.includes("Go.") ? { script: `await ${TOOLS}__start(${JSON.stringify(theirs)});` } : { text: "Noted." },
		);
		await host.start(
			inline(host.cwd, "mine", `phase("ask", ["paint"]); await run("child"); return input("Which " + "colour?");`),
			project,
		);
		await go(host, chat);
		await untilState(host, "mine", "waiting");
		await eventually(
			() => host.show("theirs").catch(() => undefined),
			(detail) => detail?.run.state === "completed",
		);

		assert.equal((await host.list()).filter(({ parent }) => parent === "mine").length, 1, "there is a child run");
		assert.deepEqual(await keysOf(host), ["mine", "theirs"]);
		const mine = await runRow(host, "mine");

		assert.equal(mine.state, "waiting");
		assert.equal(mine.place, project);
		assert.equal(mine.says, "Which colour?");
		assert.deepEqual([mine.phase, mine.phaseNumber, mine.next], ["ask", 1, ["paint"]]);
		assert.equal((await runRow(host, "theirs")).state, "completed");
		assert.equal((await runRow(host, "theirs")).place, project);
	}));

it("lists the machine that a run waits for, while it is away", () =>
	onRoam(async (host) => {
		const studio = await openStudio(host);

		await host.start(inline(studio.cwd, "far", `await input("Go?"); return sh("echo back");`), studio.project);
		const { run } = await untilState(host, "far", "waiting");

		await studio.cut();
		await host.answer("far", run.question?.id ?? 0, "yes");
		const away = await eventually(
			() => runRow(host, "far"),
			({ waitsFor }) => waitsFor !== undefined,
		);

		assert.equal(away.waitsFor, "Studio");
		assert.equal(away.state, "running");
		await studio.restore();
		assert.equal((await untilState(host, "far", "completed")).run.result, "back");
		assert.equal((await runRow(host, "far")).waitsFor, undefined);
	}));

/** Sets the model of the sessions of a project. */
async function setModel({ asOwner, model, otherModel }: RoamHost, project: WorkspaceId): Promise<void> {
	await asOwner(async (ctx) => {
		const { list } = await ctx.get(ThingsList, { workspace: project, kind: SessionDefaultsKind.name, from: "here" });
		const [row] = (await until(list, ({ rows }) => rows.length > 0, ctx)).rows;
		const thing = row && idOf(SessionDefaultsKind, row);

		assert.ok(thing);
		const defaults = withTicks(await ctx.get(SessionDefaultsKind.contract, { workspace: project, thing }), "edit");
		const other = ids.model(otherModel.replace(/^faux\//, ""));

		assert.ok(defaults);
		await defaults.setFields({ model: { ...model, model: other } }, ctx);
	});
}

it("keeps the session of a run out of the sessions of its project, whose model and tools still reach it", () =>
	onRoam(async (host) => {
		const project = await makeProject(host);
		const models: (string | undefined)[] = [];

		await makeSession(host, project);
		await setModel(host, project);
		await withoutBash(host, project);
		host.turns(({ model }) => {
			models.push(model);

			return models.length === 1 ? { bash: "touch ran" } : { text: "Done." };
		});
		const request = inline(host.cwd, "apart", `return agent("Work.");`);

		await host.asOwner(async (ctx) => (await ctx.get(Runs, { workspace: project })).start({ request }, ctx));
		await untilState(host, "apart", "completed");

		const right = (await sessionsBelow(host, project)).filter(({ parent }) => parent === project);

		assert.deepEqual(
			right.map(({ name }) => name),
			["Chat"],
		);
		assert.deepEqual(new Set(models), new Set([host.otherModel]), "the model of the project");
		assert.ok(!existsSync(join(host.cwd, "ran")), "the project gives its agents no bash");
		assert.equal((await runRow(host, "apart")).place, project);
	}));

it("puts a run that starts from the session of a run in the same project", () =>
	onRoam(async (host) => {
		const project = await makeProject(host);

		await host.start(inline(host.cwd, "first", "return 1;"), project);
		const { session: first } = await runRow(host, "first");

		await host.start(inline(host.cwd, "second", "return 2;"), first);
		const { session: second } = await runRow(host, "second");

		assert.equal((await runRow(host, "second")).place, project);
		assert.equal(await placeOf(host, second), await placeOf(host, first));
	}));

it("deletes a run with its session and its clean worktree, and keeps its branch", () =>
	onRoam(async (host) => {
		const { project, branches } = await repositoryOf(host);

		await host.start({ key: "clean", workflow: "ship", args: { item: "Work" }, cwd: host.cwd }, project);
		await answer(host, "clean", "done");
		const { cwd } = (await host.show("clean")).run;

		assert.ok(existsSync(cwd));
		await removeRun(host, "clean");
		assert.deepEqual(await sessionsBelow(host, project), []);
		assert.deepEqual(await keysOf(host), []);
		assert.ok(!existsSync(cwd), "the worktree is there");
		assert.deepEqual(branches(), ["ship/clean"]);
	}));

it("keeps a worktree with a file that is not committed when it deletes the run", () =>
	onRoam(async (host) => {
		const { project } = await repositoryOf(host);

		await host.start({ key: "dirty", workflow: "ship", args: { item: "Work" }, cwd: host.cwd }, project);
		await answer(host, "dirty", "done");
		const { cwd } = (await host.show("dirty")).run;

		await writeFile(join(cwd, "notes.txt"), "mine");
		await removeRun(host, "dirty");
		assert.deepEqual(await sessionsBelow(host, project), []);
		assert.ok(existsSync(join(cwd, "notes.txt")));
	}));

it("leaves the checkout and the worktree of the person alone when it deletes a run that worked there", () =>
	onRoam(async (host) => {
		const { project, git } = await repositoryOf(host);
		const own = join(host.cwd, "..", "own");

		git("worktree", "add", "-q", "-b", "own", own);

		for (const [key, cwd] of [
			["in-checkout", host.cwd],
			["in-worktree", own],
		] as const) {
			await host.start(inline(cwd, key, "return 1;"), project);
			await untilState(host, key, "completed");
			await removeRun(host, key);
			assert.ok(existsSync(join(cwd, ".workflows")), key);
		}

		assert.deepEqual(await sessionsBelow(host, project), []);
		assert.ok(git("worktree", "list").includes("[own]"));
	}));

it("does not delete a run that goes on", () =>
	onRoam(async (host) => {
		const { project } = await repositoryOf(host);

		await host.start({ key: "works", workflow: "ship", args: { item: "Work" }, cwd: host.cwd }, project);
		const { run } = await untilState(host, "works", "waiting");

		await assert.rejects(removeRun(host, "works"));
		assert.equal((await sessionsBelow(host, project)).length, 1);
		assert.ok(existsSync(run.cwd));
		await answer(host, "works", "done");
		assert.deepEqual(await keysOf(host), ["works"]);
	}));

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
		await answer(host, "far", "done");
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
		await answer(host, "stays", "done");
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
		await answer(host, "twice", "done");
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
			await answer(host, key, "done");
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
		await answer(host, "cut", "done");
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

it("does not delete a run whose machine does not answer, and says so", () =>
	onRoam(async (host) => {
		const studio = await openStudio(host);

		await openRepository(studio.cwd, studio.project);
		await host.start({ key: "far", workflow: "ship", args: { item: "Work" }, cwd: studio.cwd }, studio.project);
		await answer(host, "far", "done");
		const { cwd } = (await host.show("far")).run;

		await studio.cut();
		await assert.rejects(removeRun(host, "far"), /the machine Studio does not answer/);
		assert.deepEqual(await keysOf(host), ["far"]);
		assert.equal((await sessionsBelow(host, studio.project)).length, 1);

		await studio.restore();
		await removeRun(host, "far");
		assert.deepEqual(await keysOf(host), []);
		assert.ok(!existsSync(cwd));
	}));

it("declines the open question through its request, for a person alone", () =>
	onRoam(async (host) => {
		const project = await makeProject(host);
		const chat = await makeSession(host, project);
		const script = `return input("Which one?").catch(({ message }) => message);`;

		await host.start(inline(host.cwd, "asks", script), project);
		const { run } = await untilState(host, "asks", "waiting");
		const id = run.question?.id ?? 0;
		const refused = /only a person/;

		await assert.rejects(
			onRunsAsAgent(host, chat, (runs, ctx) => runs.decline({ key: "asks", question: id }, ctx), context),
			refused,
		);
		await assert.rejects(
			onRunsAsAgent(host, chat, (runs, ctx) => runs.land({ key: "asks" }, ctx), context),
			refused,
		);
		await assert.rejects(
			onRunsAsAgent(host, chat, (runs, ctx) => runs.remove({ key: "asks" }, ctx), context),
			refused,
		);
		await assert.rejects(declineRun(host, "asks", id + 1), /not open/);
		await eventually(
			() =>
				declineRun(host, "asks", id).then(
					() => true,
					() => false,
				),
			(declined) => declined,
		);
		assert.equal((await untilState(host, "asks", "completed")).run.result, "the question was declined");
	}));

it("says what a run was asked, without what the workflows add", () =>
	onRoam(async (host) => {
		const { project } = await repositoryOf(host);

		await host.start({ key: "one", workflow: "ship", args: { item: "# Read 3 km" }, cwd: host.cwd }, project);
		await host.start({ ...inline(host.cwd, "two", "return 1;"), args: { goal: "Go far", rounds: 2 } }, project);
		assert.equal(await askedOf(host, "one"), "# Read 3 km");
		assert.equal(await askedOf(host, "two"), "**goal**\n\nGo far\n\n**rounds**\n\n2");
	}));

it("gives a project one place for its runs when its first two start at once", () =>
	onRoam(async (host) => {
		const project = await makeProject(host);

		await Promise.all(["a", "b"].map((key) => host.start(inline(host.cwd, key, "return 1;"), project)));
		const places = new Set((await sessionsBelow(host, project)).map(({ parent }) => parent));

		assert.equal(places.size, 1);
		assert.ok(!places.has(project));
	}));

it("does not delete a run whose work is only in its own clone, which goes with its session", () =>
	onRoam(async (host) => {
		const { project } = await repositoryOf(host);
		const bin = join(host.cwd, "..", "bin");

		await mkdir(bin);
		await writeFile(
			join(bin, "gh"),
			`#!/bin/sh\ngit clone -q "${host.cwd}" "$4" && cd "$4" && git config user.name Test && git config user.email t@example.com\n`,
			{ mode: 0o755 },
		);
		process.env.PATH = `${bin}:${process.env.PATH}`;
		await host.start({ key: "cloned", workflow: "ship", args: { item: "Work", repo: "o/r" }, cwd: host.cwd }, project);
		await answer(host, "cloned", "done");
		const { cwd } = (await host.show("cloned")).run;

		await assert.rejects(removeRun(host, "cloned"), /the work on ship\/cloned is only in .*push it first/);
		assert.deepEqual(await keysOf(host), ["cloned"]);
		assert.ok(existsSync(join(cwd, "work.txt")));

		execFileSync("git", ["push", "-q", "origin", "ship/cloned"], { cwd, stdio: "pipe" });
		await removeRun(host, "cloned");
		assert.deepEqual(await keysOf(host), []);
	}));

/** A `ship` that edits, renames and adds files in two commits, and ends. */
const EDITS = `export const meta = {
	args: { item: { type: "text", positional: true, required: true } },
	worktree: true,
	exit: { done: 0 },
};

await sh("printf 'one\\\\n2\\\\nthree\\\\nfour\\\\n' > units.txt && git commit -q -a -m 'wip'");
await sh("git mv old.txt new.txt && sed -i.bak s/^line5$/five/ new.txt && rm new.txt.bak");
await sh("printf 'x\\\\n' > '数 1.txt' && printf '\\\\0\\\\1' > logo.bin && git add -A");
await sh(["git", "commit", "-q", "-m", "feat: read 3 km as one number", "-m", "The **parser** took two.\\n\\n- units\\n- tests"]);

return { status: "done", report: ["Ready to merge."] };
`;

/** What `EDITS` changed, with its files in the order of their paths. */
const EDITED = {
	kind: "change",
	title: "feat: read 3 km as one number",
	text: "The **parser** took two.\n\n- units\n- tests",
	files: [
		{ path: "logo.bin", added: 0, removed: 0, binary: true },
		{ path: "new.txt", previous: "old.txt", added: 1, removed: 1 },
		{ path: "units.txt", added: 2, removed: 1 },
		{ path: "数 1.txt", added: 1, removed: 0 },
	],
};

/** `change` with its files in the order of their paths, and each `binary` that is false left out. */
function sorted(change: RunChange): unknown {
	if (change.kind !== "change") return change;
	const files = change.files
		.map(({ binary, ...file }) => (binary === true ? { ...file, binary } : file))
		.sort((a, b) => (a.path < b.path ? -1 : 1));

	return { ...change, files };
}

/** Commits `file` with `text` on `main`. */
async function commitOnMain({ cwd, git }: Repository, file: string, text: string): Promise<void> {
	await writeFile(join(cwd, file), text);
	git("add", file);
	git("commit", "-q", "-m", `chore: ${file}`);
}

/** Runs `EDITS` as the run `key` to its end, after which `main` gets a commit of its own. Gives its worktree. */
async function edited(host: RoamHost, repository: Repository, key: string): Promise<string> {
	const { cwd, project } = repository;

	await commitOnMain(repository, "units.txt", "one\ntwo\nthree\n");
	await commitOnMain(repository, "old.txt", Array.from({ length: 9 }, (_, i) => `line${i + 1}\n`).join(""));
	await host.start({ key, workflow: "ship", args: { item: "Work" }, cwd }, project);
	const { run } = await untilState(host, key, "completed");

	await commitOnMain(repository, "later.txt", "later\n");

	return run.cwd;
}

/** Lands the run `key` with the `land` that its repository has, and gives its lands once they all ended. */
async function landsOf(host: RoamHost, key: string) {
	await landRun(host, key);
	const { lands = [] } = await eventually(
		() => runRow(host, key),
		({ lands: all = [] }) => all.length > 0 && all.every(({ endedAt }) => endedAt !== undefined),
	);

	return lands;
}

/** The lines that a diff adds and removes, without its head. */
const changedLines = (patch: string) =>
	patch
		.slice(patch.indexOf("\n@@"))
		.split("\n")
		.filter((line) => /^[+-]/.test(line));

it("says what the branch of a run changes since it left main, and gives the diff of one file", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });

		await edited(host, repository, "edits");
		assert.deepEqual(sorted(await changeOf(host, "edits")), EDITED);

		const units = await patchOf(host, "edits", "units.txt");

		assert.equal(units.cut, false);
		assert.deepEqual(changedLines(units.text), ["-two", "+2", "+four"]);
		assert.deepEqual(changedLines((await patchOf(host, "edits", "new.txt")).text), ["-line5", "+five"]);
		assert.deepEqual(changedLines((await patchOf(host, "edits", "数 1.txt")).text), ["+x"]);
		assert.equal((await patchOf(host, "edits", "logo.bin")).binary, true);

		for (const path of ["later.txt", ".gitignore", "*.txt", ".", join(repository.cwd, "units.txt")])
			await assert.rejects(patchOf(host, "edits", path), path);
	}));

it("says that a run without a commit changed nothing, also after main moved", () =>
	onRoam(async (host) => {
		const ship = `export const meta = { args: { item: { type: "text" } }, worktree: true, exit: { done: 0 } };

return { status: "done", report: ["Nothing to do."] };
`;
		const repository = await repositoryOf(host, { ship });
		const { cwd, project } = repository;
		const nothing = { kind: "change", title: "", text: "", files: [] };

		await commitOnMain(repository, "theirs.txt", "theirs\n");
		await host.start({ key: "idle", workflow: "ship", args: { item: "Work" }, cwd }, project);
		await untilState(host, "idle", "completed");
		assert.deepEqual(await changeOf(host, "idle"), nothing);
		await commitOnMain(repository, "later.txt", "later\n");
		assert.deepEqual(await changeOf(host, "idle"), nothing);
		await assert.rejects(patchOf(host, "idle", "theirs.txt"));
	}));

it("refuses to give an agent what a run changed", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });
		const chat = await makeSession(host, repository.project);
		const refused = /only a person/;

		await edited(host, repository, "edits");
		await assert.rejects(
			onRunsAsAgent(host, chat, (runs, ctx) => runs.asked({ key: "edits" }, ctx), context),
			refused,
		);
		await assert.rejects(
			onRunsAsAgent(host, chat, (runs, ctx) => runs.change({ key: "edits" }, ctx), context),
			refused,
		);
		await assert.rejects(
			onRunsAsAgent(host, chat, (runs, ctx) => runs.patch({ key: "edits", path: "units.txt" }, ctx), context),
			refused,
		);
	}));

it("reads a change on the machine of its run, and says the name of that machine while it is away", () =>
	onRoam(async (host) => {
		const studio = await openStudio(host);

		await edited(host, await openRepository(studio.cwd, studio.project, { ship: EDITS }), "far");
		const before = (await studio.gitCalls()).length;

		assert.deepEqual(sorted(await changeOf(host, "far")), EDITED);
		assert.ok((await patchOf(host, "far", "units.txt")).text.includes("+four"));
		const calls = (await studio.gitCalls()).slice(before);

		assert.ok(calls.length > 0, "Git read the change");
		assert.deepEqual(
			calls.filter((call) => !call.startsWith(`studio ${studio.home} `)),
			[],
			"Git ran outside the second machine",
		);

		await studio.cut();
		assert.deepEqual(await changeOf(host, "far"), { kind: "away", machine: "Studio" });
		assert.equal((await host.show("far")).run.state, "completed");

		await studio.restore();
		assert.deepEqual(sorted(await changeOf(host, "far")), EDITED);
	}));

it("gives the change of a branch in a repository that has no main", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });

		await edited(host, repository, "master");
		repository.git("branch", "-m", "main", "master");
		assert.deepEqual(sorted(await changeOf(host, "master")), EDITED);
		assert.deepEqual(changedLines((await patchOf(host, "master", "units.txt")).text), ["-two", "+2", "+four"]);
		await assert.rejects(patchOf(host, "master", "later.txt"));
	}));

it("says that a change is gone when its branch was deleted without a land", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });
		const { git, branches } = repository;

		git("worktree", "remove", "--force", await edited(host, repository, "lost"));
		git("branch", "-D", "ship/lost");
		assert.deepEqual(branches(), []);
		assert.deepEqual(await changeOf(host, "lost"), { kind: "gone" });
		assert.equal((await host.show("lost")).run.state, "completed");
	}));

it("still says what was landed after the land of the kit deleted the branch and its worktree", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });

		// The land asks an agent for the checks of the repository.
		host.turns(() => ({ result: { commands: [] } }));
		const worktree = await edited(host, repository, "lands");

		const [land] = await landsOf(host, "lands");

		assert.equal(land?.landed, true, land?.says ?? "it has no report");
		assert.deepEqual(repository.branches(), []);
		assert.ok(!existsSync(worktree), "the worktree is there");
		await commitOnMain(repository, "last.txt", "last\n");

		assert.deepEqual(sorted(await changeOf(host, "lands")), EDITED);
		assert.deepEqual(changedLines((await patchOf(host, "lands", "units.txt")).text), ["-two", "+2", "+four"]);
		await assert.rejects(patchOf(host, "lands", "later.txt"));
	}));

it("gives the pull request of a land in its line, and with the change", () =>
	onRoam(async (host) => {
		const { project, landEnds } = await repositoryOf(host);
		const pull = "https://github.com/o/r/pull/7";

		await landEnds("ready");
		await host.start({ key: "asks", workflow: "ship", args: { item: "Work" }, cwd: host.cwd }, project);
		await answer(host, "asks", "done");
		assert.equal((await landsOf(host, "asks"))[0]?.pull, pull);
		const change = await changeOf(host, "asks");

		assert.equal(change.kind === "change" ? change.pull : change.kind, pull);
	}));

/** Puts a `gh` first on the PATH that runs `body`. Call it before the first session starts. */
async function fakeGh(host: RoamHost, body: string): Promise<void> {
	const bin = join(host.cwd, "..", "bin");

	await mkdir(bin);
	await writeFile(join(bin, "gh"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
	process.env.PATH = `${bin}:${process.env.PATH}`;
}

it("asks gh for the pull request of the branch when origin is on GitHub, and only then", () =>
	onRoam(async (host) => {
		const url = "https://github.com/o/r/pull/3";
		const pull = { state: "OPEN", headRefOid: "", isCrossRepository: false };
		const pulls = [
			{ ...pull, url: "https://github.com/o/r/pull/9", isCrossRepository: true },
			{ ...pull, url: "https://github.com/o/r/pull/8", state: "CLOSED" },
			{ ...pull, url },
		];

		await fakeGh(host, `case "$*" in *"--head ship/linked "*) echo '${JSON.stringify(pulls)}';; *) exit 1;; esac`);
		const repository = await repositoryOf(host, { ship: EDITS });

		await edited(host, repository, "linked");
		assert.deepEqual(sorted(await changeOf(host, "linked")), EDITED);
		repository.git("remote", "add", "origin", "https://github.com/o/r");
		assert.deepEqual(sorted(await changeOf(host, "linked")), { ...EDITED, pull: url });
	}));

for (const [what, body] of [
	["has no login", "echo 'To get started with GitHub CLI, please run: gh auth login' >&2; exit 4"],
	["does not answer", "exec sleep 60"],
] as const)
	it(`gives a change without a link when gh ${what}`, () =>
		onRoam(async (host) => {
			await fakeGh(host, body);
			const repository = await repositoryOf(host, { ship: EDITS });

			await edited(host, repository, "bare");
			repository.git("remote", "add", "origin", "https://github.com/o/r");
			const began = Date.now();

			assert.deepEqual(sorted(await changeOf(host, "bare")), EDITED);
			assert.ok(Date.now() - began < 15_000, "it waited for gh");
		}));

it("still says what a branch changes when main has it and no land of the run put it there", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });

		await edited(host, repository, "by-hand");
		repository.git("merge", "-q", "--no-edit", "ship/by-hand");
		assert.deepEqual(sorted(await changeOf(host, "by-hand")), EDITED);
	}));

for (const [how, merge] of [
	["a merge commit", "--no-ff"],
	["a fast-forward", "--ff-only"],
] as const)
	it(`leaves out the commits of others when ${how} brought a rebased branch to main, also after a land`, () =>
		onRoam(async (host) => {
			const repository = await repositoryOf(host, { ship: EDITS });

			host.turns(() => ({ result: { commands: [] } }));
			const worktree = await edited(host, repository, "rebased");

			execFileSync("git", ["rebase", "-q", "main"], { cwd: worktree });
			repository.git("merge", "-q", "--no-edit", merge, "ship/rebased");
			await commitOnMain(repository, "last.txt", "last\n");
			assert.deepEqual(sorted(await changeOf(host, "rebased")), EDITED);
			await assert.rejects(patchOf(host, "rebased", "later.txt"));

			const [land] = await landsOf(host, "rebased");

			assert.equal(land?.landed, true, land?.says ?? "it has no report");
			assert.deepEqual(repository.branches(), []);
			assert.deepEqual(sorted(await changeOf(host, "rebased")), EDITED);
			assert.deepEqual(changedLines((await patchOf(host, "rebased", "units.txt")).text), ["-two", "+2", "+four"]);
			await assert.rejects(patchOf(host, "rebased", "later.txt"));
		}));

it("gives the last commit of a rebased branch that main has when nothing says where it left", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });
		const worktree = await edited(host, repository, "no-logs");

		execFileSync("git", ["rebase", "-q", "main"], { cwd: worktree });
		repository.git("merge", "-q", "--ff-only", "ship/no-logs");
		await rm(join(repository.cwd, ".git", "logs"), { recursive: true });
		assert.deepEqual(sorted(await changeOf(host, "no-logs")), {
			...EDITED,
			files: EDITED.files.filter(({ path }) => path !== "units.txt"),
		});
	}));

it("says that a run is landed when its land stopped after the merge, lands again, and keeps all files of its change", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });
		const { cwd, git } = repository;
		const origin = join(cwd, "..", "origin.git");

		host.turns(() => ({ result: { commands: [] } }));
		await edited(host, repository, "twice");
		git("clone", "-q", "--bare", cwd, origin);
		git("remote", "add", "origin", origin);
		// Only the push of main makes the main checkout dirty, so the land stops after it.
		await writeFile(join(origin, "hooks", "post-receive"), `#!/bin/sh\necho changed > "${cwd}/later.txt"\n`, {
			mode: 0o755,
		});

		const landed = async (count: number) => {
			await landRun(host, "twice");
			const { lands = [] } = await eventually(
				() => runRow(host, "twice"),
				({ lands: all = [] }) => all.length === count && all.every(({ endedAt }) => endedAt !== undefined),
			);

			return lands.map((land) => ({ landed: land.landed, short: land.short }));
		};

		const stopped = { landed: true, short: "stopped" };

		assert.deepEqual(await landed(1), [stopped]);
		assert.equal((await runRow(host, "twice")).landed, true);
		assert.deepEqual(sorted(await changeOf(host, "twice")), EDITED);
		git("checkout", "-q", "later.txt");
		assert.deepEqual(await landed(2), [stopped, { landed: true, short: undefined }]);
		await assert.rejects(landRun(host, "twice"), /on main already/);
		assert.deepEqual(repository.branches(), []);
		// Without the reflogs of main, only the first land knows where the change begins.
		await rm(join(cwd, ".git", "logs"), { recursive: true });
		assert.deepEqual(sorted(await changeOf(host, "twice")), EDITED);
	}));

it("measures a branch from the main of origin when the local main is behind", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });
		const { git } = repository;
		const worktree = await edited(host, repository, "ahead");

		execFileSync("git", ["rebase", "-q", "main"], { cwd: worktree });
		git("update-ref", "refs/remotes/origin/main", "main");
		git("reset", "-q", "--hard", "HEAD~1");
		assert.deepEqual(sorted(await changeOf(host, "ahead")), EDITED);
	}));

it("cuts the diff of a file that is too large at the end of a line", () =>
	onRoam(async (host) => {
		const large = EDITS.replace("printf 'x\\\\n' >", "seq 1 90000 >");
		const repository = await repositoryOf(host, { ship: large });

		assert.notEqual(large, EDITS);
		await edited(host, repository, "large");
		const { text, cut } = await patchOf(host, "large", "数 1.txt");
		const lines = changedLines(text);

		assert.equal(cut, true);
		assert.ok(lines.length > 1_000 && lines.length < 90_000, String(lines.length));
		assert.deepEqual(
			lines,
			lines.map((_, index) => `+${index + 1}`),
		);
	}));
