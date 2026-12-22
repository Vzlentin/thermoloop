// The view of a run in the main conversation of its session: its state, its steps and how it ended, live. Its data is
// the verb `show`, held at the session.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Heading, Stack, Text } from "@earendil-works/elanor-react";
import { type SessionId, withAbortSignal, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ErrorLine, type PlainAccess, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type EntryRendererProps, useOpenConversation } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent, useState } from "react";
import type { RunDetail, RunView, StepView } from "../workflows/verbs.ts";
import { reportOf, Runs } from "./contract.ts";
import { messages } from "./messages.ts";

/** How long a `show` of a running run waits for its end or its question. A change of phase shows after it. */
const WAIT_MS = 5_000;
/** How long the view waits before it reads a run that waits for an answer again, or after a failed read. */
const POLL_MS = 5_000;

const NO_READ = [] as const;

type Shown =
	| { readonly kind: "loading" }
	| { readonly kind: "failed" }
	| { readonly kind: "ready"; readonly detail: RunDetail };

type Plain = PlainAccess<typeof Runs>;

/** The entry of a run in the transcript. */
export function RunEntryView({ entry, session }: EntryRendererProps<{ key: string }>) {
	return <RunScreen session={session} run={entry.data.key} />;
}

/** The run `run` of the session `session`. */
export function RunScreen({ session, run }: { readonly session: SessionId; readonly run: string }) {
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
			return <LiveRun session={session} runs={hold.held.plain} run={run} />;
	}
}

function LiveRun({ session, runs, run }: { readonly session: SessionId; readonly runs: Plain; readonly run: string }) {
	const { t } = useMessages(messages);
	const shown = useShown(runs, run);
	const stopping = useAction(runs);

	if (shown.kind === "loading") return <Text>{t("runLoading")}</Text>;

	if (shown.kind === "failed") return <ErrorLine text={t("runUnread")} />;
	const { run: view, steps } = shown.detail;
	const goesOn = view.state === "running" || view.state === "waiting";

	return (
		<Stack align="stretch" gap="small">
			<Stack align="center" direction="row" gap="small" wrap="wrap">
				<Heading level={3} size={5}>
					{view.title}
				</Heading>
				<Text>{t(STATE_WORDS[view.state])}</Text>
				{goesOn ? (
					<Button
						density="compact"
						hierarchy="secondary"
						semantic="negative"
						pending={stopping.pending}
						onClick={() => void stopping.run((ctx) => runs.stop({ key: run }, ctx))}
					>
						{t("stop")}
					</Button>
				) : null}
			</Stack>
			{stopping.error === undefined ? null : <ErrorLine text={t("stopFailed")} />}
			{view.phase === undefined ? null : <Text>{t("phase", view.phase)}</Text>}
			{phasesOf(steps).map(({ phase, steps: inPhase }, index) => (
				<Stack key={`${index}:${phase ?? ""}`} align="stretch" gap="xSmall">
					<Heading level={4} size={6}>
						{phase ?? t("noPhase")}
					</Heading>
					{groupsOf(inPhase).map((group) =>
						Array.isArray(group) ? (
							<Commands key={`sh:${group[0]?.id}`} steps={group} />
						) : (
							<Step key={group.id} session={session} step={group} />
						),
					)}
				</Stack>
			))}
			{view.question === undefined ? null : (
				<Stack align="stretch" gap="xSmall">
					<Heading level={4} size={6}>
						{t("question")}
					</Heading>
					<Markdown text={view.question.text} breaks />
				</Stack>
			)}
			<End run={view} />
		</Stack>
	);
}

const STATE_WORDS = {
	running: "stateRunning",
	waiting: "stateWaiting",
	completed: "stateCompleted",
	failed: "stateFailed",
	stopped: "stateStopped",
} as const;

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
				runs.show(wait === undefined ? { key } : { key, wait }, withAbortSignal(ended.signal, ctx)),
			);

			if (ended.signal.aborted) return;

			if (answer.kind === "failed") {
				setShown({ key, shown: { kind: "failed" } });
				timer = setTimeout(() => void next(undefined), POLL_MS);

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

/** An agent step opens its conversation, a child run opens its view in place. */
function Step({ session, step }: { readonly session: SessionId; readonly step: StepView }) {
	const open = useOpenConversation();
	const [child, setChild] = useState(false);
	const words = <StepWords step={step} />;

	if (step.kind === "agent" && step.conversation !== undefined && open !== undefined) {
		const conversation = step.conversation as ConversationKey;

		return (
			<Stack align="start">
				<Button density="compact" hierarchy="tertiary" onClick={() => open(conversation)}>
					{words}
				</Button>
			</Stack>
		);
	}

	if (step.kind === "run" && step.run !== undefined) {
		return (
			<Stack align="stretch" gap="xSmall">
				<Stack align="start">
					<Button density="compact" hierarchy="tertiary" aria-expanded={child} onClick={() => setChild(!child)}>
						{words}
					</Button>
				</Stack>
				{child ? <RunScreen session={session} run={step.run} /> : null}
			</Stack>
		);
	}

	return <Text>{words}</Text>;
}

/** Commands one after the other: small, and folded. */
function Commands({ steps }: { readonly steps: readonly StepView[] }) {
	const { t } = useMessages(messages);
	const first = steps[0];
	const time = first === undefined ? undefined : { startedAt: first.startedAt, endedAt: steps.at(-1)?.endedAt };

	return (
		<details>
			<summary>
				<small>
					{t("commands", steps.length)}
					{time === undefined ? null : <> · {<Time step={time} />}</>}
				</small>
			</summary>
			{steps.map((step) => (
				<Text key={step.id}>
					<small>
						<StepWords step={step} />
					</small>
				</Text>
			))}
		</details>
	);
}

function StepWords({ step }: { readonly step: StepView }) {
	const { t } = useMessages(messages);

	return (
		<>
			{step.label} · <Time step={step} />
			{step.state === "failed" ? ` · ${t("stepFailed")}${step.error === undefined ? "" : `: ${step.error}`}` : null}
		</>
	);
}

function Time({ step }: { readonly step: { readonly startedAt: number; readonly endedAt?: number | undefined } }) {
	const { t } = useMessages(messages);

	if (step.endedAt === undefined) return <>{t("stepRunning")}</>;
	const seconds = Math.max(0, Math.round((step.endedAt - step.startedAt) / 1000));

	if (seconds < 60) return <>{t("seconds", seconds)}</>;

	if (seconds < 3600) return <>{t("minutes", Math.floor(seconds / 60), seconds % 60)}</>;

	return <>{t("hours", Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60)}</>;
}

/** The result or the error of a run that ended. */
function End({ run }: { readonly run: RunView }) {
	const { t } = useMessages(messages);

	if (run.state === "failed") {
		return (
			<Stack align="stretch" gap="xSmall">
				<Heading level={4} size={6}>
					{t("error")}
				</Heading>
				<Text>{run.error ?? t("stateFailed")}</Text>
			</Stack>
		);
	}

	if (run.state !== "completed") return null;
	const lines = reportOf(run.result);

	if (lines.length === 0) return null;

	return (
		<Stack align="stretch" gap="xSmall">
			<Heading level={4} size={6}>
				{t("result")}
			</Heading>
			<Markdown text={lines.join("\n")} breaks />
		</Stack>
	);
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

/** Each step alone, but commands one after the other in one group. */
function groupsOf(steps: readonly StepView[]): (StepView | StepView[])[] {
	const groups: (StepView | StepView[])[] = [];

	for (const step of steps) {
		const last = groups.at(-1);

		if (step.kind !== "sh") groups.push(step);
		else if (Array.isArray(last)) last.push(step);
		else groups.push([step]);
	}

	return groups;
}
