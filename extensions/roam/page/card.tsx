// One card of the board: its text, how its run goes, what a person can do with it, and the form that writes it.
import { Button, Field, Form, IconButton, Input, Text, TextArea } from "@earendil-works/elanor-react";
import type { Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ChevronRightIcon,
	ConfirmSheet,
	DeleteIcon,
	EditIcon,
	ErrorLine,
	Menu,
	MoreHorizIcon,
	SubdirectoryArrowRightIcon,
	type ThingViewProps,
	useAction,
	useMessages,
	useNarrowViewport,
	usePopup,
} from "@earendil-works/pi-roam/v1/web";
import { type DragEvent, useId, useState } from "react";
import { goesOn } from "../../../packages/workflows/outcome.ts";
import { type BoardKind, type Card, CARD_CHARS, COLUMNS, type RunRow } from "../contract.ts";
import { messages } from "../messages.ts";
import { holderOf, useChatHref, useNow } from "./needs.tsx";
import { canLand, landingOf, landOf, nowOf, type Projects, type RunSpot, useRunHref, useRuns } from "./pages.ts";
import { Count, State, Time, useWords } from "./run-view.tsx";
import { Failure, ProjectChoice, StartButton } from "./start.tsx";
import { firstLine, plain } from "./words.ts";
import styles from "./board.module.css";
import form from "./start.module.css";

export const BOARD_READ = ["cards"] as const;

export type BoardProps = ThingViewProps<typeof BoardKind, typeof BOARD_READ, RunSpot | undefined>;

export type Write = NonNullable<BoardProps["held"]["can"]["write"]>;

type Draft = {
	readonly title: string;
	readonly text: string;
	/** Null when the card has none, and undefined until the person chooses. */
	readonly project: WorkspaceId | null | undefined;
	readonly goal: string;
};

type Action = ReturnType<typeof useAction>;

/** The words of the columns. */
export const WORDS = { todo: "toDo", doing: "doing", review: "toReview", done: "done" } as const;

/** The type of what a card carries while a person drags it. */
export const DRAGGED = "application/x-thermoloop-card";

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

export function CardView({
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
	const { id, column, title, text, goal } = card;

	const start = async (workflow: string, project: WorkspaceId, ctx: Context) => {
		if (project !== card.project)
			await write?.edit({ id, title, text, project, ...(goal === undefined ? {} : { goal }) }, ctx);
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
			<NoteLine card={card} run={run} />
			<Failure action={action} />
			<div className={styles.cardFoot}>
				<Text className={styles.project}>{[project, goal].filter((name) => name !== undefined).join(" · ")}</Text>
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
			{run === undefined || (card.column === "done" && land !== undefined) ? null : <RunLine card={card} run={run} />}
			{run === undefined || land === undefined ? null : <LandLine land={land} run={run} />}
			{card.refused === undefined || card.column === "done" ? null : <ErrorLine text={card.refused} />}
		</>
	);
}

/** What a chat says on a card, which opens that chat. Before it says something, that it has the end of the run first. */
function NoteLine({ card, run }: { readonly card: Card; readonly run: RunRow | undefined }) {
	const { t } = useMessages(messages);
	const href = useChatHref();
	const now = useNow();
	const { note } = card;

	if (note !== undefined) {
		return (
			<a
				className={styles.note}
				data-asks={note.asks === true ? "" : undefined}
				draggable={false}
				href={href(note.from)}
			>
				{note.text}
			</a>
		);
	}

	return run?.chat !== undefined && run.held !== true && holderOf(card, run, now) === "chat" ? (
		<a className={styles.note} draggable={false} href={href(run.chat)}>
			{t("chatLooks")}
		</a>
	) : null;
}

/** The run of a card, live. A press opens its page. */
function RunLine({ card, run }: { readonly card: Card; readonly run: RunRow }) {
	const { t } = useMessages(messages);
	const words = useWords();
	const href = useRunHref("board");
	const now = useNow();
	const isGood = run.state === "completed" && run.short === undefined;
	const says = isGood ? undefined : run.state === "running" ? run.phase : run.says;

	return (
		<a className={styles.runLine} draggable={false} href={href({ key: run.key })}>
			<State calm={!isGood && holderOf(card, run, now) === "chat"} run={run} />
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
export function CardForm({
	card,
	project: first,
	projects,
	goals,
	write,
	close,
}: {
	readonly card: Card | undefined;
	readonly project: WorkspaceId | undefined;
	readonly projects: Projects;
	/** The goals of the other cards, to choose from. */
	readonly goals: readonly string[];
	readonly write: Write;
	close(): void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(write);
	const runs = useRuns();
	const list = useId();

	const [draft, setDraft] = useState<Draft>({
		title: card?.title ?? "",
		text: card?.text ?? "",
		project: card === undefined ? undefined : (card.project ?? null),
		goal: card?.goal ?? "",
	});

	const goal = draft.goal.trim();

	const title = draft.title.trim();
	const project = draft.project === undefined ? (first ?? projects[0]?.project ?? null) : draft.project;
	const run = runs?.find(({ key }) => key === card?.run);
	const canStart = card !== undefined && actsOf(card, runs).start;

	const save = async (project: WorkspaceId | null, ctx: Context) => {
		const next = {
			title,
			text: draft.text,
			...(project === null ? {} : { project }),
			...(goal === "" ? {} : { goal }),
		};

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
				<Field.Root>
					<Field.Label>{t("cardGoal")}</Field.Label>
					<Input
						list={list}
						maxLength={CARD_CHARS.goal}
						value={draft.goal}
						onChange={(event) => setDraft({ ...draft, goal: event.currentTarget.value })}
					/>
					<datalist id={list}>
						{goals.map((each) => (
							<option key={each} value={each} />
						))}
					</datalist>
					<Field.Description>{t("cardGoalHint")}</Field.Description>
				</Field.Root>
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
