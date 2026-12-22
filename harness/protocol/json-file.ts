/** The JSON files that several processes change, such as `entries.json`, and `mcp-auth.json`, which Pi changes too. */
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import lockfile from "proper-lockfile";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

/** How long a process waits for a lock: longer than 10 s, after which the lock of a killed process counts as stale. */
const WAIT_MS = 15_000;
const RETRY_MS = 10;

const JsonObject = Type.Record(Type.String(), Type.Unknown());

/** The JSON object in the file `path`: empty without a file or a text, and undefined for JSON that is not an object. */
export function readJsonFile(path: string): Static<typeof JsonObject> | undefined {
	let text: string;

	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if (hasCode(error, "ENOENT")) return {};
		throw error;
	}

	if (text.trim() === "") return {};
	const value: unknown = JSON.parse(text);

	return Value.Check(JsonObject, value) ? value : undefined;
}

/**
 * Changes the file `path` under its lock: `change` gets the value that `read` gives now, and gives the new value, or
 * undefined for no change. It is true when it wrote the file. It makes the file and its directory.
 */
export function updateJsonFile<T>(path: string, read: () => T, change: (value: T) => T | undefined): boolean {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });

	try {
		// The lock needs a file.
		writeFileSync(path, "{}\n", { flag: "wx", mode: 0o600 });
	} catch (error) {
		if (!hasCode(error, "EEXIST")) throw error;
	}

	const release = lock(path);

	try {
		const value = change(read());

		if (value === undefined) return false;
		// Through a rename, so a stop in between does not truncate the file. A link to the file stays.
		const real = realpathSync(path);
		const temporary = `${real}.${process.pid}.tmp`;
		writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
		renameSync(temporary, real);

		return true;
	} finally {
		release();
	}
}

/** Takes the lock of `path`, as Pi does for its own files. It waits synchronously, so its callers need no `await`. */
function lock(path: string): () => void {
	const deadline = Date.now() + WAIT_MS;

	for (;;) {
		try {
			return lockfile.lockSync(path);
		} catch (error) {
			if (!hasCode(error, "ELOCKED") || Date.now() > deadline) throw error;
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
		}
	}
}

/** Whether `cause` is an error with the code `code`, such as `ENOENT`. */
export function hasCode(cause: unknown, code: string): boolean {
	return cause instanceof Error && "code" in cause && cause.code === code;
}
