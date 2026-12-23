// The board: what is to do, what a run does now, what waits for a look, and what is on main. A card is a text that a
// person writes, and a run works from that text.
import {
	Button,
	Dropdown,
	Field,
	Form,
	Heading,
	IconButton,
	Input,
	Tabs,
	Text,
	TextArea,
} from "@earendil-works/elanor-react";
import type { Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	ChevronRightIcon,
	ConfirmSheet,
	DeleteIcon,
	EditIcon,
	ErrorLine,
	ExpandMoreIcon,
	Menu,
	MoreHorizIcon,
	SheetFrame,
	SubdirectoryArrowRightIcon,
	type ThingViewProps,
	useAction,
	useMessages,
	useNarrowViewport,
	usePopup,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { type DragEvent, useCallback, useState } from "react";
import { type BoardKind, type Card, CARD_CHARS, COLUMNS, type Column, goesOn, type RunRow } from "./contract.ts";
import { messages } from "./messages.ts";
import { Empty, PageHead } from "./page-parts.tsx";
import {
	canLand,
	landingOf,
	landOf,
	nowOf,
	type Projects,
	type RunSpot,
	useProjects,
	useRunHref,
	useRuns,
} from "./pages.ts";
import { RunScreen } from "./run-page.tsx";
import { Count, firstLine, plain, State, Time, useWords } from "./run-view.tsx";
import { Choice, Failure, itemsOf, ProjectChoice, StartButton } from "./start.tsx";
import styles from "./board.module.css";
import form from "./start.module.css";

export const BOARD_READ = ["cards"] as const;

type BoardProps = ThingViewProps<typeof BoardKind, typeof BOARD_READ, RunSpot | undefined>;
type Write = NonNullable<BoardProps["held"]["can"]["write"]>;
type Draft = {
	readonly title: string;
	readonly text: string;
	/** Null when the card has none, and undefined until the person chooses. */
	readonly project: WorkspaceId | null | undefined;
};
type Action = ReturnType<typeof useAction>;

const WORDS = { todo: "toDo", doing: "doing", review: "toReview", done: "done" } as const;

/** The type of what a card carries while a person drags it. */
const DRAGGED = "application/x-thermoloop-card";

/** The least width of a board whose four columns a person can read. */
const FOUR_COLUMNS_PX = 880;

/** What a person can do now with a card and its run, and whether the run goes on. */
function actsOf(card: Card, runs: readonly RunRow[] | undefined) {
	const run = runs?.find(({ key }) => key === card.run);
	const busy = card.starting === true || (run === undefined ? card.run !== undefined : goesOn(nowOf(run)));

	if (busy || card.column === "done") return { busy, land: false, start: false, end: false };
	const land = card.column === "review" && run?.branch !== undefined && canLand(run);
	const isGood = run?.state === "completed" && run.short === undefined;

	return {
		busy,
		land,
		start: !land || run.short !== undefined,
		/** The run left nothing to land, so the person alone says that the card is done. */
		end: card.column === "review" && isGood && !land,
	};
}

/** The board, or a run that was opened on it. */
export function BoardScreen({ held, route }: BoardProps) {
	const { t } = useMessages(messages);
	const projects = useProjects();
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
	const [picked, setPicked] = useState<WorkspaceId | null>(null);
	const { write } = held.can;
	// The project of the filter can go.
	const only = projects.length > 1 ? projects.find(({ project }) => project === picked)?.project : undefined;
	const cards = held.data.cards
		.filter(({ project }) => only === undefined || project === only)
		.sort((a, b) => a.order - b.order);
	const editing = held.data.cards.find(({ id }) => id === opened);
	const inColumn = (each: Column) => cards.filter((card) => card.column === each);

	const edit = (card: Card | undefined) => {
		setOpened(card?.id);
		sheet.open("card");
	};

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
			</PageHead>
			{held.data.cards.length === 0 ? (
				<Empty title={t("noCards")} text={t("noCardsText")} act={newCard} />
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
					<CardForm card={editing} project={only} projects={projects} write={write} close={sheet.close} />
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

function CardView({
	card,
	project,
	write,
	edit,
	drop,
}: {
	readonly card: Card;
	readonly project: string | undefined;
	readonly write: Write | undefined;
	edit(): void;
	drop(event: DragEvent): void;
}) {
	const { t } = useMessages(messages);
	const narrow = useNarrowViewport();
	const action = useAction(write);
	const runs = useRuns();
	const run = runs?.find(({ key }) => key === card.run);
	const acts = actsOf(card, runs);
	const { id, column, title, text } = card;

	const start = async (workflow: string, project: WorkspaceId, ctx: Context) => {
		if (project !== card.project) await write?.edit({ id, title, text, project }, ctx);
		await write?.start({ id, workflow }, ctx);
	};

	const [deleting, setDeleting] = useState(false);

	return (
		<article
			aria-label={title}
			className={styles.card}
			draggable={!narrow && write !== undefined}
			onDragStart={(event) => {
				event.dataTransfer.setData(DRAGGED, id);
				event.dataTransfer.effectAllowed = "move";
			}}
			onDrop={drop}
		>
			<div className={styles.cardHead}>
				<button className={styles.cardTitle} type="button" onClick={edit}>
					{title}
				</button>
				{write === undefined ? null : (
					<CardMenu card={card} write={write} action={action} edit={edit} remove={() => setDeleting(true)} />
				)}
			</div>
			{deleting && write !== undefined ? (
				<ConfirmSheet
					title={t("removeCardTitle")}
					text={t(acts.busy ? "removeCardBusy" : "removeCardText")}
					act={t("remove")}
					onConfirm={(ctx) => write.remove({ id }, ctx)}
					onClose={() => setDeleting(false)}
				/>
			) : null}
			{text === "" || column === "done" ? null : (
				// The card shows few lines, and none of them blank.
				<p className={styles.cardText}>{text.replaceAll(/\n\s*\n/g, "\n")}</p>
			)}
			<CardRun card={card} run={run} />
			<Failure action={action} />
			<div className={styles.cardFoot}>
				<Text className={styles.project}>{project ?? ""}</Text>
				{write === undefined ? null : (
					<span className={styles.acts}>
						{acts.start ? (
							<StartButton action={action} project={card.project} start={start} write={write}>
								{t(run === undefined ? "start" : "startAgain")}
							</StartButton>
						) : null}
						{acts.end ? (
							<Button
								density="compact"
								hierarchy="primary"
								pending={action.pending}
								onClick={() => void action.run((ctx) => write.move({ id, column: "done" }, ctx))}
							>
								{t("done")}
							</Button>
						) : null}
						{acts.land ? (
							<Button
								density="compact"
								hierarchy={run?.short === undefined && run?.lands === undefined ? "primary" : "secondary"}
								pending={action.pending}
								onClick={() => void action.run((ctx) => write.land({ id }, ctx))}
							>
								{t(run?.lands === undefined ? "land" : "landAgain")}
							</Button>
						) : null}
					</span>
				)}
			</div>
		</article>
	);
}

/** How the run of a card goes, then the landing of its branch, and why the last start started nothing. */
function CardRun({ card, run }: { readonly card: Card; readonly run: RunRow | undefined }) {
	const { t } = useMessages(messages);
	const land = run && landOf(run);

	return (
		<>
			{card.starting ? <Text className={styles.project}>{t("starting")}</Text> : null}
			{run === undefined || (card.column === "done" && land !== undefined) ? null : <RunLine run={run} />}
			{run === undefined || land === undefined ? null : <LandLine land={land} run={run} />}
			{card.refused === undefined || card.column === "done" ? null : <ErrorLine text={card.refused} />}
		</>
	);
}

/** The run of a card, live. A press opens its page. */
function RunLine({ run }: { readonly run: RunRow }) {
	const { t } = useMessages(messages);
	const words = useWords();
	const href = useRunHref("board");
	const isGood = run.state === "completed" && run.short === undefined;
	const says = isGood ? undefined : run.state === "running" ? run.phase : run.says;

	return (
		<a className={styles.runLine} draggable={false} href={href({ key: run.key })}>
			<State run={run} />
			<span className={styles.runTime}>
				{/* The question needs the width. */}
				{run.state === "waiting" ? null : (
					<>
						{t("workflow", run.workflow)} · <Time span={run} />
					</>
				)}
			</span>
			<ChevronRightIcon />
			{says === undefined ? null : (
				<span className={styles.runSays}>
					<Count run={run} />
					{firstLine(words(says))}
				</span>
			)}
		</a>
	);
}

/** How the landing of a card goes. When it is not only on main, the sentence that says what to do next. */
function LandLine({ land, run }: { readonly land: RunRow; readonly run: RunRow }) {
	const { t } = useMessages(messages);
	const words = useWords();
	const href = useRunHref("board");
	const { word, warns, says } = landingOf(land, run);

	return (
		<div className={styles.landLine} data-warns={warns ? "" : undefined}>
			<a draggable={false} href={href({ key: land.key })}>
				{t(word)}
			</a>
			{land.state === "waiting" || land.waitsFor !== undefined ? <State run={land} /> : null}
			{says === undefined ? null : (
				<p className={styles.landText}>
					<Count run={land} />
					<Linked text={words(says)} />
				</p>
			)}
		</div>
	);
}

/** Plain words, whose addresses are links, as the one of a pull request. */
function Linked({ text }: { readonly text: string }) {
	return plain(text)
		.split(/(https?:\/\/\S*[^\s.,;:)])/)
		.map((piece, index) =>
			// The pattern puts each address at an odd place.
			index % 2 === 0 ? (
				piece
			) : (
				<a key={index} href={piece} rel="noreferrer" target="_blank">
					{piece}
				</a>
			),
		);
}

function CardMenu({
	card: { id, title, column },
	write,
	action,
	edit,
	remove,
}: {
	readonly card: Card;
	readonly write: Write;
	readonly action: Action;
	edit(): void;
	remove(): void;
}) {
	const { t } = useMessages(messages);
	const popup = usePopup();

	return (
		<Menu.Root popup={popup}>
			<Menu.Trigger render={<IconButton aria-label={t("cardMenu", title)} />}>
				<MoreHorizIcon />
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner align="end" sideOffset={4}>
					<Menu.Popup>
						<Menu.Item icon={<EditIcon />} onClick={edit}>
							{t("editCard")}
						</Menu.Item>
						<Menu.Group>
							<Menu.GroupLabel>{t("moveTo")}</Menu.GroupLabel>
							{COLUMNS.filter((each) => each !== column).map((each) => (
								<Menu.Item
									key={each}
									icon={<SubdirectoryArrowRightIcon />}
									onClick={() => void action.run((ctx) => write.move({ id, column: each }, ctx))}
								>
									{t(WORDS[each])}
								</Menu.Item>
							))}
						</Menu.Group>
						<Menu.Separator />
						<Menu.Item icon={<DeleteIcon />} onClick={remove}>
							{t("remove")}
						</Menu.Item>
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
}

/** A new card goes to `project`, unless the person picks another one. */
function CardForm({
	card,
	project: first,
	projects,
	write,
	close,
}: {
	readonly card: Card | undefined;
	readonly project: WorkspaceId | undefined;
	readonly projects: Projects;
	readonly write: Write;
	close(): void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(write);
	const runs = useRuns();
	const [draft, setDraft] = useState<Draft>({
		title: card?.title ?? "",
		text: card?.text ?? "",
		project: card === undefined ? undefined : (card.project ?? null),
	});
	const title = draft.title.trim();
	const project = draft.project === undefined ? (first ?? projects[0]?.project ?? null) : draft.project;
	const run = runs?.find(({ key }) => key === card?.run);
	const canStart = card !== undefined && actsOf(card, runs).start;

	const save = async (project: WorkspaceId | null, ctx: Context) => {
		const next = { title, text: draft.text, ...(project === null ? {} : { project }) };

		await (card === undefined ? write.add(next, ctx) : write.edit({ id: card.id, ...next }, ctx));
	};

	const submit = async () => {
		if (title !== "" && (await action.run((ctx) => save(project, ctx))).kind === "done") close();
	};

	return (
		<Form onFormSubmit={() => void submit()}>
			<div className={form.form}>
				{card === undefined ? null : <CardRun card={card} run={run} />}
				<Field.Root>
					<Field.Label>{t("cardTitle")}</Field.Label>
					<Input
						autoFocus
						maxLength={CARD_CHARS.title}
						value={draft.title}
						onChange={(event) => setDraft({ ...draft, title: event.currentTarget.value })}
					/>
				</Field.Root>
				<Field.Root>
					<Field.Label>{t("cardText")}</Field.Label>
					<TextArea
						maxLength={CARD_CHARS.text}
						rows={8}
						value={draft.text}
						onValueChange={(text) => setDraft({ ...draft, text })}
					/>
					<Field.Description>{t("cardTextHint")}</Field.Description>
				</Field.Root>
				<ProjectChoice
					optional
					projects={projects}
					value={project}
					onChange={(next) => setDraft((now) => ({ ...now, project: next }))}
				/>
				<Failure action={action} />
				<div className={form.formEnd}>
					<Button hierarchy="tertiary" onClick={close}>
						{t("cancel")}
					</Button>
					<Button
						disabled={title === ""}
						hierarchy={canStart ? "secondary" : "primary"}
						pending={action.pending}
						type="submit"
					>
						{t(card === undefined ? "add" : "save")}
					</Button>
					{canStart ? (
						<StartButton
							primary
							action={action}
							disabled={title === ""}
							project={project ?? undefined}
							start={async (workflow, project, ctx) => {
								await save(project, ctx);
								await write.start({ id: card.id, workflow }, ctx);
								close();
							}}
							write={write}
						>
							{t(run === undefined ? "start" : "startAgain")}
						</StartButton>
					) : null}
				</div>
			</div>
		</Form>
	);
}
