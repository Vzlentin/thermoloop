import type { Door } from "./door.ts";

/** What the command gets from its process. */
export type Shell = {
	readonly door: Door;
	/** The real path of the folder of the process. */
	readonly cwd: string;
	/** The folder of the kit. */
	readonly kitDir: string;
	/** The folder of `~/.config/workflows`. */
	readonly configDir: string;
	/** The version of the package. */
	readonly version: () => Promise<string>;
	/** The state folder of the harness of version 0.9, which has the runs of that version. */
	readonly earlierState: string;
	/** The piped stdin, or undefined when stdin is a terminal. */
	readonly stdin: () => Promise<string | undefined>;
	/** Each prints one line. */
	readonly stdout: (line: string) => void;
	readonly stderr: (line: string) => void;
	/** Aborted by Ctrl+C: the command starts no run, or leaves the run that it follows, and the run goes on. */
	readonly interrupt: AbortSignal;
	/** Shows the agent `handle` in the terminal, with `title`, until the person leaves the view. */
	readonly attach: (handle: string, title: string) => Promise<void>;
};

/** Ctrl+C ended the command. */
export const INTERRUPTED = 130;
