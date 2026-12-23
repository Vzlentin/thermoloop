// The start of a host by a client that finds none.
import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { connect, request } from "../client/client.ts";
import { statePaths } from "../protocol/paths.ts";
import { root, setUp, startHostProcess, tearDown, until } from "./helpers.ts";

beforeAll(setUp);

afterAll(tearDown);

describe("a client that starts the host", () => {
	it("starts one host for two clients", async () => {
		const state = join(root, "state2");
		process.env.XDG_STATE_HOME = state;
		let pid: number | undefined;

		try {
			const clients = await Promise.all([startHostProcess(), startHostProcess()]);

			for (const client of clients) client.close();
			pid = clients[0].pid;
			expect(pid).toBeGreaterThan(0);
			expect(clients[1].pid).toBe(pid);
			expect(pid).not.toBe(process.pid);
			// The other started host finds the lock held and exits.
			const log = join(state, "pi-agents", "main", "host.log");
			await until(() => readFileSync(log, "utf8").includes("Another harness host runs"));
		} finally {
			process.env.XDG_STATE_HOME = join(root, "state");

			if (pid !== undefined) process.kill(pid, "SIGTERM");
		}

		await until(() => !existsSync(join(state, "pi-agents", "main", "host.sock")));
	});

	it("starts the host again when the started host found the lock held, as when the last host closes", async () => {
		const state = join(root, "state-restart");
		const dir = join(state, "pi-agents", "main");
		await mkdir(dir, { recursive: true });
		const lock = new DatabaseSync(join(dir, "lock.sqlite"));
		lock.exec("BEGIN EXCLUSIVE");
		process.env.XDG_STATE_HOME = state;
		let pid: number | undefined;

		try {
			const connecting = startHostProcess();
			const log = join(dir, "host.log");
			await until(() => existsSync(log) && readFileSync(log, "utf8").includes("Another harness host runs"));
			lock.close();
			const client = await connecting;
			client.close();
			pid = client.pid;
			expect(pid).toBeGreaterThan(0);
			// The host that listens is a later process than each one that found the lock held.
			const lines = readFileSync(log, "utf8").matchAll(/^Another harness host runs \(pid (\d+) exits\)$/gm);
			const exited = Array.from(lines, (line) => Number(line[1]));
			expect(exited.length).toBeGreaterThan(0);
			expect(exited).not.toContain(pid);
		} finally {
			process.env.XDG_STATE_HOME = join(root, "state");

			if (lock.isOpen) lock.close();

			if (pid !== undefined) process.kill(pid, "SIGTERM");
		}

		await until(() => !existsSync(join(dir, "host.sock")));
	});

	it("fails at once when the started host fails", async () => {
		process.env.XDG_STATE_HOME = join(root, "state-failed");
		// Node refuses the option before it runs the host, so the time does not count the start of a host.
		process.env.NODE_OPTIONS = "--no-such-option";
		const started = Date.now();

		try {
			await expect(connect({ start: true })).rejects.toThrow(
				`The harness host exited with code 9; see ${statePaths("main").log}`,
			);
			expect(Date.now() - started).toBeLessThan(8000);
		} finally {
			delete process.env.NODE_OPTIONS;
			process.env.XDG_STATE_HOME = join(root, "state");
		}
	});

	it("says that the host is still starting while it waits for the lock of its store", async () => {
		const state = join(root, "state-slow");
		const dir = join(state, "pi-agents", "main");
		await mkdir(dir, { recursive: true });
		const store = new DatabaseSync(join(dir, "durable.sqlite"));
		store.exec("BEGIN EXCLUSIVE");
		process.env.XDG_STATE_HOME = state;

		try {
			await expect(connect({ start: true })).rejects.toThrow(
				/^The harness host \(pid \d+\) is still starting: it can wait up to 60 s for the lock of durable\.sqlite\. Run the command again soon; see /,
			);
			store.close();

			const client = await vi.waitFor(
				async () => {
					const found = await connect({ start: false });

					if (found === undefined) throw new Error("no host yet");

					return found;
				},
				{ timeout: 30_000, interval: 100 },
			);

			client.close();
			process.kill(client.pid, "SIGTERM");
		} finally {
			process.env.XDG_STATE_HOME = join(root, "state");

			if (store.isOpen) store.close();
		}

		await until(() => !existsSync(join(dir, "host.sock")));
	});

	it("stops waiting for the host to start when the request aborts", async () => {
		const state = join(root, "state3");
		await mkdir(join(state, "pi-agents", "main"), { recursive: true });
		// With the lock held, the started host exits at once, and nothing ever listens.
		const lock = new DatabaseSync(join(state, "pi-agents", "main", "lock.sqlite"));
		lock.exec("BEGIN EXCLUSIVE");
		process.env.XDG_STATE_HOME = state;

		try {
			const signal = AbortSignal.timeout(200);
			await expect(request({ type: "list", caller: "cli" }, { start: true, signal })).rejects.toMatchObject({
				name: "TimeoutError",
			});
			// The lock stays held until the started host has found it held and exited.
			const log = join(state, "pi-agents", "main", "host.log");
			await until(() => existsSync(log) && readFileSync(log, "utf8").includes("Another harness host runs"));
		} finally {
			process.env.XDG_STATE_HOME = join(root, "state");
			lock.close();
		}
	});
});
