import { defineRule } from "vite-plus/lint/plugins";

/** Reject `export *`. A module imports a name from the file that owns it, so dead code and cycles stay visible. */
export const noBarrelReexportsRule = defineRule({
	meta: {
		type: "problem",
		docs: { description: "Disallow export * re-exports." },
		messages: { barrel: "Do not use `export *`. Import each name from the file that owns it." },
	},
	createOnce(context) {
		return {
			ExportAllDeclaration(node) {
				context.report({ node, messageId: "barrel" });
			},
		};
	},
});
