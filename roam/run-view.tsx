// The parts of a run on its page, live: how it is, which step it is at, and what came out. Its data is the verb `show`.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Chip, Message, ProgressiveDisclosure, Text, Ticker } from "@earendil-works/elanor-react";
import { type Context, isChordError, withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	ExpandLessIcon,
	ExpandMoreIcon,
	type PlainAccess,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";
import { countOf } from "../workflows/phases.ts";
import type { RunDetail, RunView } from "../workflows/verbs.ts";
import { type RunLine, type Runs, shownReportOf, whyOf } from "./contract.ts";
import { messages } from "./messages.ts";
import type { landingOf } from "./pages.ts";
import styles from "./run.module.css";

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

/** What a count is made from. */
type Counted = Parameters<typeof countOf>[0];

export type Span = { readonly startedAt: number; readonly endedAt?: number | undefined };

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

/** How a land goes or ended, in a word. */
export function LandChip({ word, warns }: Pick<ReturnType<typeof landingOf>, "word" | "warns">) {
	const { t } = useMessages(messages);
	const semantic = warns ? "warning" : word === "landed" ? "positive" : "neutral";

	return (
		<Chip.Root semantic={semantic} variant="soft">
			<Chip.Label>{t(word)}</Chip.Label>
		</Chip.Root>
	);
}

/**
 * How an error of a model begins: as an agent gives it, or with its status or its API. The report of a land that it
 * stopped has its step first.
 */
const MODEL_ERROR =
	/^(?:land failed at [^:]+: )?(?:Failed: model_error\b|[45]\d\d\b|[\w .-]+ API error\b|\{"type":"error")/;

/** The common causes, by the words of the providers. The first that fits counts. */
const CAUSES = [
	["modelKey", /\(401\)|authentication_error|unauthorized|invalid_api_key|(?:incorrect|invalid) (?:x-)?api.key/i],
	["modelLimit", /\((?:402|429)\)|rate.?limit|too many requests|quota|credit|billing/i],
	["modelBusy", /\((?:503|529)\)|overloaded|high demand|at capacity/i],
	["modelUnknown", /not_found_error|model_not_found|model\b.{0,100}(?:does not exist|not found)/i],
] as const;

function causeOf(text: string) {
	return MODEL_ERROR.test(text) ? CAUSES.find(([, words]) => words.test(text))?.[0] : undefined;
}

/** Gives a text as it is, or the words for the error of a model. */
export function useWords(): (text: string) => string {
	const { t } = useMessages(messages);

	return (text) => {
		const cause = causeOf(text);

		return cause === undefined ? text : t(cause);
	};
}

/** The report or the error of a run that ended. A long one is cut, and opens. */
export function Outcome({ run }: { readonly run: RunView }) {
	const { t } = useMessages(messages);
	const text = run.error === undefined ? reportText(run.result) : whyOf(run.error);
	const cause = causeOf(text);

	if (cause !== undefined) {
		return (
			<>
				<Text>{t(cause)}</Text>
				<Fold title={t("ownWords")}>
					<Text className={styles.raw}>{text}</Text>
				</Fold>
			</>
		);
	}

	return text === "" ? null : (
		<Message.Text>
			<Markdown text={text} breaks />
		</Message.Text>
	);
}

/** A line that opens what is in it. */
export function Fold({
	icon,
	title,
	children,
}: {
	readonly icon?: ReactNode;
	readonly title: string;
	readonly children: ReactNode;
}) {
	const [open, setOpen] = useState(false);

	return (
		<ProgressiveDisclosure.Root open={open}>
			<Ticker.Root active={false} className={styles.fold} live={false}>
				<Ticker.Line
					render={(line) => <button {...line} type="button" aria-expanded={open} onClick={() => setOpen(!open)} />}
				>
					<Ticker.Viewport>
						<Ticker.Item value="title">
							{icon}
							{title}
						</Ticker.Item>
					</Ticker.Viewport>
					<Ticker.End>{open ? <ExpandLessIcon /> : <ExpandMoreIcon />}</Ticker.End>
				</Ticker.Line>
			</Ticker.Root>
			<ProgressiveDisclosure.Panel>{children}</ProgressiveDisclosure.Panel>
		</ProgressiveDisclosure.Root>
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
	const lines = shownReportOf(result);
	const isItem = (line = "") => /^ {2}\S/.test(line);

	return lines
		.map((line, i) => (isItem(line) ? `- ${line.trim()}` : isItem(lines[i - 1]) ? `\n${line}` : line))
		.join("\n");
}

/** Which step of how many the run is at, before other words of its line. Nothing when nobody knows the rest. */
export function Count({ run }: { readonly run: Counted }) {
	const { t } = useMessages(messages);
	const count = countOf(run);

	return count === undefined ? null : `${t("step", count.step, count.total)} · `;
}

/** The count as a bar with a segment for each step. The count says it in words. */
export function Bar({ run }: { readonly run: Counted }) {
	const count = countOf(run);

	return count === undefined ? null : (
		<div aria-hidden className={styles.bar}>
			{Array.from({ length: count.total }, (_, index) => (
				<span key={index} data-state={index + 1 < count.step ? "done" : index + 1 === count.step ? "now" : "next"} />
			))}
		</div>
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

/**
 * What `call` gives, read once and again at each change of `sign`, and after a pause while `isPassing` says so of the
 * value. Undefined until the first read ends.
 */
export function useRead<T>(
	access: Parameters<typeof useAction>[0],
	call: (ctx: Context) => Promise<T>,
	sign: string | number,
	isPassing: (value: T) => boolean = () => false,
) {
	const { overlap } = useAction(access);
	const read = useEffectEvent(() => overlap(call));
	const readsAgain = useEffectEvent(isPassing);
	const [answer, setAnswer] = useState<Awaited<ReturnType<typeof read>>>();

	useEffect(() => {
		let isOld = false;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const next = async (): Promise<void> => {
			const got = await read();

			if (isOld) return;
			setAnswer(got);

			if (got.kind !== "failed" && readsAgain(got.value)) timer = setTimeout(() => void next(), POLL_MS);
		};

		void next();

		return () => {
			isOld = true;
			clearTimeout(timer);
		};
	}, [access, sign]);

	return answer;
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
