/** The idle exit of the host, with short idle times. */
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { type Host, runHost } from "../host/run.ts";
import { hostDir, MAIN_HOST } from "../protocol/hosts.ts";
import {
	called,
	gates,
	listenAnswers,
	models,
	setUp,
	spawnAs,
	stateOf,
	tearDown,
	until,
	untilState,
} from "./helpers.ts";

let host: Host | undefined;

/** Runs the main host with the idle time `idleExitMs`, and says when it closed. */
async function startIdleHost(idleExitMs: number): Promise<{ readonly closedAt: () => number | undefined }> {
	host = await runHost({ host: MAIN_HOST, cwd: hostDir(MAIN_HOST), models, idleExitMs });

	if (host === undefined) throw new Error("no host");
	let closedAt: number | undefined;
	void host.closed.then(() => (closedAt = Date.now()));

	return { closedAt: () => closedAt };
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

beforeAll(setUp);

afterAll(async () => {
	await host?.close();
	await tearDown();
});

describe("idle exit", () => {
	it("waits while the answer of a child waits for a connected Pi session that works", async () => {
		const { closedAt } = await startIdleHost(1000);
		const answers = listenAnswers("idle-busy-session");

		try {
			await answers.listener.busy(true);
			const { handle } = await spawnAs("idle-busy-session", "Task:\nIdle busy", { notify: true });
			await untilState(handle, "idle");
			await sleep(3000);
			expect(closedAt()).toBeUndefined();
			expect(answers.deliveries).toEqual([]);

			await answers.listener.busy(false);
			await until(() => answers.deliveries.length === 1);
			expect(answers.deliveries[0]).toMatchObject({ source: "child", handle });
			await until(() => closedAt() !== undefined);
		} finally {
			answers.listener.close();
		}
	});

	it("comes a full idle time after the end of a long turn", async () => {
		const idleExitMs = 2000;
		const { closedAt } = await startIdleHost(idleExitMs);
		const prompt = "Task:\nIdle long turn";
		gates.set(prompt, Promise.withResolvers());
		const { handle } = await spawnAs("cli", prompt, { notify: false });
		await until(() => called(prompt) === 1);
		// The turn is longer than the idle time, and ends just before a multiple of it.
		await sleep(idleExitMs * 1.7);
		expect(await stateOf(handle)).toBe("busy");
		await sleep(idleExitMs * 1.1);
		const endedAt = Date.now();
		gates.get(prompt)?.resolve();
		await until(() => closedAt() !== undefined);
		expect((closedAt() ?? 0) - endedAt).toBeGreaterThan(idleExitMs * 0.6);
	});
});
