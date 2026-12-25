// The same look at the repository every few days: an agent finds, a person chooses, `ship` fixes. It goes on until the
// person answers stop.
/** @type {Meta} */
export const meta = {
	description: "Look for one kind of problem every few days, ask what to fix, and fix it on a new branch.",
	args: {
		look: { type: "text", description: "What to look for", positional: true, required: true, label: "look for" },
		days: { type: "number", description: "Days to wait between two looks", default: 7 },
	},
	repo: true,
	exit: { stopped: 0 },
	outline: [
		{
			kind: "loop",
			label: "every few days",
			steps: [
				{ kind: "agent", role: "finder", label: "find" },
				{ kind: "run", workflow: "ship", label: "fix what you choose" },
			],
		},
	],
};

const { look, days } = args;
const DAY = 24 * 60 * 60 * 1000;

// `ship` gets a worktree of its own only with `repo`. Without it, it commits in this checkout.
const repo = await sh(["git", "rev-parse", "--show-toplevel"]);

const FOUND = {
	type: "object",
	required: ["findings"],
	properties: { findings: { type: "array", items: { type: "string" } } },
};

// What the person answered in each round, so that the finder does not bring back what they refused.
const answers = [];

const is = (answer, word) => answer.trim().toLowerCase() === word;
const stopped = { status: "stopped", report: [`Stopped: ${subjectOf(look)}`] };

title(subjectOf(look));

while (true) {
	phase("find");

	const { findings } = await agent(
		[
			look,
			"Only look: change nothing in this repository, and put what you write in a new folder in /tmp.",
			"Check each finding before you give it: a failing check can itself be wrong. Give each real one as one string, with its effect and a command that shows it. Give an empty list when there is none.",
			...(answers.length === 0
				? []
				: [`Earlier rounds. Do not give again what the person refused:\n\n${answers.join("\n\n")}`]),
		].join("\n\n"),
		{ as: "finder", schema: FOUND },
	);

	if (findings.length > 0) {
		const found = findings.map((finding, i) => `${i + 1}. ${finding}`).join("\n");

		phase("choose");
		const choice = await input(`${found}\n\nWhat do I fix? Answer none to skip, or stop to end the routine.`);

		if (is(choice, "stop")) return stopped;
		answers.push(`${found}\nThe answer: ${choice}`);

		if (!is(choice, "none")) {
			phase("fix");

			const { report } = await run("ship", {
				repo,
				item: `Fix what the person chose from these findings, at the root cause, with a test for each.\n\n## Findings\n${found}\n\n## The choice\n${choice}`,
			});

			phase("land");

			const next = await input(
				`${report.join("\n")}\n\nLand it or drop it, then answer to go on, or stop to end the routine.`,
			);

			if (is(next, "stop")) return stopped;
		}
	}

	phase("wait");
	await sleep(days * DAY);
}
