import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { Host } from "../host/run.ts";
import { cli, handleOf, openWatch, setUp, startHost, tearDown, until } from "./helpers.ts";

let host: Host | undefined;

beforeAll(async () => {
	await setUp();
	host = await startHost();
});

afterAll(async () => {
	await host?.close();
	await tearDown();
});

describe("watch", () => {
	it("gives a line with the state ended after a stop, keeps the watch open, and gives the resume of a send", async () => {
		const handle = handleOf(await cli(["spawn", "--name", "watched", "--prompt", "Watch the stop"]));
		await cli(["wait", handle]);
		const watched = await openWatch({ kind: "child", handle });
		let closed = false;
		void watched.ended.then(() => (closed = true));

		try {
			expect((await cli(["stop", handle])).code).toBe(0);
			await until(() => watched.lines.some((line) => line.child.state === "ended"));

			expect((await cli(["send", handle, "Resume the watched"])).stdout).toBe(`Prompted watched (${handle})\n`);
			const ended = () => watched.lines.findIndex((line) => line.child.state === "ended");
			await until(() => watched.lines.slice(ended() + 1).some((line) => line.child.state === "idle"));

			const changes = watched.lines.map((line) => JSON.stringify(line.change));
			expect(changes.some((change) => change.includes("Answer to Resume the watched"))).toBe(true);
			expect(closed).toBe(false);
		} finally {
			watched.client.close();
		}
	});
});
