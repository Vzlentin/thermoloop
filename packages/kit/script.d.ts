// The script API: the globals of a workflow script, for editors and for the agent that writes a script.
// A script is the body of an async function, so top-level `await` and `return` work. A call that runs something,
// also a lib helper, returns a promise, so write `await` before it, as in `JSON.parse(await sh(cmd))`. `session`,
// `phase`, `log` and `title` need no `await`.
// A script has no file system, network, modules or timers, so its effects go through `sh` and `ok`. `Date`,
// `Date.now()` and `Math.random()` throw, so that a script makes the same calls each time it runs. The other `Math`
// functions work.
// A restart continues the script where it waited. A command that did not finish runs again, so keep `sh` and `ok`
// commands safe to repeat.
// To keep a script as a named workflow of a project, write it to `.workflows/scripts/<name>.js` of the repository.

/**
 * The command line and the outline of a script, as `export const meta = { ... }`: optional, at the top of the script,
 * after its leading comments. A script uses it with the JSDoc tag `@type {Meta}`.
 */
type Meta = {
	/**
	 * One line that says what the script does, for whoever starts it. A script without it is a part of others: a run can
	 * start it, and no list offers it to an agent.
	 */
	description?: string;
	/**
	 * The arguments, by name: `args.<name>` in the script. `number` is a positive integer. The value of a `text` that is
	 * one word that ends in `.md` is the content of that file. A script with `meta` refuses any other argument.
	 */
	args?: Record<
		string,
		{
			type: "string" | "number" | "boolean" | "text";
			default?: string | number | boolean;
			required?: boolean;
			positional?: boolean;
			label?: string;
			/** What it does, for `workflows <name> --help`. */
			description?: string;
		}
	>;
	/**
	 * Adds the arguments `repo`, `base` and `branch`, and runs the script in a new worktree on `branch` or
	 * `<workflow>/<run>`. A result with a `subject` renames `<workflow>/<run>` to the name of `subject`.
	 */
	worktree?: boolean;
	/**
	 * Adds the argument `repo`, the top level of a local Git repository, and runs the script in that checkout. A script
	 * with `worktree` cannot have it.
	 */
	repo?: boolean;
	/** The exit code of each `result.status`, from 0 to 255. */
	exit?: Record<string, number>;
	/** The steps that a user sees of the script, in order, for the map of the script before a run. */
	outline?: OutlineStep[];
};

/**
 * One step of `meta.outline`: a turn of the role `role`, a child run of the workflow `workflow`, or steps that repeat.
 * `role`, `workflow` and `label` are non-empty strings with no line break, and a step has no other field.
 */
type OutlineStep =
	| { kind: "agent"; role: string; label: string }
	| { kind: "run"; workflow: string; label: string }
	| { kind: "loop"; label: string; steps: [OutlineStep, ...OutlineStep[]] };

/** The argument values of `meta.args`, and `start`, the start commit, with a worktree of its own. */
declare const args: Readonly<Record<string, Json>>;

/** The key of the run. A script that `run()` starts gets its own value. */
declare const runId: string;

/** The folder of the run. A script that `run()` starts gets its own value. */
declare const runDir: string;

/** The folder of `sh`, `ok` and the agents: the run's worktree, the repository of `repo`, or the folder of the caller. */
declare const cwd: string;

/**
 * The settings of the run: `config.json` of the project over the global one, key by key, as the run saved them when it
 * started. A child run gets those of its root run.
 */
declare const config: Readonly<{
	roles?: Record<string, { model?: string; thinking?: string }>;
	/** Patterns of paths that are protected beside the fixed ones of `trippedOf`. */
	protected?: string[];
	/** The rounds of review of a `thermoloop` whose start gives none. */
	rounds?: number;
	land?: { end?: "merge" | "ready"; merge?: "merge" | "squash" | "rebase"; checks?: string[] };
}>;

/**
 * `prompts.<name>(inputs)`: the instructions of `prompts/<name>.md`, then the text of `prompts/<name>.after.md`, then
 * each non-empty input as a `## <name>` section. `prompts.<name>.instructions` is the instructions alone, without the
 * added text.
 */
declare const prompts: Record<string, ((inputs?: Record<string, string>) => Promise<string>) & { readonly instructions: string }>;

/**
 * The model of a session. `as` is the role name, any name (default `default`). The `roles` of `config.json`, the one of
 * the project in `.workflows/` over the global one, give the model and thinking of each name or of `"*"`. `provider`,
 * `model` and `thinking` override them. A field that none gives is the usual one of the agents of the host.
 */
type SessionOptions = { as?: string; provider?: string; model?: string; thinking?: string };

/**
 * The options of a turn. With `schema`, the answer is checked against that JSON Schema. With `settle: true`, a failed
 * turn returns `{ error }` with its message in place of a throw.
 */
type AskOptions = { schema?: object; settle?: true };

/** One turn in a new session. Returns the reply text, or with `schema` the answer checked against that JSON Schema. */
declare function agent(prompt: string | Promise<string>, options?: SessionOptions & AskOptions): Promise<any>;

/**
 * A new session of a role name or of `options` (default `default`). Returns at once, and the session keeps its history:
 * `.ask(prompt, { schema })` is one turn in it, after the turns asked before. `key` has no effect.
 */
declare function session(
	options?: string | (SessionOptions & { key?: string }),
): { ask(prompt: string | Promise<string>, options?: AskOptions): Promise<any> };

/**
 * Runs `sh -c <cmd>` in `cwd`. Returns stdout without the last newline, and throws on a
 * nonzero exit code. With an array `[program, ...arguments]`, runs the program with no shell. With `settle: true`, a
 * failure returns `{ error }` with its message in place of a throw.
 */
declare function sh(cmd: string | readonly string[], options: { settle: true }): Promise<string | { error: string }>;
declare function sh(cmd: string | readonly string[], options?: { settle?: false }): Promise<string>;

/** Runs `cmd` as `sh` does. Returns true when the exit code is 0. */
declare function ok(cmd: string | readonly string[]): Promise<boolean>;

/**
 * Asks a person `question`, waits for the answer without a process, and returns it. The question must not be blank. Only
 * a root run can ask: in a child run, the call fails. One question can be open at a time.
 */
declare function input(question: string): Promise<string>;

/** Waits `ms` milliseconds without a process, also over a restart. */
declare function sleep(ms: number): Promise<null>;

/** A value that a call of a script gives to the host as JSON, which leaves out an object field that is undefined. */
type Json = null | boolean | number | string | Json[] | { [key: string]: Json | undefined };

/**
 * The result object that a script returns. The engine reads `subject` and `report`, and the script can add others. A
 * script can also return a JSON value that is not an object.
 */
type Result = {
	/** How the work ended. A run that returned is completed, whatever its status. */
	status?: string;
	/** The lines that a person reads at the end. */
	report?: string[];
	/** The subject of the change, which names the branch of a run with `worktree`. */
	subject?: string;
	/** The phase that did not pass, by its title, and why in one line, when the script went on to another phase after it. */
	failed?: { phase: string; why: string };
	/** The judge score. */
	score?: number;
	/** The engine writes it: the key of a child run, in the result of `run()`. */
	runId?: string;
	/**
	 * The change of the run: the main checkout of its repository and the branch that the change is on. A script can
	 * set it. For a run with a worktree of its own, the engine writes it: the branch that the worktree ends on.
	 */
	change?: Change;
	[key: string]: Json | undefined;
};

/** A change: the main checkout of its repository and its branch. */
type Change = { repository: string; branch: string };

/** What a script returns, and what `run()` gives: a result object, or a JSON value that is not an object. */
type ScriptResult = Result | null | boolean | number | string | Json[];

/**
 * Runs the script `name` of the project or of the kit as a child run and returns its result, with `runId` when it is an
 * object. The args that its `meta.args` declares are checked before the child starts. These args are not for the script:
 * `prompts` maps prompt names to texts that replace them in the child, `repo` places a script with `meta.repo` or
 * `meta.worktree`, with `base` and `branch` for the latter, and `checkout`, with `start`, runs the child in a new
 * worktree on that existing branch.
 */
declare function run(name: string, args?: { [key: string]: Json | undefined }): Promise<ScriptResult>;

/** Runs the functions at once and returns their results. */
declare function parallel<const T extends readonly unknown[]>(thunks: { [K in keyof T]: () => T[K] }): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }>;

/**
 * Sends each item through the stages in order, and the items at once. Each stage gets the awaited value of the one
 * before. The types cover up to six stages.
 */
declare const pipeline: {
	<T>(items: readonly T[]): Promise<Awaited<T>[]>;
	<T, A>(items: readonly T[], a: (value: T) => A): Promise<Awaited<A>[]>;
	<T, A, B>(items: readonly T[], a: (value: T) => A, b: (value: Awaited<A>) => B): Promise<Awaited<B>[]>;
	<T, A, B, C>(items: readonly T[], a: (value: T) => A, b: (value: Awaited<A>) => B, c: (value: Awaited<B>) => C): Promise<Awaited<C>[]>;
	<T, A, B, C, D>(items: readonly T[], a: (value: T) => A, b: (value: Awaited<A>) => B, c: (value: Awaited<B>) => C, d: (value: Awaited<C>) => D): Promise<Awaited<D>[]>;
	<T, A, B, C, D, E>(items: readonly T[], a: (value: T) => A, b: (value: Awaited<A>) => B, c: (value: Awaited<B>) => C, d: (value: Awaited<C>) => D, e: (value: Awaited<D>) => E): Promise<Awaited<E>[]>;
	<T, A, B, C, D, E, F>(items: readonly T[], a: (value: T) => A, b: (value: Awaited<A>) => B, c: (value: Awaited<B>) => C, d: (value: Awaited<C>) => D, e: (value: Awaited<D>) => E, f: (value: Awaited<E>) => F): Promise<Awaited<F>[]>;
};

/**
 * Starts the phase `title`: the steps after it belong to it. The title of the current phase starts no new one, unless
 * the list of the phases to come has it. `next` replaces that list, and `[]` says that nothing follows. Without `next`,
 * a title in the list takes its first match and those before it away, and another title leaves the list as it is. A run
 * whose script never gave `next` has no count of its phases.
 */
declare function phase(title: string, next?: readonly string[]): void;

/** Writes the line `text` to the log of the run. */
declare function log(text: string): void;

/** Gives the run the title `text`, in place of the subject of its first text argument. */
declare function title(text: string): void;

// The lib: helpers that every script gets.

/** The subject of a text: its first non-empty line without leading `#`. */
declare function subjectOf(text: string): string;

/** The text on one line: each whitespace run made one space, trimmed. */
declare function oneLine(text: string): string;

/** Whether a judge's divergence names one: not missing, not empty and not `none`. */
declare function diverged(divergence: string | undefined): boolean;

/**
 * Stages every change, and commits it as `message` when something is staged. The check and the commit are one command,
 * so a repeat makes no second commit. The shell runs the commit with `exec`, so a stop of the run also stops the commit.
 */
declare function commitAll(message: string): Promise<void>;

/**
 * Squashes the commits since `start` into one commit with `message`, logs `commit <short> <subject>` and returns
 * `{ head, subject }`, the short head and the subject of `message`. When nothing changed since `start`, it makes no
 * commit, logs `nothing to commit since <short>` and returns the short head with that subject. Safe to repeat: it is
 * one command, so a repeat resets a squash commit that was made but not saved, and the branch has all the work at each
 * moment. A stop of the run also stops the commit.
 */
declare function squash(start: string, message: string): Promise<{ head: string; subject: string }>;

/** Writes the binary diff from `from` to `HEAD` to the file `path`, and returns `path`. */
declare function writePatch(path: string, from: string): Promise<string>;

/**
 * The paths that change from `from` to `HEAD`, from `git diff --no-renames --name-only -z`: added, modified and deleted
 * paths, and both the old and the new path of a rename.
 */
declare function changedPaths(from: string): Promise<string[]>;

/**
 * Runs Git with `args`, and again when it fails, up to five times. For a command that reads or changes the worktrees, which
 * fails while another Git adds or removes one. It must be safe to repeat after a failure.
 */
declare function gitAgain(...args: string[]): Promise<string>;

/**
 * The worktrees of the repository of `dir`, default the directory of `sh`, from `git worktree list --porcelain`, the
 * main checkout first. `branch` is the full ref (`refs/heads/<name>`), or undefined when the worktree is detached or
 * bare. `prunable` says that the directory of the worktree is gone.
 */
declare function worktrees(dir?: string): Promise<{ path: string; branch: string | undefined; bare: boolean; prunable: boolean }[]>;

/**
 * The PR of `ref` with the JSON `fields`, from `gh pr view` in the directory of `sh`. Throws when `gh` fails, or with
 * `options.settle` returns `{ error }`, as `sh` does.
 */
declare function prOf(ref: string, fields: string, options?: { settle?: boolean }): Promise<any>;

/** The local branch of the PR `pr`: `pr/<number>` for a PR from another repository, else its head branch. */
declare function prBranch(pr: { number: number; headRefName: string; isCrossRepository: boolean }): string;

/** True when `name` is a local branch of the repository of `dir`, default the directory of `sh`. */
declare function isBranch(name: string, dir?: string): Promise<boolean>;

/**
 * The change of the current checkout: the main checkout of its repository, and its branch. Undefined on a detached
 * HEAD, whose branch is unknown.
 */
declare function checkoutChange(): Promise<Change | undefined>;

/**
 * The change of a script's `args`. With `args.start`, a caller gives the change: `start`, and `args.item` as the
 * intent, with no Git step. Else the change is the one that `args.change` points at, from the current directory, and
 * the run gets the subject of its intent as its title. `args.change` is nothing (the current branch from its merge base
 * with `args.base`, default `main`), a PR number (from the merge base with its base branch, fetched as
 * `pull/<n>/head`, with its branch moved to that head when the branch is missing or behind), a range `A..B` or `A...B` (from the merge base of `A` and `B` to `B`),
 * a local branch other than `args.base`, checked out here, in another worktree or nowhere (from its merge base with
 * `args.base` to the branch), or a ref (from its merge base with `HEAD` to `HEAD`). `start` is a commit, and
 * `intent` is `args.item`, else `# <title>` and the body of the PR, else the commit messages of the change. `checkout`
 * is the branch of a change that ends on a branch other than the current one. `dirty` says that the current checkout
 * has changes that are not committed; with `wip`, a change that ends here commits them first as `wip`. Throws
 * `no change from <base>` on an empty change, when the change does not end on a branch, and, with `wip`, when
 * another worktree has the branch with changes that are not committed.
 */
declare function changeOf(
	args: { [key: string]: Json | undefined },
	options?: { wip?: boolean },
): Promise<{ start: string; intent: string; checkout?: string; dirty: boolean }>;

/**
 * Runs the script `name` again as a child run on the branch `change.checkout`, with `args` and the `item` and `start` of
 * the change: in the worktree that has the branch checked out, else in a worktree of its own on it.
 */
declare function inCheckout(
	name: string,
	change: { start: string; intent: string; checkout?: string },
	args: { [key: string]: Json | undefined },
): Promise<any>;

/** A session whose first prompt starts with the notes of a memory. */
type RememberingSession = {
	ask(prompt: string | Promise<string>, options?: AskOptions): Promise<any>;
	/**
	 * Asks for `{ text, notes }` with the answer rule `text is <rule>`, adds the notes under the role name at `round`, and
	 * returns the text.
	 */
	noted(round: number | undefined, prompt: string | Promise<string>, rule: string): Promise<string>;
	/**
	 * As above, and the answer also has each field of `fields` with the answer rule `` `<field>` is <rule>``. Returns
	 * `{ text, ...fields }`.
	 */
	noted<F extends string>(
		round: number | undefined,
		prompt: string | Promise<string>,
		rule: string,
		fields: Record<F, string>,
	): Promise<{ text: string } & Record<F, string>>;
};

/** Where a run memory is, and the campaign part of its notes. A child run that gets it goes on with the same memory. */
type MemoryRef = {
	readonly path?: string;
	readonly item?: number;
};

/**
 * The run memory of `ref`: the file `<path>/notes.txt` of `#<k> <note>` lines. Without `ref.path`, opens the store
 * `<runDir>/memory`. A note is the line `[part <item> ]<author>[ r<round>]: <note>`, cut to 280 UTF-8 bytes.
 */
declare function memory(ref?: MemoryRef): Promise<{
	readonly ref: MemoryRef & { readonly path: string };
	/** `result` as it is: the end of a run makes no turn. */
	finish<T extends { report: string[]; memory?: Json }>(item: string, result: T): Promise<T>;
	/** Adds each note. A note that runs again on a resume is not added again. */
	note(author: string, round: number | undefined, notes: readonly string[]): Promise<void>;
	/**
	 * A session of the role `name`, with the key `memory <name>`, whose first prompt starts with a `## memory` section of
	 * the notes.
	 */
	session(name: string): RememberingSession;
	/** The notes, one `#<k> <note>` line each. */
	readonly text: Promise<string>;
}>;

/** The notes of the run memory `notes`, one `#<k> <note>` line each, without empty lines. */
declare function noteLines(notes: { readonly text: Promise<string> }): Promise<string[]>;

/**
 * The test cases (`it(...)`, `test(...)` and `propTest(...)`, with modifiers such as `.each`) that the change from
 * `from` to `HEAD` removes while a target file of their test file still exists at `HEAD`. `paths` are the changed
 * paths, default `changedPaths(from)`. The targets of a test file are the files that it imports with a relative path
 * at `from` or `HEAD`, else the files of its stem, without test files. `targets` are those at `HEAD`, the changed
 * ones first, and empty when the test file has no target. A test whose targets are all deleted is left out. It only reads, and with no
 * changed test file it runs no Git command.
 */
declare function deletedTests(
	from: string,
	paths?: readonly string[],
): Promise<{ file: string; name: string; targets: string[] }[]>;

/**
 * The changed selector paths of the germline tripwire that the work item `text` does not allow, each with the selector
 * pattern that it matches: the files under `tools/oxlint/`, `.github/`, `packages/kit/prompts/`, `tools/tear/`, `.agents/` and
 * `.workflows/`, the root files `vite.config.ts`, `AGENTS.md` and `tear.pins.json`, and the `*.tear.ts` and `*.system.ts` files of any folder.
 * A word of `text` allows a path when it is the path, the pattern, or for a folder pattern a folder at or under its
 * root. A path that matches more than one selector must be allowed for each of them, and its pattern is the first
 * one that does not allow it. A word with a bracket or a comma inside names that path only. An authorization of selector
 * changes in `text` allows every path, unless a negation comes anywhere before one. `added`, such as `config.protected`, protects more paths: a file, a folder with
 * all its files, or a pattern where `*` is any text in one name and `**` is any text, also with slashes.
 */
declare function trippedOf(paths: readonly string[], text: string, added?: readonly string[]): { path: string; pattern: string }[];

/**
 * Reviews the change from `start` in rounds, judges it, and when the judge rejects it, fixes its findings once, then
 * reviews and judges again. `status` is `done` when the judge passed it, or with `judge: false` when the review did, else that of the loop or `rejected`. At each
 * end, the branch is one commit since `start`, with `message`, or that of the last fix. Without `rounds`, `rounds` of
 * `config.json` counts, else 3.
 */
declare function finishBranch(
	intent: string,
	start: string,
	rounds: number | undefined,
	message: string,
	options?: { judge?: boolean },
): Promise<{
	status: string;
	report: string[];
	head: string;
	subject: string;
	score?: number;
	findings?: string;
	reason?: string;
}>;

/**
 * The child run `judge` on the change from `start` against `item`. Gives its verdict, with `head` and `subject` of
 * `committed`, which `squash` gave.
 */
declare function judgeCommit(
	item: string,
	start: string,
	committed: { head: string; subject: string },
): Promise<{
	head: string;
	subject: string;
	status: "judged" | "rejected";
	score: number;
	answers: ("PASS" | "FAIL")[];
	findings: string[];
	divergence: string;
}>;
