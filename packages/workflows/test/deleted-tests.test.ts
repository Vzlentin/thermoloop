// The check of the kit that finds the test cases that a change deletes.
import { join } from "node:path";
import { describe, expect } from "vite-plus/test";
import { git, onHost, repository, write } from "./support.ts";

const CHECK = 'return (await deletedTests("HEAD^")).map(({ name }) => name);';

/** A test that ends at a line end, so what the check skips there is the start of the next test. */
const CLOSED = 'test("a", () => show(<View></View>));';

const EMPTY = 'test("a", () => show(<View />));';

const NEXT = 'test("b", () => show(<View />));';

/** Checks that the change of a test file from `before` to `after` deletes the tests `names`. */
function finds(title: string, before: readonly string[], after: readonly string[], names: readonly string[]): void {
	onHost(title, async (host) => {
		await repository(host.cwd);
		await write(join(host.cwd, "view.tsx"), "export const View = () => null;\n");

		for (const lines of [before, after]) {
			await write(join(host.cwd, "view.test.tsx"), ['import { View } from "./view";', ...lines, ""].join("\n"));
			git(host.cwd, "add", "-A");
			git(host.cwd, "commit", "-q", "-m", "change the tests");
		}

		await host.start({ key: "check", workflow: "check", script: CHECK, cwd: host.cwd });
		const { run } = await host.show("check", 30_000);

		expect(run.error).toBeUndefined();
		expect(run.result).toEqual(names);
	});
}

describe("the deleted tests of a change", () => {
	finds("have the test after a line with a JSX closing tag", [CLOSED, NEXT], [CLOSED], ["b"]);
	finds("have no test that stays after a new JSX closing tag", [EMPTY, NEXT], [CLOSED, NEXT], []);
	finds("have a test with a JSX closing tag in its table", ['it.each([<b>x</b>])("b", () => {});'], [], ["b"]);
	finds(
		"have the tests with a division after ++ and --",
		['test.skipIf(i++/2)("b", () => {});', 'test.skipIf(i-- / 2)("c", () => {});'],
		[],
		["b", "c"],
	);
});
