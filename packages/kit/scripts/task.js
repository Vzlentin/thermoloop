// One turn of one agent, in the folder where the run starts. It needs no Git repository.
export const meta = {
	description: "One agent does it in the folder itself and answers. No branch, no review.",
	args: { task: { type: "text", description: "What to do", positional: true, required: true, label: "task" } },
	exit: { done: 0 },
};

const { task } = args;

title(subjectOf(task));
phase("task", []);

const reply = await agent(
	`${task}\n\nDo it in this folder. Your answer is all that the person reads: say in plain words what came out, and what is still open.`,
	{ as: "worker" },
);

return { status: "done", report: reply.trim().split("\n") };
