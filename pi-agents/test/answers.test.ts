import { fileURLToPath } from "node:url";
import { describe, expect } from "vite-plus/test";
import { request } from "../../harness/client/client.ts";
import { untilState } from "../../harness/test/helpers.ts";
import { onPi, type PiSession, QUIET_MS, sleep, spawnedHandle, untilAnswers } from "./pi-session.ts";

/** The prompt that the child gets for the task `Work`. */
const TASK = "Task:\nWork";

/** The answer of the child. */
const ANSWER = `Answer to ${TASK}`;

/** An extension that takes 1.5 s over each message of the user before the run starts. */
const SLOW_INPUT = fileURLToPath(new URL("fixtures/slow-input.ts", import.meta.url));

/** Spawns a child with the task `Work` through the model of the session, and gives its handle. */
async function spawnChild(pi: PiSession): Promise<string> {
	return spawnedHandle(await pi.call({ action: "spawn", name: "kid", prompts: ["Work"] }));
}

/** The events of the timeline of `pi` from the answer on. */
function fromAnswer(pi: PiSession): string[] {
	return pi.timeline.slice(pi.timeline.findIndex((event) => event.startsWith("custom:subagent-answer:")));
}

describe("the answers of the children", () => {
	onPi("come once, as a message that starts a turn", async (pi) => {
		await spawnChild(pi);
		await untilAnswers(pi, 1);

		expect(pi.answers()[0]).toContain(ANSWER);
		expect(fromAnswer(pi).filter((event) => event !== "start")).toEqual([
			`custom:subagent-answer:${pi.answers()[0]}`,
			expect.stringMatching(/^assistant:Got: /),
			"settled",
		]);

		await sleep(QUIET_MS);
		expect(pi.answers()).toHaveLength(1);
	});

	onPi("come once over a reload of the extension", async (pi) => {
		const release = pi.holdChild(TASK);

		await spawnChild(pi);
		await pi.session.reload();
		release();
		await untilAnswers(pi, 1);
		await pi.session.reload();
		await sleep(QUIET_MS);

		expect(pi.answers()).toEqual([expect.stringContaining(ANSWER)]);
	});

	onPi("come once over a SIGKILL and a restart of the host", async (pi) => {
		const release = pi.holdChild(TASK);

		await spawnChild(pi);
		await pi.kill();
		await pi.restart();
		release();
		await untilAnswers(pi, 1);
		await pi.kill();
		await pi.restart();
		await sleep(QUIET_MS);

		expect(pi.answers()).toEqual([expect.stringContaining(ANSWER)]);
	});

	onPi("come when a reload finds no host, because a session that spawned starts it", async (pi) => {
		const release = pi.holdChild(TASK);

		await spawnChild(pi);
		await pi.kill();
		await pi.session.reload();
		release();
		await untilAnswers(pi, 1);

		expect(pi.answers()).toEqual([expect.stringContaining(ANSWER)]);
	});

	onPi("come after the run of the session settles", async (pi) => {
		const releaseChild = pi.holdChild(TASK);
		const handle = await spawnChild(pi);
		const releaseSession = pi.holdSession("Busy");
		const run = pi.session.prompt("Busy");

		releaseChild();
		await untilState(handle, "idle");
		await sleep(QUIET_MS);
		releaseSession();
		await run;
		await untilAnswers(pi, 1);

		const busy = pi.timeline.indexOf("assistant:Got: Busy");
		const answer = pi.timeline.findIndex((event) => event.startsWith("custom:subagent-answer:"));

		expect(busy).toBeGreaterThan(-1);
		expect(pi.timeline.slice(busy + 1, answer)).toContain("settled");
	});

	onPi("come after the run of the session settles, also when the host thinks that the session is idle", async (pi) => {
		const releaseChild = pi.holdChild(TASK);
		const handle = await spawnChild(pi);
		const releaseSession = pi.holdSession("Busy");
		const run = pi.session.prompt("Busy");

		// The reply of the host crosses the `busy` request of the run.
		await sleep(QUIET_MS);
		await request({ type: "busy", caller: pi.session.sessionManager.getSessionId(), busy: false }, { start: false });
		releaseChild();
		await untilState(handle, "idle");
		await sleep(QUIET_MS);
		releaseSession();
		await run;
		await untilAnswers(pi, 1);

		const busy = pi.timeline.indexOf("assistant:Got: Busy");
		const answer = pi.timeline.findIndex((event) => event.startsWith("custom:subagent-answer:"));

		expect(busy).toBeGreaterThan(-1);
		expect(pi.timeline.slice(busy + 1, answer)).toContain("settled");
	});

	onPi("wait while the editor holds text, until it is empty", async (pi) => {
		const release = pi.holdChild(TASK);
		const handle = await spawnChild(pi);
		const before = pi.timeline.length;

		pi.ui.type("A draft");
		release();
		await untilState(handle, "idle");
		await sleep(QUIET_MS);

		expect(pi.timeline.slice(before)).toEqual([]);

		pi.ui.type("");
		await untilAnswers(pi, 1);
		await sleep(QUIET_MS);
		expect(pi.answers()).toHaveLength(1);
	});

	onPi("wait while the editor holds text, until the user submits", async (pi) => {
		const release = pi.holdChild(TASK);
		const handle = await spawnChild(pi);
		const before = pi.timeline.length;

		pi.ui.type("My message");
		release();
		await untilState(handle, "idle");
		await sleep(QUIET_MS);

		expect(pi.timeline.slice(before)).toEqual([]);

		await pi.ui.submit();
		await untilAnswers(pi, 1);
		await sleep(QUIET_MS);

		const events = pi.timeline.slice(before);

		expect(pi.answers()).toHaveLength(1);
		expect(events.indexOf("user:My message")).toBeGreaterThan(-1);
		expect(events.indexOf("user:My message")).toBeLessThan(
			events.findIndex((event) => event.startsWith("custom:subagent-answer:")),
		);
	});

	onPi(
		"wait after a submit until the run of the user starts",
		async (pi) => {
			const release = pi.holdChild(TASK);
			const handle = await spawnChild(pi);
			const before = pi.timeline.length;

			pi.ui.type("My message");
			release();
			await untilState(handle, "idle");
			await sleep(QUIET_MS);
			await pi.ui.submit();
			await untilAnswers(pi, 1);

			const events = pi.timeline.slice(before);

			expect(events.indexOf("user:My message")).toBeGreaterThan(-1);
			expect(events.indexOf("user:My message")).toBeLessThan(
				events.findIndex((event) => event.startsWith("custom:subagent-answer:")),
			);
		},
		{ extensions: [SLOW_INPUT] },
	);
});
