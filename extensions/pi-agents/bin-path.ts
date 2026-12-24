import { delimiter, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const MODULES = `${sep}node_modules${sep}`;

/**
 * The search path `path` with the commands that npm installed beside the module `url`, so that the tools of Pi find
 * them. They go last, because that folder also has the commands of other packages, such as an older `pi`. A module of a
 * checkout has none.
 */
export function withBin(url: string, path = ""): string {
	const file = fileURLToPath(url);
	const at = file.lastIndexOf(MODULES);

	if (at === -1) return path;
	const bin = join(file.slice(0, at), MODULES, ".bin");

	return [...path.split(delimiter).filter((folder) => folder !== "" && folder !== bin), bin].join(delimiter);
}
