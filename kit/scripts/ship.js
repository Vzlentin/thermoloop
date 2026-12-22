// A change of one part, on a branch and in a worktree of its own: implement, then the end of every change.
export const meta = {
	description: "Build one piece of work on a new branch: implement, review in rounds, judge, and one fix when the judge rejects it.",
	args: {
		item: { type: "text", positional: true, required: true, label: "work item" },
		rounds: { type: "number", default: 3 },
	},
	worktree: true,
	exit: { done: 0, rejected: 1, blocked: 1, stopped: 1, escalated: 1 },
};

const { item, rounds, start } = args;

title(subjectOf(item));
phase("implement");

const built = await run("implement", { plan: item, item, start, round: 1 });

if (built.status !== "implemented") return { status: built.status, report: built.report };

return { ...(await finishBranch(item, start, rounds)), subject: subjectOf(built.message) };
