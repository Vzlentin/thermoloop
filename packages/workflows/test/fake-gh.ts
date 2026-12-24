// A fake `gh` for the tests of `land`. It keeps its state in the JSON file that `FAKE_GH_STATE` names, writes each
// call to `calls`, and answers the calls of `land`: `auth status`, `api` on the rules and the branches of the
// repository, `run list --commit --branch`, and `pr list`, `pr view`, `pr create` and `pr merge`. `pr merge` merges in the bare
// repository `bare`. Any other call fails with `fake gh: unsupported`.
import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";

export type CiRun = {
	readonly status: "queued" | "in_progress" | "completed";
	readonly conclusion: "" | "success" | "failure";
};

export interface Pull {
	number: number;
	url: string;
	title: string;
	headRefName: string;
	headRefOid: string;
	baseRefName: string;
	state: "OPEN" | "MERGED";
	mergeCommit: { oid: string } | null;
}

export interface GhState {
	/** Whether `gh auth status` finds a login. */
	login: boolean;
	/** The rules of `main`, as `rules/branches/main` gives them. */
	rules: { type: string }[];
	/** The error of a read of the rules, or none. */
	rulesError?: string;
	/** Whether `main` is protected. */
	protected: boolean;
	/** The CI run of a commit on a branch, by `<sha> <branch>`. */
	ci: Record<string, CiRun>;
	/** The CI run of every commit that `ci` does not name, or none. */
	anyCi: CiRun | null;
	/** The CI run that a new pull request gets on its head commit, or none. */
	prCi: CiRun | null;
	pulls: Pull[];
	/** The error of `pr merge`, which then merges nothing, or none. */
	mergeError?: string;
	/** The merges that `pr merge` made. */
	merges: { number: number; method: string; head: string }[];
	/** Each call, as its arguments joined by spaces. */
	calls: string[];
	/** The bare repository that the GitHub URL stands for. */
	bare: string;
}

const REPO = "https://github.com/o/r";

/** The options that take a value. */
const VALUED = new Set([
	"--json",
	"--head",
	"--base",
	"--title",
	"--body",
	"--commit",
	"--branch",
	"--state",
	"--match-head-commit",
]);

class Unsupported extends Error {}

function gitIn(dir: string, ...args: string[]): string {
	return execFileSync("git", ["--git-dir", dir, ...args], {
		encoding: "utf8",
		stdio: "pipe",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "GitHub",
			GIT_AUTHOR_EMAIL: "noreply@github.com",
			GIT_COMMITTER_NAME: "GitHub",
			GIT_COMMITTER_EMAIL: "noreply@github.com",
		},
	}).trimEnd();
}

/** The options and the words of `argv`. */
function parse(argv: readonly string[]): { words: string[]; options: Map<string, string> } {
	const words: string[] = [];
	const options = new Map<string, string>();

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i] ?? "";

		if (!arg.startsWith("-")) words.push(arg);
		else options.set(arg, VALUED.has(arg) ? (argv[++i] ?? "") : "");
	}

	return { words, options };
}

class Fake {
	readonly state: GhState;
	readonly options: Map<string, string>;

	constructor(state: GhState, options: Map<string, string>) {
		this.state = state;
		this.options = options;
	}

	option(name: string): string {
		const value = this.options.get(name);

		if (value === undefined) throw new Unsupported();

		return value;
	}

	headOf(branch: string): string {
		try {
			return gitIn(this.state.bare, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
		} catch {
			return "";
		}
	}

	auth(): string {
		if (!this.state.login) throw new Error("You are not logged into any GitHub hosts. To log in, run: gh auth login");

		return "github.com\n  ✓ Logged in to github.com account tester";
	}

	api(path = ""): string {
		const rules = /^repos\/[^/]+\/[^/]+\/rules\/branches\/(.+)$/.exec(path);
		const branch = /^repos\/[^/]+\/[^/]+\/branches\/(.+)$/.exec(path);

		if (rules !== null && this.state.rulesError !== undefined) throw new Error(this.state.rulesError);

		if (rules !== null) return JSON.stringify(rules[1] === "main" ? this.state.rules : []);

		if (branch === null) throw new Unsupported();
		const name = branch[1] ?? "";
		const sha = this.headOf(name);

		if (sha === "") throw new Error("HTTP 404: Branch not found");

		return JSON.stringify({ name, commit: { sha }, protected: name === "main" && this.state.protected });
	}

	runList(): string {
		const commit = this.option("--commit");
		const branch = this.option("--branch");
		const run = this.state.ci[`${commit} ${branch}`] ?? this.state.anyCi;

		return JSON.stringify(run === null ? [] : [{ ...run, workflowName: "CI", url: `${REPO}/actions/runs/1` }]);
	}

	/** The pull requests, each open one at the head of its branch on GitHub. */
	pulls(): Pull[] {
		for (const pull of this.state.pulls) {
			const head = this.headOf(pull.headRefName);

			if (pull.state === "OPEN" && head !== "") pull.headRefOid = head;
		}

		return this.state.pulls;
	}

	prList(): string {
		const head = this.option("--head");
		const base = this.options.get("--base");

		if (this.option("--state") !== "all") throw new Unsupported();

		return JSON.stringify(
			this.pulls().filter((one) => one.headRefName === head && (base === undefined || one.baseRefName === base)),
		);
	}

	prView(selector = ""): string {
		const pull = this.pulls().find((one) => one.number === Number(selector));

		if (pull === undefined) throw new Error(`no pull request ${selector}`);

		return JSON.stringify({ ...pull, isCrossRepository: false });
	}

	prCreate(): string {
		const head = this.option("--head");
		const base = this.option("--base");

		if (this.state.pulls.some((one) => one.headRefName === head && one.baseRefName === base && one.state === "OPEN"))
			throw new Error(`a pull request for branch "${head}" into branch "${base}" already exists`);
		const sha = this.headOf(head);

		if (sha === "") throw new Error(`pull request create failed: the head branch ${head} is not on GitHub`);
		const number = this.state.pulls.length + 1;
		const url = `${REPO}/pull/${number}`;

		this.state.pulls.push({
			number,
			url,
			title: this.option("--title"),
			headRefName: head,
			headRefOid: sha,
			baseRefName: base,
			state: "OPEN",
			mergeCommit: null,
		});

		if (this.state.prCi !== null) this.state.ci[`${sha} ${head}`] = this.state.prCi;

		return url;
	}

	prMerge(selector = ""): string {
		if (this.state.mergeError !== undefined) throw new Error(this.state.mergeError);
		const method = ["merge", "squash", "rebase"].find((name) => this.options.has(`--${name}`));

		if (method === undefined) throw new Error("--merge, --rebase, or --squash required when not running interactively");
		const pull = this.pulls().find((one) => one.number === Number(selector));

		if (pull === undefined) throw new Error(`no pull request ${selector}`);

		if (pull.state !== "OPEN") throw new Error(`Pull request #${pull.number} was already merged`);
		const expected = this.options.get("--match-head-commit") ?? "";

		if (expected !== "" && expected !== pull.headRefOid)
			throw new Error("Head branch was modified. Review and try the merge again.");
		const { bare } = this.state;
		const base = this.headOf(pull.baseRefName);
		const head = pull.headRefOid;
		let merged: string;

		if (method === "rebase") {
			try {
				gitIn(bare, "merge-base", "--is-ancestor", base, head);
			} catch {
				throw new Error("fake gh: a rebase merge needs a branch on its base");
			}

			merged = head;
		} else {
			const tree = gitIn(bare, "merge-tree", "--write-tree", base, head);
			const parents = method === "merge" ? ["-p", base, "-p", head] : ["-p", base];

			merged = gitIn(bare, "commit-tree", tree, ...parents, "-m", `${pull.title} (#${pull.number})`);
		}

		gitIn(bare, "update-ref", `refs/heads/${pull.baseRefName}`, merged, base);
		pull.state = "MERGED";
		pull.mergeCommit = { oid: merged };
		this.state.merges.push({ number: pull.number, method, head: expected });

		return `✓ Merged pull request #${pull.number}`;
	}

	answer(words: readonly string[]): string {
		const [command, sub, target] = words;

		switch (`${command} ${sub}`) {
			case "auth status":
				return this.auth();
			case "run list":
				return this.runList();
			case "pr list":
				return this.prList();
			case "pr view":
				return this.prView(target);
			case "pr create":
				return this.prCreate();
			case "pr merge":
				return this.prMerge(target);
		}

		if (command === "api") return this.api(sub);

		throw new Unsupported();
	}
}

const file = process.env.FAKE_GH_STATE ?? "";
const argv = process.argv.slice(2);
const state = JSON.parse(readFileSync(file, "utf8")) as GhState;
const { words, options } = parse(argv);

state.calls.push(argv.join(" "));

try {
	process.stdout.write(`${new Fake(state, options).answer(words)}\n`);
} catch (error) {
	const message =
		error instanceof Unsupported
			? `fake gh: unsupported: ${argv.join(" ")}`
			: error instanceof Error
				? error.message
				: String(error);

	process.stderr.write(`${message}\n`);
	process.exitCode = 1;
}

writeFileSync(`${file}.tmp`, JSON.stringify(state, null, "\t"));

renameSync(`${file}.tmp`, file);
