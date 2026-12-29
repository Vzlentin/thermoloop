// Lands a finished branch on main in the seven steps of docs/design.md section 7: rebase onto main, the checks of the
// repository and its `.workflows/pre-land` hooks, push, the CI of that exact commit, the merge of that commit, the CI of main, and the removal of the branch
// and its worktree. `land.checks` in config.json gives the checks, else an agent reads them from AGENTS.md. Every Git and GitHub step is a plain command, and each
// step first reads what is true, so a second start goes on where the repository is. On GitHub, main moves by a plain
// push of the commit, or by a pull request when `ciOfBranch` says so. Another remote takes a direct push of main, and a
// repository with no remote lands on its local main. `land` in config.json gives the end, `merge` or `ready`, and the
// merge method of a pull request. Every stop is one sentence that says what to do next.
// Beside `status` and `report`, the result has `pull`, the URL of the pull request of the branch when there is one, and
// from the merge on `landed: { from, to }`: `from..to` is the change of the branch as main has it, in full commits that
// stay in the history of main. It has no `from` when main had the branch before and no pull request tells its commits.
// `onMain` says that main has the branch, also after a later stop, and `failed` which phase left main red. When the
// cleanup then stops, the report has both reasons, that of the stop first.
export const meta = {
	description: "Land a finished branch on main: rebase it, run the checks of the repository, push, wait for its CI, merge that exact commit, wait for the CI of main, and remove the branch and its worktree. Start it only when the user says to land.",
	args: {
		branch: { type: "string", description: "The branch to land or the number of its pull request, else the current branch", positional: true },
		change: { type: "string", description: "The same as branch" },
		wait: { type: "number", description: "Seconds to wait for each CI", default: 1800 },
	},
	repo: true,
	exit: { landed: 0, ready: 0, refused: 1, "landed-red": 1 },
};

const MAIN = "main";
const wait = Number(args.wait);
const end = config.land?.end ?? "merge";
const method = config.land?.merge ?? "merge";

// The conclusions of a CI run that pass.
const PASSED = ["success", "skipped", "neutral"];

// A CI wait polls every `interval` ms, up to `wait` seconds, and finds no CI after at most two minutes.
const interval = Math.min(15000, wait * 100);
const polls = Math.ceil((wait * 1000) / interval);
const startPolls = Math.min(polls, Math.ceil(120000 / interval));

const CHECKS = {
	type: "object",
	required: ["commands", "install"],
	properties: { commands: { type: "array", items: { type: "string" } }, install: { type: "string" } },
};

let step = "start";
let stopped;

// The fields `pull`, `onMain`, `landed` and `failed` of the result, as far as the land knows them.
const facts = {};

try {
	return { ...(await land()), ...facts };
} catch (error) {
	const why = stopped ?? `land failed at ${step}: ${oneLine(error.message)}. Fix the cause, then land again.`;

	return { ...facts, status: "refused", report: facts.failed === undefined ? [why] : [why, facts.failed.why] };
}

function begin(name, next) {
	step = name;
	phase(name, next);
}

// The phases after the checks: those of the branch on GitHub, then those of main, which a land that ends `ready` leaves out.
function route({ name, remote }) {
	const ofMain = ["merge", `CI of ${MAIN}`, "cleanup"];

	if (remote !== "github") return ofMain;
	const ofBranch = ["push", `CI of ${name}`];

	return end === "ready" ? ofBranch : [...ofBranch, ...ofMain];
}

// Ends the run with `sentence`, which says what to do next.
function stop(sentence) {
	stopped = sentence;
	throw new Error(sentence);
}

function git(...rest) {
	return sh(["git", ...rest]);
}

// Whether the commit `a` is in the history of `b`.
function isAncestor(a, b) {
	return ok(["git", "merge-base", "--is-ancestor", a, b]);
}

// The path of the worktree that has `name` checked out, or undefined.
async function worktreeOf(name) {
	return (await worktrees()).find(({ branch }) => branch === `refs/heads/${name}`)?.path;
}

function short(sha) {
	return sha.slice(0, 7);
}

// Why the command that gave `said`, with `settle`, did not do its work: the line of its output that tells it.
function reason(said) {
	const text = (said.error ?? said).replace(/^.*? failed: /, "");
	const lines = text.split("\n").map(oneLine).filter((line) => line !== "");

	return lines.find((line) => /rejected|declined|error|GH\d+/.test(line)) ?? lines.at(-1) ?? "";
}

// The branch that `change` names: a branch, or the number of a pull request. Without one, the current branch.
async function branchOf(change) {
	if (change === undefined) return git("branch", "--show-current");

	if (!/^\d+$/.test(change) || (await isBranch(change))) return change;
	const pull = await prOf(change, "number,headRefName,isCrossRepository", { settle: true });

	if (pull.error !== undefined) stop(`gh found no pull request ${change} (${reason(pull)}): name a local branch, then land again.`);

	return prBranch(pull);
}

async function land() {
	const main = (await worktrees())[0].path;
	const name = await branchOf(args.branch ?? args.change);

	if (name === "" || name === MAIN) stop("There is no branch to land here: name the branch, then land again.");
	title(`land ${name}`);

	if (!(await isBranch(name))) stop(`${name} is no branch of ${main}: name a local branch, then land again.`);
	const url = await sh(["git", "config", "--get", "remote.origin.url"], { settle: true });
	const remote = typeof url !== "string" ? "none" : /github\.com/.test(url) ? "github" : "plain";

	if (remote === "github" && !(await ok(["gh", "auth", "status"])))
		stop("gh has no login to GitHub: run `gh auth login`, then land again.");
	const onto = remote === "none" ? `refs/heads/${MAIN}` : `refs/remotes/origin/${MAIN}`;
	const repo = { main, name, remote, onto };
	let landed;

	// Git does not delete a branch that a worktree with no folder still has.
	await git("worktree", "prune");

	while (landed === undefined) {
		const at = await rebase(repo);

		if (at.merged !== undefined) {
			landed = at;
			break;
		}

		let tested;

		try {
			tested = await checks(name, at);
			await preLand(main, name, at.head);
		} finally {
			if (at.temp) await git("worktree", "remove", "--force", at.checkout);
		}

		landed = await deliver(repo, { ...at, tested });
	}

	if (landed.ready !== undefined)
		return {
			status: "ready",
			report: [`The pull request ${landed.ready} of ${name} is ready for a colleague to merge at ${short(landed.head)}.`],
		};
	const { merged, head, base, own = merged } = landed;

	await mainNow(repo);

	if (!(await isAncestor(merged, onto)))
		stop(`${MAIN} does not have ${short(merged)}, so land kept ${name}: look at ${MAIN}, then land again.`);
	facts.onMain = true;
	facts.landed = await changeOn(own, head, base);
	await moveMain(merged);

	begin(`CI of ${MAIN}`, ["cleanup"]);
	const ci = remote === "github" ? await ciOf(MAIN, merged) : { state: "none" };
	const report = [`Landed ${name} on ${MAIN} at ${short(merged)}.`];

	if (ci.state === "red") {
		const why = `The CI of ${MAIN} at ${short(merged)} is red (${ci.urls}): fix ${MAIN}, since land reverts nothing.`;

		facts.failed = { phase: step, why };
		report.push(why);
	}

	if (ci.state === "slow")
		report.push(`The CI of ${MAIN} at ${short(merged)} did not end in ${wait} s: look at it on GitHub.`);

	return { status: ci.state === "red" ? "landed-red" : "landed", report: [...report, ...(await cleanup(repo, head))] };
}

// The commits of main that are the change of the branch, whose head was `head` on `base`. The last one is `to`. It has
// no `from` when nothing tells where the change begins.
async function changeOn(to, head, base) {
	if (to === head) return base === undefined ? { to } : { from: base, to };
	const [, first, second] = (await git("rev-list", "--parents", "-n", "1", to)).split(" ");

	if (first === undefined) return { to };

	if (second !== undefined) return { from: first, to };
	// A squash is one commit. A merge by rebase copied each commit of the branch, and Git marks the copies with `=`.
	const marks = `${await git("rev-list", "--cherry", `${head}...${to}`)}\n`.split("\n");
	const copies = marks.findIndex((line) => !line.startsWith("="));

	return { from: copies > 1 ? await git("rev-parse", `${to}~${copies}`) : first, to };
}

// The commit of main where the branch lands, after a fetch.
async function mainNow({ remote, onto }) {
	if (remote !== "none") await git("fetch", "-q", "origin");

	return git("rev-parse", onto);
}

// The head of the branch `name` on origin, or an empty text.
async function onOrigin(name) {
	return (await git("ls-remote", "origin", `refs/heads/${name}`)).split("\t")[0];
}

// Step 1: fetches, and rebases the branch onto main in the worktree that has it, else in a detached worktree of its
// own. Gives `{ base, head, seen, checkout, temp }`, with `seen` the head of the branch on origin at the fetch, or
// `{ merged, head, own }` when main already has the branch, with `own` its last commit there.
async function rebase(repo) {
	begin("rebase", ["checks", ...route(repo)]);
	const { name, remote } = repo;
	const base = await mainNow(repo);
	const before = await git("rev-parse", `refs/heads/${name}`);

	const known = remote === "github" ? await pulls(name) : [];
	const done = known.find((pull) => pull.state === "MERGED" && pull.headRefOid === before);
	const pull = done ?? known.find(({ state }) => state === "OPEN");

	if (pull !== undefined) facts.pull = pull.url;

	if (await isAncestor(before, base)) {
		const commit = done?.mergeCommit?.oid;

		return { merged: base, head: before, own: commit !== undefined && (await isAncestor(commit, base)) ? commit : before };
	}

	if (done !== undefined) return { merged: done.mergeCommit.oid, head: before };

	const seen = remote === "none" ? "" : await onOrigin(name);

	// A commit in the reflog of the branch was here before a rebase or an amend, so the push may replace it.
	if (
		seen !== "" &&
		!(await isAncestor(seen, before)) &&
		!(await git("reflog", "show", "--format=%H", `refs/heads/${name}`)).split("\n").includes(seen)
	)
		stop(
			`${name} on origin has commits that ${name} here never had: pull them, or delete ${name} on origin if nobody needs them, then land again.`,
		);

	// Git lists a worktree in the middle of a rebase as detached, so its rebase state names the branch.
	for (const { path, branch } of await worktrees()) {
		const state = 'grep -qsx "refs/heads/$2" "$(git -C "$1" rev-parse --absolute-git-dir)"/rebase-*/head-name';

		if (branch === undefined && (await ok(["sh", "-c", state, "rebasing", path, name])))
			stop(`${path} has a rebase of ${name} in progress: finish or abort it, then land again.`);
	}

	let checkout = await worktreeOf(name);
	const temp = checkout === undefined;

	if (temp) {
		const common = await git("rev-parse", "--path-format=absolute", "--git-common-dir");

		checkout = `${common}/workflows-land-${runId.replace(/[^\w.-]/g, "-")}`;
		// A stop of the host can leave the worktree of a first try.
		await sh([
			"sh",
			"-c",
			'if [ -e "$1" ]; then git worktree remove --force "$1" || exit; fi; exec git worktree add -q --detach "$1" "refs/heads/$2"',
			"worktree",
			checkout,
			name,
		]);
	} else if ((await git("-C", checkout, "status", "--porcelain")) !== "") {
		stop(`The worktree ${checkout} of ${name} has changes that are not committed: commit or remove them, then land again.`);
	}

	const conflict = await sh([
		"sh",
		"-c",
		`cd "$1" || exit
if git merge-base --is-ancestor "$2" HEAD || git rebase -q "$2" >&2; then exit 0; fi
files=$(git diff --name-only --diff-filter=U | tr '\\n' ' ')
git rebase --abort || exit
echo "in $files"`,
		"rebase",
		checkout,
		base,
	]);

	if (conflict !== "") {
		if (temp) await git("worktree", "remove", "--force", checkout);
		stop(`${name} has a conflict with ${MAIN} ${conflict.trim()}: rebase it by hand, then land again.`);
	}

	const head = await git("-C", checkout, "rev-parse", "HEAD");

	if (temp && head !== before) await git("update-ref", `refs/heads/${name}`, head, before);

	return { base, head, seen, checkout, temp };
}

// Step 2: each check of the repository runs in `checkout`, which they must leave clean. A checkout that this land made has
// no dependencies yet, so they are installed first. Gives whether the repository has checks.
async function checks(name, { checkout, temp }) {
	begin("checks");
	const { commands, install } = config.land?.checks === undefined ? await readChecks(checkout) : { commands: config.land.checks, install: "" };

	if (commands.length === 0) log("the repository names no checks: none ran");

	const enter = `cd '${checkout.replaceAll("'", "'\\''")}' || exit`;

	// The first line is a comment, which names the step for a person. `ok` would record a command that failed as done.
	const passes = async (command) => typeof (await sh(`# ${oneLine(command)}\n${enter}\n${command}`, { settle: true })) === "string";

	if (temp && commands.length > 0 && install.trim() !== "" && !(await passes(install)))
		stop(`\`${install}\` did not install the dependencies of ${name}: fix the cause, then land again.`);

	for (const command of commands)
		if (!(await passes(command))) stop(`The check \`${command}\` failed on ${name}: fix the branch, then land again.`);

	if ((await git("-C", checkout, "status", "--porcelain")) !== "")
		stop(`The checks left changes in ${checkout}: remove them and make the checks edit nothing, then land again.`);

	return commands.length > 0;
}

// The checks that AGENTS.md names, as an agent reads them, and the command that installs the dependencies.
function readChecks(checkout) {
	const prompt = `Find the checks of the repository in ${checkout}. Read its AGENTS.md, and the files that it points to for the checks. Do not edit a file, and do not run the checks.

Answer \`commands\`: the shell commands that check the code and edit no file, such as the lint, the type check and the tests, in the order that AGENTS.md gives. Each one runs with \`sh -c\` at the top of that checkout. Leave out a command that writes files, such as a formatter that fixes, an install or a commit. With no AGENTS.md, or no checks in it, answer an empty list.

Answer \`install\`: the one shell command that installs the dependencies in a fresh checkout and changes no file that Git tracks, as AGENTS.md or the lockfile gives it, such as \`npm ci\`. Answer an empty text when the checks need none.`;

	return agent(prompt, { as: "land", schema: CHECKS });
}

// The end of step 2: the hooks of the project, `.workflows/pre-land.mjs` with `node`, then `.workflows/pre-land.sh` with
// `sh`, each one that exists. They run in the main checkout, with the branch and its full head as arguments.
async function preLand(main, name, head) {
	for (const [runner, file] of [
		["node", "pre-land.mjs"],
		["sh", "pre-land.sh"],
	]) {
		const hook = `.workflows/${file}`;
		const script = 'cd "$1" || exit; [ -f "$2" ] || exit 0; exec "$3" "$2" "$4" "$5"';
		const said = await sh(["sh", "-c", script, "pre-land", main, hook, runner, name, head], { settle: true });

		if (typeof said !== "string")
			stop(`The hook ${hook} refused ${name} (${reason(said)}): fix the cause, then land again.`);
	}
}

// Steps 3 to 5. Gives `{ merged, head, base }` with the new commit of main, `{ ready, head }` with the URL of the pull
// request, or undefined when main moved past the base. `refused` says that a rule refused the direct push of main.
async function deliver(repo, at, refused = false) {
	const { name, remote } = repo;
	const { base, head } = at;
	let pull;

	if (remote === "github") {
		begin("push", route(repo).slice(1));
		await pushBranch(name, at);
		begin(`CI of ${name}`);
		pull = await ciOfBranch(name, at, refused);

		if (end === "ready") return { ready: pull.url, head };
	}

	begin("merge");

	if ((await mainNow(repo)) !== base) return undefined;

	if (remote === "none") {
		await moveMain(head);

		return { merged: head, head, base };
	}

	await cleanMain();

	if (pull !== undefined) {
		const said = await sh(["gh", "pr", "merge", String(pull.number), `--${method}`, "--match-head-commit", head], { settle: true });
		const done = (await pulls(name)).find((one) => one.number === pull.number);

		if (done?.state !== "MERGED")
			stop(`GitHub did not merge ${pull.url} (${reason(said)}): merge it by hand or fix the cause, then land again.`);

		return { merged: done.mergeCommit.oid, head, base };
	}

	const pushed = await sh(["git", "push", "-q", "origin", `${head}:refs/heads/${MAIN}`], { settle: true });

	if (typeof pushed === "string") return { merged: head, head, base };

	if ((await mainNow(repo)) !== base) return undefined;

	if (remote === "github" && !refused) return deliver(repo, at, true);
	stop(`origin refused the push of ${short(head)} to ${MAIN} (${reason(pushed)}): fix the cause or merge by hand, then land again.`);
}

// Step 3: pushes the branch. The lease lets a rebased branch replace only the head that the fetch saw.
async function pushBranch(name, { head, seen }) {
	const ref = `refs/heads/${name}`;
	const pushed = await sh(["git", "push", "-q", `--force-with-lease=${ref}:${seen}`, "origin", `${head}:${ref}`], { settle: true });

	if (typeof pushed === "string") return;

	if (pushed.error.includes("stale info"))
		stop(`${name} on origin moved after the fetch, so land did not push over it: look at that push, then land again.`);
	stop(`origin refused the push of ${name} (${reason(pushed)}): fix the cause, then land again.`);
}

// Step 4: waits until the CI of the pushed commit passed. Gives its pull request, or undefined for a direct push of
// main. It takes a pull request when a rule refused that push, and when: (a) the end is `ready`; (b) a rule of main asks
// for a pull request, or main is protected; (c) the push started no CI, and a workflow file has `pull_request`.
async function ciOfBranch(name, { head, tested }, refused) {
	const direct = !refused && end !== "ready" && !(await isGuarded());
	let ci = direct ? await ciOf(name, head) : undefined;
	let pull;

	if (!direct || (ci.state === "none" && (await workflowsHave("pull_request", head)))) {
		pull = await pullOf(name, head);
		facts.pull = pull.url;
		ci = await ciOf(name, head);
	}

	const at = `${name} at ${short(head)}`;

	if (ci.state === "red") stop(`The CI of ${at} is red (${ci.urls}): fix the branch, then land again.`);

	if (ci.state === "slow") stop(`The CI of ${at} did not end in ${wait} s: land again when it ends.`);

	if (ci.state === "none" && (await workflowsHave(pull === undefined ? "push" : "pull_request", head))) {
		const answer = await input(
			tested
				? `No CI started for ${name}. The checks of the repository passed: land it on these alone? Answer yes, or anything else to stop.`
				: `No CI started for ${name}, and AGENTS.md names no checks: land it with no check at all? Answer yes, or anything else to stop.`,
		);

		if (oneLine(answer).toLowerCase() !== "yes")
			stop(`No CI started for ${at}, and the answer was not yes: look at GitHub Actions, then land again.`);
	}

	return pull;
}

// Whether a rule of main asks for a pull request, or main is protected. A private repository of a free plan can have
// neither, and GitHub refuses the read of its rules with an offer to upgrade.
async function isGuarded() {
	const said = await sh(["gh", "api", `repos/{owner}/{repo}/rules/branches/${MAIN}`], { settle: true });

	if (typeof said !== "string" && !said.error.includes("Upgrade to GitHub")) throw new Error(said.error);
	const rules = typeof said === "string" ? JSON.parse(said) : [];
	const branch = JSON.parse(await sh(["gh", "api", `repos/{owner}/{repo}/branches/${MAIN}`]));

	return rules.some((rule) => rule.type === "pull_request") || branch.protected === true;
}

// Whether a file of `.github/workflows` at the commit `sha` contains the word `event`.
function workflowsHave(event, sha) {
	return ok(["git", "grep", "-qw", event, sha, "--", ":/.github/workflows"]);
}

// The pull requests of the branch `name` into main, open or not.
async function pulls(name) {
	const fields = "number,url,state,headRefOid,mergeCommit";

	return JSON.parse(await sh(["gh", "pr", "list", "--head", name, "--base", MAIN, "--state", "all", "--json", fields]));
}

// The open pull request of the branch into main, which it creates when there is none.
async function pullOf(name, head) {
	const open = async () => (await pulls(name)).find((pull) => pull.state === "OPEN");
	const found = await open();

	if (found !== undefined) return found;
	const subject = await git("log", "-1", "--format=%s", head);
	const body = await git("log", "-1", "--format=%b", head);
	const said = await sh(["gh", "pr", "create", "--head", name, "--base", MAIN, "--title", subject, "--body", body], { settle: true });
	const made = await open();

	if (made === undefined) stop(`gh could not open a pull request for ${name} (${reason(said)}): fix the cause, then land again.`);

	return made;
}

// The CI of `sha` on `ref`: one `gh run list` each poll, and a durable sleep between polls. `state` is `green`, `red`
// with the `urls` of the red runs, `slow` when it did not end in `wait` seconds, or `none` when no run started.
async function ciOf(ref, sha) {
	for (let poll = 1; ; poll++) {
		const runs = JSON.parse(await sh(["gh", "run", "list", "--commit", sha, "--branch", ref, "--json", "status,conclusion,url"]));
		const red = runs.filter((run) => run.status === "completed" && !PASSED.includes(run.conclusion));

		if (red.length > 0) return { state: "red", urls: red.map((run) => run.url).join(", ") };

		if (runs.length > 0 && runs.every((run) => run.status === "completed")) return { state: "green" };

		if (runs.length === 0 && poll >= startPolls) return { state: "none" };

		if (poll >= polls) return { state: "slow" };
		await sleep(interval);
	}
}

// Stops when the worktree that has main checked out has changes that are not committed, since main moves there. Gives
// the path of that worktree, or undefined.
async function cleanMain() {
	const tree = await worktreeOf(MAIN);

	if (tree !== undefined && (await git("-C", tree, "status", "--porcelain", "--untracked-files=no")) !== "")
		stop(`The checkout ${tree} of ${MAIN} has changes that are not committed: commit or remove them, then land again.`);

	return tree;
}

// Moves the local main forward to `sha` when that is a fast-forward: in the worktree that has main checked out, else by
// its ref.
async function moveMain(sha) {
	if (!(await isAncestor(`refs/heads/${MAIN}`, sha))) return;
	const tree = await cleanMain();

	if (tree === undefined) await git("update-ref", `refs/heads/${MAIN}`, sha);
	else await git("-C", tree, "merge", "-q", "--ff-only", sha);
}

// Step 7: deletes the branch on origin, its worktree and the local branch, each only while it is at `head`. Gives a
// report line for each one that it kept.
async function cleanup({ main, name, remote }, head) {
	begin("cleanup");
	const left = [];
	const there = remote === "none" ? "" : await onOrigin(name);

	if (there === head) {
		const said = await sh(["git", "push", "-q", "origin", "--delete", name], { settle: true });

		if (typeof said !== "string") left.push(`land could not delete ${name} on origin (${reason(said)}): do it by hand.`);
	} else if (there !== "") left.push(`${name} on origin moved past ${short(head)}, so land kept it.`);

	if ((await git("rev-parse", `refs/heads/${name}`)) !== head)
		return [...left, `${name} moved past ${short(head)}, so land kept it and its worktree.`];

	// The run can be in the worktree that goes, where no command starts afterwards. So this is one command, the last one.
	const said = await sh(
		[
			"sh",
			"-c",
			`cd "$1" || exit
if [ "$2" = "$1" ]; then git switch -q "$4" || exit
elif [ -n "$2" ]; then git worktree remove "$2" || exit; fi
exec git branch -q -D "$3"`,
			"cleanup",
			main,
			(await worktreeOf(name)) ?? "",
			name,
			MAIN,
		],
		{ settle: true },
	);

	if (typeof said !== "string") left.push(`land could not delete ${name} here with its worktree (${reason(said)}): do it by hand.`);

	return left;
}
