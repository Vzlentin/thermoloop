// An entry of the harness for the tests: a fake provider that asks the test process for each answer, and a request
// that says whether the host needs its process.
import { fauxAssistantMessage, fauxProvider, fauxToolCall, getSystemMessageText } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Harness } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import type { Entry, EntryHandles } from "../../../../packages/harness/host/entries.ts";
import { textOf } from "../../../../packages/harness/test/helpers.ts";
import type { FakeAnswer } from "../../../../packages/workflows/test/conformance.ts";
import { MODELS, PROVIDER } from "../../../../packages/workflows/test/protocol.ts";
import { toJson } from "../../../../packages/workflows/text.ts";
import type { Turn } from "../harness-host.ts";

export default function fakeModel({ place }: EntryHandles): Entry {
	const faux = fauxProvider({ provider: PROVIDER, models: MODELS.map((id) => ({ id, reasoning: true })) });
	let harness: Harness | undefined;

	const expectTurn = () =>
		faux.appendResponses([
			async ({ messages }, options, _state, { id }) => {
				expectTurn();
				const user = messages.findLast(({ role }) => role === "user");
				const system = messages.find(({ role }) => role === "system");

				const turn: Turn = {
					prompt: user === undefined ? "" : textOf(user),
					model: `${PROVIDER}/${id}`,
					...(options?.reasoning === undefined ? {} : { thinking: options.reasoning }),
					users: messages.filter(({ role }) => role === "user").length,
					system: system?.role === "system" ? getSystemMessageText(system) : "",
					tools: system?.role === "system" ? (system.toolsAdded ?? []).map(({ name }) => name) : [],
				};

				const response = await fetch(process.env.FAKE_MODEL_URL ?? "", {
					method: "POST",
					body: JSON.stringify(turn),
					...(options?.signal === undefined ? {} : { signal: options.signal }),
				});

				// SAFETY: the test process answers with a `FakeAnswer`.
				const answer = (await response.json()) as FakeAnswer;

				if ("fail" in answer) return fauxAssistantMessage("", { stopReason: "error", errorMessage: answer.fail });

				if ("text" in answer) return fauxAssistantMessage(answer.text);

				return fauxAssistantMessage(fauxToolCall("respond", { answer: toJson(answer.result) }), {
					stopReason: "toolUse",
				});
			},
		]);

	expectTurn();
	// SAFETY: the models of a host process are the `ModelRuntime` of Pi.
	(place.models as ModelRuntime).registerNativeProvider(faux.provider);

	return {
		extensions: [],
		requests: [
			{
				type: "fake.idle",
				schema: obj({ type: str() }),
				passive: () => true,
				handle: async () => harness?.wake().active === false,
			},
		],
		open: async (opened) => {
			harness = opened.harness;
		},
		close: async () => {},
	};
}
