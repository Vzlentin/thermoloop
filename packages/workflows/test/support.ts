import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { it } from "vite-plus/test";
import type { RunDetail } from "../verbs.ts";
import { type BareHost, openBareHost } from "./bare-host.ts";

/** A test on a bare host of its own, with `env` in its environment. It shares nothing, so it runs beside others. */
export function onHost(
	name: string,
	run: (host: BareHost) => Promise<void>,
	env?: Readonly<Record<string, string>>,
): void {
	it.concurrent(name, async () => {
		const host = await openBareHost(env);

		try {
			await run(host);
		} finally {
			await host.close();
		}
	});
}

/** How long a run may show nothing new. The timeout of the test limits a run that goes on without an end. */
const STILL = 30_000;

/** Waits until the detail of the run is `done`. Gives up when the detail does not change for `STILL`. */
export async function until(
	host: BareHost,
	key: string,
	done: (detail: RunDetail) => boolean | Promise<boolean>,
): Promise<RunDetail> {
	let last = "";
	let end = 0;

	for (;;) {
		const detail = await host.show(key);

		if (await done(detail)) return detail;
		const seen = JSON.stringify(detail);

		if (seen !== last) {
			last = seen;
			end = Date.now() + STILL;
		}

		if (Date.now() > end) throw new Error(`gave up on ${key}: ${seen}`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

export async function write(file: string, text: string): Promise<void> {
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, text);
}

export function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trimEnd();
}

/** A repository with one commit on `main`. Gives the commit. */
export async function repository(folder: string): Promise<string> {
	await write(`${folder}/README.md`, "# Demo\n");
	git(folder, "init", "-q", "-b", "main");
	git(folder, "config", "user.name", "Test");
	git(folder, "config", "user.email", "test@example.com");
	git(folder, "add", "-A");
	git(folder, "commit", "-q", "-m", "start");

	return git(folder, "rev-parse", "HEAD");
}
