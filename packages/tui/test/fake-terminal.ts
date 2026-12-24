import type { Terminal } from "@earendil-works/pi-tui";

const ESC = "\x1b";

const BEL = "\x07";

/** SGR styles, and the OSC links and APC markers that a frame row carries. */
const ROW_SEQUENCE = new RegExp(`${ESC}\\[[\\d;]*m|${ESC}[\\]_][^${BEL}]*${BEL}`, "g");

/**
 * One row that an alternate-screen frame writes: the cursor moves to the row and clears it, and the text runs up to
 * the next cursor move or mode switch.
 */
const ROW_WRITE = new RegExp(`${ESC}\\[(\\d+);1H${ESC}\\[2K([\\s\\S]*?)(?=${ESC}\\[\\d+;\\d+H|${ESC}\\[\\?|$)`, "g");

/** The colours that a terminal reports: its default foreground and background, and its 16 ANSI colours. */
export type Palette = { readonly foreground: string; readonly background: string; readonly ansi: readonly string[] };

/** The Nord theme of Ghostty: the palette that the fake terminal reports by default. */
export const NORD: Palette = {
	foreground: "#d8dee9",
	background: "#2e3440",
	ansi: [
		"#3b4252",
		"#bf616a",
		"#a3be8c",
		"#ebcb8b",
		"#81a1c1",
		"#b48ead",
		"#88c0d0",
		"#e5e9f0",
		"#4c566a",
		"#bf616a",
		"#a3be8c",
		"#ebcb8b",
		"#81a1c1",
		"#b48ead",
		"#8fbcbb",
		"#eceff4",
	],
};

/** `#rrggbb` as the `rgb:rrrr/gggg/bbbb` of an OSC colour reply. */
function oscColor(hex: string): string {
	const channel = (start: number) => hex.slice(start, start + 2).repeat(2);

	return `rgb:${channel(1)}/${channel(3)}/${channel(5)}`;
}

/** The replies of a terminal with `palette` to the colour query of pi-tui, then the reply to its DA1 request. */
function colorReplies({ foreground, background, ansi }: Palette): string[] {
	return [
		`${ESC}]10;${oscColor(foreground)}${BEL}`,
		`${ESC}]11;${oscColor(background)}${BEL}`,
		...ansi.map((color, index) => `${ESC}]4;${index};${oscColor(color)}${BEL}`),
		`${ESC}[?62;22c`,
	];
}

/**
 * A terminal that records what a TUI writes, lets a test type keys, and rebuilds the rows on the alternate screen. It
 * answers a colour query with `palette`, or never answers with `null`.
 */
export function fakeTerminal(options: { columns?: number; rows?: number; palette?: Palette | null } = {}) {
	const { columns = 80, rows = 24 } = options;
	let palette = options.palette === undefined ? NORD : options.palette;
	const writes: string[] = [];
	let input: (data: string) => void = () => {};
	let resized = (): void => {};

	const terminal = {
		start: (onInput: (data: string) => void, onResize: () => void) => {
			input = onInput;
			resized = onResize;
		},
		stop: () => {},
		drainInput: async () => {},
		write: (data: string) => {
			writes.push(data);

			if (palette !== null && data.includes(`${ESC}]11;?`)) {
				const replies = colorReplies(palette);

				setTimeout(() => {
					for (const reply of replies) input(reply);
				});
			}
		},
		columns,
		rows,
		kittyProtocolActive: false,
		moveBy: () => {},
		hideCursor: () => {},
		showCursor: () => {},
		clearLine: () => {},
		clearFromCursor: () => {},
		clearScreen: () => {},
		setTitle: () => {},
		setProgress: () => {},
		setProgramStatus: () => {},
	} satisfies Terminal;

	/** Each row that the alternate screen shows now, with its styles. */
	const styled = (): string[] => {
		const shown = Array.from({ length: terminal.rows }, () => "");

		for (const [, row = "1", text = ""] of writes.join("").matchAll(ROW_WRITE)) {
			const index = Number(row) - 1;

			if (index < shown.length) shown[index] = text;
		}

		return shown;
	};

	return {
		terminal,
		/** Answers the next colour queries with `next`. */
		setPalette: (next: Palette) => {
			palette = next;
		},
		/** Gives the terminal `width` columns. */
		resize: (width: number) => {
			terminal.columns = width;
			resized();
		},
		/** Types `data` into the terminal. */
		send: (data: string) => input(data),
		/** Types each character of `text`, one key at a time. */
		type: (text: string) => {
			for (const key of text) input(key);
		},
		styled,
		/** The visible text of each row that the alternate screen shows now, without its styles. */
		screen: (): string[] => styled().map((row) => row.replace(ROW_SEQUENCE, "").trimEnd()),
		/** Resolves once the TUI has written nothing for 200 ms. */
		quiet: async (): Promise<void> => {
			let count = -1;

			while (count !== writes.length) {
				count = writes.length;
				await new Promise((resolve) => setTimeout(resolve, 200));
			}
		},
	};
}

export type FakeTerminal = ReturnType<typeof fakeTerminal>;
