import type { Context } from "@earendil-works/chord/context";
import type * as Durable from "@earendil-works/pi-durable";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { map, obj, opt, type Static, str, unknown } from "@earendil-works/pi-schema";

/** A model as `<provider>/<id>`, the way config.json writes it. A host maps it to its own model reference. */
export const ModelName = str({ pattern: "^[^/]+/.+$" });

const Role = obj({ model: opt(ModelName), thinking: opt(str({ minLength: 1 })) });
export type Role = Static<typeof Role>;

/** The roles by name. `"*"` gives the fields that a name does not give. */
export const Roles = map(Role);
export type Roles = Static<typeof Roles>;

/** One turn of one agent. The host's agent tool takes it. */
export const AgentCall = obj({
	/** Shown to people. */
	name: str({ minLength: 1 }),
	prompt: str({ minLength: 1 }),
	cwd: str({ minLength: 1 }),
	model: opt(ModelName),
	thinking: opt(str({ minLength: 1 })),
	/** A JSON Schema the answer must match. */
	schema: opt(map(unknown())),
	/** The conversation to go on with, as an earlier `AgentAnswer` gave it. Left out for a new one. */
	conversation: opt(str({ minLength: 1 })),
});
export type AgentCall = Static<typeof AgentCall>;

/** What the turn gave: `result` when the call had a schema, else `text`. A turn without an answer is a tool error. */
export const AgentAnswer = obj({
	conversation: str({ minLength: 1 }),
	text: opt(str()),
	result: opt(unknown()),
});
export type AgentAnswer = Static<typeof AgentAnswer>;

/** What the agent tool publishes while its turn runs. A host can add fields. */
export const AgentDetails = obj({ conversation: str({ minLength: 1 }) }, { open: true });

/** A question that waits for a person. */
export type Question = { readonly run: string; readonly id: number; readonly text: string };

/** What a host gives the workflows. */
export interface Host {
	/** The pi-durable module of the process that installs the extension: a second copy would not share its definitions. */
	readonly durable: typeof Durable;
	/**
	 * The name of the host's tool that takes `AgentCall` and answers `AgentAnswer`. Every run can call it. The tool
	 * publishes `details: { conversation }` with `api.details` as soon as it has the conversation, so a person can open it
	 * while the turn runs, and a session keeps it when the turn fails.
	 */
	readonly agentTool: string;
	/** The folder that holds one folder per run (`runDir` in a script). */
	readonly runsDir: string;
	/** The folder of `~/.config/workflows`. */
	readonly configDir: string;
	/** The folder of the kit, with `scripts/`, `lib/` and `prompts/`. */
	readonly kitDir: string;
	/** Shows a question to a person. The answer comes back through the verb `answer`. It can run twice for one question. */
	showQuestion?(question: Question, api: ToolExecutionApi, context: Context): Promise<void>;
	/** Takes a question back that ended: it has its answer, or its run stopped. It can run twice for one question. */
	hideQuestion?(question: Question, context: Context): Promise<void>;
}
