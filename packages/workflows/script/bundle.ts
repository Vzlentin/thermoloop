// What a run needs of the files of the kit and of the project. A run saves it before it starts, so an edit of a file
// changes only the runs that start later.
import { join } from "node:path";
import { type Config, type ConfigMachine, readConfig } from "../config.ts";
import { topLevel } from "../git/worktree.ts";
import { type Env, found, valueOf } from "../machine/machine.ts";
import type { StartRequest } from "../verbs.ts";
import { readKit, type Texts } from "./kit.ts";

export type Bundle = {
	scripts: Texts;
	/** The code of the kit's `lib/`, as constants of the names that the kit's `script.d.ts` declares. */
	lib: string;
	/** The instructions of each prompt. */
	prompts: Texts;
	/** What the project adds at the end of a prompt, from `prompts/<name>.after.md`. */
	after: Texts;
	config: Config;
	/** The model and thinking level of the agent that started the run, under the roles. */
	caller?: NonNullable<StartRequest["caller"]>;
};

const AFTER = ".after";

/** The files of the kit, with those of the project of `cwd` over them, and the settings of both levels. */
export async function loadBundle(kitDir: string, at: ConfigMachine, cwd: string): Promise<Bundle> {
	const project = await projectFolder(at, cwd);

	const [config, kit, scripts, prompts] = await Promise.all([
		readConfig(at, project),
		readKit(kitDir),
		readFolder(at, join(project, "scripts"), ".js"),
		readFolder(at, join(project, "prompts"), ".md"),
	]);

	const bundle: Bundle = {
		scripts: { ...kit.scripts, ...scripts },
		lib: libOf(Object.values(kit.lib).join("\n"), kit.declarations),
		prompts: {},
		after: {},
		config,
	};

	for (const [name, text] of Object.entries({ ...kit.prompts, ...prompts })) {
		if (name.endsWith(AFTER)) bundle.after[name.slice(0, -AFTER.length)] = instructionsOf(text);
		else bundle.prompts[name] = instructionsOf(text);
	}

	const lost = Object.keys(bundle.after).find((name) => !Object.hasOwn(bundle.prompts, name));

	if (lost !== undefined) throw new Error(`${join(project, "prompts", `${lost}.after.md`)} adds to no prompt`);

	return bundle;
}

/** `.workflows/` at the top of the Git repository of `cwd`, or in `cwd` outside a repository. */
async function projectFolder(at: Env, cwd: string): Promise<string> {
	return join((await topLevel(at, cwd)) ?? cwd, ".workflows");
}

/** The files of `folder` that end in `extension`, by name. A missing folder has none. */
async function readFolder({ env, context }: Env, folder: string, extension: string): Promise<Texts> {
	const files = (found(await env.listDir(folder, context)) ?? [])
		.map(({ name }) => name)
		.filter((name) => name.endsWith(extension))
		.sort();

	const texts = await Promise.all(
		files.map(
			async (file) =>
				[file.slice(0, -extension.length), valueOf(await env.readTextFile(join(folder, file), context))] as const,
		),
	);

	return Object.fromEntries(texts);
}

/** The code of the lib in a function that gives the names that the kit declares. Its other names stay inside. */
function libOf(code: string, declarations: string): string {
	const own = new Set(
		Array.from(code.matchAll(/^(?:async function|function|const|let|class) (\w+)/gm), ([, name]) => name),
	);

	const names = Array.from(declarations.matchAll(/^declare (?:const|function) (\w+)/gm), ([, name]) => name)
		.filter((name) => own.has(name))
		.join(", ");

	return `const { ${names} } = (() => {\n${code}\nreturn { ${names} };\n})();`;
}

/** The body of a prompt template, without its frontmatter and its last `$@`. */
export function instructionsOf(template: string): string {
	const body = template.startsWith("---\n") ? template.slice(template.indexOf("\n---\n", 4) + 5) : template;

	return body.trim().replace(/\$@$/, "").trim();
}

/** The prompt `name`: its instructions, what the project adds, then each input that is not blank as a section. */
export function renderPrompt(
	{ prompts, after }: Pick<Bundle, "prompts" | "after">,
	name: string,
	inputs: Readonly<Record<string, string>>,
): string {
	const sections = Object.entries(inputs)
		.filter(([, value]) => value.trim() !== "")
		.map(([input, value]) => `## ${input}\n${value.trim()}`);

	return [prompts[name], after[name], ...sections].filter((part) => part !== undefined && part !== "").join("\n\n");
}

/** Throws for the first `prompts.<name>(` of `source` that has no template. */
export function checkPrompts(source: string, name: string, prompts: Texts): void {
	const missing = Array.from(source.matchAll(/\bprompts\.([A-Za-z_$][\w$]*)\s*\(/g), ([, prompt]) => prompt ?? "").find(
		(prompt) => !Object.hasOwn(prompts, prompt),
	);

	if (missing !== undefined) throw new Error(`${name} uses prompts.${missing}, which has no template`);
}
