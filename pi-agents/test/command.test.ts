import { describe, expect } from "vite-plus/test";
import { onPi, spawnedHandle } from "./pi-session.ts";

describe("/subagent", () => {
	onPi("says that the session has no subagents", async (pi) => {
		await pi.session.prompt("/subagent");

		expect(pi.ui.selects).toEqual([]);
		expect(pi.ui.notifications).toEqual([expect.stringMatching(/no subagents/i)]);
	});

	onPi("opens the chosen subagent", async (pi) => {
		const handle = spawnedHandle(await pi.call({ action: "spawn", name: "kid", prompts: ["Work"], notify: false }));

		pi.ui.choose = (options) => options.find((option) => option.includes("kid"));
		await pi.session.prompt("/subagent");

		expect(pi.ui.selects).toEqual([{ title: expect.any(String), options: [expect.stringContaining("kid")] }]);
		expect(pi.ui.notifications).toEqual([expect.stringMatching(/not installed/)]);
		expect(pi.ui.notifications[0]).toContain(`harness status ${handle}`);
	});
});
