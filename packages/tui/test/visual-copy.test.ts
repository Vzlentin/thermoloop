import { rgbColor } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vite-plus/test";
import { markdownSegments } from "../markdown-layout.ts";
import { MarkdownText } from "../markdown.ts";
import type { Pen } from "../pen.ts";
import { assistant, type Chat, ENTER, ESC, showChat, text, untilShown, user, view } from "./conversation.ts";

const FIRST = "The first `block`.\n\nThe last block.";

/** Blocks 1 to 5 of the second answer: a paragraph, a list item, the code block in it, a quote, and a code block. */
const SECOND = [
	"Intro text.",
	"- item one\n\n  ```sh\n  npm test\n  ```",
	"> quoted line",
	"```ts\nconst x = 1;\n```",
].join("\n\n");

const INK = rgbColor(200, 200, 200);

const PEN: Pen = {
	mode: "truecolor",
	palette: {
		appearance: "dark",
		background: INK,
		foreground: INK,
		surface: INK,
		selection: INK,
		marks: { accent: INK, secondary: INK, success: INK, error: INK, muted: INK },
	},
};

/** A chat of two answers, and the texts that its copies put on the clipboard. */
async function twoAnswers(): Promise<{ chat: Chat; copied: string[] }> {
	const copied: string[] = [];

	const chat = showChat(view([user(1, "Explain"), assistant(2, FIRST), user(3, "More"), assistant(4, SECOND)]), {
		copyText: async (copy) => void copied.push(copy),
	});

	await untilShown(chat, "const x = 1;");

	return { chat, copied };
}

/** Opens Visual Copy in `chat`, types `keys`, and gives the text that the copy put on the clipboard. */
async function copyWith(chat: Chat, copied: string[], keys: readonly string[]): Promise<string | undefined> {
	const count = copied.length;
	chat.type("/vc");
	chat.send(ENTER);
	await untilShown(chat, /COPY/);

	for (const key of keys) chat.send(key);

	await vi.waitFor(() => expect(copied).toHaveLength(count + 1));
	await vi.waitFor(() => expect(text(chat)).not.toMatch(/COPY|VISUAL/));

	return copied.at(-1);
}

describe("Visual Copy", () => {
	it("opens on /vc and copies the selected block to the clipboard", async () => {
		const copied: string[] = [];

		const chat = showChat(view([user(1, "Explain"), assistant(2, FIRST)]), {
			copyText: async (copy) => void copied.push(copy),
		});

		await untilShown(chat, "The last block.");

		expect(await copyWith(chat, copied, ["y"])).toBe("The last block.");
		expect(await copyWith(chat, copied, ["k", "y"])).toBe("The first `block`.");
	});

	it("copies the code of a code block and the text of a quote, and both with their marks on Y", async () => {
		const { chat, copied } = await twoAnswers();

		expect(await copyWith(chat, copied, ["y"])).toBe("const x = 1;");
		expect(await copyWith(chat, copied, ["Y"])).toBe("```ts\nconst x = 1;\n```");
		expect(await copyWith(chat, copied, ["k", "y"])).toBe("quoted line");
		expect(await copyWith(chat, copied, ["k", "Y"])).toBe("> quoted line");
		expect(await copyWith(chat, copied, ["k", "k", "y"])).toBe("npm test");
	});

	it("copies a range of blocks on v, with a nested block once", async () => {
		const { chat, copied } = await twoAnswers();

		// From the list item to the quote: the code block in the item comes with the item.
		const range = await copyWith(chat, copied, ["k", "v", "k", "k", "y"]);

		expect(range).toBe("- item one\n\n  ```sh\n  npm test\n  ```\n\n> quoted line");
		// From the code block in the item to the quote: the code block, then the quote.
		expect(await copyWith(chat, copied, ["k", "v", "k", "y"])).toBe("```sh\nnpm test\n```\n\n> quoted line");
	});

	it("moves by message on { and }, and selects a whole message on V", async () => {
		const { chat, copied } = await twoAnswers();

		expect(await copyWith(chat, copied, ["{", "y"])).toBe("Intro text.");
		expect(await copyWith(chat, copied, ["{", "{", "y"])).toBe("The first `block`.");
		expect(await copyWith(chat, copied, ["{", "{", "}", "y"])).toBe("Intro text.");
		expect(await copyWith(chat, copied, ["{", "{", "j", "V", "y"])).toBe(FIRST);
	});

	it("copies each of the blocks with the same source", async () => {
		const copied: string[] = [];
		const answer = "one\n\nsame\n\n---\n\ntwo\n\nsame\n\n---\n\nend";

		const chat = showChat(view([user(1, "Explain"), assistant(2, answer)]), {
			copyText: async (copy) => void copied.push(copy),
		});

		await untilShown(chat, "end");

		expect(await copyWith(chat, copied, ["V", "y"])).toBe(answer);
		expect(await copyWith(chat, copied, ["g", "j", "v", "j", "j", "y"])).toBe("same\n\n---\n\ntwo");
	});

	it("gives each of the blocks with the same source its own rows, also after the text grew", () => {
		const answer = new MarkdownText(() => PEN, "same\n\nx");

		answer.render(40);
		answer.setText("same\n\ntwo\n\nsame\n\nend");
		answer.render(40);

		expect(markdownSegments(answer, 40)).toEqual([
			{ raw: "same", rows: [0, 0] },
			{ raw: "two", rows: [2, 2] },
			{ raw: "same", rows: [4, 4] },
			{ raw: "end", rows: [6, 6] },
		]);
	});

	it("shows its copy key and its exit key at 50 columns", async () => {
		const chat = showChat(view([user(1, "Explain"), assistant(2, FIRST)]), { terminal: { columns: 50 } });

		await untilShown(chat, "The last block.");
		chat.type("/vc");
		chat.send(ENTER);
		await untilShown(chat, /COPY/);
		const line = chat.screen().find((row) => row.includes("COPY")) ?? "";

		expect(line).toMatch(/\by\b/);
		expect(line).toMatch(/\besc\b/);
	});

	it("scrolls to the selected block, and leaves on escape without a copy, back at the end", async () => {
		const copied: string[] = [];
		const paragraphs = Array.from({ length: 20 }, (_, index) => `paragraph ${index + 1}`);
		const code = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`);
		const answer = [...paragraphs, `\`\`\`\n${code.join("\n")}\n\`\`\``].join("\n\n");

		const chat = showChat(view([user(1, "Explain"), assistant(2, answer)]), {
			terminal: { rows: 20 },
			copyText: async (copy) => void copied.push(copy),
		});

		await untilShown(chat, /line 30$/m);
		chat.type("/vc");
		chat.send(ENTER);

		// The last block is taller than the view, which shows its start.
		await untilShown(chat, "block 21/21");
		expect(text(chat)).toMatch(/line 1$/m);
		expect(text(chat)).not.toMatch(/line 30$/m);

		chat.send("g");
		await untilShown(chat, "block 1/21");
		expect(text(chat)).toMatch(/paragraph 1$/m);
		expect(text(chat)).not.toMatch(/paragraph 12$/m);

		for (let count = 0; count < 11; count++) chat.send("j");
		await untilShown(chat, "block 12/21");
		expect(text(chat)).toMatch(/paragraph 12$/m);

		chat.send("G");
		await untilShown(chat, "block 21/21");
		expect(text(chat)).toMatch(/line 1$/m);

		// The first escape ends the range, and the second one leaves.
		chat.send("v");
		await untilShown(chat, "VISUAL 1");
		chat.send(ESC);
		await untilShown(chat, "COPY");
		chat.send(ESC);

		await vi.waitFor(() => expect(text(chat)).not.toMatch(/COPY|VISUAL/));
		expect(text(chat)).toMatch(/line 30$/m);
		expect(copied).toEqual([]);
	});
});
