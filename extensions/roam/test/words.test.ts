// Markdown as plain words, for the lines of the board and of the runs.
import assert from "node:assert/strict";
import { it } from "node:test";
import { plain } from "../page/words.ts";

it("takes the marks of code inside bold text, and leaves the stars of code", () => {
	assert.equal(plain("**Fix `foo` now**"), "Fix foo now");
	assert.equal(plain("**`foo` is wrong** in `bar`"), "foo is wrong in bar");
	assert.equal(plain("`**foo**` and 6 * 7"), "**foo** and 6 * 7");
});
