import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { arr, compile, int, map, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-schema";
import { ModelName } from "./host.ts";
import { messageOf } from "./text.ts";

const Role = obj({ model: opt(ModelName), thinking: opt(str({ minLength: 1 })) });
export type Role = Static<typeof Role>;

/** The roles by name. `"*"` gives the fields that a name does not give. */
export const Roles = map(Role);
export type Roles = Static<typeof Roles>;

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
export async function readConfig(configDir: string, projectDir: string): Promise<Config> {
	const [global, project] = await Promise.all([readLayer(configDir), readLayer(projectDir)]);

	return {
		...global,
		...project,
		roles: mergeRoles(project.roles ?? {}, global.roles ?? {}),
		land: { ...global.land, ...project.land },
	};
}

async function readLayer(folder: string): Promise<Config> {
	const file = join(folder, "config.json");
	const old = join(folder, "agents.json");

	if (existsSync(old)) throw new Error(`${old}: move its content to "roles" in ${file}, then delete it`);

	if (!existsSync(file)) return {};
	let value: unknown;

	try {
		value = JSON.parse(await readFile(file, "utf8"));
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
