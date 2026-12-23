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

export async function until(
	host: BareHost,
	key: string,
	done: (detail: RunDetail) => boolean | Promise<boolean>,
): Promise<RunDetail> {
	const end = Date.now() + 30_000;

	for (;;) {
		const detail = await host.show(key);

		if (await done(detail)) return detail;

		if (Date.now() > end) throw new Error(`gave up on ${key}: ${JSON.stringify(detail)}`);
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
