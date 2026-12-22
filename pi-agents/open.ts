import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { ChildInfo } from "../harness/protocol/requests.ts";

/** Opens `conversation` in the Pi session of `host`. The conversation view is not installed, so it says how to read it. */
export async function openConversation(host: ExtensionCommandContext, conversation: ChildInfo): Promise<void> {
	host.ui.notify(`The conversation view is not installed. Run: harness status ${conversation.handle}`, "info");
}
