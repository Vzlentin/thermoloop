// What the chat whose agent started a run hears of it, and the agents that start and answer runs.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, ChordError, type SessionId } from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import type { RunView } from "../../../packages/workflows/verbs.ts";
import { RunEntry, Runs } from "../contract.ts";
import { tell } from "../server/news.ts";
import { countIn, entriesIn, go, kindsIn, makeProject, makeSession, TOOLS, withoutBash } from "./chats.ts";
import { sessionsIn } from "./doors.ts";
import { eventually, onRoam, type RoamHost } from "./roam-host.ts";

const inline = ({ cwd }: RoamHost, key: string, script: string) => ({ key, workflow: "test", script, cwd });

const END = [{ what: "end" }] as const;

/** A run that ended with THE NEWS, in the session `session`. */
const ended = (session: SessionId) => {
	const run: RunView = {
		key: "told",
		workflow: "test",
		title: "A run",
		folder: "/work",
		cwd: "/work",
		state: "completed",
		startedAt: 1,
		endedAt: 2,
		result: "THE NEWS",
	};

	return { session, run };
};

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

		await withoutBash(host, chat);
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
		const { session, run } = ended(chat);

		host.turns(({ prompt }) => {
			prompts.push(prompt);

			return { text: "Noted." };
		});
		const runtime = await host.server.host.registry(ServerRuntime, context);

		// What a crash between the message and the write of the run sends again.
		await tell(runtime, chat, session, run, END, context);
		await tell(runtime, chat, session, run, END, context);
		await eventually(host.idle, (idle) => idle);
		assert.equal(await countIn(host, chat, "THE NEWS"), 1);
		assert.equal(prompts.filter((prompt) => prompt.includes("THE NEWS")).length, 1);
	}));

it("sends a message again, and places it once, when the link to the chat closes before the answer", () =>
	onRoam(async (host) => {
		const chat = await makeSession(host, await makeProject(host));
		const { session, run } = ended(chat);
		const { host: server } = (await host.server.host.registry(ServerRuntime, context)).value;
		let sent = 0;

		host.turns(() => ({ text: "Noted." }));

		const root: typeof server.root = async (...args) => {
			const answer = await server.root(...args);

			if (++sent === 1) throw new ChordError({ code: "unavailable", message: "the link closed" });

			return answer;
		};

		const cut = { value: { host: Object.assign(Object.create(server), { root }) } };

		await tell(cut, chat, session, run, END, context);
		await eventually(host.idle, (idle) => idle);
		assert.equal(sent, 2);
		assert.equal(await countIn(host, chat, "THE NEWS"), 1);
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

		const shown = (await entriesIn(host, chat)).flatMap((entry) => {
			const { kind, data } = entry as { kind: string; data: { key: string } };

			return kind === RunEntry.kind ? [data.key] : [];
		});

		assert.deepEqual(shown, ["shown"]);
	}));
