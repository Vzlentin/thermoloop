#!/usr/bin/env node
import { addAbortSignal } from "node:stream";
import { text } from "node:stream/consumers";
import { attach } from "../pi-agents/attach.ts";
import { main } from "./cli/main.ts";
import { harnessDoor } from "./door.ts";
import { CONFIG_DIR, KIT_DIR } from "./folders.ts";

const interrupt = new AbortController();

// Once: a second Ctrl+C ends the process.
process.once("SIGINT", () => interrupt.abort());

process.exitCode = await main(process.argv.slice(2), {
	door: harnessDoor,
	cwd: process.cwd(),
	kitDir: KIT_DIR,
	configDir: CONFIG_DIR,
	stdin: async () => (process.stdin.isTTY ? undefined : text(addAbortSignal(interrupt.signal, process.stdin))),
	stdout: (line) => process.stdout.write(`${line}\n`),
	stderr: (line) => process.stderr.write(`${line}\n`),
	interrupt: interrupt.signal,
	attach: (handle, title) => attach(handle, { title }),
});
