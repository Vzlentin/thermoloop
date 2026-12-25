// The list of all runs, and the frames in which a run opens: a page of its own, or a pane beside a chat.
import { Button, Heading, IconButton } from "@earendil-works/elanor-react";
import { type EpochMs } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	ArrowBackIcon,
	OpenInFullIcon,
	SheetFrame,
	type ThingViewProps,
	useMessages,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { type SidePartProps, type SideTabNameProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect } from "react";
import { goesOn } from "../../../packages/workflows/outcome.ts";
import { type RunRow, type RunsKind } from "../contract.ts";
import { messages } from "../messages.ts";
import { asksPerson } from "./needs.tsx";
import { Empty, PageHead } from "./page-parts.tsx";
import {
	landOf,
	nowOf,
	placeName,
	type Projects,
	type RunSpot,
	useProjects,
	useRunHref,
	useRuns,
	landingOf,
} from "./pages.ts";
import { RunPage } from "./run-page.tsx";
import { Count, LandChip, State, Time } from "./run-view.tsx";
import { RunForm } from "./start.tsx";
import { firstLine } from "./words.ts";
import styles from "./run.module.css";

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
	{ word: "groupWaiting", has: asksPerson },
	{ word: "groupRunning", has: (run: RunRow) => goesOn(nowOf(run)) && !asksPerson(run) },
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
