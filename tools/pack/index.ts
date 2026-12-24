// `npm run pack`: writes the npm packages into `dist/`, one folder each. Node runs no TypeScript under `node_modules`,
// so they hold JavaScript. Two packages have the code, in the folders of the repository, and the two that Pi installs
// name it. All four have the version of the root `package.json`, which also gives the version of each dependency.
import { cp, glob, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, posix, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, map, obj, str } from "@earendil-works/pi-schema";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const OUT = join(ROOT, "dist");
const SCOPE = "@vzlentin";

const Root = compile(obj({ version: str(), engines: map(str()), dependencies: map(str()) }, { open: true }));

type Code = {
	readonly name: string;
	readonly description: string;
	/** The folders of the repository that the package has. */
	readonly folders: readonly string[];
	readonly bin: Readonly<Record<string, string>>;
};

const HARNESS: Code = {
	name: `${SCOPE}/harness`,
	description: "Durable agents on a machine with Pi: a host that keeps them, and the `harness` command",
	folders: ["packages/harness", "packages/tui", "extensions/pi-agents"],
	bin: { harness: "extensions/pi-agents/cli.js" },
};

const WORKFLOWS: Code = {
	name: `${SCOPE}/workflows`,
	description: "Durable coding workflows: agents that build, review and judge a change on a branch of its own",
	folders: ["packages/workflows", "packages/kit", "extensions/pi-workflows"],
	bin: { workflows: "extensions/pi-workflows/bin.js" },
};

/** A package that Pi installs. Each of its modules gives the default export of a module of the code. */
type Extension = {
	readonly name: string;
	readonly description: string;
	readonly folder: string;
	readonly modules: Readonly<Record<string, string>>;
	readonly needs: readonly string[];
	readonly fields: Readonly<Record<string, unknown>>;
};

const PI_AGENTS: Extension = {
	name: `${SCOPE}/pi-agents`,
	description: "Subagents that outlive the Pi session: the subagent tool, /subagent and their live line",
	folder: "extensions/pi-agents",
	modules: { "index.js": `${HARNESS.name}/extensions/pi-agents/index.js` },
	needs: [HARNESS.name],
	fields: { pi: { extensions: ["./index.js"], skills: ["./skills"] } },
};

const PI_WORKFLOWS: Extension = {
	name: `${SCOPE}/pi-workflows`,
	description: "Durable coding workflows in Pi: the workflow tool, /workflows and the workflows skill",
	folder: "extensions/pi-workflows",
	modules: {
		"index.js": `${WORKFLOWS.name}/extensions/pi-workflows/extension.js`,
		"entry.js": `${WORKFLOWS.name}/extensions/pi-workflows/entry.js`,
	},
	needs: [PI_AGENTS.name, WORKFLOWS.name],
	fields: {
		pi: {
			// npm puts pi-agents beside this package, or in it. Pi loads a file that both packages name once.
			extensions: ["./index.js", "../pi-agents/index.js", `./node_modules/${PI_AGENTS.name}/index.js`],
			skills: ["./skills", "../pi-agents/skills", `./node_modules/${PI_AGENTS.name}/skills`],
		},
		piDurable: { extensions: ["./entry.js"] },
	},
};

const root: unknown = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));

if (!Root.check(root)) throw new Error("package.json needs a version, engines and dependencies");

const { version, engines, dependencies } = root;

await rm(OUT, { recursive: true, force: true });

await packCode(HARNESS, []);

await packCode(WORKFLOWS, [HARNESS]);

await packExtension(PI_AGENTS);

await packExtension(PI_WORKFLOWS);

process.stdout.write(`${relative(process.cwd(), OUT) || "."}: 4 packages, version ${version}\n`);

/** The JavaScript of the folders of `code`, where an import of a folder of `others` names their package. */
async function packCode(code: Code, others: readonly Code[]): Promise<void> {
	const out = folderOf(code.name);
	const needs = new Set<string>();

	for (const folder of code.folders) {
		for await (const file of glob(`${folder}/**/*`, {
			cwd: ROOT,
			exclude: (path) => /(^|\/)(test|skills)$/.test(path),
		})) {
			if (!/\.(ts|js|md)$/.test(file)) continue;
			const isCode = file.endsWith(".ts") && !file.endsWith(".d.ts");
			const target = join(out, isCode ? file.replace(/ts$/, "js") : file);

			await mkdir(dirname(target), { recursive: true });

			if (isCode) await writeFile(target, compiled(await readFile(join(ROOT, file), "utf8"), file, others, needs));
			else await cp(join(ROOT, file), target);
		}
	}

	await writeManifest(code.name, {
		description: code.description,
		bin: code.bin,
		exports: { "./*": "./*" },
		dependencies: Object.fromEntries([...needs].sort().map((name) => [name, versionOf(name)])),
	});
}

/** `source` without its types. Adds the packages that it imports to `needs`. */
function compiled(source: string, file: string, others: readonly Code[], needs: Set<string>): string {
	return stripTypeScriptTypes(source).replace(
		/(\bfrom |\bimport |\bimport\()"([^"]+)"/g,
		(_, before: string, name: string) => {
			const target = targetOf(name, file, others);
			const [scope = "", second = ""] = target.split("/");

			if (!target.startsWith(".") && !target.startsWith("node:")) {
				needs.add(scope.startsWith("@") ? `${scope}/${second}` : scope);
			}

			return `${before}"${target}"`;
		},
	);
}

/** What the import `name` of `file` is in a package. */
function targetOf(name: string, file: string, others: readonly Code[]): string {
	if (!name.startsWith(".")) return name;
	const path = posix.join(posix.dirname(file), name).replace(/\.ts$/, ".js");
	const other = others.find(({ folders }) => folders.some((folder) => path.startsWith(`${folder}/`)));

	return other === undefined ? name.replace(/\.ts$/, ".js") : `${other.name}/${path}`;
}

async function packExtension({ name, description, folder, modules, needs, fields }: Extension): Promise<void> {
	const out = folderOf(name);

	await mkdir(out, { recursive: true });
	await cp(join(ROOT, folder, "skills"), join(out, "skills"), { recursive: true });

	for (const [file, module] of Object.entries(modules)) {
		await writeFile(join(out, file), `export { default } from "${module}";\n`);
	}

	await writeManifest(name, {
		description,
		keywords: ["pi-package"],
		dependencies: Object.fromEntries(needs.map((need) => [need, versionOf(need)])),
		...fields,
	});
}

async function writeManifest(name: string, fields: Readonly<Record<string, unknown>>): Promise<void> {
	const manifest = {
		name,
		version,
		license: "MIT",
		repository: { type: "git", url: "git+https://github.com/Vzlentin/thermoloop.git" },
		type: "module",
		engines,
		publishConfig: { access: "public" },
		...fields,
	};

	await writeFile(join(folderOf(name), "package.json"), `${JSON.stringify(manifest, null, "\t")}\n`);

	for (const file of ["README.md", "CHANGELOG.md", "LICENSE"]) await cp(join(ROOT, file), join(folderOf(name), file));
}

function folderOf(name: string): string {
	return join(OUT, name.slice(SCOPE.length + 1));
}

function versionOf(name: string): string {
	const found = name.startsWith(`${SCOPE}/`) ? version : dependencies[name];

	if (found === undefined) throw new Error(`${name} is imported and is no dependency in package.json`);

	return found;
}
