import { describe, expect, vi } from "vite-plus/test";
import { untilState } from "../../../packages/harness/test/helpers.ts";
import { onPi, QUIET_MS, sleep, spawnedHandle, untilAnswers } from "./pi-session.ts";

describe("the live line", () => {
	onPi("shows nothing without children", async (pi) => {
		await sleep(QUIET_MS);

		expect(pi.ui.widgetText()).toBe("");
	});

	onPi("shows each child that has not ended, with its state", async (pi) => {
		const release = pi.holdChild("Task:\nWork");
		const handle = spawnedHandle(await pi.call({ action: "spawn", name: "kid", prompts: ["Work"], notify: false }));

		await vi.waitFor(() => expect(pi.ui.widgetText()).toContain("kid:busy"), { timeout: 30_000 });
		release();
		await vi.waitFor(() => expect(pi.ui.widgetText()).toContain("kid:idle"), { timeout: 30_000 });
		await pi.call({ action: "stop", handle });
		await vi.waitFor(() => expect(pi.ui.widgetText()).toBe(""), { timeout: 30_000 });
	});

	onPi("shows that the answer of a child waits while the editor has text", async (pi) => {
		const release = pi.holdChild("Task:\nWork");
		const handle = spawnedHandle(await pi.call({ action: "spawn", name: "kid", prompts: ["Work"] }));

		await vi.waitFor(() => expect(pi.ui.widgetText()).toContain("kid:busy"), { timeout: 30_000 });
		pi.ui.type("A draft");
		release();
		await untilState(handle, "idle");

		await vi.waitFor(() => expect(pi.ui.widgetText()).toMatch(/\bkid\b.*\bwait/), { timeout: 30_000 });
		pi.ui.type("");
		await untilAnswers(pi, 1);
		await vi.waitFor(() => expect(pi.ui.widgetText()).not.toMatch(/wait/), { timeout: 30_000 });
	});

	onPi("names the first five children, then the count of the others", async (pi) => {
		pi.holdChild("Task:\nWork");

		for (let kid = 1; kid <= 6; kid++) {
			await pi.call({ action: "spawn", name: `kid${kid}`, prompts: ["Work"], notify: false });
		}

		await vi.waitFor(
			() => expect(pi.ui.widgetText()).toBe("kid1:busy | kid2:busy | kid3:busy | kid4:busy | kid5:busy | +1"),
			{ timeout: 30_000 },
		);
	});

	onPi("shows nothing when no host runs", async (pi) => {
		pi.holdChild("Task:\nWork");
		await pi.call({ action: "spawn", name: "kid", prompts: ["Work"], notify: false });

		await vi.waitFor(() => expect(pi.ui.widgetText()).toContain("kid:busy"), { timeout: 30_000 });
		await pi.kill();
		await vi.waitFor(() => expect(pi.ui.widgetText()).toBe(""), { timeout: 30_000 });
	});
});
