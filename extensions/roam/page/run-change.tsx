// What a run changed, how its branch lands, and the questions that wait for the person.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Heading, Text } from "@earendil-works/elanor-react";
import { ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useState } from "react";
import { goesOn } from "../../../packages/workflows/outcome.ts";
import type { RunView } from "../../../packages/workflows/verbs.ts";
import { type RunLine, type RunRow } from "../contract.ts";
import { messages } from "../messages.ts";
import { canLand, landingOf, landOf, type RunSpot } from "./pages.ts";
import { QuestionForm } from "./question-form.tsx";
import { Count, LandChip, type Plain, State, useRead, useShown, useWords } from "./run-view.tsx";
import styles from "./run.module.css";

type Go = { go(spot: RunSpot): void };

export function Block({ title, children }: { readonly title: string; readonly children: ReactNode }) {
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
export function Change({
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
} & Go) {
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
} & Go) {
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
export function Question({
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
