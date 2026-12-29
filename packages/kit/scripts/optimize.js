// Makes the skills and `AGENTS.md` better, and proves it. An agent edits them on a branch, from what went wrong. Then
// other agents do the same real cases with the texts before and after the edit, and a judge that does not know which is
// which compares each pair. With `branch`, it tests an edit that exists. It lands nothing.
// A case is `.workflows/evals/<name>.md`: a task, then `## Judge` with what a good answer has, which only the judge reads.
export const meta = {
	description: "Edit the skills from what went wrong, or take a branch with an edit, and keep it only when a blind judge prefers it on real cases.",
	args: {
		wrong: { type: "text", description: "What went wrong, such as the findings of rejected runs", positional: true, label: "what went wrong" },
		branch: { type: "string", description: "A branch that has the edit already" },
		times: { type: "number", description: "How many times each case runs", default: 3 },
	},
	repo: true,
	exit: { better: 0, same: 1, worse: 1 },
	outline: [
		{ kind: "run", workflow: "task", label: "edit the skills" },
		{
			kind: "loop",
			label: "each case, side by side",
			steps: [
				{ kind: "run", workflow: "task", label: "before and after the edit" },
				{ kind: "agent", role: "judge", label: "compare, blind" },
			],
		},
	],
};

const { wrong, times } = args;
const VERDICT = { type: "object", required: ["better", "why"], properties: { better: { enum: ["1", "2", "same"] }, why: { type: "string" } } };
const base = await sh(["git", "rev-parse", "main"]);
const files = (await sh('for f in .workflows/evals/*.md; do [ -f "$f" ] && echo "$f"; done; true')).split("\n").filter(Boolean);

if (files.length === 0) throw new Error("no case: write a real one in .workflows/evals/<name>.md");

if (wrong === undefined && args.branch === undefined) throw new Error("give what went wrong, or the branch of an edit");

// One agent on `task` in a worktree of its own, on the new branch `name` at `ref`. Gives its answer, and the worktree.
async function work(task, name, ref) {
	await sh(["git", "branch", "-f", name, ref]);
	const { report } = await run("task", { task, checkout: name, start: await sh(["git", "rev-parse", ref]) });

	return { said: report.join("\n"), tree: (await worktrees()).find((one) => one.branch === `refs/heads/${name}`).path };
}

async function propose() {
	const branch = `optimize/${runId}`;
	const { tree } = await work(
		`Edit the skills in .agents/skills or AGENTS.md so that this does not happen again. Make the smallest edit, prefer to delete a line that does not help, and change no other file. When a check could catch it, change nothing and say which check.\n\n${wrong}`,
		branch,
		base,
	);
	await sh([
		"sh",
		"-c",
		`cd "$1" || exit
for path in .agents AGENTS.md; do if [ -e "$path" ]; then git add -A -- "$path" || exit; fi; done
git diff --cached --quiet || git commit -q -m "docs: improve the skills"`,
		"commit",
		tree,
	]);
	await sh(["git", "worktree", "remove", "--force", tree]);

	return branch;
}

async function answer(ref, task, id) {
	const name = `optimize-case/${runId}-${id}`;
	const { said, tree } = await work(task, name, ref);
	// With the files that the agent added.
	await sh(["git", "-C", tree, "add", "-A", "-N"]);
	const diff = await sh(["git", "-C", tree, "diff", "HEAD"]);
	await sh(["git", "worktree", "remove", "--force", tree]);
	await sh(["git", "branch", "-q", "-D", name]);

	return `${said}${diff === "" ? "" : `\n\nIts change:\n${diff}`}`;
}

async function compare(file, i, n) {
	// The cases of main, so that an edit cannot change what judges it.
	const [task, bar = ""] = (await sh(["git", "show", `${base}:${file}`])).split(/^## Judge$/m).map((part) => part.trim());
	const [before, after] = await parallel([() => answer(base, task, `${i}-${n}-a`), () => answer(branch, task, `${i}-${n}-b`)]);
	// The edit is first in one half of the pairs, so its place tells nothing.
	const editFirst = (i + n) % 2 === 0;
	const [first, second] = editFirst ? [after, before] : [before, after];
	const { better, why } = await agent(
		`Two agents had the same task. Which answer is better by the bar? Say same when the difference would not matter to the person.\n\n## Task\n${task}\n\n## Bar\n${bar}\n\n## Answer 1\n${first}\n\n## Answer 2\n${second}`,
		{ as: "judge", schema: VERDICT },
	);
	const won = better === "same" ? "same" : (better === "1") === editFirst ? "better" : "worse";

	return { won, line: `${file.split("/").at(-1)}: ${won}. ${oneLine(why)}` };
}

phase("edit", ["compare"]);
const branch = args.branch ?? (await propose());

if (await ok(["git", "diff", "--quiet", base, branch])) return { status: "same", report: ["No edit of the skills would help."] };
phase("compare", []);

const all = await parallel(files.flatMap((file, i) => Array.from({ length: times }, (_, n) => () => compare(file, i, n))));
const count = (word) => all.filter(({ won }) => won === word).length;
const [up, down] = [count("better"), count("worse")];
// Most pairs must be better: an edit that changes nothing costs context in each session.
const status = up > all.length / 2 ? "better" : down > up ? "worse" : "same";

return { status, change: { repository: await sh(["git", "rev-parse", "--show-toplevel"]), branch }, report: [`${up} better, ${down} worse, ${count("same")} the same, on ${branch}.`, ...all.map(({ line }) => line)] };
