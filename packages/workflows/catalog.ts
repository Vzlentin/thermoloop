// What can be started in a folder: the scripts of the kit and of its project, and their settings. The doors of a person
// read it before they start a run.
import { type Config, type ConfigMachine } from "./config.ts";
import { topLevel } from "./git/worktree.ts";
import { type Meta, readMeta } from "./meta.ts";
import { loadBundle } from "./script/bundle.ts";
import { messageOf } from "./text.ts";

/** A workflow that a person or an agent can start, or a script whose `meta` is wrong, which nobody can. */
export type Offer =
	| { readonly name: string; readonly meta: Meta; readonly description: string }
	| { readonly name: string; readonly problem: string };

export type Catalog = {
	/** The source of each script, also of those that are only a part of others. */
	readonly scripts: Readonly<Record<string, string>>;
	readonly config: Config;
	readonly isRepository: boolean;
};

export async function readCatalog(kitDir: string, at: ConfigMachine, cwd: string): Promise<Catalog> {
	const [{ scripts, config }, top] = await Promise.all([loadBundle(kitDir, at, cwd), topLevel(at, cwd)]);

	return { scripts, config, isRepository: top !== undefined };
}

/** The scripts that have a description. One without is a part of others. One that is wrong does not hide the rest. */
export async function offersOf(scripts: Catalog["scripts"]): Promise<Offer[]> {
	const offers = await Promise.all(
		Object.entries(scripts).map(async ([name, source]): Promise<Offer[]> => {
			const meta = await readMeta(source, name).catch(messageOf);

			if (typeof meta === "string") return [{ name, problem: meta }];
			const { description } = meta;

			return description === undefined ? [] : [{ name, meta, description }];
		}),
	);

	return offers.flat();
}
