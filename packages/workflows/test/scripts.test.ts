import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { branchOf } from "../git/worktree.ts";
import { readMeta } from "../meta.ts";
import { createRun } from "../run/create.ts";
import { folderOf, placeRoot } from "../run/place.ts";
import { checkPrompts, loadBundle, renderPrompt } from "../script/bundle.ts";
import { messageOf } from "../text.ts";
import { git, repository, write } from "./support.ts";

const KIT = fileURLToPath(new URL("../../kit", import.meta.url));
let folder: string;

const at = () => ({
	env: new NodeExecutionEnv({ cwd: folder }),
	context: BACKGROUND_CONTEXT,
	runsDir: folder,
	configDir: join(folder, "none"),
});

beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), "scripts-"));
});

afterEach(() => rm(folder, { recursive: true, force: true }));

describe("loadBundle", () => {
	it("puts the files of the project, at the top of its repository, over those of the kit", async () => {
		await repository(folder);
		await write(join(folder, ".workflows/scripts/mine.js"), "return 1");
		await write(join(folder, ".workflows/prompts/judge.md"), "---\ndescription: x\n---\nMine.\n\n$@\n");
		await write(join(folder, ".workflows/prompts/judge.after.md"), "And this.");
		await write(join(folder, "deep/file"), "");
		const bundle = await loadBundle(KIT, at(), join(folder, "deep"));

		expect(Object.keys(bundle.scripts)).toEqual(expect.arrayContaining(["judge", "mine"]));
		expect(renderPrompt(bundle, "judge", { item: " it ", empty: " " })).toBe("Mine.\n\nAnd this.\n\n## item\nit");
	});

	it("refuses a text that adds to no prompt, and a script that uses no prompt of the bundle", async () => {
		await write(join(folder, ".workflows/prompts/nothing.after.md"), "x");
		await expect(loadBundle(KIT, at(), folder)).rejects.toThrow("nothing.after.md adds to no prompt");
		expect(() => checkPrompts("await agent(prompts.plan({}))", "mine", { judge: "" })).toThrow(
			"mine uses prompts.plan, which has no template",
		);
	});
});

describe("the workflows that a start with an unknown name lists", () => {
	/** The scripts of the kit that only other scripts run. */
	const PARTS = ["implement"];

	const listed = async () => {
		const bundle = await loadBundle(KIT, at(), folder);
		const run = { key: "run", workflow: "?", args: {}, cwd: folder, startedAt: 0 };
		const message = await createRun(at(), bundle, run).then(() => "", messageOf);

		return message.split("\n- ").slice(1);
	};

	it("are all scripts of the kit but its parts", async () => {
		const files = (await readdir(join(KIT, "scripts"))).map((file) => file.replace(/\.js$/, "")).sort();

		expect((await listed()).map((line) => line.split(" ")[0])).toEqual(files.filter((name) => !PARTS.includes(name)));
	});

	it("are there also when the meta of a script of the project is wrong", async () => {
		await write(join(folder, ".workflows/scripts/bad.js"), "export const meta = { arg: {} };");
		expect(await listed()).toEqual(
			expect.arrayContaining([
				"bad: meta.arg unknown field",
				expect.stringMatching(
					/^ship \{ item \(work item\): text, rounds\?: number, judge\?: boolean = true, direct\?: boolean, repo\?: string, /,
				),
			]),
		);
	});
});

describe("a script of the project", () => {
	it("starts with an outline in its meta", async () => {
		const outline = `[{ kind: "agent", role: "implementer", label: "drive" }]`;

		await write(join(folder, ".workflows/scripts/drive.js"), `export const meta = { outline: ${outline} };\nreturn 1`);
		const bundle = await loadBundle(KIT, at(), folder);
		const run = { key: "run", workflow: "drive", args: {}, cwd: folder, startedAt: 0 };

		expect(await createRun(at(), bundle, run)).toMatchObject({ workflow: "drive", root: "run" });
	});
});

const meta = (literal: string) => readMeta(`// A comment.\nexport const meta = ${literal}\nreturn args`, "mine");

describe("readMeta", () => {
	it("reads the literal and not the script", async () => {
		expect(await meta(`{ args: { n: { type: "number", default: 1 + 1, label: "}" } }, repo: true };`)).toEqual({
			args: { n: { type: "number", default: 2, label: "}" } },
			placement: "repo",
		});
		expect(await readMeta("return meta", "mine")).toEqual({ args: undefined, placement: "here" });
	});

	// Short enough that a scan which backtracks fails here and does not hang.
	it.each([
		["a line of slashes", `${"/".repeat(48)}\n`],
		["many comments", "/* a */ ".repeat(28)],
	])("reads a script without meta that starts with %s at once", async (_, comments) => {
		const begin = performance.now();

		expect(await readMeta(`${comments}return 1`, "mine")).toEqual({ args: undefined, placement: "here" });
		expect(performance.now() - begin).toBeLessThan(1000);
	});

	it("finds the declaration after comments of each kind, and not inside one", async () => {
		const declaration = "export const meta = { repo: true };";

		expect(await readMeta(`\n//// a\r\n/* b\n * // c */ /**/${declaration}`, "mine")).toMatchObject({
			placement: "repo",
		});

		for (const comment of [`// ${declaration}\n`, `/* ${declaration} */`, `/* ${declaration}`])
			expect(await readMeta(comment, "mine")).toMatchObject({ placement: "here" });
	});

	it.each([
		["{ arg: {} }", "mine: meta.arg unknown field"],
		[`{ args: { n: { type: "integer" } } }`, "mine: meta.args.n.type"],
		[`{ args: { n: { type: "number", default: "2" } } }`, "mine: meta.args.n.default is not a positive integer"],
		[`{ args: { from: { type: "string" } } }`, "mine: meta.args.from is a reserved name"],
		["{ repo: true, worktree: true }", "mine: meta.repo is for a script without meta.worktree"],
		["name", "mine: meta is not an object literal"],
	])("refuses %s", async (literal, message) => {
		await expect(meta(literal)).rejects.toThrow(message);
	});
});

describe("placeRoot", () => {
	const place = async (args: { [name: string]: string | number | boolean }, literal: string) =>
		placeRoot(at(), { workflow: "mine", meta: await meta(literal), args, cwd: folder, key: "run", runDir: folder });

	it("fills the defaults, reads a text from its file, and names the run after it", async () => {
		await write(join(folder, "plan.md"), "\n# The plan\nmore");
		const literal = `{ args: { item: { type: "text" }, deep: { type: "boolean" }, n: { type: "number", default: 3 } } }`;

		expect(await place({ item: "plan.md" }, literal)).toEqual({
			cwd: folder,
			title: "The plan",
			args: { item: "\n# The plan\nmore", deep: false, n: 3 },
		});
	});

	it("refuses arguments that do not fit", async () => {
		const literal = `{ args: { item: { type: "text", required: true, label: "work item" }, n: { type: "number" } } }`;

		await expect(place({}, literal)).rejects.toThrow("mine: work item is missing");
		await expect(place({ item: "x", n: 0 }, literal)).rejects.toThrow("mine: n must be a positive integer");
		await expect(place({ item: "x", m: 1 }, literal)).rejects.toThrow("mine: no argument m");
		await expect(place({ item: "no.md" }, literal)).rejects.toThrow(`cannot read ${join(folder, "no.md")}`);
		await expect(place({ item: " " }, literal)).rejects.toThrow("the work item is empty");
	});

	it("gives a run with a worktree its start commit, and refuses a branch that exists", async () => {
		const start = await repository(join(folder, "repo"));

		git(join(folder, "repo"), "branch", "taken");
		const placed = await place({ repo: "repo" }, "{ worktree: true }");

		expect(placed.args).toEqual({ start });
		expect(placed.worktree).toMatchObject({ branch: "mine/run", start, renames: true });
		await expect(place({ repo: "repo", branch: "taken" }, "{ worktree: true }")).rejects.toThrow("branch taken exists");
	});
});

describe("the names of a run", () => {
	it("makes a folder inside the folder of the runs from any key", () => {
		expect(folderOf("ship-3")).toBe("ship-3");
		expect(folderOf("../../Fix: a/b")).toMatch(/^fix-a-b-[0-9a-f]{8}$/);
		expect(folderOf("a/b")).not.toBe(folderOf("a b"));
	});

	it("makes a branch from the subject of a commit", () => {
		expect(branchOf("feat(pi): Show the runs")).toBe("feat/show-the-runs");
		expect(branchOf("Fix the README typo")).toBe("fix-the-readme-typo");
		expect(branchOf("…")).toBe("");
	});
});
