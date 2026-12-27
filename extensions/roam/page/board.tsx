// The board: what is to do, what a run does now, what waits for a look, and what is on main. A card is a text that a
// person writes, and a run works from that text.
import { Button, Heading, Tabs } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { AddIcon, SheetFrame, useAction, useMessages, useSheet } from "@earendil-works/pi-roam/v1/web";
import { type DragEvent, useCallback, useState } from "react";
import { type Card, COLUMNS, type Column } from "../contract.ts";
import { messages } from "../messages.ts";
import { type BoardProps, CardForm, CardView, DRAGGED, WORDS, type Write } from "./card.tsx";
import { Goals, goalsOf } from "./goals.tsx";
import { asksPerson, Needs } from "./needs.tsx";
import { Empty, PageHead } from "./page-parts.tsx";
import { type Projects, useProjects, useRuns } from "./pages.ts";
import { RunScreen } from "./runs-page.tsx";
import { Choice, Failure, itemsOf } from "./start.tsx";
import styles from "./board.module.css";

/** The least width of a board whose four columns a person can read. */
const FOUR_COLUMNS_PX = 880;

/** The board, or a run that was opened on it. */
export function BoardScreen({ held, route }: BoardProps) {
	const { t } = useMessages(messages);
	const projects = useProjects();
	const allRuns = useRuns();
	const [wide, setWide] = useState(false);

	const measured = useCallback((board: HTMLElement | null) => {
		if (board === null) return;
		const measure = () => setWide(board.clientWidth >= FOUR_COLUMNS_PX);
		const observer = new ResizeObserver(measure);

		measure();
		observer.observe(board);

		return () => observer.disconnect();
	}, []);

	const sheet = useSheet();
	const [opened, setOpened] = useState<string>();
	const [column, setColumn] = useState<Column>("todo");
	const [byGoal, setByGoal] = useState(false);
	const [picked, setPicked] = useState<WorkspaceId | null>(null);
	const { write } = held.can;
	// The project of the filter can go.
	const only = projects.length > 1 ? projects.find(({ project }) => project === picked)?.project : undefined;

	const cards = held.data.cards
		.filter(({ project }) => only === undefined || project === only)
		.sort((a, b) => a.order - b.order);

	const runs = allRuns?.filter(({ place }) => only === undefined || place === only);
	const editing = held.data.cards.find(({ id }) => id === opened);
	const inColumn = (each: Column) => cards.filter((card) => card.column === each);

	const edit = (card: Card | undefined) => {
		setOpened(card?.id);
		sheet.open("card");
	};

	const goals = goalsOf(cards);

	const newCard =
		write === undefined ? null : (
			<Button iconStart={<AddIcon />} onClick={() => edit(undefined)}>
				{t("newCard")}
			</Button>
		);

	const lane = (each: Column) => (
		<Lane key={each} column={each} titled={wide} cards={inColumn(each)} projects={projects} write={write} edit={edit} />
	);

	if (route.value !== undefined) return <RunScreen spot={route.value} route={route} from="board" />;

	return (
		<div ref={measured} className={styles.board}>
			<PageHead title={t("board")} act={newCard}>
				{projects.length > 1 ? (
					<div className={styles.filter}>
						<Choice<WorkspaceId | null>
							bare
							label={t("cardProject")}
							items={[{ value: null, label: t("allProjects") }, ...itemsOf(projects)]}
							value={only ?? null}
							onChange={setPicked}
						/>
					</div>
				) : null}
				{goals.length > 0 ? (
					<Button aria-pressed={byGoal} hierarchy="tertiary" onClick={() => setByGoal(!byGoal)}>
						{t(byGoal ? "byColumn" : "byGoal")}
					</Button>
				) : null}
			</PageHead>
			{/* Before the runs are here, nobody knows that nothing needs the person. */}
			{runs === undefined || (held.data.cards.length === 0 && !runs.some(asksPerson)) ? null : (
				<Needs cards={cards} runs={runs} />
			)}
			{held.data.cards.length === 0 ? (
				<Empty title={t("noCards")} text={t("noCardsText")} act={newCard} />
			) : byGoal && goals.length > 0 ? (
				<Goals goals={goals} runs={runs ?? []} />
			) : wide ? (
				<div className={styles.columns}>{COLUMNS.map(lane)}</div>
			) : (
				<Tabs.Root value={column} onValueChange={(next: Column) => setColumn(next)}>
					<Tabs.List aria-label={t("board")} className={styles.tabs}>
						{COLUMNS.map((each) => (
							<Tabs.Tab key={each} className={styles.tab} value={each}>
								{t(WORDS[each])} <span className={styles.count}>{inColumn(each).length}</span>
							</Tabs.Tab>
						))}
						<Tabs.Indicator />
					</Tabs.List>
					<Tabs.Panel value={column}>{lane(column)}</Tabs.Panel>
				</Tabs.Root>
			)}
			{sheet.isOpen("card") && write !== undefined ? (
				<SheetFrame title={t(editing === undefined ? "newCard" : "editCard")} onClose={sheet.close}>
					<CardForm
						card={editing}
						project={only}
						projects={projects}
						goals={goalsOf(held.data.cards).map(({ name }) => name)}
						write={write}
						close={sheet.close}
					/>
				</SheetFrame>
			) : null}
		</div>
	);
}

function Lane({
	column,
	titled,
	cards,
	projects,
	write,
	edit,
}: {
	readonly column: Column;
	/** Whether it shows its name, which a tab has when the board shows one column. */
	readonly titled: boolean;
	readonly cards: readonly Card[];
	readonly projects: Projects;
	readonly write: Write | undefined;
	edit(card: Card): void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(write);
	const [over, setOver] = useState(false);

	const drop = (event: DragEvent, before?: string) => {
		const id = event.dataTransfer.getData(DRAGGED);

		setOver(false);

		if (id === "" || write === undefined) return;
		event.preventDefault();
		// The column around a card takes drops too.
		event.stopPropagation();

		if (id === before) return;
		void action.run((ctx) => write.move({ id, column, ...(before === undefined ? {} : { before }) }, ctx));
	};

	return (
		<section
			aria-label={t(WORDS[column])}
			className={styles.lane}
			data-over={over ? "" : undefined}
			onDragOver={(event) => {
				if (!event.dataTransfer.types.includes(DRAGGED)) return;
				event.preventDefault();
				setOver(true);
			}}
			onDragLeave={(event) => {
				// SAFETY: what a drag goes to is a node of the page, or nothing.
				if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
			}}
			onDrop={drop}
		>
			{titled ? (
				<Heading className={styles.laneTitle} level={2} size={6}>
					{t(WORDS[column])} <span className={styles.count}>{cards.length}</span>
				</Heading>
			) : null}
			<Failure action={action} />
			{cards.map((card) => (
				<CardView
					key={card.id}
					card={card}
					project={projects.find(({ project }) => project === card.project)?.name}
					write={write}
					edit={() => edit(card)}
					drop={(event) => drop(event, card.id)}
				/>
			))}
		</section>
	);
}
