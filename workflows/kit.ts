// The files of the kit, which come with the host. This is the only module that reads the disk of the host's process.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** Texts of files, by the name of the file without its extension. */
export type Texts = { [name: string]: string };

export type Kit = {
	readonly scripts: Texts;
	readonly prompts: Texts;
	readonly lib: Texts;
	/** `script.d.ts`, which declares the names of the lib. */
	readonly declarations: string;
};

export async function readKit(kitDir: string): Promise<Kit> {
	const [scripts, prompts, lib, declarations] = await Promise.all([
		readTexts(join(kitDir, "scripts"), ".js"),
		readTexts(join(kitDir, "prompts"), ".md"),
		readTexts(join(kitDir, "lib"), ".js"),
		readFile(join(kitDir, "script.d.ts"), "utf8"),
	]);

	return { scripts, prompts, lib, declarations };
}

async function readTexts(folder: string, extension: string): Promise<Texts> {
	const files = (await readdir(folder)).filter((file) => file.endsWith(extension)).sort();

	const texts = await Promise.all(
		files.map(async (file) => [file.slice(0, -extension.length), await readFile(join(folder, file), "utf8")] as const),
	);

	return Object.fromEntries(texts);
}
