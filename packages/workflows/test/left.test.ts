// What a run left: its change once a land of the same store has it on main, and its worktrees.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";
import { type BareHost, openBareHost } from "./bare-host.ts";
import { write } from "./support.ts";

/** Commits the file that its argument names. */
const WORK = `export const meta = { args: { file: { type: "string" } }, worktree: true, exit: { done: 0 } };
await sh(["sh", "-c", 'echo work > "$1" && git add -A && git commit -q -m "feat: add $1"', "work", args.file]);
return { status: "done" };`;

/** Squashes the branch on main and deletes it, as \`land\` can. */
const LAND = `const from = await sh("git rev-parse main");
await sh(["git", "merge", "-q", "--squash", args.branch]);
await sh("git commit -q -m 'feat: landed'");
await sh(["git", "branch", "-q", "-D", args.branch]);
return { status: "landed", landed: { from, to: await sh("git rev-parse main") } };`;

let host: BareHost;
const git = (...args: string[]) => execFileSync("git", args, { cwd: host.cwd, encoding: "utf8", stdio: "pipe" }).trim();

/** Runs `WORK` to its end, and gives its worktree. */
async function work(key: string, program = WORK): Promise<string> {
	await host.start({ key, workflow: "work", script: program, args: { file: `${key}.txt` }, cwd: host.cwd });
	const { run } = await host.show(key, 30_000);

	expect(run.error).toBeUndefined();
	expect(run.state).toBe("completed");

	return run.cwd;
}

beforeAll(async () => {
	host = await openBareHost();
	git("init", "-q", "-b", "main");
	git("config", "user.name", "Test");
	git("config", "user.email", "test@example.com");
	git("commit", "-q", "--allow-empty", "-m", "chore: start");
	await write(join(host.cwd, ".workflows/scripts/child.js"), WORK.replace("worktree: true, ", ""));
});

afterAll(() => host.close());

it("gives the change of a branch that a land squashed and deleted", async () => {
	await work("squashed");
	const [removed] = (await host.person.clean({ key: "squashed" })).removed;

	expect(removed).toContain("squashed");
	const { change } = { ...((await host.show("squashed")).run.result as { change: { branch: string } }) };

	await host.start({ key: "lands", workflow: "land", script: LAND, args: { branch: change.branch }, cwd: host.cwd });
	expect((await host.show("lands", 30_000)).run.state).toBe("completed");

	expect(await host.person.change({ key: "squashed" })).toMatchObject({
		kind: "change",
		title: "feat: landed",
		files: [{ path: "squashed.txt", added: 1, removed: 0 }],
	});
});

it("gives the diff of one file alone when a file and a folder swap places", async () => {
	await write(join(host.cwd, "file"), "old\n");
	await write(join(host.cwd, "folder/[old].txt"), "old\n");
	git("add", "-A");
	git("commit", "-q", "-m", "chore: add a file and a folder");

	await work(
		"swap",
		`export const meta = { args: { file: { type: "string" } }, worktree: true, exit: { done: 0 } };
await sh("rm -r file folder && mkdir file && echo new > file/new.txt && echo other > folder");
await sh("git add -A && git commit -q -m 'feat: swap'");
return { status: "done" };`,
	);

	const paths = ["file", "file/new.txt", "folder", "folder/[old].txt"];

	const headers = await Promise.all(
		paths.map(async (path) => (await host.person.patch({ key: "swap", path })).text.match(/^diff --git .*$/gm)),
	);

	expect(headers).toEqual(paths.map((path) => [`diff --git a/${path} b/${path}`]));
});

it("removes the worktrees of one run and its child runs, and of no other run", async () => {
	git("branch", "side");
	const other = await work("other");

	const own = await work(
		"family",
		`${WORK.replace('return { status: "done" };', "")}
await run("child", { file: "child.txt", checkout: "side", start: await sh("git rev-parse main") });
return { status: "done" };`,
	);

	const { removed, kept } = await host.person.clean({ key: "family" });

	expect(removed).toHaveLength(2);
	expect(removed).toContain(own);
	expect(kept).toEqual([]);
	expect([existsSync(own), existsSync(other)]).toEqual([false, true]);
	expect(git("branch", "--list", "work/family")).toContain("work/family");
	expect(await host.person.clean({ key: "family" })).toEqual({ removed: [], kept: [] });
});

it("keeps a worktree with changes that are not committed, and refuses while the run goes on", async () => {
	const dirty = await work("dirty");

	await writeFile(join(dirty, "draft.txt"), "draft");
	expect(await host.person.clean({ key: "dirty" })).toEqual({ removed: [], kept: [dirty] });
	expect(existsSync(join(dirty, "draft.txt"))).toBe(true);

	await host.start({ key: "asks", workflow: "asks", script: `return input("Go on?");`, cwd: host.cwd });
	await expect(host.person.clean({ key: "asks" })).rejects.toThrow("goes on");
	await host.stop("asks");
});
