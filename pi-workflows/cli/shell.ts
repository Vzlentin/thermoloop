import type { Door } from "./door.ts";

/** What the command gets from its process. */
export type Shell = {
	readonly door: Door;
	/** An absolute path. */
	readonly cwd: string;
	/** The folder of the kit. */
	readonly kitDir: string;
	/** The folder of `~/.config/workflows`. */
	readonly configDir: string;
	/** The piped stdin, or undefined when stdin is a terminal. */
	readonly stdin: () => Promise<string | undefined>;
	/** Each prints one line. */
	readonly stdout: (line: string) => void;
	readonly stderr: (line: string) => void;
	/** Aborted by Ctrl+C: the command starts no run, or leaves the run that it follows, and the run goes on. */
	readonly interrupt: AbortSignal;
};

/** Ctrl+C ended the command. */
export const INTERRUPTED = 130;
