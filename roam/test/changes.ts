// A run that changes files, and what a test reads of its change.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { landRun, type RunChange, runRow, untilState } from "./doors.ts";
import { type Repository } from "./repository.ts";
import { eventually, type RoamHost } from "./roam-host.ts";

/** A `ship` that edits, renames and adds files in two commits, and ends. */
export const EDITS = `export const meta = {
	args: { item: { type: "text", positional: true, required: true } },
	worktree: true,
	exit: { done: 0 },
};

await sh("printf 'one\\\\n2\\\\nthree\\\\nfour\\\\n' > units.txt && git commit -q -a -m 'wip'");
await sh("git mv old.txt new.txt && sed -i.bak s/^line5$/five/ new.txt && rm new.txt.bak");
await sh("printf 'x\\\\n' > '数 1.txt' && printf '\\\\0\\\\1' > logo.bin && git add -A");
await sh(["git", "commit", "-q", "-m", "feat: read 3 km as one number", "-m", "The **parser** took two.\\n\\n- units\\n- tests"]);

return { status: "done", report: ["Ready to merge."] };
`;

/** What `EDITS` changed, with its files in the order of their paths. */
export const EDITED = {
	kind: "change",
	title: "feat: read 3 km as one number",
	text: "The **parser** took two.\n\n- units\n- tests",
	files: [
		{ path: "logo.bin", added: 0, removed: 0, binary: true },
		{ path: "new.txt", previous: "old.txt", added: 1, removed: 1 },
		{ path: "units.txt", added: 2, removed: 1 },
		{ path: "数 1.txt", added: 1, removed: 0 },
	],
};

/** `change` with its files in the order of their paths, and each `binary` that is false left out. */
export function sorted(change: RunChange): unknown {
	if (change.kind !== "change") return change;

	const files = change.files
		.map(({ binary, ...file }) => (binary === true ? { ...file, binary } : file))
		.sort((a, b) => (a.path < b.path ? -1 : 1));

	return { ...change, files };
}

/** Commits `file` with `text` on `main`. */
export async function commitOnMain({ cwd, git }: Repository, file: string, text: string): Promise<void> {
	await writeFile(join(cwd, file), text);
	git("add", file);
	git("commit", "-q", "-m", `chore: ${file}`);
}

/** Runs `EDITS` as the run `key` to its end, after which `main` gets a commit of its own. Gives its worktree. */
export async function edited(host: RoamHost, repository: Repository, key: string): Promise<string> {
	const { cwd, project } = repository;

	await commitOnMain(repository, "units.txt", "one\ntwo\nthree\n");
	await commitOnMain(repository, "old.txt", Array.from({ length: 9 }, (_, i) => `line${i + 1}\n`).join(""));
	await host.start({ key, workflow: "ship", args: { item: "Work" }, cwd }, project);
	const { run } = await untilState(host, key, "completed");

	await commitOnMain(repository, "later.txt", "later\n");

	return run.cwd;
}

/** Lands the run `key` with the `land` that its repository has, and gives its lands once they all ended. */
export async function landsOf(host: RoamHost, key: string) {
	await landRun(host, key);

	const { lands = [] } = await eventually(
		() => runRow(host, key),
		({ lands: all = [] }) => all.length > 0 && all.every(({ endedAt }) => endedAt !== undefined),
	);

	return lands;
}

/** The lines that a diff adds and removes, without its head. */
export const changedLines = (patch: string) =>
	patch
		.slice(patch.indexOf("\n@@"))
		.split("\n")
		.filter((line) => /^[+-]/.test(line));
