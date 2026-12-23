// What the branch of a run changes, before main has it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { EDITED, EDITS, changedLines, commitOnMain, edited, sorted } from "./changes.ts";
import { makeSession } from "./chats.ts";
import { changeOf, onRunsAsAgent, patchOf, untilState } from "./doors.ts";
import { openRepository, repositoryOf } from "./repository.ts";
import { onRoam, type RoamHost } from "./roam-host.ts";
import { openStudio } from "./studio.ts";

it("says what the branch of a run changes since it left main, and gives the diff of one file", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });

		await edited(host, repository, "edits");
		assert.deepEqual(sorted(await changeOf(host, "edits")), EDITED);

		const units = await patchOf(host, "edits", "units.txt");

		assert.equal(units.cut, false);
		assert.deepEqual(changedLines(units.text), ["-two", "+2", "+four"]);
		assert.deepEqual(changedLines((await patchOf(host, "edits", "new.txt")).text), ["-line5", "+five"]);
		assert.deepEqual(changedLines((await patchOf(host, "edits", "数 1.txt")).text), ["+x"]);
		assert.equal((await patchOf(host, "edits", "logo.bin")).binary, true);

		for (const path of ["later.txt", ".gitignore", "*.txt", ".", join(repository.cwd, "units.txt")])
			await assert.rejects(patchOf(host, "edits", path), path);
	}));

it("says that a run without a commit changed nothing, also after main moved", () =>
	onRoam(async (host) => {
		const ship = `export const meta = { args: { item: { type: "text" } }, worktree: true, exit: { done: 0 } };

return { status: "done", report: ["Nothing to do."] };
`;

		const repository = await repositoryOf(host, { ship });
		const { cwd, project } = repository;
		const nothing = { kind: "change", title: "", text: "", files: [] };

		await commitOnMain(repository, "theirs.txt", "theirs\n");
		await host.start({ key: "idle", workflow: "ship", args: { item: "Work" }, cwd }, project);
		await untilState(host, "idle", "completed");
		assert.deepEqual(await changeOf(host, "idle"), nothing);
		await commitOnMain(repository, "later.txt", "later\n");
		assert.deepEqual(await changeOf(host, "idle"), nothing);
		await assert.rejects(patchOf(host, "idle", "theirs.txt"));
	}));

it("refuses to give an agent what a run changed", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });
		const chat = await makeSession(host, repository.project);
		const refused = /only a person/;

		await edited(host, repository, "edits");
		await assert.rejects(
			onRunsAsAgent(host, chat, (runs, ctx) => runs.asked({ key: "edits" }, ctx), context),
			refused,
		);
		await assert.rejects(
			onRunsAsAgent(host, chat, (runs, ctx) => runs.change({ key: "edits" }, ctx), context),
			refused,
		);
		await assert.rejects(
			onRunsAsAgent(host, chat, (runs, ctx) => runs.patch({ key: "edits", path: "units.txt" }, ctx), context),
			refused,
		);
	}));

it("reads a change on the machine of its run, and says the name of that machine while it is away", () =>
	onRoam(async (host) => {
		const studio = await openStudio(host);

		await edited(host, await openRepository(studio.cwd, studio.project, { ship: EDITS }), "far");
		const before = (await studio.gitCalls()).length;

		assert.deepEqual(sorted(await changeOf(host, "far")), EDITED);
		assert.ok((await patchOf(host, "far", "units.txt")).text.includes("+four"));
		const calls = (await studio.gitCalls()).slice(before);

		assert.ok(calls.length > 0, "Git read the change");
		assert.deepEqual(
			calls.filter((call) => !call.startsWith(`studio ${studio.home} `)),
			[],
			"Git ran outside the second machine",
		);

		await studio.cut();
		assert.deepEqual(await changeOf(host, "far"), { kind: "away", machine: "Studio" });
		assert.equal((await host.show("far")).run.state, "completed");

		await studio.restore();
		assert.deepEqual(sorted(await changeOf(host, "far")), EDITED);
	}));

it("gives the change of a branch in a repository that has no main", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });

		await edited(host, repository, "master");
		repository.git("branch", "-m", "main", "master");
		assert.deepEqual(sorted(await changeOf(host, "master")), EDITED);
		assert.deepEqual(changedLines((await patchOf(host, "master", "units.txt")).text), ["-two", "+2", "+four"]);
		await assert.rejects(patchOf(host, "master", "later.txt"));
	}));

it("says that a change is gone when its branch was deleted without a land", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });
		const { git, branches } = repository;

		git("worktree", "remove", "--force", await edited(host, repository, "lost"));
		git("branch", "-D", "ship/lost");
		assert.deepEqual(branches(), []);
		assert.deepEqual(await changeOf(host, "lost"), { kind: "gone" });
		assert.equal((await host.show("lost")).run.state, "completed");
	}));

/** Puts a `gh` first on the PATH that runs `body`. Call it before the first session starts. */
async function fakeGh(host: RoamHost, body: string): Promise<void> {
	const bin = join(host.cwd, "..", "bin");

	await mkdir(bin);
	await writeFile(join(bin, "gh"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
	process.env.PATH = `${bin}:${process.env.PATH}`;
}

it("asks gh for the pull request of the branch when origin is on GitHub, and only then", () =>
	onRoam(async (host) => {
		const url = "https://github.com/o/r/pull/3";
		const pull = { state: "OPEN", headRefOid: "", isCrossRepository: false };

		const pulls = [
			{ ...pull, url: "https://github.com/o/r/pull/9", isCrossRepository: true },
			{ ...pull, url: "https://github.com/o/r/pull/8", state: "CLOSED" },
			{ ...pull, url },
		];

		await fakeGh(host, `case "$*" in *"--head ship/linked "*) echo '${JSON.stringify(pulls)}';; *) exit 1;; esac`);
		const repository = await repositoryOf(host, { ship: EDITS });

		await edited(host, repository, "linked");
		assert.deepEqual(sorted(await changeOf(host, "linked")), EDITED);
		repository.git("remote", "add", "origin", "https://github.com/o/r");
		assert.deepEqual(sorted(await changeOf(host, "linked")), { ...EDITED, pull: url });
	}));

for (const [what, body] of [
	["has no login", "echo 'To get started with GitHub CLI, please run: gh auth login' >&2; exit 4"],
	["does not answer", "exec sleep 60"],
] as const)
	it(`gives a change without a link when gh ${what}`, () =>
		onRoam(async (host) => {
			await fakeGh(host, body);
			const repository = await repositoryOf(host, { ship: EDITS });

			await edited(host, repository, "bare");
			repository.git("remote", "add", "origin", "https://github.com/o/r");
			const began = Date.now();

			assert.deepEqual(sorted(await changeOf(host, "bare")), EDITED);
			assert.ok(Date.now() - began < 15_000, "it waited for gh");
		}));

it("measures a branch from the main of origin when the local main is behind", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: EDITS });
		const { git } = repository;
		const worktree = await edited(host, repository, "ahead");

		execFileSync("git", ["rebase", "-q", "main"], { cwd: worktree });
		git("update-ref", "refs/remotes/origin/main", "main");
		git("reset", "-q", "--hard", "HEAD~1");
		assert.deepEqual(sorted(await changeOf(host, "ahead")), EDITED);
	}));

it("cuts the diff of a file that is too large at the end of a line", () =>
	onRoam(async (host) => {
		const large = EDITS.replace("printf 'x\\\\n' >", "seq 1 90000 >");
		const repository = await repositoryOf(host, { ship: large });

		assert.notEqual(large, EDITS);
		await edited(host, repository, "large");
		const { text, cut } = await patchOf(host, "large", "数 1.txt");
		const lines = changedLines(text);

		assert.equal(cut, true);
		assert.ok(lines.length > 1_000 && lines.length < 90_000, String(lines.length));
		assert.deepEqual(
			lines,
			lines.map((_, index) => `+${index + 1}`),
		);
	}));
