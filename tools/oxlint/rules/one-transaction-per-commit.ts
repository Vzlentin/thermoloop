import { defineRule } from "vite-plus/lint/plugins";
import type { ESTree } from "vite-plus/lint/plugins";
import { ancestors, propertyName, within } from "./ast.ts";
import { TRANSACTIONS, transaction } from "./transactions.ts";

/** The calls whose callback must stay one transaction. */
const COMMITS = new Set(["commit"]);

/** Receiver names that indicate a SQLite database handle when calling `.exec(...)`. */
const SQLITE_RECEIVER = /(?:db|sqlite|database|store|cache|conn)/i;

/** Whether `node` opens an external SQLite write (`db.exec(...)` or `db.prepare(...).run(...)`). */
function isDirectSqliteWrite(node: ESTree.CallExpression): boolean {
	if (node.callee.type !== "MemberExpression") return false;
	const name = propertyName(node.callee);

	if (name === "exec") {
		const receiver = node.callee.object;

		if (receiver.type === "Identifier") return SQLITE_RECEIVER.test(receiver.name);

		if (receiver.type === "MemberExpression") {
			const prop = propertyName(receiver);

			return prop !== undefined && SQLITE_RECEIVER.test(prop);
		}

		return false;
	}

	if (name !== "run") return false;
	const receiver = node.callee.object;

	return (
		receiver.type === "CallExpression" &&
		receiver.callee.type === "MemberExpression" &&
		propertyName(receiver.callee) === "prepare"
	);
}

/**
 * Reject a commit callback, such as `harness.commit(async (tx) => { ... })`, that starts another transaction, such as
 * `store.write(async (stx) => { ... })`, `db.exec(...)`, `db.prepare(...).run(...)`, or a nested `commit`. The two
 * transactions commit apart, so a crash between them keeps half of the work.
 */
export const oneTransactionPerCommitRule = defineRule({
	meta: {
		type: "problem",
		docs: { description: "Disallow a transaction write in the callback of a commit." },
		messages: {
			nested:
				"This commit starts another transaction in its callback, so the work commits in two transactions. Write it in one transaction.",
		},
	},
	createOnce(context) {
		const reported = new WeakSet<ESTree.Node>();

		return {
			CallExpression(node) {
				if (transaction(node, TRANSACTIONS) === undefined && !isDirectSqliteWrite(node)) return;

				for (const ancestor of ancestors(node)) {
					if (ancestor.type !== "CallExpression" || reported.has(ancestor)) continue;
					const commit = transaction(ancestor, COMMITS);

					if (commit !== undefined && within(node, commit.callback)) {
						reported.add(ancestor);
						context.report({ node: ancestor, messageId: "nested" });
					}
				}
			},
		};
	},
});
