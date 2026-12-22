// An extension for the test of a real Pi process: its command `/tools` shows the names of the tools that Pi loaded.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function tools(pi: ExtensionAPI): void {
	pi.registerCommand("tools", {
		handler: async (_args, ctx) => ctx.ui.notify(JSON.stringify(pi.getAllTools().map(({ name }) => name))),
	});
}
