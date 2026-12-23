import { defineRule } from "vite-plus/lint/plugins";

/** Layer-first dumping-ground folder names forbidden in this workspace. */
const LAYER_FIRST_SEGMENT = /(?:^|[\\/])(utils|helpers|common)(?:[\\/]|$)/;

/**
 * Reject files located under `utils/`, `helpers/`, or `common/` folders and imports targeting those folders.
 * Group code by domain concern instead of layer-first dumping grounds.
 */
export const noLayerFirstFoldersRule = defineRule({
	meta: {
		type: "problem",
		docs: { description: "Disallow utils/, helpers/, and common/ folders and imports." },
		messages: {
			file: "File path contains forbidden layer-first folder `{{folder}}/`. Place modules under their domain concern.",
			import: "Import `{{specifier}}` targets forbidden layer-first folder `{{folder}}/`. Import from a domain module.",
		},
	},
	createOnce(context) {
		return {
			Program(node) {
				const match = LAYER_FIRST_SEGMENT.exec(context.filename);

				if (match !== null && match[1] !== undefined) {
					context.report({ node, messageId: "file", data: { folder: match[1] } });
				}
			},
			ImportDeclaration(node) {
				const specifier = node.source.value;
				const match = LAYER_FIRST_SEGMENT.exec(specifier);

				if (match !== null && match[1] !== undefined) {
					context.report({ node: node.source, messageId: "import", data: { specifier, folder: match[1] } });
				}
			},
			ExportNamedDeclaration(node) {
				if (node.source === null) return;
				const specifier = node.source.value;
				const match = LAYER_FIRST_SEGMENT.exec(specifier);

				if (match !== null && match[1] !== undefined) {
					context.report({ node: node.source, messageId: "import", data: { specifier, folder: match[1] } });
				}
			},
			ExportAllDeclaration(node) {
				const specifier = node.source.value;
				const match = LAYER_FIRST_SEGMENT.exec(specifier);

				if (match !== null && match[1] !== undefined) {
					context.report({ node: node.source, messageId: "import", data: { specifier, folder: match[1] } });
				}
			},
		};
	},
});
