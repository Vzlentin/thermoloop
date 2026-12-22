import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** `~/.config/workflows`. `XDG_CONFIG_HOME` moves it. */
export const CONFIG_DIR = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "workflows");

export const KIT_DIR = fileURLToPath(new URL("../kit", import.meta.url));
