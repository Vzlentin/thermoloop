#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import type { Terminal } from "@earendil-works/pi-tui";
import { connect } from "../harness/client/client.ts";
import { errorMessage } from "../harness/protocol/requests.ts";
import { type Conversation, show } from "../tui/index.ts";

/**
 * Shows the agent `handle` of the harness host `host` on `terminal`, and steers it, until the user quits. Without
 * `host`, the host comes from `HARNESS_HOST` and the cwd. It starts the host when none runs.
 */
export async function attach(
	handle: string,
	options: { readonly host?: string | undefined; readonly terminal?: Terminal },
): Promise<void> {
	const client = await connect({ start: true, host: options.host });

	if (client === undefined) throw new Error("No harness host answered");

	try {
		const { view, child, lines } = await client.watch(handle);

		const conversation: Conversation = {
			title: child.name ?? child.handle,
			async *watch(signal) {
				signal.addEventListener("abort", () => client.close(), { once: true });
				yield view;

				for await (const line of lines) yield line.ops;
			},
			send: async (message) => {
				await client.request({ type: "input", requestId: randomUUID(), handle, message, followUp: false });
			},
			abort: async () => {
				await client.request({ type: "abort", handle });
			},
		};

		await show(conversation, options.terminal === undefined ? {} : { terminal: options.terminal });
	} finally {
		client.close();
	}
}

/** `node pi-agents/attach.ts [--host <name>] <handle>`: `harness attach`. */
async function main(args: readonly string[]): Promise<void> {
	const hosted = args[0] === "--host";
	const [handle, ...extra] = hosted ? args.slice(2) : args;

	if (handle === undefined || extra.length > 0) throw new Error("Usage: harness attach [--host <name>] <handle>");

	await attach(handle, { host: hosted ? args[1] : undefined });
}

if (import.meta.main) {
	main(process.argv.slice(2)).catch((cause: unknown) => {
		process.stderr.write(`${errorMessage(cause)}\n`);
		process.exitCode = 1;
	});
}
