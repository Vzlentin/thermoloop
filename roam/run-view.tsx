// The parts of a run on its page, live: how it is, which step it is at, and what came out. Its data is the verb `show`.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Chip, Message, Text } from "@earendil-works/elanor-react";
import { isChordError, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { ErrorLine, type PlainAccess, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent, useState } from "react";
import { countOf } from "../workflows/phases.ts";
import type { RunDetail, RunView } from "../workflows/verbs.ts";
import { reportOf, type RunLine, type Runs, whyOf } from "./contract.ts";
import { messages } from "./messages.ts";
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
