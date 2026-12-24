#!/usr/bin/env node
import { enableCompileCache } from "node:module";
import { addAbortSignal } from "node:stream";
import { text } from "node:stream/consumers";
import { requireNode } from "../../packages/harness/protocol/node.ts";

enableCompileCache();

// Before the import of a module that a lower version cannot load.
try {
	requireNode();
} catch (error) {
	process.stderr.write(`workflows: ${error instanceof Error ? error.message : String(error)}\n`);
	process.exit(1);
}

const interrupt = new AbortController();

// Before the modules load, which takes a moment. Once: a second Ctrl+C ends the process.
process.once("SIGINT", () => interrupt.abort());

const [{ main }, { CONFIG_DIR, EARLIER_STATE, KIT_DIR, readVersion }] = await Promise.all([
	import("./cli/main.ts"),
	import("./folders.ts"),
]);

// The reader can go first, as with `| head`.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
	if (error.code !== "EPIPE") throw error;
	process.exit();
});

process.exitCode = await main(process.argv.slice(2), {
	// The client of the host and the terminal view load only for a command that needs them.
	door: { call: async (verb, input) => (await import("./door.ts")).harnessDoor.call(verb, input) },
	cwd: process.cwd(),
	kitDir: KIT_DIR,
	configDir: CONFIG_DIR,
	version: readVersion,
	earlierState: EARLIER_STATE,
	stdin: async () => (process.stdin.isTTY ? undefined : text(addAbortSignal(interrupt.signal, process.stdin))),
	stdout: (line) => process.stdout.write(`${line}\n`),
	stderr: (line) => process.stderr.write(`${line}\n`),
	interrupt: interrupt.signal,
	attach: async (handle, title) => (await import("../pi-agents/attach.ts")).attach(handle, { title }),
});
