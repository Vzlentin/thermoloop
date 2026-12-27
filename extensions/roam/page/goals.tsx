// The goals of the board: the cards that share a name, how far they are, and a time line of their runs. All of it comes
// from the cards and the runs, so nobody keeps it true by hand.
import { Heading, Text } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { Card, RunRow } from "../contract.ts";
import { messages } from "../messages.ts";
import { WORDS } from "./card.tsx";
import { holderOf, useNow } from "./needs.tsx";
import { useRunHref } from "./pages.ts";
import styles from "./goals.module.css";

const HOUR_MS = 3_600_000;

/** The least part of the line that a bar takes, so that a person can see and press it. */
const LEAST_PERCENT = 1;

export type Goal = { readonly name: string; readonly cards: readonly Card[] };

/** The goals of `cards`, in the order of their first cards. Those that are done come last. */
export function goalsOf(cards: readonly Card[]): Goal[] {
	const goals = new Map<string, Card[]>();

	for (const card of cards) {
		if (card.goal === undefined) continue;
		const own = goals.get(card.goal);

		if (own === undefined) goals.set(card.goal, [card]);
		else own.push(card);
	}

	const isDone = ({ cards }: Goal) => cards.every(({ column }) => column === "done");

	return [...goals].map(([name, cards]) => ({ name, cards })).sort((a, b) => Number(isDone(a)) - Number(isDone(b)));
}

type Span = { readonly key: string; readonly from: number; readonly to: number };

/** When the run of a card and the landings of its branch worked. One that goes on ends now. */
const spansOf = (run: RunRow | undefined, now: number): Span[] =>
	run === undefined
		? []
		: [run, ...(run.lands ?? [])].flatMap(({ key, startedAt, endedAt }) =>
				startedAt > 0 ? [{ key, from: startedAt, to: Math.max(startedAt, endedAt ?? now) }] : [],
			);

export function Goals({ goals, runs }: { readonly goals: readonly Goal[]; readonly runs: readonly RunRow[] }) {
	const now = useNow();

	return (
		<div className={styles.goals}>
			{goals.map((goal) => (
				<GoalView key={goal.name} goal={goal} now={now} runs={runs} />
			))}
		</div>
	);
}

function GoalView({
	goal: { name, cards },
	runs,
	now,
}: {
	readonly goal: Goal;
	readonly runs: readonly RunRow[];
	readonly now: number;
}) {
	const { t } = useMessages(messages);
	const href = useRunHref("board");
	const done = cards.filter(({ column }) => column === "done").length;

	const rows = cards.map((card) => {
		const run = runs.find(({ key }) => key === card.run);

		return { card, run, spans: spansOf(run, now) };
	});

	const spans = rows.flatMap((row) => row.spans);
	const first = Math.min(...spans.map(({ from }) => from));
	const last = Math.max(...spans.map(({ to }) => to));
	const percent = (time: number) => (100 * time) / Math.max(1, last - first);
	const worked = spans.reduce((sum, { from, to }) => sum + to - from, 0);

	return (
		<section aria-label={name} className={styles.goal}>
			<header className={styles.head}>
				<Heading level={2} size={5}>
					{name}
				</Heading>
				<Text className={styles.facts}>
					{t("goalDone", done, cards.length)}
					{spans.length === 0 ? null : ` · ${t("goalWork", Math.round(worked / HOUR_MS))}`}
				</Text>
			</header>
			<progress aria-label={t("goalDone", done, cards.length)} className={styles.bar} max={cards.length} value={done} />
			<ul className={styles.rows}>
				{rows.map(({ card, run, spans }) => (
					<li
						key={card.id}
						className={styles.row}
						data-column={card.column}
						data-needs={holderOf(card, run, now) === "person" ? "" : undefined}
					>
						<span className={styles.title}>
							{run === undefined ? card.title : <a href={href({ key: run.key })}>{card.title}</a>}
						</span>
						<span className={styles.column}>{t(WORDS[card.column])}</span>
						<span aria-hidden className={styles.line}>
							{spans.map(({ key, from, to }) => (
								<span
									key={key}
									className={styles.span}
									style={{
										insetInlineStart: `min(${percent(from - first)}%, ${100 - LEAST_PERCENT}%)`,
										inlineSize: `max(${percent(to - from)}%, ${LEAST_PERCENT}%)`,
									}}
								/>
							))}
						</span>
					</li>
				))}
			</ul>
			{spans.length === 0 ? null : (
				<div aria-hidden className={styles.ends}>
					<time>{whenOf(first)}</time>
					<time>{whenOf(last)}</time>
				</div>
			)}
		</section>
	);
}

const whenOf = (time: number) =>
	new Date(time).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
