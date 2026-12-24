import { defineConfig } from "vite-plus";
import type { OxlintOverride } from "vite-plus/lint";

/** The folders that each folder may import, besides itself and npm. `docs/design.md` section 1 draws these arrows. */
const ARROWS = {
	"packages/workflows": [],
	"packages/kit": [],
	"packages/harness": [],
	"packages/tui": [],
	"extensions/pi-agents": ["packages/harness", "packages/tui"],
	"extensions/pi-workflows": ["extensions/pi-agents", "packages/harness", "packages/workflows", "packages/kit"],
	"extensions/roam": ["packages/workflows", "packages/kit"],
} as const;

const FOLDERS = Object.keys(ARROWS);

/** The only file of `workflows` that reads the disk of its own process: the kit comes with the host. */
const KIT_READER = "packages/workflows/script/kit.ts";

/** The files over 500 lines. A new one splits by concern instead. */
const LONG = [
	"packages/harness/children/library.ts",
	"packages/harness/host/push.ts",
	"packages/workflows/engine/engine.ts",
];

/** The folders of `roam`, one for each process that loads it. What two of them need is beside them. */
const FACETS = ["page", "server", "session"];

/**
 * The modules in `workflows`: the files that others may import, its doors, and the modules that it may import. The files
 * beside them are for the hosts.
 */
const MODULES = {
	machine: { doors: ["machine", "context"], uses: [] },
	git: { doors: ["worktree", "change"], uses: ["machine"] },
	script: { doors: ["bundle", "program"], uses: ["machine", "git"] },
	run: { doors: ["record", "create", "away"], uses: ["machine", "git", "script"] },
	steps: { doors: ["steps", "call"], uses: ["machine", "script", "run"] },
	engine: { doors: ["engine"], uses: ["machine", "git", "script", "run", "steps"] },
	control: { doors: ["control"], uses: ["machine", "git", "script", "run", "steps"] },
} as const;

type Pattern = { readonly group: string[]; readonly message: string };

/** The imports of modules that a file of `workflows` may not make. `from` is the way from it to the modules. */
function doorsOf(from: string, uses: readonly string[]): Pattern[] {
	return Object.entries(MODULES).map(([name, { doors }]) =>
		uses.includes(name)
			? {
					group: [`${from}/${name}/**`, ...doors.map((door) => `!${from}/${name}/${door}.ts`)],
					message: `The doors of workflows/${name} are: ${doors.join(", ")} (docs/design.md, section 12).`,
				}
			: {
					group: [`${from}/${name}/**`],
					message: `This module may import only: ${uses.join(", ") || "its own files"} (docs/design.md, section 12).`,
				},
	);
}

/** The relative imports of `folder`: from beside it, and from the other of `packages` and `extensions`. */
function importsOf(folder: string): string[] {
	return [`**/../${folder.slice(folder.indexOf("/") + 1)}/**`, `**/${folder}/**`];
}

function arrows(
	[folder, allowed]: [string, readonly string[]],
	files = `${folder}/**/*.{ts,tsx}`,
	also: readonly Pattern[] = [],
): OxlintOverride {
	const refused = FOLDERS.filter((other) => other !== folder && !allowed.includes(other));
	const shared = folder === "packages/workflows" || folder === "packages/kit";
	const hosts = folder === "extensions/roam" ? [] : ["@earendil-works/pi-roam", "@earendil-works/pi-roam/**"];

	return {
		files: [files],
		excludeFiles: [`${folder}/test/**`],
		rules: {
			"no-restricted-imports": [
				"error",
				{
					patterns: [
						...also,
						...(shared
							? [
									{
										regex: "^@earendil-works/(chord|pi-durable)(/|$)",
										allowTypeImports: true,
										message: "Import only types: a host brings its own copy of these modules.",
									},
								]
							: []),
						...(folder === "packages/workflows" && files !== KIT_READER
							? [
									{
										regex: "^(node:)?(fs|fs/promises|child_process)$",
										message: "Use the environment of the machine of the run (Host.machine).",
									},
								]
							: []),
						...(folder.startsWith("extensions/")
							? [
									{
										regex: `packages/workflows/(${Object.keys(MODULES).join("|")})/`,
										message: "Import a file at the top of packages/workflows: its folders are for itself.",
									},
								]
							: []),
						{
							group: [...refused.flatMap(importsOf), ...hosts],
							message: `${folder} may import only: ${allowed.join(", ") || "its own files"} (docs/design.md, section 1).`,
						},
					],
				},
			],
		},
	};
}

export default defineConfig({
	fmt: {
		useTabs: true,
		printWidth: 120,
		sortImports: { newlinesBetween: false },
		ignorePatterns: ["**/dist/**", "packages/kit/**", "docs/**", "tools/oxlint/anti-slop/**", ".worktrees/**"],
	},
	lint: {
		plugins: ["unicorn", "typescript", "oxc", "import"],
		jsPlugins: [
			{ name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
			{ name: "local", specifier: "./tools/oxlint/rules/index.ts" },
		],
		ignorePatterns: [
			"**/dist/**",
			"packages/kit/scripts/**",
			"packages/kit/lib/**",
			"tools/oxlint/anti-slop/**",
			".worktrees/**",
		],
		options: { typeAware: true },
		rules: {
			"import/no-cycle": ["error", { ignoreTypes: true }],
			"max-lines": ["error", { max: 500, skipBlankLines: false, skipComments: false }],
			"oxc/no-accumulating-spread": "error",
			"local/no-barrel-reexports": "error",
			"local/no-breadcrumbs": "error",
			"local/no-focused-or-skipped-tests": "error",
			"local/no-layer-first-folders": "error",
			"local/no-outer-read-in-commit": "error",
			"local/no-ts-or-lint-suppression": "error",
			"local/no-unvalidated-json-parse": "error",
			"local/one-transaction-per-commit": "error",
			"anti-slop/no-array-filter-map": "error",
			"anti-slop/no-module-mocking": "error",
			"anti-slop/no-object-parameters": "error",
			"anti-slop/no-reduce-accumulator-copy": "error",
			"anti-slop/no-reflect-apply": "error",
			"anti-slop/no-reflect-get": "error",
			"anti-slop/no-unknown-type-aliases": "error",
			"anti-slop/no-widen-then-assert": "error",
			"anti-slop/require-readable-spacing": "error",
			"anti-slop/require-safety-comment-for-type-assertion": "error",
			// Types here declare functions as methods, and no value of them uses `this`.
			"typescript/unbound-method": "off",
			"typescript/no-floating-promises": [
				"error",
				{ allowForKnownSafeCalls: [{ from: "package", package: "node:test", name: ["it", "test", "describe"] }] },
			],
		},
		overrides: [
			...Object.entries(ARROWS).map((arrow) => arrows(arrow)),
			arrows(
				["packages/workflows", ARROWS["packages/workflows"]],
				"packages/workflows/*.ts",
				doorsOf(".", Object.keys(MODULES)),
			),
			...Object.entries(MODULES).map(([name, { uses }]) =>
				arrows(
					["packages/workflows", ARROWS["packages/workflows"]],
					`packages/workflows/${name}/**/*.ts`,
					doorsOf("..", [...uses, name]),
				),
			),
			arrows(["packages/workflows", ARROWS["packages/workflows"]], KIT_READER, doorsOf("..", MODULES.script.uses)),
			...FACETS.map((facet) =>
				arrows(["extensions/roam", ARROWS["extensions/roam"]], `extensions/roam/${facet}/**/*.{ts,tsx}`, [
					{
						group: FACETS.flatMap((other) => (other === facet ? [] : [`../${other}/**`])),
						message: `roam/${facet} runs in a process of its own: it reaches the others through roam/contract.ts.`,
					},
				]),
			),
			{
				files: ["**/test/**"],
				rules: {
					"max-lines": "off",
					"anti-slop/no-reflect-get": "off",
					"anti-slop/require-safety-comment-for-type-assertion": "off",
					"local/no-outer-read-in-commit": "off",
					"local/no-unvalidated-json-parse": "off",
				},
			},
			{ files: LONG, rules: { "max-lines": ["error", { max: 800 }] } },
		],
	},
	test: {
		exclude: ["**/node_modules/**", "**/dist/**", "**/.worktrees/**", "extensions/roam/**"],
		testTimeout: 120_000,
	},
});
