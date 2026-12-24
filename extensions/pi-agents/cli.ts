#!/usr/bin/env node
/** The `harness` command of a person: the commands of the harness, and `attach`, which needs the terminal view. */
import { parseArgs } from "node:util";
import { COMMANDS, main, usage } from "../../packages/harness/cli.ts";
import { attach } from "./attach.ts";

COMMANDS.set("attach", {
	usage: ["  harness attach [--host <name>] <handle>"],
	async run(args, host) {
		const { values, positionals } = parseArgs({ args, options: { host: { type: "string" } }, allowPositionals: true });
		const [handle, ...extra] = positionals;

		if (handle === undefined || extra.length > 0) usage();
		await attach(handle, { host: values.host ?? host });
	},
});

await main();
