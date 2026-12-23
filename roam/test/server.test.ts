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
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { CodemodeKind } from "@earendil-works/pi-roam/v1/harness";
import { makeThing, makeWorkspace, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { CodingToolsKind } from "@earendil-works/pi-roam/v1/tools";
import { RunEntry, RunQuestion, Runs, SessionRuns } from "../contract.ts";
import { tell } from "../news.ts";
import type { RootCtx } from "../principal.ts";
import { RunStore } from "../store.ts";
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

/** The newest entries of the main conversation of a session, newest first. */
async function entriesIn({ asOwner }: RoamHost, session: SessionId): Promise<unknown[]> {
	return asOwner(async (ctx) => {
		const read = withTicks(await mainOf(session, ctx), "read");

		return ((await read?.entries({ limit: 20, order: "descending" }, ctx)) ?? { items: [] }).items;
	});
}

/** The kinds of the entries in the main conversation of a session. */
async function kindsIn(host: RoamHost, session: SessionId): Promise<string[]> {
	return (await entriesIn(host, session)).map((entry) => (entry as { kind: string }).kind);
}

/** How many of the newest entries of the main conversation of a session contain `text`. */
async function countIn(host: RoamHost, session: SessionId, text: string): Promise<number> {
	return (await entriesIn(host, session)).filter((entry) => JSON.stringify(entry).includes(text)).length;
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

/** Sends the main agent of a session to work, as the owner. The model of the test answers "Go.". */
async function go({ asOwner }: RoamHost, session: SessionId): Promise<void> {
	await asOwner(async (ctx) => {
		const send = withTicks(await mainOf(session, ctx), "send");

		await send?.submit({ parts: ["Go."], whenBusy: "steer", requestId: uuidv7() }, ctx);
	});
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

		await host.asOwner(async (ctx) => {
			const place = await ctx.get(Workspace, { workspace: host.pi });
			const { rows } = await until(place.children, () => true, ctx);
			const old = rows.find(({ name }) => name === "test");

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

		await go(host, chat);
		// The message of the end of the run also comes to the chat: the result here is the one of the script.
		const [read] = await eventually(
			async () => prompts.filter((prompt) => prompt.includes("Script completed")),
			(found) => found.length === 1,
		);

		assert.match(read ?? "", /THE HELLO of faux\/faux-1/);
		assert.deepEqual((await sessionsIn(host, project)).sort(), ["Chat", "test"]);
	}));

it("takes the answer of an agent outside a run, and of no agent of the run or of a run above or below it", () =>
	onRoam(async (host) => {
		const chat = await makeSession(host, await makeProject(host));

		const answer = (key: string) => `const { run } = await ${TOOLS}__show({ key: "${key}", wait: 60000 });
return await ${TOOLS}__answer({ key: "${key}", question: run.question.id, text: "yes" }).then(() => "TAKEN", String);`;

		const outer = `const asked = input("May I merge?");
const inside = [await agent("answer the outer"), await agent("answer the inner"), await agent("start the helper")];
return [...inside, await asked];`;

		const inner = inline(host, "inner", `return input("May I merge?");`);
		const helper = inline(host, "helper", `return agent("answer from below");`);

		host.turns(({ prompt }) => {
			if (["Go.", "answer the outer", "answer from below"].some((asked) => prompt.includes(asked))) {
				return { script: answer("outer") };
			}

			if (prompt.includes("answer the inner")) {
				return { script: `await ${TOOLS}__start(${JSON.stringify(inner)});\n${answer("inner")}` };
			}

			if (prompt.includes("start the helper")) {
				return {
					script: `await ${TOOLS}__start(${JSON.stringify(helper)});
return (await ${TOOLS}__show({ key: "helper", wait: 60000 })).run.result;`,
				};
			}

			return { text: prompt };
		});
		await host.start(inline(host, "outer", outer), chat);
		await eventually(
			() => host.show("outer"),
			({ steps }) => steps.filter(({ kind, state }) => kind === "agent" && state === "done").length === 3,
		);
		await go(host, chat);
		const { run } = await eventually(
			() => host.show("outer"),
			(detail) => detail.run.state !== "waiting" && detail.run.state !== "running",
		);

		const [own, below, above, merge] = run.result as string[];

		assert.match(own ?? "", /an agent of the run cannot answer it/);
		assert.match(below ?? "", /an agent of the run cannot answer it/);
		assert.match(above ?? "", /an agent of the run cannot answer it/);
		assert.equal(merge, "yes");
		assert.equal((await host.show("inner")).run.state, "waiting");
	}));

it("lets an agent start a run only where it has a shell itself", () =>
	onRoam(async (host) => {
		const project = await makeProject(host);
		const chat = await makeSession(host, project);
		const prompts: string[] = [];
		const request = inline(host, "power", `return ok("echo ran");`);

		await host.server.host.root(async (ctx) => {
			const by = { kind: "person", person: host.owner.person } as const;
			const off = { workspace: chat, name: "Coding tools", input: { disabled: ["bash" as const] }, by };

			await makeThing(await ctx.get(Things, {}), CodingToolsKind, off, ctx);
		}, context);
		host.turns(({ prompt }) => {
			prompts.push(prompt);

			return prompt.includes("Go.")
				? { script: `return await ${TOOLS}__start(${JSON.stringify(request)}).then(() => "STARTED", String);` }
				: { text: "Done." };
		});
		await go(host, chat);
		await eventually(
			async () => prompts.length,
			(count) => count === 2,
		);

		assert.match(prompts[1] ?? "", /you have no bash on that machine/);
		assert.deepEqual(await sessionsIn(host, project), ["Chat"]);

		const onAnotherMachine = host.server.host.root(
			async (ctx) => (await ctx.get(Runs, { workspace: chat })).start({ request, shell: "another-machine" }, ctx),
			context,
			{ principal: { kind: "worker", session: chat } },
		);

		await assert.rejects(onAnotherMachine, /you have no bash on that machine/);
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

it("brings the question and the end of a run to the chat whose agent started it, once each, also over a restart", () =>
	onRoam(async (host) => {
		const chat = await makeSession(host, await makeProject(host));
		const prompts: string[] = [];
		// The script builds its question and its result, so that the start in the chat does not contain them.
		const request = inline(
			host,
			"comes-back",
			`const colour = await input("Which " + "colour?"); return "THE " + colour;`,
		);
		const question = "Which colour?";
		const result = "THE blue";

		host.turns(({ prompt }) => {
			prompts.push(prompt);

			return prompt.includes("Go.")
				? { script: `await ${TOOLS}__start(${JSON.stringify(request)}); return "STARTED";` }
				: { text: "Noted." };
		});
		await go(host, chat);
		const [asked] = await eventually(
			async () => prompts.filter((prompt) => prompt.includes(question)),
			(found) => found.length === 1,
		);

		assert.match(asked ?? "", /comes-back/);
		assert.match(asked ?? "", /\banswer\b/i, "the message says how to answer");
		const { run } = await host.show("comes-back");

		await host.answer("comes-back", run.question?.id ?? 0, "blue");
		await eventually(
			async () => prompts.filter((prompt) => prompt.includes(result)),
			(found) => found.length === 1,
		);

		await host.restartServer();
		await host.restart();
		await eventually(host.idle, (idle) => idle);
		await host.show("comes-back");
		await eventually(host.idle, (idle) => idle);

		assert.equal(prompts.filter((prompt) => prompt.includes(question)).length, 1, "one turn for the question");
		assert.equal(prompts.filter((prompt) => prompt.includes(result)).length, 1, "one turn for the end");
		assert.equal(await countIn(host, chat, question), 1, "one message for the question");
		assert.equal(await countIn(host, chat, result), 1, "one message for the end");
	}));

it("sends no message to any session for a run that a person starts", () =>
	onRoam(async (host) => {
		const chat = await makeSession(host, await makeProject(host));
		const prompts: string[] = [];

		host.turns(({ prompt }) => {
			prompts.push(prompt);

			return { text: "Noted." };
		});

		for (const [key, from] of [
			["from-pi", host.pi],
			["from-chat", chat],
		] as const) {
			await host.start(inline(host, key, `return "THE " + await input("Which one?");`), from);
			const { run } = await eventually(
				() => host.show(key),
				(detail) => detail.run.state === "waiting",
			);

			await host.answer(key, run.question?.id ?? 0, "this one");
			assert.equal((await host.show(key, 60_000)).run.result, "THE this one");
		}

		await eventually(host.idle, (idle) => idle);
		assert.deepEqual(prompts, []);
		const kinds = await kindsIn(host, chat);

		assert.ok(!kinds.includes("pi.assistant"), "the chat took a turn");
		assert.ok(!kinds.includes(RunEntry.kind), "the chat shows the run");
	}));

it("sends no message for a run that an agent of a run starts", () =>
	onRoam(async (host) => {
		const prompts: string[] = [];
		const inner = inline(host, "inner", `return "INNER " + await input("Which one?");`);

		host.turns(({ prompt }) => {
			prompts.push(prompt);

			return prompt.includes("start the inner")
				? { script: `await ${TOOLS}__start(${JSON.stringify(inner)}); return "STARTED";` }
				: { text: "Noted." };
		});
		await host.start(inline(host, "outer", `await agent("start the inner"); return "OUTER";`));
		const asked = await eventually(
			() => host.show("inner").catch(() => undefined),
			(detail) => detail?.run.state === "waiting",
		);

		await host.answer("inner", asked?.run.question?.id ?? 0, "this one");
		assert.equal((await host.show("inner", 60_000)).run.result, "INNER this one");
		assert.equal((await host.show("outer", 60_000)).run.result, "OUTER");
		await eventually(host.idle, (idle) => idle);
		assert.deepEqual(
			prompts.filter((prompt) => prompt.includes("Workflow run inner")),
			[],
		);
	}));

it("places a message once when the server sends it again", () =>
	onRoam(async (host) => {
		const chat = await makeSession(host, await makeProject(host));
		const prompts: string[] = [];
		const news = [{ id: "thermoloop:again", text: "THE NEWS", shown: { title: "A run", what: "end" } }] as const;

		host.turns(({ prompt }) => {
			prompts.push(prompt);

			return { text: "Noted." };
		});
		const runtime = await host.server.host.registry(ServerRuntime, context);

		// What a crash between the message and the write of the run sends again.
		await host.server.host.root((ctx) => tell(runtime, chat, news, ctx), context);
		await host.server.host.root((ctx) => tell(runtime, chat, news, ctx), context);
		await eventually(host.idle, (idle) => idle);
		assert.equal(await countIn(host, chat, "THE NEWS"), 1);
		assert.equal(prompts.filter((prompt) => prompt.includes("THE NEWS")).length, 1);
	}));

it("shows the run in the main conversation of its session with one entry, also after a second start", () =>
	onRoam(async (host) => {
		const request = inline(host, "shown", "await sleep(3600000);");

		await host.start(request);
		const session = await onlySession(host);
		const isRun = (kinds: string[]) => kinds.filter((kind) => kind === RunEntry.kind).length;

		await eventually(
			() => kindsIn(host, session),
			(kinds) => isRun(kinds) > 0,
		);
		await host.start(request);
		await eventually(host.idle, (idle) => idle);
		assert.equal(isRun(await kindsIn(host, session)), 1);
	}));

it("shows a run once in the main conversation of the chat whose subagent started it", () =>
	onRoam(async (host) => {
		const chat = await makeSession(host, await makeProject(host));
		const prompts: string[] = [];
		const start = `await ${TOOLS}__start(${JSON.stringify(inline(host, "shown", "return 1;"))}); return "STARTED";`;

		host.turns(({ prompt }) => {
			prompts.push(prompt);

			if (prompt.includes("Go.")) {
				return {
					script: `await tools.pi__subagents__tools__spawn({ name: "helper", task: "start the run", wait: true });\n${start}`,
				};
			}

			return prompt.includes("start the run") ? { script: start } : { text: "Noted." };
		});
		await go(host, chat);
		await eventually(
			async () => prompts.filter((prompt) => prompt.includes("Script completed")),
			(found) => found.length === 2,
		);
		await host.show("shown", 60_000);
		await eventually(host.idle, (idle) => idle);
		const [session] = (await host.sessions()).filter((each) => each !== chat);

		const shown = (await entriesIn(host, chat)).flatMap((entry) => {
			const { kind, data } = entry as { kind: string; data: unknown };

			return kind === RunEntry.kind ? [data] : [];
		});

		assert.deepEqual(shown, [{ key: "shown", session }]);
	}));

it("tells the main agent of the session of a run about the run, and no other agent", () =>
	onRoam(async (host) => {
		const chat = await makeSession(host, host.pi);
		const systems = new Map<string, string>();
		const read = `return (await ${TOOLS}__show({ key: "known" })).run.result;`;
		const long = "x".repeat(5_000);

		host.turns(({ prompt, system }) => {
			const asked = ["Go.", "say hello", "Script completed"].find((text) => prompt.includes(text)) ?? prompt;

			systems.set(asked, system);

			return asked === "Go." ? { script: read } : { text: asked === "say hello" ? "HELLO" : prompt };
		});
		await host.start({
			...inline(host, "known", 'title("Fix the parser"); return "THE " + await agent("say hello");'),
			args: { item: "Read `3 km` as one number", long },
		});
		await host.show("known", 60_000);
		const [session] = (await host.sessions()).filter((each) => each !== chat);

		assert.ok(session);
		await go(host, session);
		await eventually(
			async () => systems.get("Script completed"),
			(system) => system !== undefined,
		);
		const known = systems.get("Go.") ?? "";

		for (const part of ["workflow run known of test: Fix the parser", "Read `3 km` as one number", host.cwd]) {
			assert.ok(known.includes(part), part);
		}

		assert.ok(!known.includes(long), "a long argument is cut");
		assert.ok(await countIn(host, session, "THE HELLO"), "the agent has the tools of the workflows");
		assert.ok(!systems.get("say hello")?.includes("workflow run known"), "an agent of the run");

		systems.clear();
		await go(host, chat);
		await eventually(
			async () => systems.get("Go."),
			(system) => system !== undefined,
		);
		assert.ok(!systems.get("Go.")?.includes("workflow run known"), "the agent of a chat");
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
