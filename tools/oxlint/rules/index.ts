import { eslintCompatPlugin } from "vite-plus/lint/plugins";
import { noBarrelReexportsRule } from "./no-barrel-reexports.ts";
import { noBreadcrumbsRule } from "./no-breadcrumbs.ts";
import { noFocusedOrSkippedTestsRule } from "./no-focused-or-skipped-tests.ts";
import { noLayerFirstFoldersRule } from "./no-layer-first-folders.ts";
import { noOuterReadInCommitRule } from "./no-outer-read-in-commit.ts";
import { noTsOrLintSuppressionRule } from "./no-ts-or-lint-suppression.ts";
import { noUnvalidatedJsonParseRule } from "./no-unvalidated-json-parse.ts";
import { oneTransactionPerCommitRule } from "./one-transaction-per-commit.ts";

/** The rules of this repository. Each file imports only `vite-plus/lint/plugins`, Node and the files of this folder. */
const localPlugin = eslintCompatPlugin({
	meta: { name: "local" },
	rules: {
		"no-barrel-reexports": noBarrelReexportsRule,
		"no-breadcrumbs": noBreadcrumbsRule,
		"no-focused-or-skipped-tests": noFocusedOrSkippedTestsRule,
		"no-layer-first-folders": noLayerFirstFoldersRule,
		"no-outer-read-in-commit": noOuterReadInCommitRule,
		"no-ts-or-lint-suppression": noTsOrLintSuppressionRule,
		"no-unvalidated-json-parse": noUnvalidatedJsonParseRule,
		"one-transaction-per-commit": oneTransactionPerCommitRule,
	},
});

export default localPlugin;
