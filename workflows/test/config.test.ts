import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { readConfig, roleOf } from "../config.ts";
import { write } from "./support.ts";

let global: string;
let project: string;

const at = () => ({ env: new NodeExecutionEnv({ cwd: global }), context: BACKGROUND_CONTEXT, configDir: global });

beforeEach(async () => {
	global = await mkdtemp(join(tmpdir(), "config-"));
	project = join(global, "project");
});

afterEach(() => rm(global, { recursive: true, force: true }));

const save = (folder: string, value: unknown) => write(join(folder, "config.json"), JSON.stringify(value));

describe("readConfig", () => {
	it("takes each key from the project, else from the global file", async () => {
		await save(global, { rounds: 3, protected: ["AGENTS.md"], land: { end: "merge", merge: "squash" } });
		await save(project, { rounds: 5, land: { end: "ready" } });
		expect(await readConfig(at(), project)).toMatchObject({
			rounds: 5,
			protected: ["AGENTS.md"],
			land: { end: "ready", merge: "squash" },
		});
	});

	it("merges the roles by name and field, where a `*` of the project wins over a name of the global file", async () => {
		await save(global, { roles: { "*": { thinking: "low" }, judge: { model: "a/one", thinking: "high" } } });
		await save(project, { roles: { "*": { model: "b/two" }, planner: { thinking: "max" } } });
		const { roles = {} } = await readConfig(at(), project);

		expect(roleOf(roles, "judge")).toEqual({ model: "b/two", thinking: "high" });
		expect(roleOf(roles, "planner")).toEqual({ model: "b/two", thinking: "max" });
		expect(roleOf(roles, "other")).toEqual({ model: "b/two", thinking: "low" });
	});

	it("names the file and the key of a bad value", async () => {
		await save(project, { roles: { judge: { model: "opus" } } });
		await expect(readConfig(at(), project)).rejects.toThrow(`${join(project, "config.json")}: roles.judge.model `);
		await save(project, { round: 3 });
		await expect(readConfig(at(), project)).rejects.toThrow("round unknown field");
		await write(join(project, "config.json"), "{");
		await expect(readConfig(at(), project)).rejects.toThrow(join(project, "config.json"));
	});

	it("takes the roles from an agents.json in a folder that has no config.json", async () => {
		const table = join(project, "agents.json");

		await write(join(global, "agents.json"), JSON.stringify({ "*": { thinking: "low" }, judge: { model: "a/one" } }));
		await write(table, JSON.stringify({ judge: { thinking: "high" } }));
		const { roles = {} } = await readConfig(at(), project);

		expect(roleOf(roles, "judge")).toEqual({ model: "a/one", thinking: "high" });
		await write(table, JSON.stringify({ judge: { model: "opus" } }));
		await expect(readConfig(at(), project)).rejects.toThrow(`${table}: judge.model `);
		await save(project, {});
		expect(roleOf((await readConfig(at(), project)).roles ?? {}, "judge")).toEqual({ model: "a/one", thinking: "low" });
	});
});
