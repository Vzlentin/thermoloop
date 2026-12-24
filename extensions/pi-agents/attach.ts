import { randomUUID } from "node:crypto";
import type { Terminal } from "@earendil-works/pi-tui";
import { connect } from "../../packages/harness/client/client.ts";
import { type Conversation, show } from "../../packages/tui/index.ts";

/**
 * Shows the agent `handle` of the harness host `host` on `terminal`, and steers it, until the user quits. Without
 * `host`, the host comes from `HARNESS_HOST` and the cwd. It starts the host when none runs. The view shows `title`,
 * else the name or the handle of the agent.
 */
export async function attach(
	handle: string,
	options: { readonly host?: string | undefined; readonly terminal?: Terminal; readonly title?: string },
): Promise<void> {
	const client = await connect({ start: true, host: options.host });

	if (client === undefined) throw new Error("No harness host answered");

	try {
		const { view, child, lines } = await client.watch(handle);

		const conversation: Conversation = {
			title: options.title ?? child.name ?? child.handle,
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
