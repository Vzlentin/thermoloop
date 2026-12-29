import { join } from "node:path";
import { arr, compile, int, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-schema";
import { type Role, Roles } from "./host.ts";
import { type Env, found, type Reach } from "./machine/machine.ts";
import { messageOf } from "./text.ts";

/** What config.json holds, and what the global one and the project's one give together. */
const Config = obj({
	roles: opt(Roles),
	protected: opt(arr(str({ minLength: 1 }))),
	rounds: opt(int({ minimum: 1 })),
	land: opt(
		obj({
			/** Where `land` ends: after the merge, or with a change that is ready for someone else to merge. */
			end: opt(oneOf(["merge", "ready"])),
			merge: opt(oneOf(["merge", "squash", "rebase"])),
			/** The commands that must pass before the push, in place of those that AGENTS.md names. */
			checks: opt(arr(str({ minLength: 1 }))),
		}),
	),
});

export type Config = Static<typeof Config>;

/** The machine that has the files of a project, and the folder of the global config there. */
export type ConfigMachine = Omit<Reach, "runsDir">;

const config = compile(Config);
const roleTable = compile(Roles);

/** A compiled schema of `T`. */
type Checked<T> = {
	check(value: unknown): value is T;
	errors(value: unknown): readonly { readonly path: string; readonly message: string }[];
};

/** The settings of a run: `config.json` of the project folder over the one of the global folder, key by key. */
export async function readConfig(at: ConfigMachine, projectDir: string): Promise<Config> {
	const [global, project] = await Promise.all([readLayer(at, at.configDir), readLayer(at, projectDir)]);

	return {
		...global,
		...project,
		roles: mergeRoles(project.roles ?? {}, global.roles ?? {}),
		land: { ...global.land, ...project.land },
	};
}

/** The settings of one folder. Without a `config.json`, an `agents.json` gives the roles: its content is that key. */
async function readLayer(at: Env, folder: string): Promise<Config> {
	const file = join(folder, "config.json");
	const text = found(await at.env.readTextFile(file, at.context));

	if (text !== undefined) return parsed(file, text, config);
	const old = join(folder, "agents.json");
	const table = found(await at.env.readTextFile(old, at.context));

	return table === undefined ? {} : { roles: parsed(old, table, roleTable) };
}

/** The value of the JSON `text` of `file`, when it has the form of `schema`. */
function parsed<T>(file: string, text: string, schema: Checked<T>): T {
	let value: unknown;

	try {
		value = JSON.parse(text);
	} catch (error) {
		throw new Error(`${file}: ${messageOf(error)}`, { cause: error });
	}

	if (schema.check(value)) return value;
	const [problem] = schema.errors(value);

	throw new Error(`${file}: ${problem?.path.slice(1).replaceAll("/", ".")} ${problem?.message}`);
}

/** The role `name`: each field of its own entry, else of `"*"`. */
export function roleOf(roles: Roles, name: string): Role {
	const own = Object.hasOwn(roles, name) ? roles[name] : undefined;

	return { ...roles["*"], ...own };
}

/** For each name and field, `first` wins, also with its `"*"` over a name of `second`. */
export function mergeRoles(first: Roles, second: Roles): Roles {
	const names = new Set([...Object.keys(first), ...Object.keys(second)]);

	return Object.fromEntries([...names].map((name) => [name, { ...roleOf(second, name), ...roleOf(first, name) }]));
}
