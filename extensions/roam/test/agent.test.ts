// The agent tool: turns that a kill or a stop cuts off, and the answers of later turns.
import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { uuidv7, withTicks } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import type { ModelAnswer } from "./fake-model/contract.ts";
import { eventually, onRoam, type RoamHost } from "./roam-host.ts";

const VERDICT = `{ type: "object", required: ["verdict"], properties: { verdict: { enum: ["PASS", "FAIL"] } } }`;

const inline = ({ cwd }: RoamHost, key: string, script: string) => ({ key, workflow: "test", script, cwd });

/** The result of a run that must complete. */
async function resultOf(host: RoamHost, key: string): Promise<unknown> {
	const { run } = await host.show(key, 60_000);

	assert.equal(run.state, "completed", String(run.error));

	return run.result;
}

/** Answers the turns in their order, and gives the prompts that came. */
function inOrder(host: RoamHost, answers: readonly (ModelAnswer | Promise<ModelAnswer>)[]): string[] {
	const prompts: string[] = [];

	host.turns(({ prompt }) => answers[prompts.push(prompt) - 1] ?? { fail: "one turn too many" });

	return prompts;
}

const never = new Promise<never>(() => {});

it("goes on with the agent of a first turn and of a later turn that a kill cut off", () =>
	onRoam(async (host) => {
		const prompts = inOrder(host, [never, { text: "one" }, never, { text: "two" }]);

		await host.start(
			inline(host, "cut", `const s = session("builder"); return [await s.ask("first"), await s.ask("second")];`),
		);

		for (const seen of [1, 3]) {
			await eventually(
				async () => prompts.length,
				(count) => count === seen,
			);
			await eventually(
				() => host.show("cut"),
				({ steps }) => steps.at(-1)?.conversation !== undefined,
			);
			await host.restart();
		}

		assert.deepEqual(await resultOf(host, "cut"), ["one", "two"]);
		assert.equal(prompts.length, 4);
		const conversations = (await host.show("cut")).steps.map(({ conversation }) => conversation);

		assert.equal(new Set(conversations).size, 1);
	}));

it("takes the answer to its own prompt when a person wrote to an agent that a kill cut off", () =>
	onRoam(async (host) => {
		const turn = Promise.withResolvers<ModelAnswer>();
		const prompts = inOrder(host, [never, turn.promise, { text: "to the person" }]);

		const isAt = (count: number) =>
			eventually(
				async () => prompts.length,
				(now) => now === count,
			);

		await host.start(inline(host, "written", `return agent("first");`));
		await isAt(1);
		await host.restart();
		await isAt(2);
		const [session] = await host.sessions();
		const { steps } = await host.show("written");

		assert.ok(session);
		await host.asOwner(async (ctx) => {
			const conversation = steps[0]?.conversation as ConversationKey;
			const send = withTicks(await ctx.get(AgentConversation, { session, conversation }), "send");

			await send?.submit({ parts: ["And you?"], whenBusy: "followUp", requestId: uuidv7() }, ctx);
		});
		turn.resolve({ text: "one" });

		assert.equal(await resultOf(host, "written"), "one");
		await isAt(3);
		assert.match(prompts[2] ?? "", /And you\?/);
	}));

it("stops the agent of a run that stops", () =>
	onRoam(async (host) => {
		const turn = Promise.withResolvers<ModelAnswer>();
		const prompts = inOrder(host, [turn.promise]);

		await host.start(inline(host, "stopped", `return agent("long");`));
		await eventually(
			async () => prompts.length,
			(count) => count === 1,
		);
		assert.equal((await host.stop("stopped")).state, "stopped");
		// A session with an agent that works keeps its process.
		await eventually(host.sessions, (sessions) => sessions.length === 0);
		turn.resolve({ text: "late" });
		assert.equal(prompts.length, 1);
	}));

it("leaves no agent at work when the stop comes while the agent starts", () =>
	onRoam(async (host) => {
		host.turns(() => never);

		for (const wait of [100, 130, 150, 170, 200]) {
			const key = `early-${wait}`;

			await host.start(inline(host, key, `return agent("long");`));
			await delay(wait);
			await host.stop(key);
			await eventually(host.sessions, (sessions) => sessions.length === 0);
		}
	}));

it("takes an answer that matches a schema from a later turn, and refuses one that does not", () =>
	onRoam(async (host) => {
		inOrder(host, [{ text: "looked" }, { text: '```json\n{ "verdict": "PASS" }\n```' }, { text: "I say PASS" }]);

		await host.start(
			inline(
				host,
				"later",
				`const s = session("judge"); await s.ask("look");
return [await s.ask("judge", { schema: ${VERDICT} }), await s.ask("again", { schema: ${VERDICT}, settle: true })];`,
			),
		);
		const [verdict, refused] = (await resultOf(host, "later")) as [unknown, { error: string }];

		assert.deepEqual(verdict, { verdict: "PASS" });
		assert.match(refused.error, /does not match the schema: it is not JSON/);
	}));

it("takes the reply of an agent again, and a value that is no object", () =>
	onRoam(async (host) => {
		inOrder(host, [
			{ result: { verdict: "FAIL" } },
			{ result: { verdict: "PASS" } },
			{ text: "words" },
			{ result: { answer: [1, 2] } },
		]);

		await host.start(
			inline(
				host,
				"replies",
				`const s = session("judge"); const ask = () => s.ask("judge", { schema: ${VERDICT} });
return [await ask(), await ask(), await s.ask("why"), await agent("count", { schema: { type: "array", items: { type: "number" } } })];`,
			),
		);
		assert.deepEqual(await resultOf(host, "replies"), [{ verdict: "FAIL" }, { verdict: "PASS" }, "words", [1, 2]]);
	}));

it("names what is wrong with the model of an agent", () =>
	onRoam(async (host) => {
		const asked = async (options: string) => {
			await host.start(inline(host, options, `return (await agent("x", { ...${options}, settle: true })).error;`));

			return String(await resultOf(host, options));
		};

		assert.match(await asked(`{ model: "acme/m" }`), /no model provider acme for acme\/m: this session may use faux/);
		assert.match(await asked(`{ model: "faux/m" }`), /model provider faux does not offer the model m/);
		assert.match(await asked(`{ thinking: "wild" }`), /no thinking level wild: use one of off, /);
	}));
