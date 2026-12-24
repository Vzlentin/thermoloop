// One run with nothing else, or a land, which leads back to its run. An agent of the run opens beside its steps, or in
// their place where there is no room.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Heading, Text } from "@earendil-works/elanor-react";
import { PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	ArrowBackIcon,
	ConfirmPopover,
	DescriptionIcon,
	ErrorLine,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useMemo, useState } from "react";
import { goesOn } from "../../../packages/workflows/outcome.ts";
import { type RunLine, type RunRow, Runs } from "../contract.ts";
import { messages } from "../messages.ts";
import { AgentBeside, FileBeside } from "./beside.tsx";
import { nowOf, placeName, type RunSpot, useProjects, useRuns } from "./pages.ts";
import { Block, Change, Question } from "./run-change.tsx";
import { Agents, type Folds, NO_FOLDS, Tree } from "./run-tree.tsx";
import { Bar, Count, Fold, Outcome, type Plain, State, Time, Unread, useRead, useShown } from "./run-view.tsx";
import styles from "./run.module.css";

const NO_READ = [] as const;

type RunPageProps = {
	/** Whether it stands in a pane, which has no space around it. */
	readonly pane?: boolean;
	readonly spot: RunSpot;
	go(spot: RunSpot): void;
	/** Called after a delete of the run. */
	readonly gone?: (() => void) | undefined;
	readonly before?: ReactNode;
	readonly after?: ReactNode;
};

/** The page of a run, or of a land, which leads back to its run. */
export function RunPage({ spot: { key, agent, file }, go, gone, pane = false, before, after }: RunPageProps) {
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
					<AgentBeside key={agent} session={line.session} conversation={agent} close={() => go({ key })} />
				)}
				{file === undefined || line === undefined ? null : (
					<FileBeside key={file} runs={hold.held.plain} run={key} path={file} close={() => go({ key })} />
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

/** What the run was asked, read once it shows. */
function Asked({ runs, run }: { readonly runs: Plain; readonly run: string }) {
	const { t } = useMessages(messages);
	const answer = useRead(runs, (ctx) => runs.asked({ key: run }, ctx), run);

	if (answer === undefined) return <Text>{t("runLoading")}</Text>;

	if (answer.kind === "failed") return <ErrorLine text={answer.error} />;

	return answer.value === "" ? <Text>{t("askedNothing")}</Text> : <Markdown text={answer.value} breaks />;
}
