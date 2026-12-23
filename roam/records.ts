// What the page needs of the record of a run, beside the verbs: what the run was asked, what it changed, and its
// worktrees.
import { type Context, invalid } from "@earendil-works/pi-roam/v1";
import * as Durable from "@earendil-works/pi-roam/v1/worker";
import { gitSucceeds, git } from "../workflows/git.ts";
import { type Machine, MachineAway } from "../workflows/host.ts";
import { type Env, isThere, reach } from "../workflows/machine.ts";
import { defineRecords, type RunRecord, readRun, viewOf } from "../workflows/record.ts";
import { messageOf } from "../workflows/text.ts";
import type { Worktree } from "../workflows/worktree.ts";
import { type Change, readChange, readPatch } from "./change.ts";
import { changeOf, type FilePatch, goesOn, type LandFacts, type RunChange } from "./contract.ts";

// SAFETY: as in `flows.ts`, the two copies of pi-durable have the same types.
const records = defineRecords(Durable as unknown as Parameters<typeof defineRecords>[0]);

type Store = Parameters<typeof readRun>[1];

export function recordsOf(machine: (folder: string, context: Context) => Promise<Machine>) {
	/** Where the run `key` left its change, or undefined when it left none. */
	const left = async (key: string, harness: Durable.Harness, context: Context): Promise<Change | undefined> => {
		const { end, worktree } = await readRun(records, harness as unknown as Store, key, context);
		const change = changeOf(end?.result);

		return change && { ...change, start: worktree?.start };
	};

	return {
		asked: async (key: string, harness: Durable.Harness, context: Context): Promise<string> =>
			askedOf(await readRun(records, harness as unknown as Store, key, context)),

		change: async (key: string, land: LandFacts, harness: Durable.Harness, context: Context): Promise<RunChange> => {
			const change = await left(key, harness, context);

			if (change === undefined) return { kind: "gone" };

			try {
				return await readChange(await reach({ machine }, change.repository, context), change, land);
			} catch (error) {
				if (error instanceof MachineAway) return { kind: "away", machine: error.machine };
				throw error;
			}
		},

		patch: async (
			key: string,
			path: string,
			land: LandFacts,
			harness: Durable.Harness,
			context: Context,
		): Promise<FilePatch> => {
			const change = await left(key, harness, context);

			try {
				const patch =
					change && (await readPatch(await reach({ machine }, change.repository, context), change, land, path));

				if (patch !== undefined) return patch;
			} catch (error) {
				context.abortSignal?.throwIfAborted();
				throw invalid("args", messageOf(error));
			}

			throw invalid("args", `${path} is not in the change of this run`);
		},

		clean: async (key: string, harness: Durable.Harness, context: Context): Promise<null> => {
			// SAFETY: as above.
			const store = harness as unknown as Store;
			const { keys = [] } = (await store.snapshot(records.Index, context)) ?? {};

			// The server can stop after a run has its session and before the run starts.
			if (!keys.includes(key)) return null;
			const run = await readRun(records, store, key, context);

			if (goesOn(await viewOf(records, store, key, run, context))) {
				throw invalid("args", `the run “${run.title}” goes on: stop it first`);
			}

			// The other runs of the session are its child runs, which can have worktrees too.
			const runs = await Promise.all(keys.map((each) => readRun(records, store, each, context)));
			// The path of a worktree that was not made can be the one of another run.
			const worktrees = runs.flatMap(({ worktree }) => (worktree?.ready === true ? [worktree] : []));

			if (worktrees.length === 0) return null;

			try {
				const at = await reach({ machine }, run.folder, context);

				for (const worktree of worktrees) await removeWorktree(at, worktree);
			} catch (error) {
				context.abortSignal?.throwIfAborted();
				throw invalid("args", messageOf(error));
			}

			return null;
		},
	};
}

/** Removes a worktree. Git keeps one with changes that are not committed, or that is locked. */
async function removeWorktree(at: Env, { repository, path, cloned, branch }: Worktree): Promise<void> {
	if (!(await isThere(at, repository)) || !(await isThere(at, path))) return;

	// The clone goes with the session, and so does all that is only there.
	if (cloned) {
		const only = await git(at, path, "log", "--format=%h", "--branches", "--not", "--remotes");

		if (only !== "" || (await git(at, path, "status", "--porcelain")) !== "") {
			throw new Error(`the work on ${branch} is only in ${path}: push it first`);
		}
	}

	await gitSucceeds(at, repository, "worktree", "remove", path);
}

/** The arguments of a run, the longest first. A single one stands alone. */
function askedOf({ args, worktree }: Readonly<RunRecord>): string {
	// The workflows give a run its start commit with its worktree.
	const given = Object.entries(args).filter(([name]) => name !== "start" || worktree === undefined);
	const texts = given
		.map(([name, value]) => [name, typeof value === "string" ? value : JSON.stringify(value)] as const)
		.sort(([, a], [, b]) => b.length - a.length);

	return texts.length === 1 ? texts[0]![1] : texts.map(([name, text]) => `**${name}**\n\n${text}`).join("\n\n");
}
