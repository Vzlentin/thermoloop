// The plugin on the page: the switches of the agent tools in Settings, the form of a question, and the views of a run
// and of its news in a chat.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CheckRow, requestForm, StepsIcon } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { entryRenderer } from "@earendil-works/pi-roam/v1/web/transcript";
import { NewsEntry, RunEntry, RunQuestion, VERB_SWITCHES, WorkflowsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { QuestionForm, QuestionTitle } from "./question-form.tsx";
import { NewsEntryView, RunEntryView } from "./run-view.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	requestForm(self, RunQuestion, QuestionForm, { description: QuestionTitle, keepDraft: true });
	entryRenderer(self, RunEntry, RunEntryView);
	entryRenderer(self, NewsEntry, NewsEntryView);
	switchesPage(self, WorkflowsKind, {
		makeRow: CheckRow,
		title: messages.message("kindTitle"),
		icon: StepsIcon,
		switches: VERB_SWITCHES,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsHidden"),
		labels: {
			start: { label: messages.message("toolStart") },
			list: { label: messages.message("toolList") },
			show: { label: messages.message("toolShow") },
			answer: { label: messages.message("toolAnswer") },
			stop: { label: messages.message("toolStop") },
		},
	});
});
