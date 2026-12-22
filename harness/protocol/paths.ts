import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The CLI of this install, which the detached starts of the host run with this Node: `cli.js` next to the built
 * modules, or `cli.ts` in a checkout, which Node runs with type stripping.
 */
export function cliPath(): string {
	return fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "../cli.ts" : "../cli.js", import.meta.url));
}

/** The folder of the harness in the config and the state folder of the user. */
const FOLDER = "pi-agents";

/** A config file: `$XDG_CONFIG_HOME/pi-agents/<file>`, default `~/.config/pi-agents/<file>`. */
export function configPath(file: string): string {
	return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), FOLDER, file);
}

type StatePaths = { readonly dir: string; readonly socket: string; readonly log: string };

/** The state of the host `host`, in `$XDG_STATE_HOME/pi-agents/<host>`, default `~/.local/state/pi-agents/<host>`. */
export function statePaths(host: string): StatePaths {
	const dir = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), FOLDER, host);

	return { dir, socket: join(dir, "host.sock"), log: join(dir, "host.log") };
}
