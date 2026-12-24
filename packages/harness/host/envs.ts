import type { Context } from "@earendil-works/chord/context";
import { AgentDoc, type EnvTarget } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { HARNESS_HOST, PI_MODEL, PI_PROVIDER, PI_REASONING_LEVEL, PI_SESSION_ID } from "../protocol/env.ts";

/**
 * The envs of the conversations of the host `host`: a conversation gets a new one when its directory, model or thinking
 * level changes. They are cleaned up only at close, because a cleanup kills the commands that run in an env.
 */
export class ConversationEnvs {
	readonly #host: string;
	/** Each env, by the values that made it. */
	readonly #envs = new Map<string, NodeExecutionEnv>();

	constructor(host: string) {
		this.#host = host;
	}

	/** The env of the conversation of `target`, for the `env` option of `Harness.open`. */
	async env({ conversationId, cwd, read }: EnvTarget, envContext: Context): Promise<NodeExecutionEnv | undefined> {
		if (cwd === undefined) return undefined;
		const agent = await read.snapshot(AgentDoc, conversationId, envContext);

		const shellEnv: NodeJS.ProcessEnv = {
			[PI_SESSION_ID]: String(conversationId),
			[HARNESS_HOST]: this.#host,
			[PI_PROVIDER]: agent?.model?.provider,
			[PI_MODEL]: agent?.model?.modelId,
			[PI_REASONING_LEVEL]: agent?.thinkingLevel,
		};

		const key = JSON.stringify({ cwd, shellEnv });
		const env = this.#envs.get(key) ?? new NodeExecutionEnv({ cwd, shellEnv });
		this.#envs.set(key, env);

		return env;
	}

	async cleanup(context: Context): Promise<void> {
		for (const env of this.#envs.values()) await env.cleanup(context);
	}
}
