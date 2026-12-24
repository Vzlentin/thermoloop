import { describe, expect, vi } from "vite-plus/test";
import { CHAT_TEXT, onPi, type PiSession, spawnedHandle } from "./pi-session.ts";

/** Spawns a child with the task `Work`, and runs `/subagent`, in which the user takes it. */
async function openChild(pi: PiSession): Promise<{ readonly handle: string; readonly closed: Promise<void> }> {
	const handle = spawnedHandle(await pi.call({ action: "spawn", name: "kid", prompts: ["Work"], notify: false }));

	pi.ui.choose = (options) => options.find((option) => option.includes("kid"));

	return { handle, closed: pi.session.prompt("/subagent") };
}

describe("/subagent", () => {
	onPi("says that the session has no subagents", async (pi) => {
		await pi.session.prompt("/subagent");

		expect(pi.ui.selects).toEqual([]);
		expect(pi.ui.notifications).toEqual([expect.stringMatching(/no subagents/i)]);
	});

	onPi("shows and steers the chosen subagent in the terminal of Pi, then gives the chat back", async (pi) => {
		const { terminal } = pi.ui;
		const write = vi.spyOn(terminal.terminal, "write");

		const shows = (text: string) =>
			vi.waitFor(() => expect(terminal.screen().join("\n")).toContain(text), { timeout: 30_000 });

		await shows(CHAT_TEXT);
		const { closed } = await openChild(pi);

		await shows("Answer to Task:");
		expect(pi.ui.selects).toEqual([{ title: expect.any(String), options: [expect.stringContaining("kid")] }]);
		expect(terminal.screen().join("\n")).not.toContain(CHAT_TEXT);
		terminal.type("More");
		terminal.send("\r");
		await shows("Answer to More");

		terminal.type("/quit");
		terminal.send("\r");
		await closed;
		await shows(CHAT_TEXT);
		expect(terminal.screen().join("\n")).not.toContain("Answer to");

		// Between two alternate screens, the main screen of the terminal gets no text.
		const written = write.mock.calls.map(([data]) => data).join("");

		const between = written
			.split("\x1b[?1049l")
			.slice(1)
			.map((rest) => rest.split("\x1b[?1049h")[0] ?? "");

		expect(between).toHaveLength(2);

		// oxlint-disable-next-line no-control-regex -- the control sequences of the terminal.
		for (const text of between) expect(text.replace(/\x1b\[[?>=<]?[\d;]*[a-zA-Z]/g, "")).toBe("");
	});

	onPi(
		"says that the view of the chosen subagent needs a terminal, and names no command, when Pi has no terminal",
		async (pi) => {
			const { handle, closed } = await openChild(pi);

			await closed;
			expect(pi.ui.notifications).toEqual([expect.stringMatching(new RegExp(`\\b${handle}\\b.*\\bterminal\\b`))]);
			expect(pi.ui.notifications.join("\n")).not.toContain("harness");
		},
		{ mode: "rpc" },
	);
});
