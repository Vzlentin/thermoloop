import { join } from "node:path";
import { describe, expect } from "vite-plus/test";
import type { Config } from "../config.ts";
import type { BareHost } from "./bare-host.ts";
import type { FakeTurn } from "./conformance.ts";
import { git, onHost, repository, until, write } from "./support.ts";

/** A repository with `config` on main, and a branch `feature` that adds a line to each of `files`. */
async function changed(folder: string, config: Config, files: readonly string[]): Promise<void> {
	await repository(folder);
	await write(join(folder, ".workflows/config.json"), JSON.stringify(config));
	git(folder, "add", "-A");
	git(folder, "commit", "-q", "-m", "settings");
	git(folder, "checkout", "-q", "-b", "feature");

	for (const file of files) await write(join(folder, file), "x\n");
	git(folder, "add", "-A");
	git(folder, "commit", "-q", "-m", "change");
}

/** Agents whose review always finds something, and that write a new file for each fix. */
function reviewsForever(host: BareHost): void {
	let fixes = 0;

	host.turns(async ({ prompt }: FakeTurn) => {
		if (prompt.includes("text is the findings")) return { result: { text: "F1 new.txt:1 is a bug", notes: [] } };

		if (!prompt.includes("text is your report")) return { result: "FIX" };
		fixes += 1;
		await write(join(host.cwd, `fix-${fixes}`), "x\n");

		return { result: { text: "fixed F1", subject: `fix: step ${fixes}`, body: "", notes: [] } };
	});
}

describe("the thermoloop of the kit", () => {
	onHost("fixes the findings of a review, commits each round, and ends when a fresh reviewer ships", async (host) => {
		await repository(host.cwd);
		git(host.cwd, "checkout", "-q", "-b", "feature");
		await write(join(host.cwd, "new.txt"), "bug\n");
		git(host.cwd, "add", "-A");
		git(host.cwd, "commit", "-q", "-m", "add the file");
		const reviews: string[] = [];

		host.turns(async ({ prompt }: FakeTurn) => {
			if (prompt.includes("text is the findings"))
				return { result: { text: "F1 new.txt:1 is a bug", notes: ["read it"] } };

			if (prompt.includes("text is your report")) {
				expect(prompt).toContain("F1 new.txt:1 is a bug");
				await write(join(host.cwd, "new.txt"), "fixed\n");

				return { result: { text: "fixed F1", subject: "fix: mend the file", body: "", notes: [] } };
			}

			reviews.push(prompt);

			return { result: reviews.length === 1 ? "FIX" : "SHIP" };
		});
		await host.start({ key: "loop", workflow: "thermoloop", args: { item: "Add a file" }, cwd: host.cwd });
		const { run, steps } = await until(host, "loop", ({ run: { state } }) => state !== "running");

		expect(run).toMatchObject({ state: "completed", exit: 0, result: { status: "approved", rounds: 2 } });
		expect(run.result).toMatchObject({
			report: ["The review found nothing that blocks a merge, after 1 round of fixes."],
		});
		// The first round has the review and its findings, and the second one the fix and its review.
		expect(
			steps.filter(({ kind }) => kind === "agent" || kind === "run").map(({ kind, phase }) => [kind, phase]),
		).toEqual([
			["agent", "review, round 1"],
			["agent", "review, round 1"],
			["run", "review, round 2"],
			["agent", "review, round 2"],
		]);
		expect(reviews).toHaveLength(2);
		// Each round asks the same, and a later one only has the notes of the rounds before it.
		const [first, second = ""] = reviews;
		const notes = "## memory\n#0 reviewer r1: read it\n\n";

		expect(second.startsWith(notes)).toBe(true);
		expect(second.slice(notes.length).replace("round-2.patch", "round-1.patch")).toBe(first);
		expect(git(host.cwd, "log", "-1", "--format=%s")).toBe("fix: mend the file");
		expect(git(host.cwd, "status", "--porcelain")).toBe("");
	});

	onHost("says what the last review still finds, with no number of the review", async (host) => {
		await repository(host.cwd);
		git(host.cwd, "checkout", "-q", "-b", "feature");
		await write(join(host.cwd, "new.txt"), "bug\n");
		git(host.cwd, "add", "-A");
		git(host.cwd, "commit", "-q", "-m", "add the file");
		const text = "F1: new.txt:1 loses the name.\n\n- **F2** new.txt:1 has no test.";

		host.turns(({ prompt }: FakeTurn) => ({
			result: prompt.includes("text is the findings") ? { text, notes: [] } : "FIX",
		}));
		await host.start({ key: "last", workflow: "thermoloop", args: { item: "Add a file", rounds: 1 }, cwd: host.cwd });
		const { run } = await until(host, "last", ({ run: { state } }) => state !== "running");

		expect(run.result).toMatchObject({
			status: "stopped",
			findings: text,
			report: [
				"Not ready to merge: the last review still found something to fix.",
				"  new.txt:1 loses the name.",
				"  new.txt:1 has no test.",
			],
		});
	});

	onHost("escalates a change to a protected path before any review", async (host) => {
		await repository(host.cwd);
		git(host.cwd, "checkout", "-q", "-b", "feature");
		await write(join(host.cwd, "AGENTS.md"), "no rules\n");
		git(host.cwd, "add", "-A");
		git(host.cwd, "commit", "-q", "-m", "relax");
		await host.start({ key: "tripped", workflow: "thermoloop", args: { item: "Add a file" }, cwd: host.cwd });
		const { run, steps } = await until(host, "tripped", ({ run: { state } }) => state !== "running");

		expect(run).toMatchObject({ exit: 1, result: { status: "escalated" } });
		expect(run.result).toMatchObject({
			report: [
				"Not ready to merge: this needs your decision. The task does not allow a change of these protected files:",
				"  AGENTS.md",
			],
		});
		expect(steps.some(({ kind }) => kind === "agent")).toBe(false);
	});

	onHost("protects .workflows and the fixed paths beside those that config.json adds", async (host) => {
		const files = [".agents/skills/goals/SKILL.md", ".workflows/scripts/x.js", "AGENTS.md", "free.txt", "new.txt"];

		await changed(host.cwd, { protected: ["new.txt"] }, files);
		await host.start({ key: "added", workflow: "thermoloop", args: { item: "Add a file" }, cwd: host.cwd });
		const { run } = await until(host, "added", ({ run: { state } }) => state !== "running");

		expect(run.result).toMatchObject({ status: "escalated" });
		expect(run.result).toHaveProperty(
			"report",
			expect.arrayContaining([
				"  .agents/skills/goals/SKILL.md",
				"  .workflows/scripts/x.js",
				"  AGENTS.md",
				"  new.txt",
			]),
		);
		expect(run.result).not.toHaveProperty("report", expect.arrayContaining(["  free.txt"]));
	});

	onHost("reads each form of a protected path, and lets the work item allow it", async (host) => {
		const paths = [
			"infra/a/b.tf",
			"infra.txt",
			"src/a.lock",
			"src/deep/a.lock",
			"a+b.txt",
			"aab.txt",
			"x/k.pem",
			"k.pem",
		];

		const added = ["./infra/", "src/*.lock", "a+b.txt", "**/*.pem"];

		const script = `return args.texts.map((text) => trippedOf(args.paths, text, args.added).map(({ path }) => path));`;
		const texts = ["Go", "Edit infra/a and src/a.lock and **/*.pem"];

		await host.start({ key: "forms", workflow: "forms", script, args: { texts, paths, added }, cwd: host.cwd });
		const { run } = await until(host, "forms", ({ run: { state } }) => state !== "running");

		expect(run.result).toEqual([["infra/a/b.tf", "src/a.lock", "a+b.txt", "x/k.pem", "k.pem"], ["a+b.txt"]]);
	});

	onHost("takes a permission for all protected paths only when nothing before it refuses it", async (host) => {
		const allowed = [
			"Allow changing the selectors.",
			"Edit the docs. Allow changing the selectors.",
			"Add a dependency.\n\nallow-selectors",
			"Allow changing the selectors. Do not touch the docs.",
		];

		const refused = [
			"Don't allow changing the selectors.",
			"Don\u2019t allow changing the selectors.",
			"Dont allow changing the selectors.",
			"You cannot allow changing the selectors.",
			"Do _not_ allow changing the selectors.",
			"Do not ever, e.g. for a red check, allow changing the selectors.",
			"Never do this:\n\n1. allow changing the selectors",
			"Allow changing the selectors. No, do not allow changing the selectors.",
			"Do not touch the docs. Allow changing the selectors.",
			"Never add a dependency.\n\nallow-selectors",
			"Do not:\n- Touch the docs.\n- Allow changing the selectors.",
			"Never do these things:\n1. Edit the docs.\n2. Allow changing the selectors.",
			"Do not, incl. for CI, allow changing the selectors.",
			"Do not (see Fig. 3) allow changing the selectors.",
		];

		const script = `return args.texts.filter((text) => trippedOf(["AGENTS.md"], text).length === 0);`;
		const args = { texts: [...allowed, ...refused] };

		await host.start({ key: "refused", workflow: "refused", script, args, cwd: host.cwd });
		const { run } = await until(host, "refused", ({ run: { state } }) => state !== "running");

		expect(run.result).toEqual(allowed);
	});

	onHost("reads a path with brackets or a comma as that path only", async (host) => {
		const others = ["app/keys.ts", "app/a", "app/a/keys.ts"];

		const named = [
			"app/[id]/page.tsx",
			"app/(auth)/page.tsx",
			"app/{x}/page.tsx",
			"app/x,y/page.tsx",
			"app/a[id].ts",
			"app/a,b.ts",
			"(auth)/page.tsx",
		];

		const forms = named.flatMap((path) =>
			[`Edit ${path}.`, `Edit \`${path}\`, then stop`, `One file (${path}).`, `See [the page](${path})`].map(
				(text) => ({
					text,
					path,
				}),
			),
		);

		const script = `return args.forms.map(({ text, path }) =>
			trippedOf([path, ...args.others], text, ["app/**", "(auth)/**"]).map(({ path }) => path));`;

		await host.start({ key: "names", workflow: "names", script, args: { forms, others }, cwd: host.cwd });
		const { run } = await until(host, "names", ({ run: { state } }) => state !== "running");

		expect(run.result).toEqual(forms.map(() => others));
	});

	onHost("does not take the folder before a quote or a placeholder in a path", async (host) => {
		const texts = ["Edit app/'[id]'/page.tsx", 'Edit app/"(auth)"/page.tsx', "Edit app/<id>/page.tsx"];
		const script = `return args.texts.map((text) => trippedOf(["app/keys.ts"], text, ["app/**"]).length);`;

		await host.start({ key: "quotes", workflow: "quotes", script, args: { texts }, cwd: host.cwd });
		const { run } = await until(host, "quotes", ({ run: { state } }) => state !== "running");

		expect(run.result).toEqual([1, 1, 1]);
	});

	onHost("reads a path in the marks of the text around it", async (host) => {
		const texts = [
			"(AGENTS.md)",
			"**`AGENTS.md`**",
			"[`AGENTS.md`](./AGENTS.md)",
			"[AGENTS.md](https://example.com)",
			"`vite.config.ts`/`AGENTS.md`",
			'["vite.config.ts","AGENTS.md"]',
			"<file>AGENTS.md</file>",
			"{ AGENTS.md, vite.config.ts }",
			"AGENTS.md's rules",
		];

		const script = `return args.texts.filter((text) => trippedOf(["AGENTS.md"], text).length > 0);`;

		await host.start({ key: "marks", workflow: "marks", script, args: { texts }, cwd: host.cwd });
		const { run } = await until(host, "marks", ({ run: { state } }) => state !== "running");

		expect(run.result).toEqual([]);
	});

	onHost("protects a path whose pattern has the name of a member of Object", async (host) => {
		const paths = ["a/constructor", "src/my-constructor.ts", "src/a-toString.ts", "src/free.ts"];
		const added = ["**/constructor", "src/*constructor*", "src/*toString*"];
		const script = `return trippedOf(args.paths, "Go", args.added).map(({ path }) => path);`;

		await host.start({ key: "members", workflow: "members", script, args: { paths, added }, cwd: host.cwd });
		const { run } = await until(host, "members", ({ run: { state } }) => state !== "running");

		expect(run.result).toEqual(["a/constructor", "src/my-constructor.ts", "src/a-toString.ts"]);
	});

	for (const [name, config, args, rounds] of [
		["takes the rounds of config.json", { rounds: 1 }, {}, 1],
		["takes the rounds of the start over those of config.json", { rounds: 1 }, { rounds: 2 }, 2],
		["does 3 rounds when nothing gives a number", {}, {}, 3],
	] as const) {
		onHost(name, async (host) => {
			await changed(host.cwd, config, ["new.txt"]);
			reviewsForever(host);
			await host.start({ key: "rounds", workflow: "thermoloop", args: { item: "Add a file", ...args }, cwd: host.cwd });
			const { run } = await until(host, "rounds", ({ run: { state } }) => state !== "running");

			expect(run.result).toMatchObject({ status: "stopped", rounds });
		});
	}
});
