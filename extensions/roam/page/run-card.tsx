// What a chat shows of the runs: a line of each one that its agent started, which opens the run beside the chat, and
// one line for each message about a run.
import { Text } from "@earendil-works/elanor-react";
import { ChevronRightIcon, useMessages, useNarrowViewport, usePageSlot } from "@earendil-works/pi-roam/v1/web";
import { type EntryRendererProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect } from "react";
import { goesOn } from "../../../packages/workflows/outcome.ts";
import type { Headline } from "../contract.ts";
import { messages } from "../messages.ts";
import { PathIcon } from "./icons.tsx";
import { nowOf, useRunHref, useRuns } from "./pages.ts";
import { Count, State, Time } from "./run-view.tsx";
import { OpenedRuns, RunPart } from "./web-parts.ts";
import { firstLine } from "./words.ts";
import styles from "./run.module.css";

/** A run that is older than this when its line first shows does not open by itself, as after a reload. */
const FRESH_MS = 30_000;

export function NewsEntryView({ entry }: EntryRendererProps<Headline>) {
	const { t } = useMessages(messages);
	const { title, what } = entry.data;

	return <Text>{t(what === "end" ? "newsEnd" : "newsQuestion", title)}</Text>;
}

export function RunEntryView({ entry }: EntryRendererProps<{ key: string }>) {
	const { key } = entry.data;
	const { t } = useMessages(messages);
	const runs = useRuns();
	const run = runs?.find((each) => each.key === key);
	const side = useSessionSide();
	const narrow = useNarrowViewport();
	const href = useRunHref();
	const [opened, setOpened] = usePageSlot(OpenedRuns, key);

	useEffect(() => {
		if (opened || narrow || side === undefined || run === undefined) return;
		setOpened(true);

		// The person goes on writing in the chat.
		if (goesOn(run) && Date.now() - run.startedAt < FRESH_MS) side.open(RunPart, { key }, { focus: false });
	}, [opened, narrow, side, run, key, setOpened]);

	if (run === undefined) return <Text>{t(runs === undefined ? "runLoading" : "runGone")}</Text>;
	const now = nowOf(run);
	const says = now.state === "waiting" ? now.says : now.state === "running" ? now.phase : undefined;

	const content = (
		<>
			<PathIcon />
			<span className={styles.rowText}>
				<span className={styles.rowTitle}>{t("workflow", run.title)}</span>
				<span className={styles.rowLine}>
					<Count run={now} />
					{t("workflow", run.workflow)} · <Time span={run} />
					{says === undefined || says === run.workflow ? null : ` · ${firstLine(says)}`}
				</span>
			</span>
			<State run={now} />
			<ChevronRightIcon />
		</>
	);

	return side === undefined ? (
		<a className={styles.card} href={href({ key })}>
			{content}
		</a>
	) : (
		<button className={styles.card} type="button" onClick={() => side.open(RunPart, { key })}>
			{content}
		</button>
	);
}
