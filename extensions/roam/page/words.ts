// Markdown as plain words, for a line that has no room for more.

/** The first line of Markdown that is not blank, as plain words. */
export function firstLine(markdown: string): string {
	const line = markdown.split("\n").find((each) => each.trim() !== "") ?? "";

	return plain(line).trim();
}

/** Markdown without the marks of titles, bold words and code. Each other character stays, as in `6 * 7` and `#12`. */
export function plain(markdown: string): string {
	return unmarked(markdown.replaceAll(/^#+ /gm, ""));
}

/** Bold text can have code in it. Code is literal, so its stars stay. */
function unmarked(text: string): string {
	return text.replaceAll(/(\*\*|`)(\S.*?)\1/g, (_, mark: string, inner: string) =>
		mark === "**" ? unmarked(inner) : inner,
	);
}
