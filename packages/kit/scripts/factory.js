// A repository that works on itself. Each file of `.workflows/lanes/` is a lane, which says what to look for. A lane finds
// work, builds and reviews it with `ship`, and hands it to one queue, which lands it with `land`. Then it looks again, and
// knows what came of the work and what the person answered. The start of this script is the permission to land.
// The queue is an array of this script, so the lanes never land at the same time and need no lock. A land from elsewhere
// is safe too: `land` starts again when main moved. A main that turns red ends all lanes, since each landing builds on it.
// The lanes run `ship` and not `campaign`, because only a root run can ask a question.
export const meta = {
	description: "Let the repository work on itself: each lane finds work, builds and reviews it, and lands it on main without asking. Start it only when the user says so.",
	args: {
		lane: { type: "string", description: "Only this lane, by the name of its file, else all of them" },
		looks: { type: "number", description: "How many times each lane looks for work", default: 3 },
		days: { type: "number", description: "Days between two looks of a lane, else it looks again at once" },
		width: { type: "number", description: "At most this many changes in one look of a lane", default: 2 },
		batch: { type: "number", description: "At most this many changes in one landing", default: 3 },
	},
	repo: true,
	exit: { done: 0, red: 1 },
	outline: [
		{
			kind: "loop",
			label: "each lane, side by side",
			steps: [
				{ kind: "agent", role: "finder", label: "look" },
				{ kind: "run", workflow: "ship", label: "build" },
				{ kind: "run", workflow: "land", label: "land, one batch at a time" },
			],
		},
	],
};

const { lane: only, looks, days, width } = args;
// A colleague who merges gets one change in each pull request.
const size = config.land?.end === "ready" ? 1 : args.batch;
const repo = await sh(["git", "rev-parse", "--show-toplevel"]);

const FOUND = {
	type: "object",
	required: ["work", "asks"],
	properties: { work: { type: "array", items: { type: "string" } }, asks: { type: "array", items: { type: "string" } } },
};

// The queue. A change waits here while another landing goes on, and the next one takes all that wait, up to `size`.
const waiting = [];
let landing = Promise.resolve();
let landings = 0;
let red;

const land = (change) =>
	new Promise((resolve) => {
		waiting.push({ change, resolve });
		landing = landing.then(async () => {
			const batch = waiting.splice(0, size);

			if (batch.length > 0) await landAll(batch);
		});
	});

// Lands `batch` as one, and tells each change what came of it. When it is refused, each half lands alone, so one bad change
// holds back only itself.
async function landAll(batch) {
	const { refused, said } = red === undefined ? await tryLand(batch.map(({ change }) => change.branch)) : { said: `not landed: ${red}` };

	if (!refused || batch.length === 1) {
		for (const { resolve } of batch) resolve(said);

		return;
	}

	const half = Math.ceil(batch.length / 2);
	await landAll(batch.slice(0, half));
	await landAll(batch.slice(half));
}

// As `landed`. An error is an answer too: without one, each change that waits would wait for ever.
async function tryLand(branches) {
	try {
		return await landed(branches);
	} catch (error) {
		return { refused: false, said: `built, not landed: ${oneLine(error.message)}` };
	}
}

// Puts the commits of `branches` on one branch and lands it. Gives what came of it in words, and whether it was refused.
async function landed(branches) {
	const branch = `queue/${runId}-${++landings}`;
	const path = `${runDir}/queue-${landings}`;
	log(`land ${branches.join(", ")}`);

	// Safe to repeat: it starts with a new worktree each time.
	const picked = await sh(
		[
			"sh",
			"-c",
			`for try in 1 2 3 4 5; do
	git worktree remove --force "$1" 2>/dev/null
	git worktree prune
	git worktree add -q -B "$2" "$1" main && break
	sleep 0.1
done
(cd "$1" && shift 2 && for branch; do git cherry-pick "main..$branch" >&2 || exit; done) || echo conflict
git worktree remove --force "$1"`,
			"queue",
			path,
			branch,
			...branches,
		],
	);

	if (picked !== "") {
		await drop(branch);

		return { refused: true, said: "built, not landed: it is in conflict with main, or with a change that lands with it" };
	}

	const end = await run("land", { repo, branch });
	const report = end.report.join(" ").replaceAll(branch, branches.join(", "));

	// A stop after the merge is one of the cleanup.
	if (end.status === "refused" && end.onMain !== true) {
		await drop(branch);

		return { refused: true, said: `built, not landed: ${report}` };
	}

	if (end.failed !== undefined) red = end.failed.why;

	for (const name of branches) await drop(name, (await worktrees(repo)).find((tree) => tree.branch === `refs/heads/${name}`)?.path);

	return { refused: false, said: end.status === "ready" ? report : "landed" };
}

// Removes the branch `name` and its worktree `path`. One that stays is in the way of nobody, so an error stops nothing.
async function drop(name, path) {
	try {
		if (path !== undefined) await gitAgain("worktree", "remove", "--force", path);
		await gitAgain("branch", "-q", "-D", name);
	} catch (error) {
		log(`kept ${name}: ${oneLine(error.message)}`);
	}
}

// A run has one open question at a time. The other lanes go on while it waits.
let asking = Promise.resolve();

const ask = (question) => {
	const answer = asking.then(() => input(question)).catch((error) => `no answer, ${oneLine(error.message)}`);
	asking = answer;

	return answer;
};

async function build(item) {
	try {
		const built = await run("ship", { repo, item });

		if (built.status !== "shipped") return `${subjectOf(item)}: not built: ${built.report.join(" ")}`;

		return `${subjectOf(item)}: ${await land(built.change)}`;
	} catch (error) {
		return `${subjectOf(item)}: failed: ${oneLine(error.message)}`;
	}
}

// Gives what came of the work of a lane. A lane that fails stops alone.
async function lane(file) {
	const name = file.split("/").at(-1).replace(/\.md$/, "");
	const past = [];

	try {
		await look(file, name, past);
	} catch (error) {
		past.push(`stopped: ${oneLine(error.message)}`);
	}

	return past.map((line) => `${name}: ${line}`);
}

// The looks of the lane `name`. Adds what came of each one to `past`.
async function look(file, name, past) {
	for (let n = 1; n <= looks && red === undefined; n++) {
		if (n > 1 && days !== undefined) await sleep(days * 24 * 60 * 60 * 1000);
		// Read again each time, so an edit of the lane counts from its next look.
		const goal = await sh(["cat", file]);
		const { work, asks } = await agent(
			[
				goal,
				`Only look: change nothing in this repository, and put what you write in a new folder in /tmp. Read the skills project-goals and design-principles when they are there: they decide what is worth it.\n\n\`work\` has at most ${width} changes, the most useful first. Check each one before you give it: a failing check can itself be wrong. Write each one as a task for an agent that did not see this session: a first line that names it, what is wrong with a command that shows it, and what must be true at the end. They are built side by side, so they must not touch the same code. \`asks\` has only the decisions that those skills leave to the person, each with your pick. Give empty lists when nothing is worth it.`,
				...(past.length === 0 ? [] : [`What came of your earlier looks. Do not bring back what was refused:\n${past.join("\n")}`]),
			].join("\n\n"),
			{ as: "finder", schema: FOUND },
		);

		if (work.length === 0 && asks.length === 0 && days === undefined) break;
		const answers = asks.map(async (question) => `The person was asked: ${question}\nThe answer: ${await ask(`${name}: ${question}`)}`);
		past.push(...(await Promise.all([...work.slice(0, width).map(build), ...answers])));
	}
}

title("factory");
phase("work", []);

const all = (await sh('for f in .workflows/lanes/*.md; do [ -f "$f" ] && echo "$f"; done; true')).split("\n").filter(Boolean);

const files = all.filter((file) => only === undefined || file === `.workflows/lanes/${only}.md`);

if (files.length === 0) throw new Error(`there is no lane${only === undefined ? "" : ` ${only}`}: write what to look for in .workflows/lanes/<name>.md`);

const report = (await parallel(files.map((file) => () => lane(file)))).flat();

return { status: red === undefined ? "done" : "red", report: red === undefined ? report : [red, ...report] };
