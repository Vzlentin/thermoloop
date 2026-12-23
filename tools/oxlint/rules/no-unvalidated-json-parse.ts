import { defineRule } from "vite-plus/lint/plugins";
import type { ESTree } from "vite-plus/lint/plugins";
import { propertyName } from "./ast.ts";

/** Whether `node` is a call to `JSON.parse(...)`. */
function isJsonParseCall(node: ESTree.Expression): boolean {
	let current = node;

	while (current.type === "ParenthesizedExpression") current = current.expression;

	if (current.type !== "CallExpression" || current.callee.type !== "MemberExpression") return false;

	return (
		current.callee.object.type === "Identifier" &&
		current.callee.object.name === "JSON" &&
		propertyName(current.callee) === "parse"
	);
}

/**
 * Reject `JSON.parse(...) as T` type assertions. Validate parsed JSON through a `pi-schema` validator at the boundary
 * instead of casting the untyped result.
 */
export const noUnvalidatedJsonParseRule = defineRule({
	meta: {
		type: "problem",
		docs: { description: "Disallow asserting the type of JSON.parse() without schema validation." },
		messages: {
			unvalidated: "Do not assert the type of JSON.parse(). Validate parsed JSON with a pi-schema validator instead.",
		},
	},
	createOnce(context) {
		return {
			TSAsExpression(node) {
				if (isJsonParseCall(node.expression)) {
					context.report({ node, messageId: "unvalidated" });
				}
			},
			TSTypeAssertion(node) {
				if (isJsonParseCall(node.expression)) {
					context.report({ node, messageId: "unvalidated" });
				}
			},
		};
	},
});
