// The second machine of a test, "Studio". It is this machine under another name, so a test tells the two apart by the
// mark in the environment of its daemon, by its home, and by where files land.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, type FolderPath, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { makeProject } from "./chats.ts";
import { FakeMachine, LINK, MARK } from "./fake-machine/contract.ts";
import type { RoamHost } from "./roam-host.ts";

export interface Studio {
	readonly machine: MachineId;
	/** The home of the daemon. */
	readonly home: string;
	/** The folder of `project`: a repository with one commit on `main`. */
	readonly cwd: FolderPath;
	readonly project: WorkspaceId;
	/** Each call of Git since the start, on both machines: the mark of the caller, its home, and the arguments. */
	gitCalls(): Promise<string[]>;
	/** Ends each daemon, with what it runs, and lets none start. */
	cut(): Promise<void>;
	restore(): Promise<void>;
	/** Cuts the link of the server alone, whose next connection fails, and only that one. */
	cutServerOnce(): Promise<void>;
	/** Whether that connection failed. */
	refusedServer(): boolean;
}

/** Makes the folders of the machine. */
export async function makeFolders(folder: string): Promise<{ readonly home: string; readonly cwd: string }> {
	const home = join(folder, "home");
	const cwd = join(folder, "work");

	await mkdir(home, { recursive: true });
	await mkdir(cwd);

	return { home, cwd };
}

/** Makes the machine in Pi, with a project of the owner on it. Call it before the first session gets its process. */
export async function openStudio(host: RoamHost): Promise<Studio> {
	const { server, owner, pi, machineDir: folder } = host;
	const { home, cwd } = await makeFolders(folder);
	const calls = join(folder, "git-calls");
	const away = join(folder, LINK.away);
	const refuse = join(folder, LINK.refuse);

	const git = (...args: string[]) => execFileSync("git", args, { cwd });

	git("init", "-q", "-b", "main");
	git("config", "user.name", "Test");
	git("config", "user.email", "test@example.com");
	git("commit", "-q", "--allow-empty", "-m", "start");
	await wrapGit(join(folder, "bin"), calls);

	const machine = await server.host.root(async (ctx) => {
		const by = { kind: "person", person: owner.person } as const;

		return (
			await makeThing(await ctx.get(Things, {}), FakeMachine, { workspace: pi, name: "Studio", input: {}, by }, ctx)
		).thing;
	}, context);

	return {
		machine,
		home,
		cwd: ids.folder(cwd),
		project: await makeProject(host, { folder: ids.folder(cwd), machine }),
		gitCalls: async () => (await readFile(calls, "utf8").catch(() => "")).split("\n").filter((line) => line !== ""),
		async cut() {
			await writeFile(away, "");
			await endDaemons(join(folder, LINK.daemons));
		},
		restore: () => rm(away),
		async cutServerOnce() {
			await writeFile(refuse, "");
			await endDaemons(join(folder, LINK.server));
		},
		refusedServer: () => !existsSync(refuse),
	};
}

/** Puts a Git first on the PATH of the server, the workers and the daemon, which records its calls. */
async function wrapGit(bin: string, calls: string): Promise<void> {
	const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
	const wrapper = join(bin, "git");

	await mkdir(bin);
	await writeFile(wrapper, `#!/bin/sh\necho "\${${MARK}-server} $HOME $*" >> "${calls}"\nexec "${real}" "$@"\n`);
	await chmod(wrapper, 0o755);
	process.env.PATH = `${bin}:${process.env.PATH}`;
}

/**
 * Ends the daemons whose processes `file` lists, with what they run. A daemon that gets a SIGTERM can still tell how its
 * commands ended, which no lost link does, so each one stops before its commands end.
 */
async function endDaemons(file: string): Promise<void> {
	const daemons = (await readFile(file, "utf8").catch(() => "")).split("\n");

	for (const pid of daemons.filter((line) => line !== "").map(Number)) {
		if (!isDaemon(pid)) continue;
		signalUnlessEnded(pid, "SIGSTOP");
		const commands = childrenOf(pid);

		signalUnlessEnded(pid, "SIGKILL");

		// Each command leads a process group of its own.
		for (const command of commands) signalUnlessEnded(-command, "SIGKILL");

		while (isDaemon(pid)) await delay(20);
	}
}

function childrenOf(pid: number): number[] {
	const all = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n");

	return all.flatMap((line) => {
		const [child, parent] = line.trim().split(/\s+/).map(Number);

		return child !== undefined && parent === pid ? [child] : [];
	});
}

/** Sends the signal to a process, or to the group `-pid`, unless it ended. */
function signalUnlessEnded(pid: number, signal: NodeJS.Signals): void {
	try {
		process.kill(pid, signal);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
	}
}

/** Whether the process still is a daemon: another program can have the number of one that ended. */
function isDaemon(pid: number): boolean {
	try {
		return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes("serve --token");
	} catch {
		return false;
	}
}
