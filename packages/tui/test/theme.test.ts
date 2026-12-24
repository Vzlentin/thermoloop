import { setCapabilityOverrides } from "@earendil-works/pi-tui";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { assistant, type Chat, ESC, showChat, untilShown, user, view } from "./conversation.ts";
import { NORD } from "./fake-terminal.ts";

/** The accent of the terminal: slot 3 of the Nord palette of the fake terminal, #ebcb8b. */
const NORD_ACCENT = "\x1b[38;2;235;203;139m";

/** The accent of the dark fallback palette. */
const FALLBACK_ACCENT = "\x1b[38;2;220;180;80m";

/** A light palette whose accent, slot 3, is #b35900: not the accent of the light fallback palette. */
const LIGHT = {
	foreground: "#24292f",
	background: "#ffffff",
	ansi: NORD.ansi.map((color, index) => (index === 3 ? "#b35900" : color)),
};

const LIGHT_ACCENT = "\x1b[38;2;179;89;0m";

const HEADING = view([user(1, "Plan it"), assistant(2, "# Plan\n\nThe steps.")]);

beforeAll(() => {
	setCapabilityOverrides({ trueColor: true });
	vi.stubEnv("COLORFGBG", undefined);
});

afterAll(() => {
	setCapabilityOverrides({});
	vi.unstubAllEnvs();
});

/** The row of `chat` that shows the heading `Plan`, with its styles. */
function headingRow(chat: Chat): string {
	const index = chat.screen().findIndex((row) => row.trim() === "Plan");

	return chat.styled()[index] ?? "";
}

describe("the theme", () => {
	it("takes its colours from the palette of the terminal", async () => {
		const chat = showChat(HEADING);

		await untilShown(chat, "The steps.");
		await vi.waitFor(() => expect(headingRow(chat)).toContain(NORD_ACCENT));
		expect(headingRow(chat)).not.toContain(FALLBACK_ACCENT);
	});

	it("uses the fallback palette when the terminal does not answer", async () => {
		const chat = showChat(HEADING, { terminal: { palette: null } });

		await untilShown(chat, "The steps.");
		await new Promise((resolve) => setTimeout(resolve, 1_000));
		await chat.quiet();

		expect(headingRow(chat)).toContain(FALLBACK_ACCENT);
	});

	it("asks the terminal for its colours again when its colour scheme changes", async () => {
		const chat = showChat(HEADING);

		await untilShown(chat, "The steps.");
		await vi.waitFor(() => expect(headingRow(chat)).toContain(NORD_ACCENT));
		// The first report tells the scheme of the colours that the terminal reported already.
		chat.send(`${ESC}[?997;1n`);
		chat.setPalette(LIGHT);
		chat.send(`${ESC}[?997;2n`);

		await vi.waitFor(() => expect(headingRow(chat)).toContain(LIGHT_ACCENT));
	});
});
