import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import { describe, expect, it } from "vite-plus/test";
import { THINKING_LEVELS } from "../protocol/requests.ts";
import { runTool } from "../tool.ts";

describe("THINKING_LEVELS", () => {
	it("has pi-ai's thinking levels, in pi-ai's order", () => {
		expect(THINKING_LEVELS).toEqual(MODEL_THINKING_LEVELS);
	});
});

describe("the name of a child", () => {
	/** The error of a rename to `name`, which is `sent` once the name passed. */
	const errorOf = (name: string) =>
		runTool(
			{ action: "rename", handle: "abc123", name },
			{
				caller: "cli",
				callKey: "",
				provider: undefined,
				model: undefined,
				thinking: "medium",
				cwd: undefined,
				send: () => Promise.reject(new Error("sent")),
				signal: undefined,
			},
		).then(
			() => "",
			(error: Error) => error.message,
		);

	it("is one line of 1 to 64 characters, with no control character", async () => {
		for (const name of ["a\nb", "a\u007fb", "a\u0000b", "a".repeat(65)]) {
			expect(await errorOf(name)).toBe("Subagent name must be a single line of 1 to 64 characters");
		}

		for (const name of ["a", "a".repeat(64), " outer ", "a\u0085b", "reviewer 😀"]) {
			expect(await errorOf(name)).toBe("sent");
		}
	});
});
