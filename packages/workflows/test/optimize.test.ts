import { join } from "node:path";
import { describe, expect } from "vite-plus/test";
import type { BareHost } from "./bare-host.ts";
import { reportOf } from "./landing.ts";
import type { BareAnswer } from "./protocol.ts";
import { git, onHost, repository, until, write } from "./support.ts";

const SKILL = ".agents/skills/style/SKILL.md";

/** A repository with one skill and two cases. */
async function cases(host: BareHost): Promise<string> {
	const repo = join(host.cwd, "repo");

	await repository(repo);
	await write(join(repo, SKILL), "old");
	await write(join(repo, ".workflows/evals/a.md"), "Name the thing.\n\n## Judge\nThe name is plain.\n");
	await write(join(repo, ".workflows/evals/b.md"), "Fix the thing.\n\n## Judge\nIt is fixed.\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-q", "-m", "docs: add a skill");

	return repo;
}

/** Agents that edit with `edit`, and write a new file with the text of the skill. The judge likes the text `likes`. */
function agents(host: BareHost, edit: string, likes: string) {
	const compared: string[] = [];
	const tasks: string[] = [];

	host.turns(({ prompt, output }): BareAnswer => {
		if (prompt.startsWith("Two agents")) {
			compared.push(prompt);

			return { result: { better: prompt.split("## Answer 2")[0]?.includes(`+${likes}`) ? "1" : "2", why: "plainer" } };
		}

		if (output !== undefined) return { text: "done" };

		if (prompt.startsWith("Edit the skills")) return { bash: edit };
		tasks.push(prompt);

		return { bash: `cat ${SKILL} > answer.txt` };
	});

	return { compared, tasks };
}

const start = async (host: BareHost, repo: string) => {
	await host.start({ key: "o", workflow: "optimize", args: { wrong: "The name was cryptic.", times: 2 }, cwd: repo });

	return (await until(host, "o", ({ run }) => run.state !== "running")).run;
};

describe("the optimize of the kit", () => {
	onHost("keeps an edit of a skill that a blind judge prefers, on a branch", async (host) => {
		const repo = await cases(host);
		const { compared, tasks } = agents(host, `printf new > ${SKILL}; echo x > stray.txt`, "new");
		const run = await start(host, repo);

		expect(run).toMatchObject({ exit: 0, result: { status: "better", change: { branch: "optimize/o" } } });
		expect(git(repo, "diff", "--name-only", "main", "optimize/o")).toBe(SKILL);
		expect(git(repo, "branch", "--format=%(refname:short)").split("\n").sort()).toEqual(["main", "optimize/o"]);
		// Neither side learns which answer has the edit, and the agents do not see the bar.
		expect(compared.join("\n")).not.toMatch(/optimize|edit|main/);
		expect(compared.filter((prompt) => prompt.split("## Answer 2")[0]?.includes("+new"))).toHaveLength(2);
		expect(tasks.join("\n")).not.toContain("Judge");
	});

	onHost("says worse for an edit that the judge does not prefer", async (host) => {
		const repo = await cases(host);

		agents(host, `printf new > ${SKILL}`, "old");
		expect(await start(host, repo)).toMatchObject({ exit: 1, result: { status: "worse" } });
	});

	onHost("compares nothing when the agent edits no skill", async (host) => {
		const repo = await cases(host);
		const { compared } = agents(host, "echo x > stray.txt", "new");

		expect(reportOf(await start(host, repo))).toEqual(["No edit of the skills would help."]);
		expect(compared).toEqual([]);
	});
});
