// The view of a run in its session and in the chat that started it, live: how it is and what came out, then its phases.
// The phase that works now is open, and each other one is one line, which opens. Its data is the verb `show`, held at
// the session that shows it.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import {
	Button,
	Chip,
	Heading,
	Link,
	Message,
	ProgressiveDisclosure,
	Stack,
	Text,
	Ticker,
} from "@earendil-works/elanor-react";
import { isChordError, type SessionId, withAbortSignal, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	CheckIcon,
	ChevronRightIcon,
	CloseIcon,
	ConfirmPopover,
	ErrorLine,
	ExpandLessIcon,
	ExpandMoreIcon,
	MoreHorizIcon,
	type PlainAccess,
	SmartToyIcon,
	StepsIcon,
	TerminalIcon,
	useAction,
	useHeld,
	useLinks,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import {
	type EntryRendererProps,
	OpenConversationProvider,
	useOpenConversation,
	WorkingMark,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { Fragment, type ReactNode, useEffect, useEffectEvent, useState } from "react";
import type { RunDetail, RunView, StepView } from "../workflows/verbs.ts";
import { type Headline, reportOf, Runs } from "./contract.ts";
import { messages } from "./messages.ts";

/** How long a `show` of a running run waits for its end or its question. A change of phase shows after it. */
const WAIT_MS = 5_000;
/** How long the view waits before it reads a run that waits for an answer again, or after a failed read. */
const POLL_MS = 5_000;

const NO_READ = [] as const;

type Shown =
	| { readonly kind: "loading" }
	| { readonly kind: "failed" }
	| { readonly kind: "gone" }
	| { readonly kind: "ready"; readonly detail: RunDetail };

type Plain = PlainAccess<typeof Runs>;

type Span = { readonly startedAt: number; readonly endedAt?: number | undefined };

/** What a chat shows of a message about a run. */
export function NewsEntryView({ entry }: EntryRendererProps<Headline>) {
	const { t } = useMessages(messages);
	const { title, what } = entry.data;

	return <Text>{t(what === "end" ? "newsEnd" : "newsQuestion", title)}</Text>;
}

/** The entry of a run in the transcript. */
export function RunEntryView({ entry, session }: EntryRendererProps<{ key: string; session?: SessionId }>) {
	const { t } = useMessages(messages);
	const hold = useHeld(Runs, { workspace: session as WorkspaceId }, NO_READ);

	switch (hold.kind) {
		case "loading":
			return <Text>{t("runLoading")}</Text>;
		case "unavailable":
			return <Text>{t("runHidden")}</Text>;
		case "failed":
			return <ErrorLine text={hold.error} />;
		case "ready":
			return <LiveRun runs={hold.held.plain} run={entry.data.key} elsewhere={entry.data.session} />;
	}
}

/** `elsewhere` is the session of the run, when another one shows it: only the session of the run can open its agents. */
function LiveRun({
	runs,
	run: key,
	elsewhere,
}: {
	readonly runs: Plain;
	readonly run: string;
	readonly elsewhere: SessionId | undefined;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const shown = useShown(runs, key);

	if (shown.kind !== "ready") return <Unread shown={shown} />;
	const { run, steps } = shown.detail;
	const phases = <Phases runs={runs} run={run} steps={steps} />;

	const view = (
		<Stack align="stretch" gap="medium">
			<Stack align="stretch" gap="small">
				<Heading level={3} size={5}>
					{elsewhere === undefined ? (
						run.title
					) : (
						<Link href={links.href({ kind: "workspace", workspace: elsewhere })}>{run.title}</Link>
					)}
				</Heading>
				<Stack align="center" direction="row" gap="small">
					<State run={run} />
					<Text>
						{run.workflow} · <Time span={run} />
					</Text>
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
					) : null}
				</Stack>
			</Stack>
			<Outcome run={run} />
			{goesOn(run) || steps.length === 0 ? (
				phases
			) : (
				<Fold icon={<StepsIcon />} words={t("steps")}>
					{phases}
				</Fold>
			)}
		</Stack>
	);

	return elsewhere === undefined ? view : <OpenConversationProvider value={undefined}>{view}</OpenConversationProvider>;
}

/** A run that a run started, below the line that names it. */
function ChildRun({ runs, run }: { readonly runs: Plain; readonly run: string }) {
	const shown = useShown(runs, run);

	if (shown.kind !== "ready") return <Unread shown={shown} />;

	return (
		<>
			<Outcome run={shown.detail.run} />
			<Phases runs={runs} {...shown.detail} />
		</>
	);
}

function Unread({ shown }: { readonly shown: Exclude<Shown, { kind: "ready" }> }) {
	const { t } = useMessages(messages);

	switch (shown.kind) {
		case "loading":
			return <Text>{t("runLoading")}</Text>;
		case "gone":
			return <Text>{t("runGone")}</Text>;
		case "failed":
			return <ErrorLine text={t("runUnread")} />;
	}
}

function goesOn({ state }: RunView): boolean {
	return state === "running" || state === "waiting";
}

const STATES = {
	running: { semantic: "neutral", word: "stateRunning" },
	waiting: { semantic: "warning", word: "stateWaiting" },
	completed: { semantic: "positive", word: "stateCompleted" },
	failed: { semantic: "negative", word: "stateFailed" },
	stopped: { semantic: "neutral", word: "stateStopped" },
} as const;

/** How the run is. One that waits for a machine says so by its name. A run that returned without what it was asked for, as its exit code says, gives its own word. */
function State({ run }: { readonly run: RunView }) {
	const { t } = useMessages(messages);
	const { semantic, word } = STATES[run.state];
	const short = run.state === "completed" && (run.exit ?? 0) !== 0;

	return (
		<Chip.Root semantic={short ? "warning" : semantic} variant="soft">
			{run.state === "running" && run.waitsFor === undefined ? (
				<Chip.Icon>
					<WorkingMark working />
				</Chip.Icon>
			) : null}
			<Chip.Label>
				{run.waitsFor !== undefined
					? t("stateAway", run.waitsFor)
					: short
						? t("stateShort", (run.result as { status: string }).status)
						: t(word)}
			</Chip.Label>
		</Chip.Root>
	);
}

/** The report or the error of a run that ended. A long one is cut, and opens. */
function Outcome({ run }: { readonly run: RunView }) {
	const text = run.error ?? reportText(run.result);

	return text === "" ? null : (
		<Message.Text>
			<Markdown text={text} breaks />
		</Message.Text>
	);
}

/** The report as Markdown. The scripts of the kit put two spaces before each item of a list. */
function reportText(result: unknown): string {
	const lines = reportOf(result);
	const isItem = (line = "") => /^ {2}\S/.test(line);

	return lines
		.map((line, i) => (isItem(line) ? `- ${line.trim()}` : isItem(lines[i - 1]) ? `\n${line}` : line))
		.join("\n");
}

/**
 * The phases in their order. The one that works shows its steps, and each other one is a line. A phase whose only
 * content has its name is that content.
 */
function Phases({
	runs,
	run,
	steps,
}: {
	readonly runs: Plain;
	readonly run: RunView;
	readonly steps: readonly StepView[];
}) {
	const phases = phasesOf(steps);

	return (
		<div>
			{phases.map(({ phase, steps: inPhase }, index) => {
				const last = index === phases.length - 1;
				const now = goesOn(run) && (last || inPhase.some(({ state }) => state === "running"));
				const failed = last && (run.state === "failed" || run.state === "stopped");
				const ends = inPhase.map(({ endedAt = 0 }) => endedAt);
				const content = <Steps runs={runs} steps={inPhase} now={now} />;
				const lines = inPhase.filter((step) => step.kind !== "input" && !(now && isQuiet(step)));
				const same = lines.length === 1 && lines[0]!.label === phase;

				return phase === undefined || same ? (
					<Fragment key={index}>{content}</Fragment>
				) : (
					<Fold
						key={index}
						icon={now ? <MoreHorizIcon /> : failed ? <CloseIcon /> : <CheckIcon />}
						words={phase}
						span={{ startedAt: inPhase[0]!.startedAt, endedAt: now ? undefined : Math.max(...ends) }}
						now={now}
						failed={failed}
					>
						{content}
					</Fold>
				);
			})}
		</div>
	);
}

function isQuiet({ kind, state }: StepView): boolean {
	return kind === "sh" && state !== "running";
}

/**
 * The steps of one phase. The commands that ended are one line, and none while the phase works: a script can go on after
 * a command that failed, and the outcome of the run has the failure that ended it.
 */
function Steps({
	runs,
	steps,
	now,
}: {
	readonly runs: Plain;
	readonly steps: readonly StepView[];
	readonly now: boolean;
}) {
	const { t } = useMessages(messages);
	const quiet = steps.filter(isQuiet);

	return (
		<>
			{now || quiet.length === 0 ? null : (
				<Fold icon={<TerminalIcon />} words={t("commands", quiet.length)}>
					{quiet.map((step) => (
						<Step key={step.id} runs={runs} step={step} />
					))}
				</Fold>
			)}
			{steps.map((step) =>
				// Each question has a card below, with its answer.
				quiet.includes(step) || step.kind === "input" ? null : <Step key={step.id} runs={runs} step={step} />,
			)}
		</>
	);
}

/** An agent opens its conversation. A child run opens in place, and shows only its own steps while it works. */
function Step({ runs, step }: { readonly runs: Plain; readonly step: StepView }) {
	const open = useOpenConversation();
	const { kind, conversation, run, state } = step;
	const failed = state === "failed";
	const words = step.error === undefined ? step.label : `${step.label}: ${step.error}`;

	if (kind === "run" && run !== undefined) {
		const child = <ChildRun runs={runs} run={run} />;

		return state === "running" ? (
			child
		) : (
			<Fold icon={<StepsIcon />} words={words} span={step} failed={failed}>
				{child}
			</Fold>
		);
	}

	const press =
		conversation === undefined || open === undefined ? undefined : () => open(conversation as ConversationKey);

	return (
		<Line
			icon={kind === "agent" ? <SmartToyIcon /> : kind === "sh" ? <TerminalIcon /> : undefined}
			words={words}
			span={step}
			now={state === "running"}
			failed={failed}
			press={press}
		/>
	);
}

type LineProps = {
	readonly icon?: ReactNode;
	readonly words: string;
	readonly span?: Span;
	readonly now?: boolean;
	readonly failed?: boolean;
};

/** A line that opens what is below it. What works now is always open. */
function Fold({ children, ...line }: LineProps & { readonly children: ReactNode }) {
	const [pressed, setPressed] = useState(false);
	const open = line.now === true || pressed;

	return (
		<ProgressiveDisclosure.Root open={open}>
			{line.now === true ? <Line {...line} /> : <Line {...line} open={open} press={() => setPressed(!open)} />}
			<ProgressiveDisclosure.Panel>{children}</ProgressiveDisclosure.Panel>
		</ProgressiveDisclosure.Root>
	);
}

/** One line, as the transcript draws a step. */
function Line({
	icon,
	words,
	span,
	now = false,
	failed = false,
	open,
	press,
}: LineProps & { readonly open?: boolean; readonly press?: (() => void) | undefined }) {
	const Arrow = open === undefined ? ChevronRightIcon : open ? ExpandLessIcon : ExpandMoreIcon;

	return (
		<Ticker.Root active={now} live={false}>
			<Ticker.Line
				render={
					press === undefined
						? undefined
						: (line) => <button {...line} type="button" aria-expanded={open} onClick={press} />
				}
			>
				<Ticker.Viewport>
					<Ticker.Item value="line" semantic={failed ? "negative" : "neutral"}>
						{icon}
						{words}
					</Ticker.Item>
				</Ticker.Viewport>
				<Ticker.End>
					{span === undefined ? null : <Time span={span} />}
					{press === undefined ? null : <Arrow />}
				</Ticker.End>
			</Ticker.Line>
		</Ticker.Root>
	);
}

/** How long it took, or how long it goes on at this read. */
function Time({ span: { startedAt, endedAt = Date.now() } }: { readonly span: Span }) {
	const { t } = useMessages(messages);
	const seconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));

	if (seconds < 60) return t("seconds", seconds);

	if (seconds < 3600) return t("minutes", Math.floor(seconds / 60), seconds % 60);

	return t("hours", Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60);
}

/** The detail of the run `key`, read again while the run goes on. */
function useShown(runs: Plain, key: string): Shown {
	const { overlap } = useAction(runs);
	const read = useEffectEvent(overlap);
	const [shown, setShown] = useState<{ readonly key: string; readonly shown: Shown }>();

	useEffect(() => {
		const ended = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;

		const next = async (wait: number | undefined): Promise<void> => {
			const answer = await read((ctx) =>
				runs
					.show(wait === undefined ? { key } : { key, wait }, withAbortSignal(ended.signal, ctx))
					.catch((error: unknown) => {
						if (isChordError(error) && error.code === "invalid") return undefined;
						throw error;
					}),
			);

			if (ended.signal.aborted) return;

			if (answer.kind === "failed") {
				setShown({ key, shown: { kind: "failed" } });
				timer = setTimeout(() => void next(undefined), POLL_MS);

				return;
			}

			if (answer.value === undefined) {
				setShown({ key, shown: { kind: "gone" } });

				return;
			}
			setShown({ key, shown: { kind: "ready", detail: answer.value } });
			const { state } = answer.value.run;

			if (state === "running") void next(WAIT_MS);
			else if (state === "waiting") timer = setTimeout(() => void next(undefined), POLL_MS);
		};

		void next(undefined);

		return () => {
			ended.abort();
			clearTimeout(timer);
		};
	}, [runs, key]);

	return shown?.key === key ? shown.shown : { kind: "loading" };
}

/** The steps in the runs of one phase, in their order. */
function phasesOf(steps: readonly StepView[]): { phase: string | undefined; steps: StepView[] }[] {
	const phases: { phase: string | undefined; steps: StepView[] }[] = [];

	for (const step of steps) {
		const last = phases.at(-1);

		if (last !== undefined && last.phase === step.phase) last.steps.push(step);
		else phases.push({ phase: step.phase, steps: [step] });
	}

	return phases;
}
