// The pages of the runs: the list of all of them, and one run with nothing else. The same view of a run opens beside a
// chat. An agent of the run opens beside its steps, or in their place where there is no room.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Heading, IconButton, Text } from "@earendil-works/elanor-react";
import { type EpochMs, PI_WORKSPACE, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import {
	AddIcon,
	ArrowBackIcon,
	CloseIcon,
	ConfirmPopover,
	DescriptionIcon,
	ErrorLine,
	OpenInFullIcon,
	SheetFrame,
	SmartToyIcon,
	type ThingViewProps,
	useAction,
	useHeld,
	useMessages,
	useMessageText,
	useRegistry,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	type SessionPart,
	SessionParts,
	type SessionSide,
	SessionSideProvider,
	type SidePartProps,
	type SideTabNameProps,
	Transcript,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import type { RunView } from "../workflows/verbs.ts";
import { goesOn, type RunLine, type RunRow, Runs, type RunsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { Empty, PageHead } from "./page-parts.tsx";
import {
	canLand,
	landingOf,
	landOf,
	nowOf,
	placeName,
	type Projects,
	type RunSpot,
	useProjects,
	useRunHref,
	useRuns,
} from "./pages.ts";
import { QuestionForm } from "./question-form.tsx";
import { Agents, type Folds, NO_FOLDS, Tree } from "./run-tree.tsx";
import {
	Bar,
	Count,
	firstLine,
	Fold,
	LandChip,
	Outcome,
	type Plain,
	State,
	Time,
	Unread,
	useRead,
	useShown,
	useWords,
} from "./run-view.tsx";
import { RunForm } from "./start.tsx";
import styles from "./run.module.css";

const NO_READ = [] as const;
const NAME = ["name"] as const;

export const RUNS_READ = ["runs"] as const;

type RunsProps = ThingViewProps<typeof RunsKind, typeof RUNS_READ, RunSpot | undefined>;

export function RunsScreen({ held, route }: RunsProps) {
	const { runs } = held.data;

	return route.value === undefined ? (
		<RunList runs={runs} write={held.can.write} open={(key) => route.go({ key })} />
	) : (
		<RunScreen spot={route.value} route={route} from="runs" />
	);
}

/** A run on the page `from`, which has the list of the runs or the board, with the way back to it. */
export function RunScreen({
	spot,
	route,
	from,
}: {
	readonly spot: RunSpot;
	readonly route: RunsProps["route"];
	readonly from: "runs" | "board";
}) {
	const { t } = useMessages(messages);

	return (
		<RunPage
			spot={spot}
			go={route.go}
			gone={() => route.replace(undefined)}
			before={
				<Button
					className={styles.back}
					density="compact"
					hierarchy="tertiary"
					iconStart={<ArrowBackIcon />}
					onClick={() => route.go(undefined)}
				>
					{t(from)}
				</Button>
			}
		/>
	);
}

/** A run beside the chat that started it. */
export function RunPane({ route }: SidePartProps<RunSpot>) {
	const { t } = useMessages(messages);
	const href = useRunHref();

	return (
		<RunPage
			pane
			spot={route.value}
			go={route.go}
			after={
				<IconButton
					aria-label={t("openRun")}
					nativeButton={false}
					render={<a href={href(route.value)} title={t("openRun")} />}
				>
					<OpenInFullIcon />
				</IconButton>
			}
		/>
	);
}

export function RunPaneName({ value, onName }: SideTabNameProps<RunSpot>) {
	const { t } = useMessages(messages);
	const title = useRuns()?.find(({ key }) => key === value.key)?.title;
	const name = title && t("workflow", title);

	useEffect(() => onName(name), [name, onName]);

	return null;
}

const GROUPS = [
	{ word: "groupWaiting", has: (run: RunRow) => nowOf(run).state === "waiting" },
	{ word: "groupRunning", has: (run: RunRow) => nowOf(run).state === "running" },
	{ word: "groupEnded", has: (run: RunRow) => !goesOn(nowOf(run)) },
] as const;

function RunList({
	runs,
	write,
	open,
}: {
	readonly runs: readonly RunRow[];
	readonly write: RunsProps["held"]["can"]["write"];
	open(key: string): void;
}) {
	const { t } = useMessages(messages);
	const projects = useProjects();
	const sheet = useSheet();

	const newRun =
		write === undefined ? null : (
			<Button iconStart={<AddIcon />} onClick={() => sheet.open("run")}>
				{t("newRun")}
			</Button>
		);

	return (
		<div className={styles.column}>
			<PageHead title={t("runs")} act={newRun} />
			{runs.length === 0 ? <Empty title={t("noRuns")} text={t("noRunsText")} act={newRun} /> : null}
			{GROUPS.map(({ word, has }) => {
				const rows = runs.filter(has);

				return rows.length === 0 ? null : (
					<section key={word}>
						<Heading className={styles.groupTitle} level={2} size={6}>
							{t(word)} <span className={styles.count}>{rows.length}</span>
						</Heading>
						<ul className={styles.rows}>
							{rows.map((run) => (
								<Row key={run.key} run={run} projects={projects} />
							))}
						</ul>
					</section>
				);
			})}
			{sheet.isOpen("run") && write !== undefined ? (
				<SheetFrame title={t("newRun")} onClose={sheet.close}>
					<RunForm write={write} open={open} close={sheet.close} />
				</SheetFrame>
			) : null}
		</div>
	);
}

function Row({ run, projects }: { readonly run: RunRow; readonly projects: Projects }) {
	const { t } = useMessages(messages);
	const href = useRunHref();
	const now = nowOf(run);
	const land = landOf(run);

	return (
		<li>
			<a className={styles.row} href={href({ key: run.key })}>
				<span className={styles.rowText}>
					<span className={styles.rowTitle}>{t("workflow", run.title)}</span>
					<span className={styles.rowLine}>
						<Count run={now} />
						{placeName(projects, run)} · {t("workflow", now.workflow)}
						{now.state === "running" && now.phase !== undefined ? ` · ${now.phase}` : null}
					</span>
					{now.state === "waiting" && now.says !== undefined ? (
						<span className={styles.rowSays}>{firstLine(now.says)}</span>
					) : null}
				</span>
				<State run={now} />
				{land === undefined || land === now ? null : <LandChip {...landingOf(land, run)} />}
				<span className={styles.rowTime}>
					{goesOn(now) ? (
						<Time span={now} />
					) : (
						// SAFETY: a time in milliseconds.
						<TimeAgo at={(now.endedAt ?? now.startedAt) as EpochMs} />
					)}
				</span>
			</a>
		</li>
	);
}

type RunPageProps = {
	/** Whether it stands in a pane, which has no space around it. */
	readonly pane?: boolean;
	readonly spot: RunSpot;
	go(spot: RunSpot): void;
	/** After the run was deleted. */
	readonly gone?: (() => void) | undefined;
	readonly before?: ReactNode;
	readonly after?: ReactNode;
};

/** The page of a run, or of a land, which leads back to its run. */
function RunPage({ spot: { key, agent, file }, go, gone, pane = false, before, after }: RunPageProps) {
	const { t } = useMessages(messages);
	const hold = useHeld(Runs, { workspace: PI_WORKSPACE }, NO_READ);
	const runs = useRuns();
	const run = runs?.find((each) => each.key === key || each.lands?.some((land) => land.key === key));
	const line = run?.key === key ? run : run?.lands?.find((land) => land.key === key);

	const agents = useMemo(
		() => ({ shown: agent, open: (conversation: ConversationKey) => go({ key, agent: conversation }) }),
		[agent, go, key],
	);

	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;

	if (hold.kind === "unavailable") return <Text>{t("runHidden")}</Text>;

	if (hold.kind === "loading" || runs === undefined) return <Text>{t("runLoading")}</Text>;

	return (
		<div className={styles.frame} data-pane={pane ? "" : undefined}>
			<div className={styles.split} data-beside={agent === undefined && file === undefined ? undefined : ""}>
				<div className={styles.run}>
					<div className={styles.column}>
						{run === undefined || run === line ? (
							before
						) : (
							<Button
								className={styles.back}
								density="compact"
								hierarchy="tertiary"
								iconStart={<ArrowBackIcon />}
								onClick={() => go({ key: run.key })}
							>
								{t("backToRun")}
							</Button>
						)}
						{run === undefined || line === undefined ? (
							<Text>{t("runGone")}</Text>
						) : (
							<Agents value={agents}>
								<Run
									key={key}
									runs={hold.held.plain}
									run={run}
									line={line}
									file={file}
									go={go}
									gone={gone}
									after={after}
								/>
							</Agents>
						)}
					</div>
				</div>
				{agent === undefined || line === undefined ? null : (
					<Agent key={agent} session={line.session} conversation={agent} close={() => go({ key })} />
				)}
				{file === undefined || line === undefined ? null : (
					<File key={file} runs={hold.held.plain} run={key} path={file} close={() => go({ key })} />
				)}
			</div>
		</div>
	);
}

/** `line` is what the page shows: the run itself, or one of its lands. */
function Run({
	runs,
	run: row,
	line,
	file,
	go,
	gone,
	after,
}: {
	readonly runs: Plain;
	readonly run: RunRow;
	readonly line: RunLine;
	/** The file of its change that shows beside it. */
	readonly file: string | undefined;
	readonly after: ReactNode;
} & Pick<RunPageProps, "go" | "gone">) {
	const { t } = useMessages(messages);
	const { key } = line;
	const shown = useShown(runs, key, `${line.state}/${line.phase}`);
	const projects = useProjects();
	const folds = useState<Folds>(NO_FOLDS);

	if (shown.kind !== "ready") return <Unread shown={shown} />;
	const { run } = shown.detail;

	return (
		<>
			<div className={styles.head}>
				<Heading level={1} size={4}>
					{t("workflow", run.title)}
				</Heading>
				<div className={styles.facts}>
					<State run={line} />
					<Text className={styles.fact}>
						<Count run={run} />
						{placeName(projects, row)} · {t("workflow", run.workflow)} · <Time span={run} />
					</Text>
					<span className={styles.acts}>
						{goesOn(run) ? (
							<ConfirmPopover
								trigger={
									<Button density="compact" hierarchy="tertiary" semantic="negative">
										{t("stop")}
									</Button>
								}
								title={t("stopTitle")}
								text={t("stopText")}
								act={t("stop")}
								onConfirm={async (ctx) => {
									await runs.stop({ key }, ctx);
								}}
							/>
						) : line === row && !goesOn(nowOf(row)) ? (
							<ConfirmPopover
								trigger={
									<Button density="compact" hierarchy="tertiary" semantic="negative">
										{t("remove")}
									</Button>
								}
								title={t("removeTitle")}
								text={t("removeText")}
								act={t("remove")}
								onConfirm={async (ctx) => {
									await runs.remove({ key }, ctx);
									gone?.();
								}}
							/>
						) : null}
						{after}
					</span>
				</div>
				<Bar run={run} />
			</div>
			{line !== row || row.branch === undefined ? null : (
				<Change runs={runs} run={row} branch={row.branch} file={file} go={go} />
			)}
			{run.question === undefined ? null : (
				<Question key={run.question.id} runs={runs} run={key} question={run.question} title={t("asks")} />
			)}
			{run.error === undefined && run.result === undefined ? null : (
				<Block title={t(run.error === undefined ? "result" : "why")}>
					<Outcome run={run} />
				</Block>
			)}
			<Fold icon={<DescriptionIcon />} title={t("asked")}>
				<Asked runs={runs} run={key} />
			</Fold>
			<Block title={t("steps")}>
				<Tree runs={runs} detail={shown.detail} folds={folds} />
			</Block>
		</>
	);
}

function Block({ title, children }: { readonly title: string; readonly children: ReactNode }) {
	return (
		<section className={styles.block}>
			<Heading className={styles.blockTitle} level={2} size={6}>
				{title}
			</Heading>
			{children}
		</section>
	);
}

/** What a conventional commit has before its subject, such as `feat(board): `. */
const COMMIT_TYPE = /^(?:build|chore|ci|docs|feat|fix|perf|refactor|style|test)(?:\([^)]*\))?!?:\s*/;

/** What the run changed, above how its branch landed or can land. */
function Change({
	runs,
	run,
	branch,
	file,
	go,
}: {
	readonly runs: Plain;
	readonly run: RunRow;
	readonly branch: string;
	/** The file that shows beside the run. */
	readonly file: string | undefined;
} & Pick<RunPageProps, "go">) {
	const { t } = useMessages(messages);
	const { key, lands = [] } = run;
	const answer = useRead(
		runs,
		(ctx) => runs.change({ key }, ctx),
		lands.filter((land) => !goesOn(land)).length,
		({ kind }) => kind === "away",
	);
	const change = answer?.kind === "failed" ? undefined : answer?.value;
	const isRead = change?.kind === "change";

	return (
		<Block title={t("change")}>
			{answer === undefined ? <Text>{t("changeLoading")}</Text> : null}
			{answer?.kind === "failed" ? <ErrorLine text={answer.error} /> : null}
			{change?.kind === "away" ? <Text>{t("changeAway", change.machine)}</Text> : null}
			{change?.kind === "gone" ? <Text>{t("changeGone")}</Text> : null}
			{isRead ? (
				<>
					{change.title === "" ? null : (
						<Text>
							<strong>{change.title.replace(COMMIT_TYPE, "")}</strong>
						</Text>
					)}
					{change.text === "" ? null : <Markdown text={change.text} />}
					{change.files.length === 0 ? <Text>{t("noFiles")}</Text> : null}
					<ul className={styles.rows}>
						{change.files.map(({ path, previous, added, removed, binary }) => (
							<li key={path}>
								<button
									className={styles.file}
									type="button"
									aria-current={path === file ? "true" : undefined}
									onClick={() => go({ key, file: path })}
								>
									<span className={styles.path}>{previous === undefined ? path : `${previous} → ${path}`}</span>
									<span className={styles.lines}>{binary ? t("binary") : t("lines", added, removed)}</span>
								</button>
							</li>
						))}
					</ul>
				</>
			) : null}
			<Landing runs={runs} run={run} branch={branch} pull={isRead ? change.pull : undefined} go={go} />
		</Block>
	);
}

/** The branch that the run left, with the button that lands it, or how the last landing goes or ended. */
function Landing({
	runs,
	run,
	branch,
	pull,
	go,
}: {
	readonly runs: Plain;
	readonly run: RunRow;
	readonly branch: string;
	readonly pull: string | undefined;
} & Pick<RunPageProps, "go">) {
	const { t } = useMessages(messages);
	const words = useWords();
	const action = useAction(runs);
	const { key, landed = false } = run;
	const land = landOf(run);
	const landing = land && landingOf(land, run);
	const isOn = land !== undefined && goesOn(land);
	const link = land?.pull ?? pull;

	return (
		<>
			<div className={styles.facts}>
				<Text className={styles.fact}>
					{branch}
					{isOn && land.phase !== undefined ? (
						<>
							{" · "}
							<Count run={land} />
							{land.phase}
						</>
					) : null}
				</Text>
				{landing !== undefined ? <LandChip {...landing} /> : landed ? <LandChip word="landed" warns={false} /> : null}
				{isOn && (land.state === "waiting" || land.waitsFor !== undefined) ? <State run={land} /> : null}
				{link === undefined ? null : (
					<a className={styles.link} href={link} rel="noreferrer" target="_blank">
						{t("pull")}
					</a>
				)}
				{!canLand(run) ? null : (
					<Button
						density="compact"
						hierarchy={run.short === undefined && land === undefined ? "primary" : "secondary"}
						pending={action.pending}
						onClick={() => void action.run((ctx) => runs.land({ key }, ctx))}
					>
						{t(land === undefined ? "land" : "landAgain")}
					</Button>
				)}
				{land === undefined ? null : (
					<Button density="compact" hierarchy="tertiary" onClick={() => go({ key: land.key })}>
						{t("landOpen")}
					</Button>
				)}
			</div>
			{isOn || landing?.says === undefined ? null : <Markdown text={words(landing.says)} breaks />}
			{land?.state === "waiting" ? <LandQuestion runs={runs} land={land} /> : null}
			{action.error === undefined ? null : <ErrorLine text={action.error} />}
		</>
	);
}

function LandQuestion({ runs, land }: { readonly runs: Plain; readonly land: RunLine }) {
	const { t } = useMessages(messages);
	const shown = useShown(runs, land.key, land.state);
	const question = shown.kind === "ready" ? shown.detail.run.question : undefined;

	return question === undefined ? null : (
		<Question key={question.id} runs={runs} run={land.key} question={question} title={t("landAsks")} />
	);
}

/** The open question, with its answer right there. */
function Question({
	runs,
	run,
	question: { id, text },
	title,
}: {
	readonly runs: Plain;
	readonly run: string;
	readonly question: NonNullable<RunView["question"]>;
	readonly title: string;
}) {
	const action = useAction(runs);
	const [draft, setDraft] = useState<{ text: string }>();
	const { t } = useMessages(messages);

	return (
		<section className={styles.question}>
			<Heading className={styles.blockTitle} level={2} size={6}>
				{title}
			</Heading>
			<QuestionForm
				input={{ run, question: id, text }}
				compact={false}
				status="open"
				draft={draft}
				setDraft={setDraft}
				canAnswer
				answer={async ({ text }) => {
					await action.run((ctx) => runs.answer({ key: run, question: id, text }, ctx));
				}}
				decline={async () => {
					await action.run((ctx) => runs.decline({ key: run, question: id }, ctx));
				}}
				pending={action.pending}
				failed={action.error !== undefined}
				refreshing={false}
			/>
		</section>
	);
}

/** What the run was asked, read once it shows. */
function Asked({ runs, run }: { readonly runs: Plain; readonly run: string }) {
	const { t } = useMessages(messages);
	const answer = useRead(runs, (ctx) => runs.asked({ key: run }, ctx), run);

	if (answer === undefined) return <Text>{t("runLoading")}</Text>;

	if (answer.kind === "failed") return <ErrorLine text={answer.error} />;

	return answer.value === "" ? <Text>{t("askedNothing")}</Text> : <Markdown text={answer.value} breaks />;
}

/** What stands beside a run, or in its place where there is no room: its name, the way back, and `children`. */
function Beside({
	icon,
	title,
	close,
	inner,
	children,
}: {
	readonly icon: ReactNode;
	readonly title: string;
	close(): void;
	/** Goes back from what opened in its place. */
	readonly inner?: (() => void) | undefined;
	readonly children: ReactNode;
}) {
	const { t } = useMessages(messages);

	return (
		<section className={styles.beside}>
			<header className={styles.besideHead}>
				<IconButton
					aria-label={t(inner === undefined ? "backToRun" : "backToAgent")}
					className={inner === undefined ? styles.besideBack : undefined}
					onClick={inner ?? close}
				>
					<ArrowBackIcon />
				</IconButton>
				{icon}
				<Heading className={styles.besideName} level={2} size={6}>
					{title}
				</Heading>
				<IconButton aria-label={t("backToRun")} className={styles.besideClose} onClick={close}>
					<CloseIcon />
				</IconButton>
			</header>
			{children}
		</section>
	);
}

/** The changes of one file of a run. */
function File({
	runs,
	run,
	path,
	close,
}: {
	readonly runs: Plain;
	readonly run: string;
	readonly path: string;
	close(): void;
}) {
	const { t } = useMessages(messages);
	const answer = useRead(runs, (ctx) => runs.patch({ key: run, path }, ctx), path);

	return (
		<Beside icon={<DescriptionIcon />} title={path} close={close}>
			<div className={styles.opened}>
				{answer === undefined ? (
					<Text className={styles.note}>{t("fileLoading")}</Text>
				) : answer.kind === "failed" ? (
					<ErrorLine text={answer.error} />
				) : answer.value.binary ? (
					<Text className={styles.note}>{t("fileBinary")}</Text>
				) : (
					<>
						{answer.value.cut ? <Text className={styles.note}>{t("fileCut")}</Text> : null}
						<Patch text={answer.value.text} />
					</>
				)}
			</div>
		</Beside>
	);
}

/** A diff as Git writes it, its added and removed lines on their colours. */
function Patch({ text }: { readonly text: string }) {
	const lines = useMemo(() => linesOf(text), [text]);

	return (
		<pre className={styles.patch}>
			{lines.map(({ text, change }, at) => (
				<span key={at} className={styles.patchLine} data-change={change}>
					{`${text}\n`}
				</span>
			))}
		</pre>
	);
}

/** The lines of a diff. The names of the files, above the first `@@`, start with the same signs and are no change. */
function linesOf(patch: string): { readonly text: string; readonly change?: "add" | "remove" }[] {
	let inHunk = false;

	return patch
		.replace(/\n$/, "")
		.split("\n")
		.map((text) => {
			if (text.startsWith("@@")) inHunk = true;
			else if (text.startsWith("diff ")) inHunk = false;

			if (inHunk && text.startsWith("+")) return { text, change: "add" };

			return inHunk && text.startsWith("-") ? { text, change: "remove" } : { text };
		});
}

type Opened = { readonly part: string; readonly piece: readonly string[] };

/**
 * What one agent did and does: its transcript alone. What the transcript opens beside itself, as the steps of its work,
 * opens here in its place, with the session of the run and not the one of a chat around it. The name of an agent has a
 * number that makes it the only one.
 */
function Agent({
	session,
	conversation,
	close,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	close(): void;
}) {
	const text = useMessageText();
	const parts = useRegistry(SessionParts);
	const choice = useHeld(ConversationChoice, { session, conversation }, NAME);
	const name = choice.kind === "ready" ? choice.held.data.name : null;
	const [opened, setOpened] = useState<Opened>();
	const shown = sideOf(parts, opened?.part);

	const side = useMemo(
		(): SessionSide => ({
			area: `thermoloop:${session}:${conversation}`,
			open: (token: { readonly part: string } | string, value?: unknown) => {
				if (typeof token === "string") return;
				const part = sideOf(parts, token.part);

				if (part !== undefined) setOpened({ part: part.part, piece: part.pieceOf(value) });
			},
		}),
		[session, conversation, parts],
	);

	return (
		<Beside
			icon={<SmartToyIcon />}
			title={`${name?.replace(/ \d+$/, "") ?? ""}${shown === undefined ? "" : ` · ${text(shown.title)}`}`}
			close={close}
			inner={shown === undefined ? undefined : () => setOpened(undefined)}
		>
			<SessionSideProvider value={side}>
				<div className={styles.transcript} hidden={shown !== undefined}>
					<Transcript session={session} conversation={conversation} />
				</div>
				{shown === undefined || opened === undefined ? null : (
					<div className={styles.opened}>
						<shown.component
							session={session}
							conversation={conversation}
							piece={opened.piece}
							onPiece={(piece) => setOpened({ part: shown.part, piece })}
						/>
					</div>
				)}
			</SessionSideProvider>
		</Beside>
	);
}

function sideOf(parts: readonly SessionPart[] | undefined, name: string | undefined) {
	return parts?.find((part): part is SessionPart & { slot: "side" } => part.slot === "side" && part.part === name);
}
