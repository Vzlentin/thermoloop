// A change of one part, on a branch and in a worktree of its own: implement, then the end of every change.
export const meta = {
	description: "Build one piece of work on a new branch, then review and judge it.",
	args: {
		item: { type: "text", description: "What to build", positional: true, required: true, label: "work item" },
		rounds: { type: "number", description: "At most this many rounds of review", default: 3 },
	},
	worktree: true,
	exit: { done: 0, rejected: 1, blocked: 1, stopped: 1, escalated: 1 },
};

const { item, rounds, start } = args;

title(subjectOf(item));
phase("implement", ["review the branch", "judge"]);

const built = await run("implement", { plan: item, item, start, round: 1 });

if (built.status !== "implemented") return { status: built.status, report: built.report };

return finishBranch(item, start, rounds, built.message);
