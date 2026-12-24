import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { attach } from "./attach.ts";

/**
 * Shows the agent `handle` in the terminal of Pi, with `title` when given, until the user leaves the view, then gives
 * the terminal back to the chat. Outside the terminal mode of Pi, it says that the view needs that mode.
 */
export async function openConversation(
	{ mode, ui }: ExtensionCommandContext,
	handle: string,
	title?: string,
): Promise<void> {
	if (mode !== "tui") {
		ui.notify(`The view of ${title ?? handle} needs the terminal mode of Pi`, "info");

		return;
	}

	await ui.custom<void>(async (tui, _theme, _keybindings, done) => {
		tui.stop({ preserveScreen: true });

		try {
			await attach(handle, { terminal: tui.terminal, ...(title === undefined ? {} : { title }) });
		} finally {
			tui.start();
			tui.requestRender(true);
		}

		done();

		return { render: () => [], invalidate: () => {} };
	});
}
