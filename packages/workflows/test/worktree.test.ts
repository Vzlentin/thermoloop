import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { checkoutWorktree, ensureWorktree, newWorktree, unlockWorktree } from "../git/worktree.ts";
import { type BareHost, openBareHost } from "./bare-host.ts";
import { git, onHost, repository, until, write } from "./support.ts";

const WAIT = 30_000;

const at = { env: new NodeExecutionEnv({ cwd: tmpdir() }), context: BACKGROUND_CONTEXT };

const WORK = `export const meta = { worktree: true };
await sh(["sh", "-c", 'echo "$0" >> README.md; git commit -qam "$0"', runDir]);
return { subject: "feat: Add more" };`;

describe("the worktree of a run", () => {
	let folder: string;
	let repo: string;
	let start: string;

	beforeEach(async () => {
		folder = await realpath(await mkdtemp(join(tmpdir(), "worktree-")));
		repo = join(folder, "repo");
		start = await repository(repo);
	});
	afterEach(() => rm(folder, { recursive: true, force: true }));

	const request = () => ({
		workflow: "test",
		folder: "fix-1",
		runDir: join(folder, "run"),
		cwd: repo,
		repo: undefined,
		base: "main",
		branch: undefined,
	});

	it("refuses a folder that exists before the run has a record", async () => {
		git(repo, "branch", "other");
		const { path } = await newWorktree(at, request());

		git(repo, "worktree", "add", "-q", "-b", "taken", path);
		await expect(newWorktree(at, request())).rejects.toThrow(`${path} exists`);
		await expect(checkoutWorktree(at, repo, "fix-1", "other", start)).rejects.toThrow(`${path} exists`);
	});

	it("refuses a folder that another run made after the run was placed", async () => {
		const [first, second] = [await newWorktree(at, request()), await newWorktree(at, request())];

		await ensureWorktree(at, first);
		await expect(ensureWorktree(at, second)).rejects.toThrow(first.path);
		git(repo, "branch", "other");
		const other = await checkoutWorktree(at, repo, "fix-2", "other", start);

		git(repo, "worktree", "add", "-q", other.path, "other");
		await expect(ensureWorktree(at, other)).rejects.toThrow(other.path);
	});

	for (const [workflow, branch] of [
		["./mine.js", "mine/fix-1"],
		["../x/mine.js", "mine/fix-1"],
		["/abs/mine.js", "mine/fix-1"],
		[".workflows/scripts/my script.v2.js", "my-script-v2/fix-1"],
		["./.js", "run/fix-1"],
	] as const) {
		it(`starts ${workflow} on the default branch ${branch}`, async () => {
			const worktree = await newWorktree(at, { ...request(), workflow });

			await ensureWorktree(at, worktree);
			expect(git(worktree.path, "branch", "--show-current")).toBe(branch);
		});
	}

	it("makes its own worktree again that a kill left half made", async () => {
		const worktree = await newWorktree(at, request());

		await ensureWorktree(at, worktree);
		await rm(join(worktree.path, "README.md"));
		await ensureWorktree(at, worktree);
		expect(git(worktree.path, "status", "--porcelain")).toBe("");
		expect(git(worktree.path, "branch", "--show-current")).toBe("test/fix-1");
	});

	it("does not start on a branch that moved since the run was placed", async () => {
		const worktree = await newWorktree(at, request());

		git(repo, "commit", "-q", "--allow-empty", "-m", "more");
		git(repo, "branch", worktree.branch);
		await expect(ensureWorktree(at, worktree)).rejects.toThrow(worktree.branch);
	});

	it("gives the folder to one of the runs that make it at once, and leaves nothing of the others", async () => {
		const branches = ["a", "b", "c", "d"];
		const worktrees = await Promise.all(branches.map((branch) => newWorktree(at, { ...request(), branch })));
		const made = await Promise.allSettled(worktrees.map((worktree) => ensureWorktree(at, worktree)));
		const winners = branches.filter((_, index) => made[index]?.status === "fulfilled");

		expect(winners).toHaveLength(1);
		expect(git(repo, "branch", "--format=%(refname:short)").split("\n")).toEqual([...winners, "main"]);
		expect(git(repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);
		expect(git(join(folder, ".worktrees/repo/fix-1"), "status", "--porcelain")).toBe("");
	});

	it("does not start on the branch of another run, also at the same commit", async () => {
		const [first, second] = [
			await newWorktree(at, { ...request(), branch: "same" }),
			await newWorktree(at, { ...request(), folder: "fix-2", branch: "same" }),
		];

		await ensureWorktree(at, first);
		git(repo, "worktree", "remove", "-f", "-f", first.path);
		await expect(ensureWorktree(at, second)).rejects.toThrow("branch same exists");
		expect(git(repo, "rev-parse", "same")).toBe(start);
		expect(existsSync(second.path)).toBe(false);
	});

	it("knows its own worktree when .worktrees is a symlink", async () => {
		await mkdir(join(folder, "elsewhere"));
		await symlink(join(folder, "elsewhere"), join(folder, ".worktrees"));
		const worktree = await newWorktree(at, request());

		await ensureWorktree(at, worktree);
		await ensureWorktree(at, worktree);
		await unlockWorktree(at, worktree);
		expect(git(repo, "worktree", "list", "--porcelain")).not.toContain("locked");
	});

	it("leaves nothing of a worktree that Git registered and then failed to make", async () => {
		const hook = join(repo, ".git/hooks/post-checkout");
		const before = git(repo, "worktree", "list", "--porcelain");
		const worktree = await newWorktree(at, request());

		await write(hook, "#!/bin/sh\nexit 2\n");
		await chmod(hook, 0o755);
		await expect(ensureWorktree(at, worktree)).rejects.toThrow("git worktree failed");
		expect(git(repo, "worktree", "list", "--porcelain")).toBe(before);
		expect(git(repo, "branch", "--format=%(refname:short)")).toBe("main");
		expect(await readdir(join(worktree.path, ".."))).toEqual([]);
		git(repo, "branch", "other");
		const other = await checkoutWorktree(at, repo, "fix-2", "other", start);

		await expect(ensureWorktree(at, other)).rejects.toThrow("git worktree failed");
		expect(git(repo, "worktree", "list", "--porcelain")).toBe(before);
		expect(git(repo, "rev-parse", "other")).toBe(start);
		await rm(hook);
		await ensureWorktree(at, worktree);
		expect(git(worktree.path, "branch", "--show-current")).toBe(worktree.branch);
	});
});

describe("the view of a run", () => {
	onHost("gives the folder that the run started from, also when the run works in a worktree", async (host) => {
		await repository(host.cwd);
		await host.start({ key: "placed-1", workflow: "test", script: WORK, cwd: host.cwd });
		await host.start({ key: "here-1", workflow: "test", script: "return 1;", cwd: host.cwd });
		const placed = (await host.show("placed-1", WAIT)).run;
		const here = (await host.show("here-1", WAIT)).run;

		expect(placed.state).toBe("completed");
		expect(placed.folder).toBe(host.cwd);
		expect(placed.cwd).not.toBe(host.cwd);
		expect([here.folder, here.cwd]).toEqual([host.cwd, host.cwd]);
	});
});

describe("two hosts with one repository", () => {
	onHost("refuse the same key, and the second one leaves the work of the first alone", async (host) => {
		const other = await openBareHost();

		try {
			await repository(host.cwd);
			const request = { key: "fix-1", workflow: "test", script: WORK, cwd: host.cwd };

			await host.start(request);
			const { run } = await host.show("fix-1", WAIT);
			const head = git(host.cwd, "rev-parse", "feat/add-more");

			expect(run.state).toBe("completed");
			await expect(other.start(request)).rejects.toThrow(`${run.cwd} exists`);
			expect(await other.list()).toEqual([]);
			expect(git(host.cwd, "rev-parse", "feat/add-more")).toBe(head);
			expect(git(host.cwd, "worktree", "list", "--porcelain")).not.toContain("locked");
		} finally {
			await other.close();
		}
	});

	onHost("give one run for starts of one key that overlap", async (host) => {
		await repository(host.cwd);

		const views = await Promise.all(
			Array.from({ length: 12 }, async (_, index) => {
				await new Promise((resolve) => setTimeout(resolve, index * 25));

				return host.start({ key: "fix-1", workflow: "test", script: WORK, cwd: host.cwd });
			}),
		);

		expect(new Set(views.map(({ startedAt }) => startedAt)).size).toBe(1);
		expect((await host.show("fix-1", WAIT)).run.state).toBe("completed");
	});
});

describe("a kill before Git makes the worktree", () => {
	let folder: string;
	let host: BareHost;

	beforeEach(async () => {
		folder = await realpath(await mkdtemp(join(tmpdir(), "slow-git-")));
		const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();

		await write(
			join(folder, "bin/git"),
			`#!/bin/sh\nif [ "$1 $2" = "worktree add" ]; then touch "${folder}/adds"; sleep 1; fi\nexec "${real}" "$@"\n`,
		);
		await chmod(join(folder, "bin/git"), 0o755);
		host = await openBareHost({ PATH: `${join(folder, "bin")}:${process.env.PATH}` });
		await repository(host.cwd);
	});
	afterEach(async () => {
		await host.close();
		await rm(folder, { recursive: true, force: true });
	});

	it("does not stop the run, and keeps another store off its folder", async () => {
		await host.start({ key: "fix-1", workflow: "test", script: WORK, cwd: host.cwd });
		await until(host, "fix-1", () => existsSync(join(folder, "adds")));
		await host.kill();

		const other = async () =>
			ensureWorktree(
				at,
				await newWorktree(at, {
					workflow: "test",
					folder: "fix-1",
					runDir: join(folder, "run"),
					cwd: host.cwd,
					repo: undefined,
					base: "main",
					branch: "other",
				}),
			);

		await expect(other()).rejects.toThrow("is not of this run");
		await host.restart();
		const { run } = await host.show("fix-1", WAIT);

		expect(run).toMatchObject({ state: "completed", result: { change: { branch: "feat/add-more" } } });
		expect(git(run.cwd, "status", "--porcelain")).toBe("");
		expect(git(host.cwd, "branch", "--format=%(refname:short)")).toBe("feat/add-more\nmain");
		expect(await readdir(join(run.cwd, ".."))).toEqual(["fix-1"]);
	});
});

describe("a run on a repository to clone", () => {
	let folder: string;
	let host: BareHost;

	beforeAll(async () => {
		folder = await realpath(await mkdtemp(join(tmpdir(), "clone-")));
		await repository(join(folder, "origin"));
		await write(
			join(folder, "bin/gh"),
			`#!/bin/sh\nmkdir -p "$4"\ntouch "$CLONES/$$"\nsleep 0.5\nexec git clone -q "$CLONES/../origin" "$4"\n`,
		);
		await chmod(join(folder, "bin/gh"), 0o755);
		await write(join(folder, "clones/none"), "");
	});
	beforeEach(async () => {
		host = await openBareHost({
			PATH: `${join(folder, "bin")}:${process.env.PATH}`,
			CLONES: join(folder, "clones"),
			// A clone has no identity of its own, and the machine can have none.
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@example.com",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@example.com",
		});
	});
	afterEach(() => host.close());
	afterAll(() => rm(folder, { recursive: true, force: true }));

	const request = (base = "main") => ({
		key: "clone",
		workflow: "test",
		script: WORK,
		args: { repo: "someone/project", base },
		cwd: host.cwd,
	});

	const clones = async () => (await readdir(join(folder, "clones"))).length;

	const expectWork = async () => {
		const { run } = await host.show("clone", WAIT);

		expect(run).toMatchObject({ state: "completed", result: { change: { branch: "feat/add-more" } } });
		expect(git(run.cwd, "config", "remote.origin.url")).toBe(`${join(folder, "clones")}/../origin`);
	};

	it("gives one run for two starts at once", async () => {
		const [first, second] = await Promise.all([host.start(request()), host.start(request())]);

		expect(first.cwd).toBe(second.cwd);
		await expectWork();
		const kept = await readdir(join(first.cwd, "../../.."));

		expect(kept.filter((name) => name.startsWith("repository"))).toHaveLength(1);
	});

	it("starts again after a start that failed after the clone", async () => {
		await expect(host.start(request("none"))).rejects.toThrow("origin/none");
		await host.start(request());
		await expectWork();
	});

	it("starts again after a kill during the clone", async () => {
		const before = await clones();
		const cut = expect(host.start(request())).rejects.toThrow("SIGKILL");

		while ((await clones()) === before) await new Promise((resolve) => setTimeout(resolve, 10));
		await host.restart();
		await cut;
		await host.start(request());
		await expectWork();
	});
});

describe("a Git that fails while another one changes the worktrees", () => {
	const folder = mkdtempSync(join(tmpdir(), "busy-git-"));
	const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();

	// Each command on worktrees fails the first time, with what the real Git says then.
	writeFileSync(
		join(folder, "git"),
		`#!/bin/sh
case "$*" in *worktree*)
	seen="${folder}/$(echo "$PWD $*" | cksum | cut -d " " -f 1)"
	if [ ! -e "$seen" ]; then touch "$seen"; echo "fatal: failed to read .git/worktrees/other/commondir: Success" >&2; exit 128; fi
esac
exec "${real}" "$@"
`,
		{ mode: 0o755 },
	);
	afterAll(() => rm(folder, { recursive: true, force: true }));

	onHost(
		"does not stop a run, in its worktree or in its script",
		async (host) => {
			await repository(host.cwd);

			const script = `export const meta = { worktree: true };
return (await worktrees()).length;`;

			await host.start({ key: "busy", workflow: "busy", script, args: {}, cwd: host.cwd });
			const { run } = await until(host, "busy", ({ run: { state } }) => state !== "running");

			expect(run).toMatchObject({ state: "completed", result: 2 });
		},
		{ PATH: `${folder}:${process.env.PATH ?? ""}` },
	);
});
