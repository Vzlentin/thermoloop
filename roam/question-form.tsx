// The form of a question: on the card in the session, and in the Inbox.
import { Button, Field, Form, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import type { Static } from "@earendil-works/pi-roam/v1";
import { ErrorLine, type RequestFormProps, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { RunQuestion } from "./contract.ts";
import { messages } from "./messages.ts";

type Props = RequestFormProps<Static<typeof RunQuestion.input>, Static<typeof RunQuestion.answer>>;

/** It has no button to decline: the run would wait on. */
export function QuestionForm({
	compact,
	status,
	mine,
	draft,
	setDraft,
	canAnswer,
	answer,
	pending,
	failed,
	refreshing,
}: Props) {
	const { t } = useMessages(messages);

	if (status === "resolved" && mine) return <Text>{mine.text}</Text>;

	// The field keeps its words while the card reads the request again.
	if (!canAnswer && !refreshing) return null;
	const text = draft?.text ?? "";
	const ready = canAnswer && !pending && text.trim() !== "";

	return (
		<Form
			onFormSubmit={() => {
				if (ready) void answer({ text });
			}}
		>
			<Stack align="stretch" gap="small">
				<Field.Root>
					<TextArea
						aria-label={t("answerLabel")}
						placeholder={t("answerLabel")}
						disabled={pending}
						onValueChange={(value: string) => setDraft({ text: value })}
						rows={compact ? 2 : 4}
						value={text}
					/>
				</Field.Root>
				{failed ? <ErrorLine text={t("answerFailed")} /> : null}
				<Button disabled={!ready} pending={pending} type="submit">
					{t("answerSend")}
				</Button>
			</Stack>
		</Form>
	);
}
