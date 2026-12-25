// A change of one part, on a branch and in a worktree of its own: implement, then the end of every change.
export const meta = {
	description: "Build one piece of work on a new branch, then review and judge it.",
	args: {
		item: { type: "text", description: "What to build", positional: true, required: true, label: "work item" },
		rounds: { type: "number", description: "At most this many rounds of review, else `rounds` of config.json, else 3" },
		judge: { type: "boolean", description: "Judge the change at the end, which only a script can turn off", default: true },
		direct: { type: "boolean", description: "No effect: every ship builds the work item as it is" },
	},
	worktree: true,
	exit: { shipped: 0, rejected: 1, blocked: 1, stopped: 1, escalated: 1 },
};

const { item, rounds, start, judge } = args;

title(subjectOf(item));
phase("implement", judge ? ["review the branch", "judge"] : ["review the branch"]);

const built = await run("implement", { plan: item, item, start, round: 1 });

if (built.status !== "implemented") return { status: built.status, report: built.report };

const end = await finishBranch(item, start, rounds, built.message, { judge });

return end.status === "done" ? { ...end, status: "shipped" } : end;
