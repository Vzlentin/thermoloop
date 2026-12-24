/**
 * The watch of the install of a host: the files whose change, such as by an update of a package, closes the host.
 */
import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The folder of the package that holds this module. */
export const HARNESS_INSTALL = fileURLToPath(new URL("../../../", import.meta.url));

/** The interval in milliseconds at which the watch polls each file. */
const POLL_MS = 1000;

/** What changes when the file at `path` is written or replaced. It is empty when the file cannot be read. */
export function fileStamp(path: string): string {
	try {
		const { mtimeMs, ctimeMs, ino } = statSync(path);

		return `${mtimeMs} ${ctimeMs} ${ino}`;
	} catch {
		return "";
	}
}

/**
 * Polls each path of `files` by its path, so that a rename of a parent folder, as npm does, counts, and calls `changed`
 * with each path whose stamp is not the one in `files`. Take that stamp before the host reads the file, so that a change
 * during the start counts. Returns the function that stops the watch. The watch does not keep the process running.
 */
export function watchInstall(files: ReadonlyMap<string, string>, changed: (path: string) => void): () => void {
	const timer = setInterval(() => {
		for (const [path, stamp] of files) if (fileStamp(path) !== stamp) changed(path);
	}, POLL_MS);

	timer.unref();

	return () => clearInterval(timer);
}
