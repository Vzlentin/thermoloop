import { join } from "node:path";
import type { JsonObject } from "@earendil-works/pi-durable";
import { offersOf } from "../catalog.ts";
import { GONE_WORKFLOWS, goneText } from "../gone.ts";
import { type Reach, valueOf } from "../machine/machine.ts";
import { argsLine, readMeta } from "../meta.ts";
import { type Bundle, checkPrompts } from "../script/bundle.ts";
import { folderOf, placeChild, placeRoot } from "./place.ts";
import type { RunRecord } from "./record.ts";

/** A run to create. */
export type NewRun = {
	readonly key: string;
	readonly workflow: string;
	/** The program itself, for a workflow that is no file. */
	readonly script?: string;
	readonly args: JsonObject;
	/** The folder of the caller. */
	readonly cwd: string;
	readonly startedAt: number;
	/** The run whose script calls `run()`, with its key. */
	readonly parent?: { readonly key: string; readonly run: Readonly<RunRecord> };
};

/** Finds the script of a run, checks it with its arguments, places the run, and gives its record. */
export async function createRun(
	at: Reach,
	bundle: Readonly<Bundle>,
	{ key, workflow, script, args, cwd, startedAt, parent }: NewRun,
): Promise<Omit<RunRecord, "owner">> {
	const source = script ?? (Object.hasOwn(bundle.scripts, workflow) ? bundle.scripts[workflow] : undefined);

	if (source === undefined) {
		const gone = goneText(GONE_WORKFLOWS, workflow);

		if (gone !== undefined) throw new Error(gone);
		throw new Error(`no workflow ${workflow}${parent === undefined ? await offerOf(bundle.scripts) : ""}`);
	}

	checkPrompts(source, workflow, bundle.prompts);
	const meta = await readMeta(source, workflow);
	const runDir = join(at.runsDir, folderOf(key));
	const unplaced = { workflow, meta, args, cwd, key, runDir };
	const exit = meta.exit === undefined ? {} : { exit: meta.exit };
	const folder = valueOf(await at.env.canonicalPath(cwd, at.context));
	const base = { workflow, source, ...exit, folder, runDir, startedAt, steps: [], log: [] };

	if (parent === undefined) return { ...base, ...(await placeRoot(at, unplaced)), root: key, prompts: {} };
	const { prompts, ...placed } = await placeChild(at, unplaced, bundle);
	const { root, prompts: inherited } = parent.run;

	return { ...base, ...placed, root, parent: parent.key, prompts: { ...inherited, ...prompts } };
}

/** The workflows that can start, with their arguments, for an agent that named another one. */
async function offerOf(scripts: Bundle["scripts"]): Promise<string> {
	const lines = (await offersOf(scripts)).map((offer) =>
		"problem" in offer ? offer.problem : `${offer.name} ${argsLine(offer.meta)}: ${offer.description}`,
	);

	return [". The workflows, with their args (a `text` can be the path of a .md file):", ...lines].join("\n- ");
}
