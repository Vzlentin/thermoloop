import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { ChildInfo } from "../harness/protocol/requests.ts";
import { attach } from "./attach.ts";

/**
 * Shows `child` in the terminal of Pi until the user quits the view, then gives the terminal back to the chat. Outside
 * the terminal mode of Pi, it gives the command that shows the child.
 */
export async function openConversation({ mode, ui }: ExtensionCommandContext, { handle }: ChildInfo): Promise<void> {
	if (mode !== "tui") {
		ui.notify(`Run in a terminal: harness attach ${handle}`, "info");

		return;
	}

	await ui.custom<void>(async (tui, _theme, _keybindings, done) => {
		tui.stop({ preserveScreen: true });

		try {
			await attach(handle, { terminal: tui.terminal });
		} finally {
			tui.start();
			tui.requestRender(true);
		}

		done();

		return { render: () => [], invalidate: () => {} };
	});
}
