// The model of an agent: from the names of config.json to the model provider of the session that offers it.
import { type Context, until, withTicks } from "@earendil-works/pi-roam/v1";
import { type ModelChoice, THINKING_LEVELS } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { chord, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import type { AgentCall } from "../../../packages/workflows/host.ts";
import type { Sources } from "./sources.ts";

/** A model provider that the agents of the session hold: `type` is its name in config.json (`anthropic`). */
type Provider = { readonly thing: string; readonly type: string };

/**
 * The model that `call` asks for, or undefined for the model of the session. A field that the call does not give is the
 * one of the session.
 */
export async function modelOf(
	{ model, thinking }: Pick<AgentCall, "model" | "thinking">,
	sources: Sources,
	api: ToolExecutionApi,
	context: Context,
): Promise<ModelChoice | undefined> {
	if (model === undefined && thinking === undefined) return undefined;
	const own = await api.agent(context);
	const level = thinking === undefined ? own.thinkingLevel : levelOf(thinking);

	if (model !== undefined) return { ...(await offered(model, sources, context)), thinking: level };

	if (own.model === undefined) throw new Error(`thinking ${level} needs a model, and this session has none`);

	// SAFETY: the harness names each provider by the id of its thing.
	return { provider: own.model.provider, model: own.model.modelId, thinking: level } as ModelChoice;
}

function levelOf(thinking: string): ModelChoice["thinking"] {
	const level = THINKING_LEVELS.find((known) => known === thinking);

	if (level === undefined) throw new Error(`no thinking level ${thinking}: use one of ${THINKING_LEVELS.join(", ")}`);

	return level;
}

/** The nearest provider of the type that `name` starts with and that offers the model. */
async function offered(
	name: string,
	sources: Sources,
	context: Context,
): Promise<Pick<ModelChoice, "provider" | "model">> {
	const slash = name.indexOf("/");
	const type = name.slice(0, slash);
	const id = name.slice(slash + 1);
	const providers = providersOf(sources);
	const wanted = providers.filter((provider) => provider.type === type);

	if (wanted.length === 0) {
		const types = [...new Set(providers.map((provider) => provider.type))].join(", ");

		throw new Error(`no model provider ${type} for ${name}: this session may use ${types || "none"}`);
	}

	const rows = await chord(async (ctx) => {
		const models = await ctx.get(SessionModels, { workspace: sources.runtime.value.session, agents: "own" });

		await until(models.complete, (complete) => complete, ctx);

		return withTicks(models, "worker")?.list({}, ctx) ?? [];
	}, context);

	for (const { thing } of wanted.toReversed()) {
		const row = rows.find(({ provider }) => provider === thing);
		const found = row?.models.find(({ model }) => model === id);

		if (row !== undefined && found !== undefined) return { provider: row.provider, model: found.model };
	}

	throw new Error(`the model provider ${type} does not offer the model ${id} to this session`);
}

/** The model providers of the session, the nearest last. */
function providersOf({ held }: Sources): Provider[] {
	return [...(held.value?.things.values() ?? [])].flat().flatMap(({ thing, implements: of, ref }) => {
		if (of !== ModelProvider.name) return [];

		// SAFETY: each kind that implements the interface has its `info`.
		const { info } = ref as unknown as { readonly info: { readonly value: { readonly providerType: string } } };

		return [{ thing, type: info.value.providerType }];
	});
}
