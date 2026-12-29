import { join } from "node:path";
import { describe, expect } from "vite-plus/test";
import type { RunDetail, RunView } from "../verbs.ts";
import type { BareHost } from "./bare-host.ts";
import { GREEN, landTest, reportOf } from "./landing.ts";
import type { BareAnswer } from "./protocol.ts";
import { git, onHost, repository, until, write } from "./support.ts";

const WEEK = 7 * 24 * 60 * 60 * 1000;

type Found = { readonly work: string[]; readonly asks: string[] };

const add = (...words: string[]): Found => ({ work: words.map((word) => `add ${word}`), asks: [] });

/** A repository whose lanes look for `LANE <name>`. Gives its folder and its commit. */
async function laned(host: BareHost, ...names: string[]): Promise<{ repo: string; start: string }> {
	const repo = join(host.cwd, "repo");

	await repository(repo);

	return { repo, start: await addLanes(repo, ...names) };
}

async function addLanes(repo: string, ...names: string[]): Promise<string> {
	for (const name of names) await write(join(repo, `.workflows/lanes/${name}.md`), `LANE ${name}\n`);
	await write(join(repo, ".gitignore"), "deps/\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-q", "-m", "chore: add the lanes");

	return git(repo, "rev-parse", "HEAD");
}

/**
 * Agents of a factory: a look of a lane finds the next of `finds`, a task `add <word>` writes the file `<word>`, or `same`
 * for `same1` and `same2`, and the check of the repository refuses the file `bad`. Gives the prompt of each look.
 */
function agents(host: BareHost, finds: Record<string, Found[]>): string[] {
	const looks: string[] = [];

	host.turns(({ prompt, output }): BareAnswer => {
		const lane = /^LANE (\w+)/.exec(prompt)?.[1];

		if (lane !== undefined) {
			looks.push(prompt);

			if (lane === "broken") return { fail: "the model is away" };

			return { result: finds[lane]?.shift() ?? { work: [], asks: [] } };
		}

		if (prompt.includes("text is your report")) {
			const word = /add (\w+)/.exec(prompt)?.[1] ?? "none";

			if (output === undefined) return { bash: `echo ${word} > ${word.replace(/\d$/, "")}` };

			return { result: { text: "done", subject: `feat: add ${word}`, body: "", notes: [] } };
		}

		if (prompt.startsWith("You are deciding whether to merge"))
			return { result: { answers: Array(7).fill("PASS"), findings: [], divergence: "none" } };

		// The check needs a dependency, which a fresh checkout does not have.
		if (prompt.startsWith("Find the checks"))
			return {
				result: { commands: ["test -f deps/lib && ! test -f bad"], install: "mkdir -p deps && touch deps/lib" },
			};

		return { result: "SHIP" };
	});

	return looks;
}

/**
 * The factory once it is `done`. Its own steps can stay the same for long while its ships work, so only the timeout of the
 * test limits the wait.
 */
async function factoryWhen(host: BareHost, done: (detail: RunDetail) => boolean): Promise<RunDetail> {
	for (;;) {
		const detail = await host.show("f");

		if (done(detail)) return detail;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

const ended = async (host: BareHost): Promise<RunView> =>
	(await factoryWhen(host, ({ run }) => run.state !== "running")).run;

const landedSince = (repo: string, start: string): string[] =>
	git(repo, "log", "--format=%s", `${start}..main`)
		.split("\n")
		.map((subject) => subject.replace("feat: add ", ""))
		.sort();

describe("the factory of the kit", () => {
	onHost("lands the work of its lanes, and a lane looks again with what came of it and the answer", async (host) => {
		const { repo, start } = await laned(host, "perf", "docs");

		const looks = agents(host, {
			perf: [add("alpha", "bad"), add("late")],
			docs: [{ ...add("gamma"), asks: ["Blue or green?"] }],
		});

		await host.start({ key: "f", workflow: "factory", args: {}, cwd: repo });
		const { question } = await ended(host);

		expect(question?.text).toBe("docs: Blue or green?");
		await host.answer("f", question?.id ?? 0, "Green");
		const { result } = (await factoryWhen(host, ({ run }) => run.state === "completed")).run;

		expect(result).toMatchObject({ status: "done" });
		expect(landedSince(repo, start)).toEqual(["alpha", "gamma", "late"]);
		expect(git(repo, "rev-list", "--merges", `${start}..main`)).toBe("");
		// The branch that did not land stays, for whoever looks at it.
		expect(git(repo, "branch", "--format=%(refname:short)").split("\n").sort()).toEqual(["feat/add-bad", "main"]);

		const again = looks.filter((prompt) => prompt.includes("What came of your earlier looks"));

		expect(again.find((prompt) => prompt.startsWith("LANE docs"))).toContain("The answer: Green");
		expect(again.find((prompt) => prompt.startsWith("LANE perf"))).toMatch(
			/add alpha: landed\nadd bad: built, not landed: The check `test -f deps\/lib && ! test -f bad` failed/,
		);
	});

	onHost("lands the good changes of a batch that has a bad one, also when the host is killed", async (host) => {
		const { repo, start } = await laned(host, "one");

		agents(host, { one: [add("alpha", "bad", "gamma", "delta")] });
		await host.start({ key: "f", workflow: "factory", args: { width: 4 }, cwd: repo });

		// Four changes need two landings at least.
		for (const landing of [1, 2]) {
			await factoryWhen(host, ({ log }) => log.length >= landing);
			await host.restart();
		}

		expect((await ended(host)).state).toBe("completed");
		expect(landedSince(repo, start)).toEqual(["alpha", "delta", "gamma"]);
	});

	onHost("lands one of two changes in conflict, and the change that waits with them", async (host) => {
		const { repo, start } = await laned(host, "one");

		agents(host, { one: [add("same1", "same2", "omega")] });
		await host.start({ key: "f", workflow: "factory", args: { width: 3 }, cwd: repo });
		const report = reportOf(await ended(host));

		expect(report.filter((line) => line.endsWith(": landed"))).toHaveLength(2);
		expect(report.filter((line) => line.includes("it is in conflict"))).toHaveLength(1);
		expect(landedSince(repo, start)).toContain("omega");
	});

	onHost("goes on after a landing that is stopped, and after a lane that fails", async (host) => {
		const { repo, start } = await laned(host, "one", "broken");

		agents(host, { one: [add("alpha"), add("late")] });
		await host.start({ key: "f", workflow: "factory", args: {}, cwd: repo });
		const landOf = ({ steps }: RunDetail) => steps.find(({ label }) => label === "land")?.run;
		const landing = landOf(await factoryWhen(host, (detail) => landOf(detail) !== undefined));

		await host.stop(landing ?? "");
		const run = await ended(host);

		expect(run).toMatchObject({ state: "completed", result: { status: "done" } });
		expect(landedSince(repo, start)).toEqual(["late"]);
		expect(reportOf(run).join("\n")).toMatch(/broken: stopped: .*the model is away/);
		expect(reportOf(run).join("\n")).toMatch(/one: add alpha: built, not landed: .*was aborted/);
	});

	onHost("runs one lane alone, and names one that is not there", async (host) => {
		const { repo } = await laned(host, "one", "two");
		const looks = agents(host, {});

		await host.start({ key: "f", workflow: "factory", args: { lane: "two" }, cwd: repo });
		await ended(host);
		expect(looks.map((prompt) => prompt.split("\n")[0])).toEqual(["LANE two"]);
		await host.start({ key: "none", workflow: "factory", args: { lane: "three" }, cwd: repo });
		const { run } = await until(host, "none", (detail) => detail.run.state !== "running");

		expect(run.error).toMatch(/there is no lane three/);
	});

	onHost("looks again after some days, with the lane as it is then", async (host) => {
		const { repo } = await laned(host, "one");
		const looks = agents(host, {});

		await host.start({ key: "f", workflow: "factory", args: { looks: 2, days: 7 }, cwd: repo });
		await until(host, "f", ({ steps }) => steps.some(({ kind }) => kind === "sleep"));
		await until(host, "f", () => host.idle());
		await write(join(repo, ".workflows/lanes/one.md"), "LANE one, edited\n");
		await host.restartAhead(WEEK);
		expect((await ended(host)).state).toBe("completed");
		expect(looks.map((prompt) => prompt.split("\n")[0])).toEqual(["LANE one", "LANE one, edited"]);
	});

	landTest("stops all lanes when main turns red", "github", async (t) => {
		await addLanes(t.clone, "one");
		git(t.clone, "push", "-q", "origin", "main");
		// GitHub has a red run for each commit that main gets.
		t.hook(
			"update",
			`[ "$1" = refs/heads/main ] || exit 0
exec node -e 'const fs = require("node:fs"), file = process.env.FAKE_GH_STATE, state = JSON.parse(fs.readFileSync(file, "utf8")); state.ci[process.argv[1] + " main"] = { status: "completed", conclusion: "failure" }; fs.writeFileSync(file, JSON.stringify(state))' "$3"\n`,
		);
		expect(t.gh().anyCi).toEqual(GREEN);
		const looks = agents(t.host, { one: [add("alpha"), add("late")] });

		await t.host.start({ key: "f", workflow: "factory", args: {}, cwd: t.clone });
		const run = await ended(t.host);

		expect(run).toMatchObject({ exit: 1, result: { status: "red" } });
		expect(reportOf(run)[0]).toMatch(/^The CI of main at \w+ is red/);
		expect(looks).toHaveLength(1);
	});

	landTest("gives a colleague one pull request for each change when the land ends ready", "github", async (t) => {
		await write(join(t.clone, ".workflows/config.json"), JSON.stringify({ land: { end: "ready" } }));
		await addLanes(t.clone, "one");
		git(t.clone, "push", "-q", "origin", "main");
		agents(t.host, { one: [add("alpha", "gamma")] });
		await t.host.start({ key: "f", workflow: "factory", args: {}, cwd: t.clone });
		const report = reportOf(await ended(t.host));

		expect(
			t
				.gh()
				.pulls.map(({ title, state }) => `${state} ${title}`)
				.sort(),
		).toEqual(["OPEN feat: add alpha", "OPEN feat: add gamma"]);
		expect(report.every((line) => line.includes("is ready for a colleague to merge"))).toBe(true);
	});
});
