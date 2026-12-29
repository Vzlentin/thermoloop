// What a run changed, once main has it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { EDITED, EDITS, changedLines, commitOnMain, edited, landsOf, sorted } from "./changes.ts";
import { changeOf, landRun, patchOf, runRow, answerRun } from "./doors.ts";
import { repositoryOf } from "./repository.ts";
import { eventually, onRoam } from "./roam-host.ts";

it("still says what was landed after the land of the kit deleted the branch and its worktree", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });

		// The land asks an agent for the checks of the repository.
		host.turns(() => ({ result: { commands: [], install: "" } }));
		const worktree = await edited(host, repository, "lands");

		const [land] = await landsOf(host, "lands");

		assert.equal(land?.landed, true, land?.says ?? "it has no report");
		assert.deepEqual(repository.branches(), []);
		assert.ok(!existsSync(worktree), "the worktree is there");
		await commitOnMain(repository, "last.txt", "last\n");

		assert.deepEqual(sorted(await changeOf(host, "lands")), EDITED);
		assert.deepEqual(changedLines((await patchOf(host, "lands", "units.txt")).text), ["-two", "+2", "+four"]);
		await assert.rejects(patchOf(host, "lands", "later.txt"));
	}));

it("gives the pull request of a land in its line, and with the change", () =>
	onRoam(async (host) => {
		const { project, landEnds } = await repositoryOf(host);
		const pull = "https://github.com/o/r/pull/7";

		await landEnds("ready");
		await host.start({ key: "asks", workflow: "ship", args: { item: "Work" }, cwd: host.cwd }, project);
		await answerRun(host, "asks", "done");
		assert.equal((await landsOf(host, "asks"))[0]?.pull, pull);
		const change = await changeOf(host, "asks");

		assert.equal(change.kind === "change" ? change.pull : change.kind, pull);
	}));

it("still says what a branch changes when main has it and no land of the run put it there", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });

		await edited(host, repository, "by-hand");
		repository.git("merge", "-q", "--no-edit", "ship/by-hand");
		assert.deepEqual(sorted(await changeOf(host, "by-hand")), EDITED);
	}));

for (const [how, merge] of [
	["a merge commit", "--no-ff"],
	["a fast-forward", "--ff-only"],
] as const)
	it(`leaves out the commits of others when ${how} brought a rebased branch to main, also after a land`, () =>
		onRoam(async (host) => {
			const repository = await repositoryOf(host, { ship: EDITS });

			host.turns(() => ({ result: { commands: [], install: "" } }));
			const worktree = await edited(host, repository, "rebased");

			execFileSync("git", ["rebase", "-q", "main"], { cwd: worktree });
			repository.git("merge", "-q", "--no-edit", merge, "ship/rebased");
			await commitOnMain(repository, "last.txt", "last\n");
			assert.deepEqual(sorted(await changeOf(host, "rebased")), EDITED);
			await assert.rejects(patchOf(host, "rebased", "later.txt"));

			const [land] = await landsOf(host, "rebased");

			assert.equal(land?.landed, true, land?.says ?? "it has no report");
			assert.deepEqual(repository.branches(), []);
			assert.deepEqual(sorted(await changeOf(host, "rebased")), EDITED);
			assert.deepEqual(changedLines((await patchOf(host, "rebased", "units.txt")).text), ["-two", "+2", "+four"]);
			await assert.rejects(patchOf(host, "rebased", "later.txt"));
		}));

it("gives the last commit of a rebased branch that main has when nothing says where it left", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });
		const worktree = await edited(host, repository, "no-logs");

		execFileSync("git", ["rebase", "-q", "main"], { cwd: worktree });
		repository.git("merge", "-q", "--ff-only", "ship/no-logs");
		await rm(join(repository.cwd, ".git", "logs"), { recursive: true });
		assert.deepEqual(sorted(await changeOf(host, "no-logs")), {
			...EDITED,
			files: EDITED.files.filter(({ path }) => path !== "units.txt"),
		});
	}));

it("says that a run is landed when its land stopped after the merge, lands again, and keeps all files of its change", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });
		const { cwd, git } = repository;
		const origin = join(cwd, "..", "origin.git");

		host.turns(() => ({ result: { commands: [], install: "" } }));
		await edited(host, repository, "twice");
		git("clone", "-q", "--bare", cwd, origin);
		git("remote", "add", "origin", origin);
		// Only the push of main makes the main checkout dirty, so the land stops after it.
		await writeFile(join(origin, "hooks", "post-receive"), `#!/bin/sh\necho changed > "${cwd}/later.txt"\n`, {
			mode: 0o755,
		});

		const landed = async (count: number) => {
			await landRun(host, "twice");

			const { lands = [] } = await eventually(
				() => runRow(host, "twice"),
				({ lands: all = [] }) => all.length === count && all.every(({ endedAt }) => endedAt !== undefined),
			);

			return lands.map((land) => ({ landed: land.landed, short: land.short }));
		};

		const stopped = { landed: true, short: "refused" };

		assert.deepEqual(await landed(1), [stopped]);
		assert.equal((await runRow(host, "twice")).landed, true);
		assert.deepEqual(sorted(await changeOf(host, "twice")), EDITED);
		git("checkout", "-q", "later.txt");
		assert.deepEqual(await landed(2), [stopped, { landed: true, short: undefined }]);
		await assert.rejects(landRun(host, "twice"), /on main already/);
		assert.deepEqual(repository.branches(), []);
		// Without the reflogs of main, only the first land knows where the change begins.
		await rm(join(cwd, ".git", "logs"), { recursive: true });
		assert.deepEqual(sorted(await changeOf(host, "twice")), EDITED);
	}));
