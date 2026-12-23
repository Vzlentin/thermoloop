import { join } from "node:path";
import { arr, compile, int, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-schema";
import { type Role, Roles } from "./host.ts";
import { type Env, found, isThere, type Reach } from "./machine.ts";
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
		}),
	),
});

export type Config = Static<typeof Config>;

const config = compile(Config);

/** The settings of a run: `config.json` of the project folder over the one of the global folder, key by key. */
export async function readConfig(at: Omit<Reach, "runsDir">, projectDir: string): Promise<Config> {
	const [global, project] = await Promise.all([readLayer(at, at.configDir), readLayer(at, projectDir)]);

	return {
		...global,
		...project,
		roles: mergeRoles(project.roles ?? {}, global.roles ?? {}),
		land: { ...global.land, ...project.land },
	};
}

async function readLayer(at: Env, folder: string): Promise<Config> {
	const file = join(folder, "config.json");
	const old = join(folder, "agents.json");

	const text = found(await at.env.readTextFile(file, at.context));

	if (text === undefined) {
		if (await isThere(at, old)) throw new Error(`${old}: copy its content to "roles" in ${file}`);

		return {};
	}

	let value: unknown;

	try {
		value = JSON.parse(text);
	} catch (error) {
		throw new Error(`${file}: ${messageOf(error)}`, { cause: error });
	}

	if (config.check(value)) return value;
	const [problem] = config.errors(value);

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
