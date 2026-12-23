import { defineConfig } from "vite-plus";
import type { OxlintOverride } from "vite-plus/lint";

/** The folders that `folder` may import, besides itself and npm. `docs/design.md` section 1 draws these arrows. */
const ARROWS = {
	workflows: [],
	kit: [],
	harness: [],
	tui: [],
	"pi-agents": ["harness", "tui"],
	"pi-workflows": ["pi-agents", "harness", "workflows", "kit"],
	roam: ["workflows", "kit"],
} as const;

const FOLDERS = Object.keys(ARROWS);

/** The only file of `workflows` that reads the disk of its own process: the kit comes with the host. */
const KIT_READER = "workflows/kit.ts";

function arrows([folder, allowed]: [string, readonly string[]], files = `${folder}/**/*.ts`): OxlintOverride {
	const refused = FOLDERS.filter((other) => other !== folder && !allowed.includes(other));
	const shared = folder === "workflows" || folder === "kit";
	const hosts = folder === "roam" ? [] : ["@earendil-works/pi-roam", "@earendil-works/pi-roam/**"];

	return {
		files: [files],
		excludeFiles: [`${folder}/test/**`],
		rules: {
			"no-restricted-imports": [
				"error",
				{
					patterns: [
						...(shared
							? [
									{
										regex: "^@earendil-works/(chord|pi-durable)(/|$)",
										allowTypeImports: true,
										message: "Import only types: a host brings its own copy of these modules.",
									},
								]
							: []),
						...(folder === "workflows" && files !== KIT_READER
							? [
									{
										regex: "^(node:)?(fs|fs/promises|child_process)$",
										message: "Use the environment of the machine of the run (Host.machine).",
									},
								]
							: []),
						{
							group: [...refused.map((other) => `**/../${other}/**`), ...hosts],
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
		ignorePatterns: ["**/dist/**", "kit/**", "docs/**", ".worktrees/**"],
	},
	lint: {
		plugins: ["unicorn", "typescript", "oxc", "import"],
		ignorePatterns: ["**/dist/**", "kit/scripts/**", "kit/lib/**", "roam/**/*.tsx", ".worktrees/**"],
		rules: { "import/no-cycle": ["error", { ignoreTypes: true }] },
		overrides: [
			...Object.entries(ARROWS).map((arrow) => arrows(arrow)),
			arrows(["workflows", ARROWS.workflows], KIT_READER),
		],
	},
	test: {
		exclude: ["**/node_modules/**", "**/dist/**", "**/.worktrees/**", "roam/**"],
		testTimeout: 120_000,
	},
});
