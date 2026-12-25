// What needs the person now, and what a chat has in hand. A person who sees something here has to do something.
import { Heading, Text } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { useLinks, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import { goesOn } from "../../../packages/workflows/outcome.ts";
import { type Card, CHAT_FIRST_MINUTES, type RunRow } from "../contract.ts";
import { messages } from "../messages.ts";
import { IN_CODING, landingOf, landOf, nowOf, useRunHref } from "./pages.ts";
import { firstLine } from "./words.ts";
import styles from "./board.module.css";

const MINUTE_MS = 60_000;

/** Who has to look at a card or a run now. Undefined when nobody has to. */
export type Holder = "person" | "chat" | undefined;

/** Whether the run, or the landing of its branch, asks something that is for the person. */
export function asksPerson(run: RunRow): boolean {
	return nowOf(run).state === "waiting" && run.held !== true;
}

/** The chat that started a run has its end first. Then the end is for the person, until the card has a note. */
export function holderOf(card: Card, run: RunRow | undefined, now: number): Holder {
	if (run !== undefined && asksPerson(run)) return "person";

	if (run?.held === true) return "chat";

	if (card.note !== undefined) return card.note.asks === true ? "person" : "chat";

	if (card.column !== "review" || card.starting === true || (run !== undefined && goesOn(nowOf(run)))) return undefined;
	const isFresh = run?.chat !== undefined && now - (run.endedAt ?? now) < CHAT_FIRST_MINUTES * MINUTE_MS;

	// The chat hears nothing of a landing that the person started.
	return isFresh && landOf(run) === undefined ? "chat" : "person";
}

/** The time, again each minute. */
export function useNow(): number {
	const [now, setNow] = useState(Date.now);

	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), MINUTE_MS);

		return () => clearInterval(timer);
	}, []);

	return now;
}

/** The address of a chat. */
export function useChatHref(): (chat: WorkspaceId) => string | undefined {
	const links = useLinks();

	return (chat) => links.href({ kind: "workspace", workspace: chat }, IN_CODING);
}

/** All that needs the person, of `cards` and of the `runs` that no card follows, or one line that says that nothing does. */
export function Needs({ cards, runs }: { readonly cards: readonly Card[]; readonly runs: readonly RunRow[] }) {
	const { t } = useMessages(messages);
	const now = useNow();
	const runHref = useRunHref("board");
	const chatHref = useChatHref();
	const followed = new Set(cards.map(({ run }) => run));

	/** Why a run needs the person, in words. */
	const whyOf = (run: RunRow): string => {
		const at = nowOf(run);
		const land = landOf(run);

		if (at.state === "waiting") return at.says === undefined ? t("stateWaiting") : firstLine(at.says);

		if (land !== undefined) return t(landingOf(land, run).word);

		if (run.short !== undefined) return t("stateShort", run.short);

		return t(run.state === "failed" ? "stateFailed" : run.state === "stopped" ? "stateStopped" : "stateCompleted");
	};

	const rows = [
		...cards.flatMap((card) => {
			const run = runs.find(({ key }) => key === card.run);
			const { id, title, note } = card;

			if (holderOf(card, run, now) !== "person") return [];

			// The person answers a note in the chat that wrote it.
			if (note?.asks === true && (run === undefined || !asksPerson(run))) {
				return [{ id, title, why: note.text, href: chatHref(note.from) }];
			}

			return run === undefined
				? [{ id, title, why: t("toReview"), href: undefined }]
				: [{ id, title, why: whyOf(run), href: runHref({ key: nowOf(run).key }) }];
		}),
		...runs
			.filter((run) => !followed.has(run.key) && asksPerson(run))
			.map((run) => ({
				id: run.key,
				title: t("workflow", run.title),
				why: whyOf(run),
				href: runHref({ key: nowOf(run).key }),
			})),
	];

	if (rows.length === 0) return <Text className={styles.calm}>{t("needsNothing")}</Text>;

	return (
		<section aria-label={t("needsYou")} className={styles.needs}>
			<Heading level={2} size={6}>
				{t("needsYou")} <span className={styles.count}>{rows.length}</span>
			</Heading>
			<ul className={styles.needRows}>
				{rows.map(({ id, title, why, href }) => (
					<li key={id}>{href === undefined ? t("need", title, why) : <a href={href}>{t("need", title, why)}</a>}</li>
				))}
			</ul>
		</section>
	);
}
