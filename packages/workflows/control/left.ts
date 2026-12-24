// What a run left, for a person: what it was asked, its change, and its worktrees.
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { type Change, readChange, readPatch } from "../git/change.ts";
import { removeWorktree } from "../git/worktree.ts";
import { type Host, MachineAway } from "../host.ts";
import { isThere, reach } from "../machine/machine.ts";
import { changeOf, factsOf, goesOn } from "../outcome.ts";
import { type Records, type RunRecord, readRun, viewOf } from "../run/record.ts";
import type { LandFacts, PERSON_VERBS, Verbs } from "../verbs.ts";

/** The verbs of a person. */
export function leftOf(host: Host, records: Records): Pick<Verbs, keyof typeof PERSON_VERBS> {
	/** Where the run `key` left its change, and what its lands did. Undefined when it left none. */
	const left = async (key: string, land: LandFacts | undefined, harness: Harness, context: Context) => {
		const run = await readRun(records, harness, key, context);
		const change = changeOf(run.end?.result);

		if (change === undefined) return undefined;

		return {
			change: { ...change, start: run.worktree?.start } satisfies Change,
			land: land ?? (await landsOf(records, run, change, harness, context)),
		};
	};

	return {
		async asked({ key }, harness, context) {
			return askedOf(await readRun(records, harness, key, context));
		},

		async change({ key, land }, harness, context) {
			const found = await left(key, land, harness, context);

			if (found === undefined) return { kind: "gone" };

			try {
				return await readChange(await reach(host, found.change.repository, context), found.change, found.land);
			} catch (error) {
				if (error instanceof MachineAway) return { kind: "away", machine: error.machine };
				throw error;
			}
		},

		async patch({ key, path, land }, harness, context) {
			const found = await left(key, land, harness, context);

			const patch =
				found && (await readPatch(await reach(host, found.change.repository, context), found.change, found.land, path));

			if (patch === undefined) throw new Error(`${path} is not in the change of this run`);

			return patch;
		},

		async clean({ key }, harness, context) {
			const run = await readRun(records, harness, key, context);

			if (goesOn(await viewOf(records, harness, key, run, context))) {
				throw new Error(`the run “${run.title}” goes on: stop it first`);
			}

			const { keys } = (await harness.snapshot(records.Index, context)) ?? { keys: [] };

			const all = await Promise.all(
				keys.map(async (each) => [each, await readRun(records, harness, each, context)] as const),
			);

			// The newest first: a child run has its worktree in the repository that is the worktree of its parent. The path of
			// a worktree that was not made can be the one of another run.
			const worktrees = all
				.toReversed()
				.flatMap(([each, { root, worktree }]) =>
					(each === key || root === key) && worktree?.ready === true ? [worktree] : [],
				);

			const [removed, kept]: [string[], string[]] = [[], []];

			// The machine can be away, and a run without a worktree does not need it.
			if (worktrees.length === 0) return { removed, kept };
			const at = await reach(host, run.folder, context);

			for (const worktree of worktrees) {
				if (!(await isThere(at, worktree.repository)) || !(await isThere(at, worktree.path))) continue;
				((await removeWorktree(at, worktree)) ? removed : kept).push(worktree.path);
			}

			return { removed, kept };
		},
	};
}

/** What the runs of this store did that land the branch that `run` left. */
async function landsOf(
	records: Records,
	run: Readonly<RunRecord>,
	{ repository, branch }: Pick<Change, "repository" | "branch">,
	harness: Harness,
	context: Context,
): Promise<LandFacts> {
	const { keys } = (await harness.snapshot(records.Index, context)) ?? { keys: [] };
	const all = await Promise.all(keys.map((key) => readRun(records, harness, key, context)));

	return factsOf(
		all.flatMap(({ workflow, folder, args, startedAt, end }) => {
			// Without a branch, a land takes the one of its folder.
			const isOfBranch =
				args.branch === undefined
					? folder === run.cwd
					: args.branch === branch && [run.folder, repository, run.cwd].includes(folder);

			return isOfBranch && startedAt >= run.startedAt ? [{ workflow, result: end?.result }] : [];
		}),
	);
}

/** The arguments of a run, the longest first. A single one stands alone. */
function askedOf({ args, worktree }: Readonly<RunRecord>): string {
	// The workflows give a run its start commit with its worktree.
	const given = Object.entries(args).filter(([name]) => name !== "start" || worktree === undefined);

	const texts = given
		.map(([name, value]) => ({ name, text: typeof value === "string" ? value : JSON.stringify(value) }))
		.sort((a, b) => b.text.length - a.text.length);

	const [first, ...others] = texts;

	return first !== undefined && others.length === 0
		? first.text
		: texts.map(({ name, text }) => `**${name}**\n\n${text}`).join("\n\n");
}
