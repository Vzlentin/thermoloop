// The list of runs, and what a person does with a run there.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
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
	declineRun,
	onRunsAsAgent,
	removeRun,
	runRow,
	runRows,
	sessionsBelow,
	answerRun,
	untilState,
} from "./doors.ts";
import { openRepository, repositoryOf } from "./repository.ts";
import { eventually, onRoam, type RoamHost } from "./roam-host.ts";
import { openStudio } from "./studio.ts";

const inline = (cwd: string, key: string, script: string) => ({ key, workflow: "test", script, cwd });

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
		await answerRun(host, "clean", "done");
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
		await answerRun(host, "dirty", "done");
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
		await answerRun(host, "works", "done");
		assert.deepEqual(await keysOf(host), ["works"]);
	}));

it("does not delete a run whose machine does not answer, and says so", () =>
	onRoam(async (host) => {
		const studio = await openStudio(host);

		await openRepository(studio.cwd, studio.project);
		await host.start({ key: "far", workflow: "ship", args: { item: "Work" }, cwd: studio.cwd }, studio.project);
		await answerRun(host, "far", "done");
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
		await answerRun(host, "cloned", "done");
		const { cwd } = (await host.show("cloned")).run;

		await assert.rejects(removeRun(host, "cloned"), /the work on ship\/cloned is only in .*push it first/);
		assert.deepEqual(await keysOf(host), ["cloned"]);
		assert.ok(existsSync(join(cwd, "work.txt")));

		execFileSync("git", ["push", "-q", "origin", "ship/cloned"], { cwd, stdio: "pipe" });
		await removeRun(host, "cloned");
		assert.deepEqual(await keysOf(host), []);
	}));
