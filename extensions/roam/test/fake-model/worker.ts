// Takes the place of the code that answers the requests to Pi Roam's test model provider.
import { allow, constant, defineFacet, deny, type Provider, until } from "@earendil-works/pi-roam/v1";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { ADDRESS, type ModelAnswer, type ModelRequest, Probe } from "./contract.ts";

const KIND = "pi.test-model-provider.faux";

export default defineFacet((host, self) => {
	// Of two entries for a kind, Pi Roam takes the one of the plugin whose name comes first.
	self.contribute(ModelProviderCode, [{ kind: KIND as never, load: async () => fakeProvider() }]);

	host.serve(
		Probe,
		(_params, _principal, _admitted, serving) => {
			const harness = serving.registry(SessionHarness);

			return {
				active: async (_args, ctx) =>
					(await until(harness, (open) => open !== undefined, ctx))?.durable.wake().active ?? true,
			};
		},
		{ admit: (_params, principal) => constant(principal.kind === "server" ? allow({}) : deny("the test only")) },
	);
});

function fakeProvider(): Provider {
	const faux = fauxProvider({ provider: "faux" });

	return {
		...faux.provider,
		streamSimple(model, context, options) {
			const provider = fauxProvider({ provider: "faux" });

			provider.setResponses([
				async ({ messages }) => {
					const system = JSON.stringify(messages.filter(({ role }) => role === "system"));

					return messageOf(await ask({ prompt: promptOf(messages), model: model.id, system }, options?.signal));
				},
			]);

			return provider.provider.streamSimple(model, context, options);
		},
	};
}

async function ask(request: ModelRequest, signal: AbortSignal | undefined): Promise<ModelAnswer> {
	const response = await fetch(process.env[ADDRESS] ?? "", {
		method: "POST",
		body: JSON.stringify(request),
		signal: signal ?? null,
	});

	return (await response.json()) as ModelAnswer;
}

function promptOf(messages: readonly { readonly role: string; readonly content?: unknown }[]): string {
	return JSON.stringify(messages.findLast(({ role }) => role !== "system")?.content ?? "");
}

/** The arguments of the reply tool, which holds a value that is no object in `answer`. */
function argumentsOf(result: unknown): unknown {
	return typeof result === "object" && result !== null && !Array.isArray(result) ? result : { answer: result };
}

function messageOf(answer: ModelAnswer) {
	if ("fail" in answer) return fauxAssistantMessage([fauxText("")], { stopReason: "error", errorMessage: answer.fail });

	if ("text" in answer) return fauxAssistantMessage([fauxText(answer.text)]);

	const call =
		"script" in answer
			? fauxToolCall("codemode", { code: answer.script })
			: "bash" in answer
				? fauxToolCall("bash", { command: answer.bash })
				: fauxToolCall("reply", argumentsOf(answer.result) as never);

	return fauxAssistantMessage([call], { stopReason: "toolUse" });
}
