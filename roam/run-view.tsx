// The parts of a run on its page, live: how it is, what came out, and its phases. The phase that works now is open, and
// each other one is one line, which opens. Its data is the verb `show`.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Chip, Message, ProgressiveDisclosure, Text, Ticker } from "@earendil-works/elanor-react";
import { isChordError, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	CheckIcon,
	ChevronRightIcon,
	CloseIcon,
	ErrorLine,
	ExpandLessIcon,
	ExpandMoreIcon,
	MoreHorizIcon,
	type PlainAccess,
	SmartToyIcon,
	TerminalIcon,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { createContext, Fragment, type ReactNode, useContext, useEffect, useEffectEvent, useState } from "react";
import type { RunDetail, RunView, StepView } from "../workflows/verbs.ts";
import { goesOn, reportOf, type RunLine, type Runs, whyOf } from "./contract.ts";
import { PathIcon } from "./icons.tsx";
import { messages } from "./messages.ts";
import styles from "./run.module.css";

/** Where the page shows an agent of the run, and which one it shows. */
export const Agents = createContext<{
	readonly shown: ConversationKey | undefined;
	open(conversation: ConversationKey): void;
}>({ shown: undefined, open: () => undefined });

/** How long a `show` of a running run waits for its end or its question. A change of phase shows after it. */
const WAIT_MS = 5_000;
/** How long the view waits before it reads a run that waits for an answer again, or after a failed read. */
const POLL_MS = 5_000;

export type Shown =
	| { readonly kind: "loading" }
	| { readonly kind: "failed" }
	| { readonly kind: "gone" }
	| { readonly kind: "ready"; readonly detail: RunDetail };

export type Plain = PlainAccess<typeof Runs>;

type Span = { readonly startedAt: number; readonly endedAt?: number | undefined };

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

export function Unread({ shown }: { readonly shown: Exclude<Shown, { kind: "ready" }> }) {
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

const STATES = {
	running: { semantic: "neutral", word: "stateRunning" },
	waiting: { semantic: "warning", word: "stateWaiting" },
	completed: { semantic: "positive", word: "stateCompleted" },
	failed: { semantic: "negative", word: "stateFailed" },
	stopped: { semantic: "neutral", word: "stateStopped" },
} as const;

/**
 * How the run is. One that waits for a machine says so by its name. `short` is the word of one that did not do what it
 * was asked for.
 */
export function State({ run }: { readonly run: Pick<RunLine, "state" | "short" | "waitsFor"> }) {
	const { t } = useMessages(messages);
	const { semantic, word } = STATES[run.state];

	return (
		<Chip.Root semantic={run.short === undefined ? semantic : "warning"} variant="soft">
			{run.state === "running" && run.waitsFor === undefined ? (
				<Chip.Icon>
					<WorkingMark working />
				</Chip.Icon>
			) : null}
			<Chip.Label>
				{run.waitsFor !== undefined
					? t("stateAway", run.waitsFor)
					: run.short === undefined
						? t(word)
						: t("stateShort", run.short)}
			</Chip.Label>
		</Chip.Root>
	);
}

/** The report or the error of a run that ended. A long one is cut, and opens. */
export function Outcome({ run }: { readonly run: RunView }) {
	const text = run.error === undefined ? reportText(run.result) : whyOf(run.error);

	return text === "" ? null : (
		<Message.Text>
			<Markdown text={text} breaks />
		</Message.Text>
	);
}

/** The first line of Markdown that is not blank, as plain words. */
export function firstLine(markdown: string): string {
	const line = markdown.split("\n").find((each) => each.trim() !== "") ?? "";

	return plain(line).trim();
}

/** Markdown without the marks of titles, bold words and code. Each other character stays, as in `6 * 7` and `#12`. */
export function plain(markdown: string): string {
	return markdown.replaceAll(/^#+ /gm, "").replaceAll(/(\*\*|`)(\S.*?)\1/g, "$2");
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
export function Phases({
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
				// The page shows the open question above.
				quiet.includes(step) || step.kind === "input" ? null : <Step key={step.id} runs={runs} step={step} />,
			)}
		</>
	);
}

/** An agent opens its conversation. A child run opens in place, and shows only its own steps while it works. */
function Step({ runs, step }: { readonly runs: Plain; readonly step: StepView }) {
	const opener = useContext(Agents);
	const { kind, conversation, run, state } = step;
	const failed = state === "failed";
	const words = step.error === undefined ? step.label : `${step.label}: ${step.error}`;

	if (kind === "run" && run !== undefined) {
		const child = <ChildRun runs={runs} run={run} />;

		return state === "running" ? (
			child
		) : (
			<Fold icon={<PathIcon />} words={words} span={step} failed={failed}>
				{child}
			</Fold>
		);
	}

	const press = conversation === undefined ? undefined : () => opener.open(conversation as ConversationKey);

	return (
		<Line
			icon={kind === "agent" ? <SmartToyIcon /> : kind === "sh" ? <TerminalIcon /> : undefined}
			words={words}
			span={step}
			now={state === "running"}
			failed={failed}
			shown={conversation !== undefined && conversation === opener.shown}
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
export function Fold({ children, ...line }: LineProps & { readonly children: ReactNode }) {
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
	shown = false,
	press,
}: LineProps & { readonly open?: boolean; readonly shown?: boolean; readonly press?: (() => void) | undefined }) {
	const Arrow = open === undefined ? ChevronRightIcon : open ? ExpandLessIcon : ExpandMoreIcon;

	return (
		<Ticker.Root active={now} live={false} className={shown ? styles.shownLine : undefined}>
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

/** How long it took, or how long it goes on. */
export function Time({ span }: { readonly span: Span }) {
	const { t } = useMessages(messages);
	const [now, setNow] = useState(Date.now);
	const { startedAt, endedAt = now } = span;
	const runs = span.endedAt === undefined;

	useEffect(() => {
		if (!runs) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);

		return () => clearInterval(timer);
	}, [runs]);
	const seconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));

	if (seconds < 60) return t("seconds", seconds);

	if (seconds < 3600) return t("minutes", Math.floor(seconds / 60), seconds % 60);

	return t("hours", Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60);
}

/** The detail of the run `key`, read again while the run goes on, and at each change of `sign`. */
export function useShown(runs: Plain, key: string, sign?: string): Shown {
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
	}, [runs, key, sign]);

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
