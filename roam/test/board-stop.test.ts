// How a card follows its run when the server stops at a bad moment.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ITEM, addCard, answer, land, move, onlyCard, ships, start, untilIn } from "./cards.ts";
import { sessionsBelow } from "./doors.ts";
import { holdGit, type Repository, repositoryOf } from "./repository.ts";
import { eventually, onRoam, type RoamHost } from "./roam-host.ts";

/** The first signs of a start, from the outside. */
const MOMENTS: Readonly<Record<string, (host: RoamHost, project: Repository["project"]) => Promise<boolean>>> = {
	"Start was accepted": async (host, project) =>
		(await onlyCard(host)).column !== "todo" || (await sessionsBelow(host, project)).length > 0,
	"the run exists": async (host) => (await ships(host)).length > 0,
};

for (const [moment, came] of Object.entries(MOMENTS)) {
	it(`has one run at most when the server stops right after ${moment}`, () =>
		onRoam(async (host) => {
			const repository = await repositoryOf(host);
			const card = await addCard(host, repository);

			// The stop cuts the answer off.
			const pressed = start(host, card).catch(() => undefined);

			await eventually(
				() => came(host, repository.project),
				(now) => now,
			);
			await host.restartServer();
			await pressed;

			const settled = await eventually(
				async () => ({ card: await onlyCard(host), runs: await ships(host) }),
				({ card: { column, run }, runs }) => column !== "doing" || runs.some(({ key }) => key === run),
			);

			if (settled.card.column !== "doing") await start(host, settled.card);
			await answer(host, await untilIn(host, "doing"), "done");
			await untilIn(host, "review");
			assert.equal((await ships(host)).length, 1);
		}));
}

/** Stops this process, and so the server in it, for a time. The sessions go on. */
const freeze = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const WAITS = `await sh("touch " + BEGAN + "; while [ ! -e " + GO + " ]; do sleep 0.05; done");`;

/** The script of a workflow that goes on until `endUnheard`. */
const waiting = (cwd: string, meta: string, end: string) =>
	`export const meta = { description: "Work.", ${meta} };
const BEGAN = ${JSON.stringify(join(cwd, "began"))}, GO = ${JSON.stringify(join(cwd, "go"))};
${WAITS}
${end}`;

/** Lets the run end while the server hears nothing, and starts the server again. The session dies before it can tell. */
async function endUnheard(host: RoamHost): Promise<void> {
	await eventually(
		async () => existsSync(join(host.cwd, "began")),
		(began) => began,
	);

	const workers = Object.values(await host.server.workers(context)).flatMap((worker) =>
		"pid" in worker ? [worker.pid] : [],
	);

	await writeFile(join(host.cwd, "go"), "");
	freeze(3_000);

	for (const pid of workers) process.kill(pid, "SIGKILL");
	assert.ok(
		(await host.list()).some(({ state }) => state === "running"),
		"the server has no report of the end",
	);
	await host.restartServer();
}

it("takes the card out of Doing when the server stops between the end of its run and the report of it", () =>
	onRoam(async (host) => {
		const repository = await repositoryOf(host, { ship: waiting(host.cwd, ITEM, `return "OVER";`) });

		await start(host, await addCard(host, repository));
		const { run = "" } = await untilIn(host, "doing");

		await endUnheard(host);
		await untilIn(host, "review");
		assert.equal((await ships(host)).length, 1);
		assert.equal((await host.show(run)).run.result, "OVER");
	}));

it("moves the card to Done when the server stops between the end of its land and the report of it", () =>
	onRoam(async (host) => {
		const exit = 'repo: true, exit: { merged: 0 }, args: { branch: { type: "string", positional: true } }';

		const repository = await repositoryOf(host, {
			ship: `export const meta = { description: "Build.", worktree: true, exit: { done: 0 }, ${ITEM} };
await sh("echo done > work.txt && git add work.txt && git commit -q -m 'feat: do the work'");
return { status: "done", report: [] };`,
			land: waiting(host.cwd, exit, `return { status: "merged", report: ["Landed."] };`),
		});

		await start(host, await addCard(host, repository));
		await land(host, await untilIn(host, "review"));
		await endUnheard(host);
		await untilIn(host, "done");
	}));

it("starts the run of a card after a stop of the server that came before the run had a session", () =>
	onRoam(async (host) => {
		const { hold, held, release } = await holdGit(join(host.cwd, "..", "bin"));
		const repository = await repositoryOf(host);
		const card = await addCard(host, repository);

		await hold();
		const pressed = start(host, card).catch(() => undefined);

		await eventually(held, (now) => now);
		const starting = await onlyCard(host);

		assert.equal(starting.column, "doing");
		assert.ok(starting.run, "the card has the key before the run starts");
		assert.deepEqual(await sessionsBelow(host, repository.project), []);
		await host.restartServer();
		await release();
		await pressed;
		await eventually(
			() => ships(host),
			(runs) => runs.length > 0,
		);
		assert.deepEqual(
			(await ships(host)).map(({ key }) => key),
			[starting.run],
		);
		assert.equal((await onlyCard(host)).column, "doing");
	}));

it("keeps a card where a person moved it until its run changes state, also over a restart", () =>
	onRoam(async (host) => {
		const card = await addCard(host, await repositoryOf(host));

		await start(host, card);
		const doing = await untilIn(host, "doing");

		await eventually(
			() => host.show(doing.run ?? ""),
			({ run }) => run.state === "waiting",
		);
		await move(host, card, "todo");
		await host.restartServer();
		await host.show(doing.run ?? "");
		await eventually(host.idle, (idle) => idle);
		assert.equal((await onlyCard(host)).column, "todo");

		await answer(host, doing, "done");
		await untilIn(host, "review");
	}));
