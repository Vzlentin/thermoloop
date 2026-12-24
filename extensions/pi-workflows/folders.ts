import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, obj, str } from "@earendil-works/pi-schema";

/** `~/.config/workflows`. `XDG_CONFIG_HOME` moves it. */
export const CONFIG_DIR = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "workflows");

/** The state folder of the harness of version 0.9. `XDG_STATE_HOME` moves it. */
export const EARLIER_STATE = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "harness");

export const KIT_DIR = fileURLToPath(new URL("../../packages/kit", import.meta.url));

const manifest = compile(obj({ version: str() }, { open: true }));

/** The version in the `package.json` beside the folders of the code. */
export async function readVersion(): Promise<string> {
	const file: unknown = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));

	return manifest.check(file) ? file.version : "unknown";
}
