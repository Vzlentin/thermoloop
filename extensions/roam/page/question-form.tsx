// The form of a question: on the page of its run, and in the Inbox.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Field, Form, ProgressiveDisclosure, Stack, TextArea } from "@earendil-works/elanor-react";
import type { Static } from "@earendil-works/pi-roam/v1";
import { ConfirmPopover, ErrorLine, type RequestFormProps, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { RunQuestion } from "../contract.ts";
import { messages } from "../messages.ts";

type Props = Pick<
	RequestFormProps<Static<typeof RunQuestion.input>, Static<typeof RunQuestion.answer>>,
	| "input"
	| "compact"
	| "status"
	| "draft"
	| "setDraft"
	| "canAnswer"
	| "answer"
	| "decline"
	| "pending"
	| "failed"
	| "refreshing"
>;

/** The short title of a question, in the Inbox and over its card. The text of the question is in the form. */
export function QuestionTitle() {
	const { t } = useMessages(messages);

	return t("question");
}

/**
 * The question as Markdown, and the field while it is open. A decline fails the step that asks, so it needs no text. A
 * long question that is settled is folded.
 */
export function QuestionForm({
	input,
	compact,
	status,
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
	const question = <Markdown text={input.text} breaks />;

	// Pi Roam shows the answer of a settled question. The field keeps its words while the card reads the request again.
	if (status !== "open" && input.text.includes("\n")) {
		return (
			<ProgressiveDisclosure.Root>
				<ProgressiveDisclosure.Trigger render={<Button density="compact" hierarchy="tertiary" />}>
					{t("questionText")}
				</ProgressiveDisclosure.Trigger>
				<ProgressiveDisclosure.Panel>{question}</ProgressiveDisclosure.Panel>
			</ProgressiveDisclosure.Root>
		);
	}

	if (status !== "open" || (!canAnswer && !refreshing)) return question;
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
				{question}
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
						<ConfirmPopover
							trigger={
								<Button disabled={!open} hierarchy="tertiary" type="button">
									{t("answerDecline")}
								</Button>
							}
							title={t("declineTitle")}
							text={t("declineText")}
							act={t("declineAct")}
							onConfirm={async () => {
								await decline();
							}}
						/>
						<Button disabled={!ready} pending={pending} type="submit">
							{t("answerSend")}
						</Button>
					</Stack>
				</Stack>
			</Stack>
		</Form>
	);
}
