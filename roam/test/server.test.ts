// The server part, through the doors that people and agents have.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	idOf,
	Request,
	RequestInbox,
	type SessionId,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/p4/v1";
import { Project } from "@earendil-works/p4/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/p4/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/p4/v1/sessions";
import { SessionRuns } from "../contract.ts";
import type { RootCtx } from "../principal.ts";
import { eventually, onRoam, type RoamHost } from "./roam-host.ts";

const TOOLS = "tools.vzlentin__thermoloop__workflows";

/** A project of the owner, whose sessions work in the folder of the test. */
async function makeProject({ server, owner, pi, cwd }: RoamHost): Promise<WorkspaceId> {
	return server.host.root(async (ctx) => {
		const by = { kind: "person", person: owner.person } as const;
		const asked = { workspace: pi, name: "Home", input: { folder: cwd }, by };

		return (await makeWorkspace(await ctx.get(Things, {}), Project, asked, ctx)).workspace;
	}, context);
}

async function makeSession({ server, owner, model }: RoamHost, workspace: WorkspaceId): Promise<SessionId> {
	return server.host.root(async (ctx) => {
		const by = { kind: "person", person: owner.person } as const;
		const asked = { workspace, name: "Chat", input: { model }, by };

		return sessionOf((await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, asked, ctx)).workspace);
	}, context);
}

/** The names of the sessions right below a place. */
async function sessionsIn({ asOwner }: RoamHost, workspace: WorkspaceId): Promise<string[]> {
	return asOwner(async (ctx) => {
		const place = await ctx.get(Workspace, { workspace });
		const { rows } = await until(place.children, () => true, ctx);

		return rows.map(({ name }) => name);
	});
}

/** The main conversation of a session, as the owner has it. */
async function mainOf(session: SessionId, ctx: RootCtx) {
	const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
	const [row] = (await until(things.list, ({ rows }) => rows.length > 0, ctx)).rows;

	assert.ok(row);
	const thing = idOf(AgentKind, row);

	assert.ok(thing);
	const agent = await ctx.get(AgentKind.contract, { workspace: session, thing });
	const main = await until(agent.main, (key) => key !== null, ctx);

	assert.ok(main);

	return ctx.get(AgentConversation, { session, conversation: main });
}

/** The kinds of the entries in the main conversation of a session. */
async function kindsIn({ asOwner }: RoamHost, session: SessionId): Promise<string[]> {
	return asOwner(async (ctx) => {
		const read = withTicks(await mainOf(session, ctx), "read");
		const { items } = (await read?.entries({ limit: 20, order: "descending" }, ctx)) ?? { items: [] };

		return items.map((entry) => (entry as { kind: string }).kind);
	});
}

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
		assert.deepEqual((await sessionsIn(host, project)).sort(), ["Chat", "test: one"]);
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

		await host.asOwner(async (ctx) => {
			const place = await ctx.get(Workspace, { workspace: host.pi });
			const { rows } = await until(place.children, () => true, ctx);
			const old = rows.find(({ name }) => name === "test: old");

			assert.ok(old);
			await withTicks(place, "move")?.removeWorkspace({ workspace: old.workspace }, ctx);
		});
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
		const session = await onlySession(host);

		for (const archived of [true, false]) {
			await host.asOwner(async (ctx) => {
				const move = withTicks(await ctx.get(Workspace, { workspace: host.pi }), "move");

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

it("lets an agent start a run on its model and read the result", () =>
	onRoam(async (host) => {
		const project = await makeProject(host);
		const chat = await makeSession(host, project);
		const prompts: string[] = [];
		const request = inline(host, "from-agent", `return "THE " + await agent("say hello");`);

		host.turns(({ prompt, model }) => {
			prompts.push(prompt);

			if (prompt.includes("Go.")) {
				return {
					script: `await ${TOOLS}__start(${JSON.stringify(request)});
return (await ${TOOLS}__show({ key: "from-agent", wait: 60000 })).run.result;`,
				};
			}

			return { text: prompt.includes("say hello") ? `HELLO of ${model}` : "Done." };
		});

		await host.asOwner(async (ctx) => {
			const send = withTicks(await mainOf(chat, ctx), "send");

			await send?.submit({ parts: ["Go."], whenBusy: "steer", requestId: uuidv7() }, ctx);
		});
		await eventually(
			async () => prompts,
			(seen) => seen.length === 3,
		);

		assert.match(prompts[2] ?? "", /THE HELLO of faux\/faux-1/);
		assert.deepEqual((await sessionsIn(host, project)).sort(), ["Chat", "test: from-agent"]);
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
