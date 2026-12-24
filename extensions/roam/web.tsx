// The plugin on the page: Runs and Board in the left bar with their pages, a run in a chat and beside it, the form of a question, and
// the switches of the agent tools in Settings.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	CheckRow,
	pageHold,
	requestForm,
	thingPage,
	ViewColumn2Icon,
	workspacePage,
} from "@earendil-works/pi-roam/v1/web";
import { CodingRailRows, CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { entryRenderer, SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	BoardKind,
	BoardView,
	NewsEntry,
	RunEntry,
	RunQuestion,
	RunRoom,
	RunsKind,
	RunsView,
	VERB_SWITCHES,
	WorkflowsKind,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { BoardScreen } from "./page/board.tsx";
import { BOARD_READ } from "./page/card.tsx";
import { PathIcon } from "./page/icons.tsx";
import { runRoute, runsRoute, ToRunPage } from "./page/pages.ts";
import { QuestionForm, QuestionTitle } from "./page/question-form.tsx";
import { HIDDEN_ROWS, HiddenIcon, RAIL_BUTTONS } from "./page/rail.tsx";
import { NewsEntryView, RunEntryView } from "./page/run-card.tsx";
import { RunPane, RunPaneName, RUNS_READ, RunsScreen } from "./page/runs-page.tsx";
import { RunPart } from "./page/web-parts.ts";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	requestForm(self, RunQuestion, QuestionForm, { description: QuestionTitle, keepDraft: true });
	entryRenderer(self, RunEntry, RunEntryView);
	entryRenderer(self, NewsEntry, NewsEntryView);
	workspacePage(self, RunRoom, { title: messages.message("runs"), icon: HiddenIcon });
	thingPage(self, RunsKind, {
		title: messages.message("runs"),
		icon: PathIcon,
		configuration: true,
		views: [
			{
				id: RunsView,
				title: messages.message("runs"),
				area: "main",
				component: RunsScreen,
				read: RUNS_READ,
				route: runsRoute,
			},
		],
	});
	thingPage(self, BoardKind, {
		title: messages.message("board"),
		icon: ViewColumn2Icon,
		configuration: true,
		views: [
			{
				id: BoardView,
				title: messages.message("board"),
				area: "main",
				component: BoardScreen,
				read: BOARD_READ,
				route: runsRoute,
			},
		],
	});
	pageHold(self, ToRunPage);
	self.contribute(CodingRailSections, RAIL_BUTTONS);
	self.contribute(CodingRailRows, HIDDEN_ROWS);
	self.contribute(SessionParts, [
		sidePart({
			token: RunPart,
			title: messages.message("runs"),
			icon: PathIcon,
			component: RunPane,
			tabName: RunPaneName,
			route: runRoute,
			opens: "open",
			tabs: "each",
		}),
	]);
	switchesPage(self, WorkflowsKind, {
		makeRow: CheckRow,
		title: messages.message("kindTitle"),
		icon: PathIcon,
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
