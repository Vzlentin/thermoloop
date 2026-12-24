// A Pi extension for the tests: the provider of the fake model, whose model calls the `subagent` tool with the
// arguments of a message `Call <arguments>`, says what the tool said, and else says what it got. To a message
// `Hold <text>`, it says what it got once the fake model server of the test answers the prompt `<text>`.
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { MODELS, PROVIDER } from "../../../../packages/workflows/test/protocol.ts";

const CALL = "Call ";

const HOLD = "Hold ";

/** The message that makes the model call the `subagent` tool with `args`. */
export function callText(args: Readonly<Record<string, unknown>>): string {
	return `${CALL}${JSON.stringify(args)}`;
}

/** The answer of the fake model to `messages`. */
export function reply(messages: readonly Message[]): AssistantMessage {
	const last = messages.at(-1);

	if (last?.role === "toolResult") return fauxAssistantMessage(`Tool said: ${textOf(last)}`);
	const said = last === undefined ? "" : textOf(last);

	if (said.startsWith(CALL)) {
		return fauxAssistantMessage(fauxToolCall("subagent", JSON.parse(said.slice(CALL.length))), {
			stopReason: "toolUse",
		});
	}

	return fauxAssistantMessage(`Got: ${said}`);
}

/** The text parts of `message`, joined. */
export function textOf(message: Message): string {
	if (message.role === "system") return "";
	const { content } = message;

	if (typeof content === "string") return content;

	return content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}

export default function fakeProvider(pi: ExtensionAPI): void {
	const faux = fauxProvider({ provider: PROVIDER, models: MODELS.map((id) => ({ id })) });

	faux.setResponses(
		Array.from({ length: 100 }, () => async ({ messages }: { messages: Message[] }) => {
			const last = messages.at(-1);
			const said = last?.role === "user" ? textOf(last) : "";

			if (said.startsWith(HOLD)) {
				const prompt = said.slice(HOLD.length);
				await fetch(process.env.FAKE_MODEL_URL ?? "", { method: "POST", body: JSON.stringify({ prompt }) });
			}

			return reply(messages);
		}),
	);
	pi.registerProvider(faux.provider);
}
