import { describe, expect, vi } from "vite-plus/test";
import { request } from "../../../packages/harness/client/client.ts";
import { untilState } from "../../../packages/harness/test/helpers.ts";
import { TASK, ANSWER, spawnChild, HELLO, sendHello, fromAnswer } from "./kid.ts";
import { onPi, QUIET_MS, sleep, untilAnswers } from "./pi-session.ts";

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

	onPi("say that a child whose turn was aborted was stopped", async (pi) => {
		pi.holdChild(TASK);
		const handle = await spawnChild(pi);

		await untilState(handle, "busy");
		await request({ type: "abort", handle }, { start: false });
		await untilAnswers(pi, 1);

		expect(pi.answers()[0]).toMatch(/^subagent .* was stopped\n/);
		expect(pi.answers()[0]).not.toContain("finished");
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
});

describe("a message of another agent", () => {
	onPi("comes once, and starts a turn", async (pi) => {
		await sendHello(pi);
		await untilAnswers(pi, 1);
		await sleep(QUIET_MS);

		expect(pi.answers()).toEqual([HELLO]);
		expect(pi.timeline).toContain(`assistant:Got: ${HELLO}`);
	});

	onPi("comes once into the run of the session that works", async (pi) => {
		const release = pi.holdSession("Busy");
		const run = pi.session.prompt("Busy");

		await vi.waitFor(() => expect(pi.timeline).toContain("user:Busy"));
		await sendHello(pi);
		await sleep(QUIET_MS);
		release();
		await run;
		await sleep(QUIET_MS);

		expect(pi.timeline.slice(pi.timeline.indexOf("user:Busy"))).toEqual([
			"user:Busy",
			"assistant:Got: Busy",
			`custom:subagent-answer:${HELLO}`,
			`assistant:Got: ${HELLO}`,
			"settled",
		]);
	});
});
