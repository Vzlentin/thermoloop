import { describe, expect } from "vite-plus/test";
import { request } from "../../../packages/harness/client/client.ts";
import { untilState } from "../../../packages/harness/test/helpers.ts";
import { TASK, SLOW_INPUT, spawnChild } from "./kid.ts";
import { onPi, QUIET_MS, sleep, untilAnswers } from "./pi-session.ts";

describe("the answers of the children, while the session works or the user types", () => {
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
