// What opens beside a run: one of its agents, or one file of its change.
import { Heading, IconButton, Text } from "@earendil-works/elanor-react";
import { type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import {
	ArrowBackIcon,
	CloseIcon,
	DescriptionIcon,
	ErrorLine,
	SmartToyIcon,
	useHeld,
	useMessages,
	useMessageText,
	useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import {
	type SessionPart,
	SessionParts,
	type SessionSide,
	SessionSideProvider,
	Transcript,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type ReactNode, useMemo, useState } from "react";
import { messages } from "../messages.ts";
import { type Plain, useRead } from "./run-view.tsx";
import styles from "./run.module.css";

const NAME = ["name"] as const;

/** What stands beside a run, or in its place where there is no room: its name, the way back, and `children`. */
function Beside({
	icon,
	title,
	close,
	inner,
	children,
}: {
	readonly icon: ReactNode;
	readonly title: string;
	close(): void;
	/** Goes back from what opened in its place. */
	readonly inner?: (() => void) | undefined;
	readonly children: ReactNode;
}) {
	const { t } = useMessages(messages);

	return (
		<section className={styles.beside}>
			<header className={styles.besideHead}>
				<IconButton
					aria-label={t(inner === undefined ? "backToRun" : "backToAgent")}
					className={inner === undefined ? styles.besideBack : undefined}
					onClick={inner ?? close}
				>
					<ArrowBackIcon />
				</IconButton>
				{icon}
				<Heading className={styles.besideName} level={2} size={6}>
					{title}
				</Heading>
				<IconButton aria-label={t("backToRun")} className={styles.besideClose} onClick={close}>
					<CloseIcon />
				</IconButton>
			</header>
			{children}
		</section>
	);
}

/** The changes of one file of a run. */
export function FileBeside({
	runs,
	run,
	path,
	close,
}: {
	readonly runs: Plain;
	readonly run: string;
	readonly path: string;
	close(): void;
}) {
	const { t } = useMessages(messages);
	const answer = useRead(runs, (ctx) => runs.patch({ key: run, path }, ctx), path);

	return (
		<Beside icon={<DescriptionIcon />} title={path} close={close}>
			<div className={styles.opened}>
				{answer === undefined ? (
					<Text className={styles.note}>{t("fileLoading")}</Text>
				) : answer.kind === "failed" ? (
					<ErrorLine text={answer.error} />
				) : answer.value.binary ? (
					<Text className={styles.note}>{t("fileBinary")}</Text>
				) : (
					<>
						{answer.value.cut ? <Text className={styles.note}>{t("fileCut")}</Text> : null}
						<Patch text={answer.value.text} />
					</>
				)}
			</div>
		</Beside>
	);
}

/** A diff as Git writes it, its added and removed lines on their colours. */
function Patch({ text }: { readonly text: string }) {
	const lines = useMemo(() => linesOf(text), [text]);

	return (
		<pre className={styles.patch}>
			{lines.map(({ text, change }, at) => (
				<span key={at} className={styles.patchLine} data-change={change}>
					{`${text}\n`}
				</span>
			))}
		</pre>
	);
}

/** The lines of a diff. The names of the files, above the first `@@`, start with the same signs and are no change. */
function linesOf(patch: string): { readonly text: string; readonly change?: "add" | "remove" }[] {
	let inHunk = false;

	return patch
		.replace(/\n$/, "")
		.split("\n")
		.map((text) => {
			if (text.startsWith("@@")) inHunk = true;
			else if (text.startsWith("diff ")) inHunk = false;

			if (inHunk && text.startsWith("+")) return { text, change: "add" };

			return inHunk && text.startsWith("-") ? { text, change: "remove" } : { text };
		});
}

type Opened = { readonly part: string; readonly piece: readonly string[] };

/**
 * What one agent did and does: its transcript alone. What the transcript opens beside itself, as the steps of its work,
 * opens here in its place, with the session of the run and not the one of a chat around it. The name of an agent has a
 * number that makes it the only one.
 */
export function AgentBeside({
	session,
	conversation,
	close,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	close(): void;
}) {
	const text = useMessageText();
	const parts = useRegistry(SessionParts);
	const choice = useHeld(ConversationChoice, { session, conversation }, NAME);
	const name = choice.kind === "ready" ? choice.held.data.name : null;
	const [opened, setOpened] = useState<Opened>();
	const shown = sideOf(parts, opened?.part);

	const side = useMemo(
		(): SessionSide => ({
			area: `thermoloop:${session}:${conversation}`,
			open: (token: { readonly part: string } | string, value?: unknown) => {
				if (typeof token === "string") return;
				const part = sideOf(parts, token.part);

				if (part !== undefined) setOpened({ part: part.part, piece: part.pieceOf(value) });
			},
		}),
		[session, conversation, parts],
	);

	return (
		<Beside
			icon={<SmartToyIcon />}
			title={`${name?.replace(/ \d+$/, "") ?? ""}${shown === undefined ? "" : ` · ${text(shown.title)}`}`}
			close={close}
			inner={shown === undefined ? undefined : () => setOpened(undefined)}
		>
			<SessionSideProvider value={side}>
				<div className={styles.transcript} hidden={shown !== undefined}>
					<Transcript session={session} conversation={conversation} />
				</div>
				{shown === undefined || opened === undefined ? null : (
					<div className={styles.opened}>
						<shown.component
							session={session}
							conversation={conversation}
							piece={opened.piece}
							onPiece={(piece) => setOpened({ part: shown.part, piece })}
						/>
					</div>
				)}
			</SessionSideProvider>
		</Beside>
	);
}

function sideOf(parts: readonly SessionPart[] | undefined, name: string | undefined) {
	return parts?.find((part): part is SessionPart & { slot: "side" } => part.slot === "side" && part.part === name);
}
