import { thermoloopPlugin } from "./plugin.ts";

/** The texts that people read. */
export const messages = thermoloopPlugin.messages({
	en: {
		kindTitle: "Workflows",
		toolsNote: "Agents start workflow runs, look at them, answer their questions and stop them.",
		toolsHidden: "Disabled here: agents here and below get no workflow tools.",
		toolStart: "Start a run",
		toolList: "List the runs",
		toolShow: "Show a run and its steps",
		toolAnswer: "Answer the question of a run",
		toolStop: "Stop a run",
		questionTitle: "A workflow asks",
		answerLabel: "Your answer",
		answerSend: "Answer",
		answerDecline: "Decline",
		answerFailed: "The answer was not sent. Try again.",
	},
});
