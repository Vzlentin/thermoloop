import { spawn } from "node:child_process";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The system that a copy runs on: its platform, its environment, and its programs. */
type System = {
	readonly platform: NodeJS.Platform;
	readonly env: NodeJS.ProcessEnv;
	/** Runs `command` with `args`, with the file `input` as its standard input. */
	readonly run: (command: string, args: readonly string[], input: string) => Promise<void>;
};

/** The longest base64 payload of an OSC 52 write. */
const MAX_OSC52_LENGTH = 100_000;

/** The programs that put text on the clipboard on this platform and display, in the order that the copy tries them. */
function textCopiers(
	platform: NodeJS.Platform,
	env: NodeJS.ProcessEnv,
): ReadonlyArray<readonly [string, readonly string[]]> {
	if (platform === "darwin") return [["pbcopy", []]];

	return [
		...(env.WAYLAND_DISPLAY ? [["wl-copy", ["--type", "text/plain"]] as const] : []),
		...(env.DISPLAY
			? [["xclip", ["-selection", "clipboard"]] as const, ["xsel", ["--clipboard", "--input"]] as const]
			: []),
	];
}

/** Gives the text as standard input to the first clipboard program that takes it, and tells whether one took it. */
async function copiedByProgram(system: System, text: string): Promise<boolean> {
	const copiers = textCopiers(system.platform, system.env);

	if (copiers.length === 0) return false;
	const dir = await mkdtemp(join(tmpdir(), "tui-copy-"));

	try {
		const file = join(dir, "text");
		await writeFile(file, text);

		for (const [command, args] of copiers) {
			const took = await system.run(command, args, file).then(
				() => true,
				() => false,
			);

			if (took) return true;
		}

		return false;
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

/**
 * Puts the text on the clipboard: with the first clipboard program of `system` that takes it, and with an
 * OSC 52 write to the terminal in a remote session, or on a Linux machine with no display where no program took it.
 */
export async function copyText(system: System, writeTerminal: (data: string) => void, text: string): Promise<void> {
	const { platform, env } = system;
	const copied = await copiedByProgram(system, text);
	const remote = Boolean(env.SSH_CONNECTION || env.SSH_CLIENT || env.MOSH_CONNECTION);
	const headless = platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY;

	if (remote || (!copied && headless)) {
		const encoded = Buffer.from(text).toString("base64");

		if (encoded.length <= MAX_OSC52_LENGTH) {
			writeTerminal(`\x1b]52;c;${encoded}\x07`);

			return;
		}

		if (!copied) throw new Error("The text is too long for an OSC 52 copy");
	}

	if (!copied) throw new Error("A copy needs pbcopy, wl-copy, xclip or xsel, or a terminal that takes OSC 52");
}

/**
 * Runs the command with the file as its standard input. A clipboard program can stay in the background to serve the
 * clipboard, so this waits for the exit of the command, not for the end of its output.
 */
async function runWithInput(command: string, args: readonly string[], file: string): Promise<void> {
	const input = await open(file, "r");

	try {
		await new Promise<void>((done, fail) => {
			const child = spawn(command, args, { stdio: [input.fd, "ignore", "ignore"] });
			child.on("error", fail);
			child.on("exit", (code) => (code === 0 ? done() : fail(new Error(`${command} exited with code ${code}`))));
		});
	} finally {
		await input.close();
	}
}

/** Puts the text on the clipboard of this process, and writes OSC 52 with `writeTerminal`. */
export function processCopyText(writeTerminal: (data: string) => void): (text: string) => Promise<void> {
	const system: System = { platform: process.platform, env: process.env, run: runWithInput };

	return (text) => copyText(system, writeTerminal, text);
}
