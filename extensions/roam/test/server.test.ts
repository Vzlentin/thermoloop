// The server part, through the doors that people have.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	Request,
	RequestInbox,
	type SessionId,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { CodemodeKind } from "@earendil-works/pi-roam/v1/harness";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { RunQuestion, SessionRuns } from "../contract.ts";
import { RunStore } from "../server/store.ts";
import { kindsIn, makeProject, makeSession } from "./chats.ts";
import { removeSession, sessionsBelow, sessionsIn } from "./doors.ts";
import { eventually, onRoam, type RoamHost } from "./roam-host.ts";

/** The questions that the owner can answer now. */
async function inbox({ asOwner }: RoamHost) {
	return asOwner(async (ctx) => (await (await ctx.get(RequestInbox, {})).actionablePage({ limit: 10 }, ctx)).rows);
}

/** The only question that the owner can answer, once there is one. */
async function onlyQuestion(host: RoamHost) {
	const [row] = await eventually(
		() => inbox(host),
		(rows) => rows.length === 1,
	);

	assert.ok(row);

	return row;
}

/** The session of the only run. */
async function onlySession(host: RoamHost): Promise<SessionId> {
	const [session, ...others] = await host.sessions();

	assert.ok(session);
	assert.equal(others.length, 0);

	return session;
}

const inline = ({ cwd }: RoamHost, key: string, script: string) => ({ key, workflow: "test", script, cwd });

it("gives one session to two starts with one key, below the place of the caller", () =>
	onRoam(async (host) => {
		const project = await makeProject(host);
		const chat = await makeSession(host, project);
		const request = inline(host, "one", "return 1;");
		const [first, second] = await Promise.all([host.start(request, chat), host.start(request, chat)]);

		assert.equal(first.startedAt, second.startedAt);
		assert.equal((await host.start(request, project)).startedAt, first.startedAt);
		assert.deepEqual((await sessionsIn(host, project)).sort(), ["Chat", "test"]);
	}));

it("names the session after the title of the run", () =>
	onRoam(async (host) => {
		await host.start(inline(host, "titled", 'title("Fix the parser"); return 1;'));
		await host.show("titled", 60_000);
		assert.deepEqual(await sessionsIn(host, host.pi), ["Fix the parser"]);
	}));

it("says why a run cannot start, and leaves no session", () =>
	onRoam(async (host) => {
		const request = { key: "none", workflow: "no-such", cwd: host.cwd };

		await assert.rejects(host.start(request), /no workflow no-such/);
		assert.deepEqual(await sessionsIn(host, host.pi), []);
		await assert.rejects(host.show("none"), /no run none/);

		// The key is free again.
		await host.start(inline(host, "none", "return 1;"));
		assert.equal((await host.show("none", 60_000)).run.state, "completed");
	}));

it("keeps a good start apart from a bad one with the same key", () =>
	onRoam(async (host) => {
		const bad = assert.rejects(host.start({ key: "both", workflow: "no-such", cwd: host.cwd }), /no workflow no-such/);

		await eventually(
			() => sessionsIn(host, host.pi),
			(sessions) => sessions.length === 1,
		);
		await Promise.all([bad, host.start(inline(host, "both", "return 1;"))]);
		assert.equal((await host.show("both", 60_000)).run.result, 1);
		assert.deepEqual(await sessionsIn(host, host.pi), ["test"]);
	}));

it("removes the session of a refused start only when it has no run", () =>
	onRoam(async (host) => {
		// What a crash of the server between the session and its run leaves.
		const session = await makeSession(host, host.pi);

		await host.server.host.root(
			async (ctx) => (await ctx.get(RunStore, {})).claim({ key: "crashed", session, from: host.pi }, ctx),
			context,
		);
		await assert.rejects(host.start({ key: "crashed", workflow: "no-such", cwd: host.cwd }), /no workflow no-such/);
		assert.deepEqual(await sessionsIn(host, host.pi), []);

		const request = inline(host, "kept", "await sleep(3600000);");

		await host.start(request);
		const kept = await onlySession(host);

		await host.server.host.root(async (ctx) => {
			const by = { kind: "person", person: host.owner.person } as const;
			const off = { workspace: kept, name: "Code mode", input: { enabled: false }, by };

			await makeThing(await ctx.get(Things, {}), CodemodeKind, off, ctx);
		}, context);
		await eventually(
			() => host.start(request).then(String, String),
			(answer) => answer.includes("the session of the run has no tool codemode"),
		);
		assert.deepEqual(await sessionsIn(host, host.pi), ["test"]);
	}));

it("lists the runs without a process of a session, and forgets them with their session", () =>
	onRoam(async (host) => {
		await host.start(inline(host, "old", "return 1;"));
		await host.start(inline(host, "new", `title("New one"); return 2;`));
		await eventually(host.list, (runs) => runs.every(({ state }) => state === "completed"));
		await eventually(host.sessions, (sessions) => sessions.length === 0);

		const runs = await host.list();

		assert.deepEqual(
			runs.map(({ key, title, result }) => [key, title, result]),
			[
				["new", "New one", 2],
				["old", "test", 1],
			],
		);
		assert.deepEqual(await host.sessions(), []);

		const old = (await sessionsBelow(host, host.pi)).find(({ name }) => name === "test");

		assert.ok(old);
		await removeSession(host, old);
		await eventually(host.list, (left) => left.length === 1);
	}));

it("asks the question of a run in the Inbox and in its session, and takes the answer over a kill", () =>
	onRoam(async (host) => {
		await host.start(inline(host, "ask", `return input("Which one?");`));

		const [row] = await eventually(
			async () => inbox(host),
			(rows) => rows.length > 0,
		);

		assert.ok(row);
		assert.equal(row.description, "Which one?");
		const session = await onlySession(host);

		await host.restart();
		const isCard = (kind: string) => kind === "pi.things.request";

		await eventually(
			() => kindsIn(host, session),
			(kinds) => kinds.some(isCard),
		);
		await host.asOwner(async (ctx) =>
			(await ctx.get(Request, { request: row.request })).answer?.({ answer: { text: "this one" } }, ctx),
		);

		const { run } = await eventually(
			() => host.show("ask"),
			(detail) => detail.run.state !== "waiting",
		);

		assert.equal(run.error, undefined);
		assert.equal((await host.show("ask", 60_000)).run.result, "this one");
		assert.ok(!(await kindsIn(host, session)).includes("pi.assistant"), "the main agent took a turn");
		assert.deepEqual(await inbox(host), []);
	}));

it("takes a question back that got its answer elsewhere, or whose run stopped", () =>
	onRoam(async (host) => {
		for (const key of ["answered", "stopped"]) {
			await host.start(inline(host, key, `return input("Which one?");`));
			await eventually(
				async () => inbox(host),
				(rows) => rows.length === 1,
			);
			const { run } = await host.show(key);

			if (key === "stopped") assert.equal((await host.stop(key)).state, "stopped");
			else await host.answer(key, run.question?.id ?? 0, "this one");
			await eventually(
				async () => inbox(host),
				(rows) => rows.length === 0,
			);
		}
	}));

it("fails the step of a question that a person declines", () =>
	onRoam(async (host) => {
		await host.start(
			inline(host, "declined", `return input("Which one?").catch(({ message }) => ({ settled: message }));`),
		);
		const { request } = await onlyQuestion(host);

		await host.asOwner(async (ctx) => (await ctx.get(Request, { request })).decline?.({}, ctx));

		const { run, steps } = await eventually(
			() => host.show("declined"),
			(detail) => detail.run.state === "completed",
		);

		assert.deepEqual(run.result, { settled: "the question was declined" });
		assert.equal(steps[0]?.error, "the question was declined");
		assert.deepEqual(await inbox(host), []);
	}));

it("asks a question again when its session comes back from the archive", () =>
	onRoam(async (host) => {
		await host.start(inline(host, "archived", `return input("Which one?");`));
		const { request } = await onlyQuestion(host);
		const [lived] = await sessionsBelow(host, host.pi);

		assert.ok(lived);
		const { session, parent } = lived;

		for (const archived of [true, false]) {
			await host.asOwner(async (ctx) => {
				const move = withTicks(await ctx.get(Workspace, { workspace: parent }), "move");

				await move?.archiveWorkspace({ workspace: session, archived }, ctx);
			});
			assert.deepEqual(await inbox(host), []);
		}

		await host.show("archived");
		const again = await onlyQuestion(host);

		assert.notEqual(again.request, request);
		await host.asOwner(async (ctx) =>
			(await ctx.get(Request, { request: again.request })).answer?.({ answer: { text: "this one" } }, ctx),
		);
		assert.equal(
			(
				await eventually(
					() => host.show("archived"),
					({ run }) => run.state === "completed",
				)
			).run.result,
			"this one",
		);
	}));

it("still shows a run when the process of its session ends before the answer", () =>
	onRoam(async (host) => {
		const command = "while [ ! -e go ]; do sleep 0.05; done; echo over";

		await host.start(inline(host, "cut", `return sh(${JSON.stringify(command)});`));
		const shown = host.show("cut", 60_000);

		shown.catch(() => undefined);
		// Its answer comes once the first call is on its way too.
		await host.show("cut");
		await host.restart();
		await writeFile(join(host.cwd, "go"), "");
		assert.equal((await shown).run.result, "over");
	}));

it("keeps the verbs of a session for the server", () =>
	onRoam(async (host) => {
		await host.start(inline(host, "sleeps", "await sleep(3600000);"));
		const session = await onlySession(host);

		await assert.rejects(
			host.asOwner(async (ctx) => (await ctx.get(SessionRuns, { session })).show({ key: "sleeps" }, ctx)),
			/only the server/,
		);
	}));

it("reads the workflows of the project and of the kit", () =>
	onRoam(async (host) => {
		await mkdir(join(host.cwd, ".workflows", "scripts"), { recursive: true });
		await writeFile(
			join(host.cwd, ".workflows", "scripts", "hello.js"),
			`return (await prompts.judge({ item: "x" })).includes("x");`,
		);
		await host.start({ key: "hello", workflow: "hello", cwd: host.cwd });
		assert.equal((await host.show("hello", 60_000)).run.result, true);
	}));

it("says no more that a run waits once its question was answered or declined", () =>
	onRoam(async (host) => {
		for (const settle of ["answer", "decline"] as const) {
			const key = `settled-${settle}`;

			await host.start(inline(host, key, `return input("Which one?").catch(() => "none");`));
			const { request } = await onlyQuestion(host);

			await host.asOwner(async (ctx) => {
				const held = await ctx.get(Request, { request });

				await (settle === "answer" ? held.answer?.({ answer: { text: "this one" } }, ctx) : held.decline?.({}, ctx));
			});
			await host.show(key, 60_000);
			const view = await host.asOwner(async (ctx) => (await ctx.get(Request, { request })).read?.({}, ctx));

			assert.notEqual(view?.outcome ?? null, null);
			assert.doesNotMatch(`${view?.why} ${view?.description}`, /wait/i);
			assert.equal(view?.type, RunQuestion.name);
		}
	}));

// `pi-roam plugin check` only reads the files, and the page stand-ins run in Node, where a Node builtin works.
it("builds for every host, the page of a browser too", () =>
	onRoam(async ({ server }) => {
		await server.apply(context);
		assert.deepEqual(server.errors, []);
	}));
