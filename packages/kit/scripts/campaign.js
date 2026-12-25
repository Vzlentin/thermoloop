// A goal as a few parts on one branch. A planner checks the goal against the repository first, so that what a person
// must decide comes before any code, in one question. Then the tests of the goal, the parts, and the end of every
// change on the whole branch. A part gets a review of its own only when later parts build on it.
export const meta = {
	description: "Build a larger goal in parts on one new branch: questions first, then tests, the parts, a review and a judge.",
	args: {
		goal: { type: "text", description: "What must be true at the end", positional: true, required: true, label: "goal" },
		rounds: { type: "number", description: "At most this many rounds of review, else `rounds` of config.json, else 3" },
	},
	worktree: true,
	exit: { done: 0, rejected: 1, blocked: 1, stopped: 1, escalated: 1 },
};

const { goal, rounds, start: first } = args;

const PLAN = {
	type: "object",
	required: ["subject", "questions", "tests", "parts"],
	properties: {
		subject: { type: "string" },
		questions: { type: "array", items: { type: "string" } },
		tests: { type: "string" },
		parts: {
			type: "array",
			minItems: 1,
			items: {
				type: "object",
				required: ["title", "text", "reason", "shared"],
				properties: {
					title: { type: "string" },
					text: { type: "string" },
					reason: { type: "string" },
					shared: { type: "boolean" },
				},
			},
		},
	},
};

const head = () => sh(["git", "rev-parse", "HEAD"]);

const listed = ({ parts, tests }) =>
	[
		...(tests === "" ? [] : ["0. Tests of the goal"]),
		...parts.map(({ title, reason, shared }, i) => `${i + 1}. ${title}${shared ? " (reviewed on its own)" : ""}: ${reason}`),
	].join("\n");

title(subjectOf(goal));
phase("check the goal");

const planner = session("planner");
let plan = await planner.ask(prompts.campaign({ goal }), { schema: PLAN });
let intent = goal;

if (plan.questions.length > 0) {
	const questions = plan.questions.map((question, i) => `${i + 1}. ${question}`).join("\n");
	const answer = await input(`${questions}\n\nThe parts:\n${listed(plan)}\n\nAnswer the questions, or stop.`);

	if (answer.trim().toLowerCase() === "stop") return { status: "stopped", report: ["Stopped before any code was written."] };
	intent = `${goal}\n\n## Decisions\n${questions}\n\nThe answer: ${answer}`;
	plan = await planner.ask(`The answer: ${answer}\n\nGive the plan again with it, and no more questions.`, { schema: PLAN });
}

log(listed(plan));

// The commit message of each piece that is built.
const messages = [];

// Builds one piece from `plan`, and asks a person when it is blocked.
async function build(name, text) {
	const start = await head();

	for (let guidance = ""; ; ) {
		const built = await run("implement", { plan: `${text}${guidance}`, item: text, start, round: 1 });

		if (built.status === "implemented") {
			messages.push(built.message);

			return start;
		}

		const answer = await input(`${name} is blocked:\n${built.reply}\n\nAnswer how to go on, or stop.`);

		if (answer.trim().toLowerCase() === "stop") return undefined;
		guidance = `\n\n## Guidance\n${answer}`;
	}
}

// The phases after the tests: the title of each part, then those of `finishBranch`.
const phases = [...plan.parts.map((part) => part.title), "review the branch", "judge"];
const about = `\n\n## The whole goal, for reference\n${intent}`;

if (plan.tests !== "") {
	phase("tests of the goal", phases);
	const text = `Write only these tests. They fail until the goal is built: that is right, build nothing else.\n\n${plan.tests}${about}`;

	if ((await build("The tests", text)) === undefined) return { status: "stopped", report: ["Stopped at the tests of the goal."] };
}

for (const [i, { title: name, text, shared }] of plan.parts.entries()) {
	phase(name, phases.slice(i + 1));
	const stopped = { status: "stopped", subject: plan.subject, report: [`Stopped at part ${i + 1} of ${plan.parts.length}: ${name}.`] };
	const start = await build(`Part ${i + 1}`, `${text}${about}`);

	if (start === undefined) return stopped;

	if (!shared) continue;
	const loop = await run("thermoloop", { item: `${text}${about}`, start, rounds });

	if (loop.message !== undefined) messages.splice(-1, 1, loop.message);

	if (loop.status === "approved") continue;
	const answer = await input(`The review of part ${i + 1} ended ${loop.status}:\n${loop.findings ?? ""}\n\nAnswer go on, or stop.`);

	if (answer.trim().toLowerCase() === "stop") return { ...stopped, report: [...stopped.report, ...loop.report] };
}

// The subject of the plan, then what each piece did.
const bodies = messages.map((message) => message.split("\n").slice(1).join("\n").trim());

return finishBranch(intent, first, rounds, [plan.subject, ...bodies].filter((part) => part !== "").join("\n\n"));
