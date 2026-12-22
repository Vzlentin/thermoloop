import {
	type Color,
	colorToOklch,
	colorToRgb,
	getTerminalColorMode,
	mixColors,
	type RgbColor,
	type RgbColorValue,
	rgbColor,
	styleText,
	type Terminal,
	type TerminalColorScheme,
	type TerminalColors,
	TuiAltScreen,
	type TuiStopOptions,
} from "@earendil-works/pi-tui";
import type { Pen } from "./pen.ts";

/** ANSI palette slots that seed the theme marks. */
const ERROR_SLOT = 1;
const SUCCESS_SLOT = 2;
const ACCENT_SLOT = 3;

/** Ask the terminal for its color scheme. The reply comes back through the TUI's color scheme listeners. */
const SCHEME_QUERY = "\x1b[?996n";

/** How long a color query waits for the terminal before the fallback colors stand in. */
const QUERY_TIMEOUT_MS = 200;

/** WCAG 2 contrast ratio that body text must reach. */
const TEXT_MINIMUM_WCAG_CONTRAST = 4.5;

/** The colors and scheme that a terminal reported. */
interface TerminalReport {
	readonly colors: TerminalColors;
	readonly scheme: TerminalColorScheme | undefined;
}

/** The semantic marks that the screen draws with. */
interface ThemeMarks {
	readonly accent: RgbColorValue;
	readonly secondary: RgbColorValue;
	readonly success: RgbColorValue;
	readonly error: RgbColorValue;
	readonly muted: RgbColorValue;
}

/** The resolved system palette for one terminal appearance, in sRGB with whole channels. */
export interface SystemPalette {
	readonly appearance: TerminalColorScheme;
	readonly background: RgbColorValue;
	readonly foreground: RgbColorValue;
	/** A panel one step off the background. */
	readonly surface: RgbColorValue;
	/** The background tint of a selected row. */
	readonly selection: RgbColorValue;
	readonly marks: ThemeMarks;
}

/** The colors that stand in for each color that the terminal does not report. */
const FALLBACK_PALETTES: Readonly<Record<TerminalColorScheme, SystemPalette>> = {
	dark: {
		appearance: "dark",
		background: rgbColor(30, 30, 30),
		foreground: rgbColor(212, 212, 212),
		surface: rgbColor(42, 42, 42),
		selection: rgbColor(66, 59, 44),
		marks: {
			accent: rgbColor(220, 180, 80),
			secondary: rgbColor(217, 195, 146),
			success: rgbColor(106, 190, 120),
			error: rgbColor(240, 100, 100),
			muted: rgbColor(123, 123, 123),
		},
	},
	light: {
		appearance: "light",
		background: rgbColor(255, 255, 255),
		foreground: rgbColor(31, 31, 31),
		surface: rgbColor(235, 235, 235),
		selection: rgbColor(233, 221, 204),
		marks: {
			accent: rgbColor(154, 103, 0),
			secondary: rgbColor(95, 70, 32),
			success: rgbColor(26, 127, 55),
			error: rgbColor(207, 34, 46),
			muted: rgbColor(123, 123, 123),
		},
	},
};

const UNREPORTED: TerminalReport = { colors: {}, scheme: undefined };

/** Environment variables that the light or dark resolution reads. */
type ThemeEnv = Readonly<Record<string, string | undefined>>;

function oklabLightness({ r, g, b }: RgbColor): number {
	return colorToOklch(rgbColor(r, g, b)).l;
}

function relativeLuminance({ r, g, b }: RgbColor): number {
	const linear = (channel: number): number => {
		const value = channel / 255;

		return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	};

	return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function wcagContrast(first: RgbColor, second: RgbColor): number {
	const a = relativeLuminance(first);
	const b = relativeLuminance(second);

	return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/**
 * Light or dark from a reported background: the direction of the foreground when text is readable that way,
 * otherwise dark when white text has more contrast on the background than black text.
 */
function backgroundAppearance(background: RgbColor, foreground: RgbColor | undefined): TerminalColorScheme {
	const whiteContrast = wcagContrast({ r: 255, g: 255, b: 255 }, background);
	const blackContrast = wcagContrast({ r: 0, g: 0, b: 0 }, background);

	if (foreground !== undefined) {
		const foregroundL = oklabLightness(foreground);
		const backgroundL = oklabLightness(background);

		if (Math.abs(foregroundL - backgroundL) > 0.05) {
			const appearance = foregroundL > backgroundL ? "dark" : "light";
			const best = appearance === "dark" ? whiteContrast : blackContrast;

			if (best >= TEXT_MINIMUM_WCAG_CONTRAST) return appearance;
		}
	}

	return whiteContrast >= blackContrast ? "dark" : "light";
}

/** Light or dark from `COLORFGBG` (`fg;bg` or `fg;xpm;bg`), classified by ANSI index like Vim does. */
function colorFgBgAppearance(env: ThemeEnv): TerminalColorScheme | undefined {
	const bg = env.COLORFGBG?.split(";").at(-1)?.trim();

	if (bg === undefined || !/^\d{1,2}$/.test(bg)) return undefined;

	const index = Number(bg);

	if (index > 15) return undefined;

	return index <= 6 || index === 8 ? "dark" : "light";
}

/** Light or dark: the reported background first, then the reported color scheme, then `COLORFGBG`, then dark. */
function resolveAppearance({ colors, scheme }: TerminalReport, env: ThemeEnv): TerminalColorScheme {
	if (colors.background !== undefined) return backgroundAppearance(colors.background, colors.foreground);

	return scheme ?? colorFgBgAppearance(env) ?? "dark";
}

/** A color in sRGB with whole channels, so equal colors compare equal. */
function settle(color: Color): RgbColorValue {
	const { r, g, b } = colorToRgb(color);

	return rgbColor(Math.round(r), Math.round(g), Math.round(b));
}

/** An OKLab mix of two colors, settled in sRGB. */
function mix(first: Color, second: Color, amount: number): RgbColorValue {
	return settle(mixColors(first, second, amount));
}

/** The color that the terminal reported, or the fallback color when it reported none. */
function reportedOr(reported: RgbColor | undefined, fallback: RgbColor): RgbColorValue {
	const { r, g, b } = reported ?? fallback;

	return settle(rgbColor(r, g, b));
}

/**
 * Resolve the system palette from a terminal report. A reported color always wins; the fallback palette of the
 * resolved appearance stands in only for the colors that the terminal did not report.
 */
function resolveSystemPalette(report: TerminalReport, env: ThemeEnv): SystemPalette {
	const { colors } = report;
	const appearance = resolveAppearance(report, env);
	const fallback = FALLBACK_PALETTES[appearance];
	const background = reportedOr(colors.background, fallback.background);
	const foreground = reportedOr(colors.foreground, fallback.foreground);
	const accent = reportedOr(colors.palette?.[ACCENT_SLOT], fallback.marks.accent);

	return {
		appearance,
		background,
		foreground,
		surface: mix(background, foreground, 0.08),
		selection: mix(background, accent, 0.22),
		marks: {
			accent,
			secondary: mix(accent, foreground, 0.45),
			success: reportedOr(colors.palette?.[SUCCESS_SLOT], fallback.marks.success),
			error: reportedOr(colors.palette?.[ERROR_SLOT], fallback.marks.error),
			muted: mix(foreground, background, 0.45),
		},
	};
}

/**
 * Bind the system palette to a started TUI, and give the palette of now. The palette starts from the fallback colors,
 * takes the colors that `queryTerminalColors` reports (also late ones), and resolves again when the terminal reports
 * a color scheme change. It calls `onChange` after each new palette. `dispose` ends the binding.
 */
function bindSystemTheme(
	tui: TuiAltScreen,
	env: ThemeEnv,
	onChange: () => void,
): { palette: () => SystemPalette; dispose: () => void } {
	let report = UNREPORTED;
	let palette = resolveSystemPalette(report, env);
	let query = 0;
	let disposed = false;

	const apply = (next: TerminalReport): void => {
		if (disposed) return;

		report = next;
		const resolved = resolveSystemPalette(report, env);

		if (JSON.stringify(resolved) === JSON.stringify(palette)) return;

		palette = resolved;
		onChange();
	};

	/** Query the terminal colors. Only the replies to the latest query count, because a scheme switch outdates the rest. */
	const queryColors = (): void => {
		query += 1;
		const current = query;

		const accept = (colors: TerminalColors): void => {
			if (current === query) apply({ ...report, colors });
		};

		void tui.queryTerminalColors({ timeoutMs: QUERY_TIMEOUT_MS, onLateReply: accept }).then(accept);
	};

	const stopSchemes = tui.onTerminalColorSchemeChange((scheme) => {
		if (scheme === report.scheme) return;

		if (report.scheme === undefined) {
			apply({ ...report, scheme });

			return;
		}

		apply({ colors: {}, scheme });
		queryColors();
	});

	queryColors();
	tui.terminal.write(SCHEME_QUERY);

	return {
		palette: () => palette,
		dispose: () => {
			disposed = true;
			stopSchemes();
		},
	};
}

/** The label that a scrolled transcript shows on its last row; a click on it jumps to the end. */
const JUMP_TO_LATEST = " ↓ Jump to latest message · ctrl+end ";

/** A started alt-screen TUI with its bound system theme. The owner calls `stop` once. */
export interface SystemTui {
	readonly tui: TuiAltScreen;
	/** The current palette and the color mode of the terminal. */
	readonly pen: () => Pen;
	readonly stop: (options: TuiStopOptions) => void;
}

/**
 * Start an alt-screen TUI on `terminal` that follows the terminal theme: it turns on the color scheme notifications, so
 * the terminal reports a switch between light and dark, and it renders again on each palette change. A scrolled
 * transcript shows the jump-to-latest label. `copySelection` puts a mouse selection on the clipboard; without it, the
 * TUI copies with an OSC 52 write.
 */
export function startSystemTui(terminal: Terminal, copySelection?: (text: string) => Promise<void>): SystemTui {
	const mode = getTerminalColorMode();
	let palette = (): SystemPalette => resolveSystemPalette(UNREPORTED, process.env);
	const pen = (): Pen => ({ palette: palette(), mode });

	const tui = new TuiAltScreen(terminal, undefined, undefined, {
		wheelScrollLines: "auto",
		...(copySelection === undefined
			? {}
			: {
					copySelection: async (text: string) => {
						try {
							await copySelection(text);

							return true;
						} catch (error) {
							return error instanceof Error ? error.message : false;
						}
					},
				}),
		searchMatchStyle: (text) => styleText(text, { bg: pen().palette.selection }, mode),
		searchCurrentMatchStyle: (text) =>
			styleText(text, { fg: pen().palette.background, bg: pen().palette.marks.accent, bold: true }, mode),
		scrollToEndIndicator: () =>
			styleText(JUMP_TO_LATEST, { fg: pen().palette.marks.accent, bg: pen().palette.surface }, mode),
	});

	tui.setTerminalColorSchemeNotifications(true);
	tui.start();

	const theme = bindSystemTheme(tui, process.env, () => tui.requestRender());

	palette = theme.palette;

	return {
		tui,
		pen,
		stop: (options) => {
			theme.dispose();
			tui.stop(options);
		},
	};
}
