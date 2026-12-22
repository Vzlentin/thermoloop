import { describe, expect } from "vite-plus/test";
import { onPi } from "./pi-session.ts";

describe("the package", () => {
	onPi("gives the session the subagent skill", async ({ session }) => {
		const names = session.resourceLoader.getSkills().skills.map((skill) => skill.name);

		expect(names).toContain("subagent");
	});
});
