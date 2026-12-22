import {
	CombinedAutocompleteProvider,
	type Component,
	Editor,
	type SlashCommand,
	type TUI,
} from "@earendil-works/pi-tui";
import { resolveFrame } from "./density.ts";
import { fitWidth, ink, muted, type Pen } from "./pen.ts";

/** The commands of the composer, which the `/` autocomplete offers. */
export const COMMANDS = [
	{ name: "expand", description: "Toggle thinking and tool call details" },
	{ name: "abort", description: "Abort the active turn" },
	{ name: "vc", description: "Select and copy a block of the transcript" },
	{ name: "quit", description: "Exit" },
] as const satisfies readonly SlashCommand[];

export type Command = (typeof COMMANDS)[number]["name"];

/** The command that `text` names, such as `expand` for `/expand`, or undefined for a message. */
export function commandOf(text: string): Command | undefined {
	return COMMANDS.find((command) => text.trim() === `/${command.name}`)?.name;
}

/** The hint of the empty composer: how to leave the view, how to stop the agent, and the commands. */
const COMPOSER_HINT = "esc leave · /abort stop · / commands";

/**
 * The composer: a pi-tui `Editor` with the `/` autocomplete of the commands, placed in the frame of the pane. An
 * empty composer shows its hint after the cursor.
 */
export class Composer implements Component {
	readonly editor: Editor;
	private readonly pen: () => Pen;

	constructor(tui: TUI, pen: () => Pen) {
		this.pen = pen;
		const accent = (text: string): string => ink(pen(), text, pen().palette.marks.accent, { bold: true });
		const quiet = (text: string): string => muted(pen(), text);

		this.editor = new Editor(tui, {
			borderColor: quiet,
			selectList: {
				selectedPrefix: accent,
				selectedText: accent,
				description: quiet,
				scrollInfo: quiet,
				noMatch: quiet,
			},
		});
		this.editor.setAutocompleteProvider(new CombinedAutocompleteProvider([...COMMANDS], process.cwd()));
		this.editor.focused = true;
	}

	render(width: number): string[] {
		const frame = resolveFrame(width);
		const pad = " ".repeat(frame.margin);
		const rendered = this.editor.render(frame.contentWidth);
		const [top, first, ...rest] = rendered;

		const lines =
			top === undefined || first === undefined || this.editor.getText().length > 0
				? rendered
				: [top, fitWidth(`${first.trimEnd()} ${muted(this.pen(), COMPOSER_HINT)}`, frame.contentWidth), ...rest];

		return lines.map((line) => (line.length === 0 ? "" : pad + line));
	}

	invalidate(): void {
		this.editor.invalidate();
	}
}
