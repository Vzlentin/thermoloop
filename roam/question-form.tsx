// The form of a question: on the card in the session, and in the Inbox.
import { Button, Field, Form, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import type { Static } from "@earendil-works/pi-roam/v1";
import { ErrorLine, type RequestFormProps, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { RunQuestion } from "./contract.ts";
import { messages } from "./messages.ts";

type Props = RequestFormProps<Static<typeof RunQuestion.input>, Static<typeof RunQuestion.answer>>;

/** A decline fails the step that asks, so it needs no text. */
export function QuestionForm({
	compact,
	status,
	mine,
	draft,
	setDraft,
	canAnswer,
	answer,
	decline,
	pending,
	failed,
	refreshing,
}: Props) {
	const { t } = useMessages(messages);

	if (status === "resolved" && mine) return <Text>{mine.text}</Text>;

	// The field keeps its words while the card reads the request again.
	if (!canAnswer && !refreshing) return null;
	const text = draft?.text ?? "";
	const open = canAnswer && !pending;
	const ready = open && text.trim() !== "";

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
				<Stack align="end">
					<Stack align="center" direction="row" gap="small">
						<Button disabled={!open} hierarchy="tertiary" onClick={() => void decline()} type="button">
							{t("answerDecline")}
						</Button>
						<Button disabled={!ready} pending={pending} type="submit">
							{t("answerSend")}
						</Button>
					</Stack>
				</Stack>
			</Stack>
		</Form>
	);
}
