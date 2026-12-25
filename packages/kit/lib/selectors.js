// Script lib: the germline tripwire.

/**
 * The paths that select the work (lint, checks, CI, prompts, agent rules, workflows, Tear specs and pins). A change to
 * one of them that the work item does not allow ends a review loop before any review. `root` is a folder that a pattern
 * takes with all its files, `path` is one file at the root of the repository, and `suffix` is the end of a file name in
 * any folder, after a stem that is not empty.
 */
const SELECTORS = [
	{ pattern: "tools/oxlint/**", root: "tools/oxlint" },
	{ pattern: "vite.config.ts", path: "vite.config.ts" },
	{ pattern: ".github/**", root: ".github" },
	{ pattern: "packages/kit/prompts/**", root: "packages/kit/prompts" },
	{ pattern: "AGENTS.md", path: "AGENTS.md" },
	{ pattern: "**/*.tear.ts", suffix: ".tear.ts" },
	{ pattern: "**/*.system.ts", suffix: ".system.ts" },
	{ pattern: "tear.pins.json", path: "tear.pins.json" },
	{ pattern: "tools/tear/**", root: "tools/tear" },
	{ pattern: ".workflows/**", root: ".workflows" },
];

/** The regular expression of each wildcard of a pattern. */
const GLOB = new Map([
	["**/", "(?:.*/)?"],
	["**", ".*"],
	["*", "[^/]*"],
]);

/** A work item that says this, with no `not`, `no`, `never` or `n't` before it, allows a change to any selector. */
const AUTHORIZED =
	/(?<!(?:\bnot|\bno|\bnever|n't)\s+)(?:\ballow-(?:selectors|germline)\b|\b(?:allow|authori[sz]e|permit)\s+(?:changing|editing|modifying|changes\s+to|edits\s+to)\s+(?:the\s+)?(?:selectors|germline)\b|\b(?:allow|authori[sz]e|permit)\s+(?:the\s+)?(?:selector|germline)\s+(?:changes|edits)\b)/i;

/** The path tokens of the work item: words cut at spaces, quotes and brackets, without trailing punctuation and `./`. */
function tokensOf(text) {
	return text
		.split(/[\s`'"()[\]{}<>,;]+/)
		.map((word) => word.replace(/[.:!?]+$/, "").replace(/^\.\//, ""))
		.filter((word) => word !== "");
}

/**
 * The selector of a pattern of a person: `*` is any text in one name, `**` is any text, and a leading `**` with its
 * slash is any folder or none. A pattern without `*` is a file, or a folder with all its files.
 */
function selectorOf(given) {
	const pattern = given.replace(/^\.?\//, "");
	const root = pattern.replace(/\/(?:\*\*)?$/, "");

	if (!root.includes("*")) return { pattern, root, path: root };

	const source = pattern
		.replace(/\/$/, "/**")
		.split(/(\*\*\/|\*\*|\*)/)
		.map((part) => GLOB.get(part) ?? part.replace(/[\\^$.|?+()[\]{}]/g, "\\$&"))
		.join("");

	return { pattern, glob: new RegExp(`^${source}$`, "s") };
}

/** True when `path` matches `selector`. */
function selects(selector, path) {
	if (selector.glob !== undefined) return selector.glob.test(path);

	if (selector.root !== undefined && path.startsWith(`${selector.root}/`)) return true;

	if (selector.suffix !== undefined) {
		const name = path.slice(path.lastIndexOf("/") + 1);

		return name.length > selector.suffix.length && name.endsWith(selector.suffix);
	}

	return path === selector.path;
}

/**
 * True when the token names `path`: the path itself, the pattern of its selector, or a folder at or under the root of
 * its selector as `<dir>`, `<dir>/` or `<dir>/**`, or `<dir>/*` for the files directly in it.
 */
function names(token, path, selector) {
	if (token === path || token === selector.pattern) return true;

	if (selector.root === undefined) return false;

	const direct = token.endsWith("/*") && !token.endsWith("/**");
	const dir = token.replace(/\/(?:\*\*?)?$/, "");

	if (dir !== selector.root && !dir.startsWith(`${selector.root}/`)) return false;

	if (!path.startsWith(`${dir}/`)) return false;

	return !direct || !path.slice(dir.length + 1).includes("/");
}

/**
 * The changed selector paths that the work item `text` does not allow, each with its pattern. A path that matches more
 * than one selector must be allowed for each of them. `added` are patterns that protect more paths.
 */
function trippedOf(paths, text, added = []) {
	if (AUTHORIZED.test(text)) return [];

	const tokens = tokensOf(text);
	const selectors = [...SELECTORS, ...added.map(selectorOf)];

	return paths.flatMap((path) => {
		const selector = selectors.find((one) => selects(one, path) && !tokens.some((token) => names(token, path, one)));

		return selector === undefined ? [] : [{ path, pattern: selector.pattern }];
	});
}
