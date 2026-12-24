// The steps of a run as a tree: a line for each phase, and below it its agents and what its child runs did. An agent
// opens beside the run.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Text } from "@earendil-works/elanor-react";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ChevronRightIcon, ExpandLessIcon, ExpandMoreIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import {
	createContext,
	type Dispatch,
	type SetStateAction,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useState,
} from "react";
import { goesOn } from "../../../packages/workflows/outcome.ts";
import type { RunDetail } from "../../../packages/workflows/verbs.ts";
import { messages } from "../messages.ts";
import { type Branch, childrenOf, linesIn, quietOf, type Reads, treeOf } from "./branches.ts";
import { type Plain, Time, Unread, useShown, useWords } from "./run-view.tsx";
import type { Shown } from "./shown.ts";
import styles from "./run-tree.module.css";

/** Where the page shows an agent of the run, and which one it shows. */
export const Agents = createContext<{
	readonly shown: ConversationKey | undefined;
	open(conversation: ConversationKey): void;
}>({ shown: undefined, open: () => undefined });

/** The most lines of a tree that opens with all its phases open. */
const SMALL = 20;

export type Folds = {
	/** Whether the phases that ended are open. Undefined until the page has read the child runs. */
	readonly all: boolean | undefined;
	/** What the person folded or opened, by the line. */
	readonly pressed: ReadonlyMap<string, boolean>;
};

export const NO_FOLDS: Folds = { all: undefined, pressed: new Map() };

type FoldState = readonly [Folds, Dispatch<SetStateAction<Folds>>];

/** The page keeps `folds`, so that a failed read of the run does not change them. */
export function Tree({
	runs,
	detail,
	folds: [folds, setFolds],
}: {
	readonly runs: Plain;
	readonly detail: RunDetail;
	readonly folds: FoldState;
}) {
	const [reads, setReads] = useState<Reads>(new Map());
	const children = [...childrenOf(detail, reads)];
	const level = treeOf(detail, reads);
	const lines = children.every(([run]) => reads.has(run)) ? linesIn(level.branches) : undefined;

	useLayoutEffect(() => {
		if (lines !== undefined) setFolds((now) => (now.all === undefined ? { ...now, all: lines <= SMALL } : now));
	}, [lines, setFolds]);

	const note = useCallback((run: string, shown: Shown) => {
		setReads((now) =>
			// A read that failed is tried again.
			shown.kind === "failed" && now.has(run) ? now : new Map(now).set(run, shown),
		);
	}, []);

	return (
		<>
			{children.map(([run, state]) => (
				<Follow key={run} runs={runs} run={run} state={state} note={note} />
			))}
			<ul className={`${styles.tree} ${styles.list}`} role="list">
				{level.branches.map((branch) => (
					<Item key={branch.id} top branch={branch} folds={[folds, setFolds]} />
				))}
				<Commands commands={goesOn(detail.run) ? [] : level.commands} />
			</ul>
		</>
	);
}

/** Reads a child run live. */
function Follow({
	runs,
	run,
	state,
	note,
}: {
	readonly runs: Plain;
	readonly run: string;
	readonly state: string;
	note(run: string, shown: Shown): void;
}) {
	const shown = useShown(runs, run, state);

	useEffect(() => {
		if (shown.kind !== "loading") note(run, shown);
	}, [run, shown, note]);

	return null;
}

/**
 * A line with what is below it. A phase, a child run and a question that ended can be folded, and what works now is
 * always open. The phases inside a child run have no fold of their own.
 */
function Item({
	branch,
	top = false,
	folds: [folds, setFolds],
}: {
	readonly branch: Branch;
	readonly top?: boolean;
	readonly folds: FoldState;
}) {
	const { t } = useMessages(messages);
	const { shown, open: openAgent } = useContext(Agents);
	const { id, state, conversation, asked, child, branches } = branch;
	const quiet = quietOf(branch);
	const isPhase = top && branch.phase;
	const isEmpty = branches.length + quiet.length === 0;
	const isMore = child !== undefined || asked !== undefined || (isPhase && !isEmpty);
	const canFold = conversation === undefined && state !== "now" && isMore;
	const isOpen = !canFold || (folds.pressed.get(id) ?? (isPhase ? folds.all === true : !isEmpty));

	// SAFETY: a step of an agent has the key of its conversation.
	const press = canFold
		? () => setFolds((now) => ({ ...now, pressed: new Map(now.pressed).set(id, !isOpen) }))
		: conversation === undefined
			? undefined
			: () => openAgent(conversation as ConversationKey);

	return (
		<li className={styles.item}>
			<Line
				branch={branch}
				open={canFold ? isOpen : undefined}
				shown={conversation !== undefined && conversation === shown}
				press={press}
			/>
			{isOpen && !isEmpty ? (
				<ul className={styles.list} role="list">
					{branches.map((each) => (
						<Item key={each.id} branch={each} folds={[folds, setFolds]} />
					))}
					<Commands commands={quiet} />
				</ul>
			) : null}
			{isOpen && asked !== undefined ? (
				<div className={styles.asked}>
					<Markdown text={asked.question} breaks />
					{asked.answer === undefined ? null : (
						<>
							<Text className={styles.quiet}>{t("theAnswer")}</Text>
							<Markdown text={asked.answer} breaks />
						</>
					)}
				</div>
			) : null}
			{canFold && isOpen && isEmpty && child !== undefined ? (
				child.kind === "ready" ? (
					<Text>{t("noSteps")}</Text>
				) : (
					<Unread shown={child} />
				)
			) : null}
		</li>
	);
}

/** The commands of a phase: one quiet line, which opens. */
function Commands({ commands }: { readonly commands: readonly Branch[] }) {
	const { t } = useMessages(messages);
	const [open, setOpen] = useState(false);

	if (commands.length === 0) return null;

	return (
		<li className={`${styles.item} ${styles.commands}`}>
			<button className={styles.line} type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
				<span className={styles.quiet}>
					{t("commands", commands.length)}
					{open ? <ExpandLessIcon /> : <ExpandMoreIcon />}
				</span>
			</button>
			{open ? (
				<ul className={styles.list} role="list">
					{commands.map((command) => (
						<li key={command.id} className={styles.item}>
							<Line branch={command} />
						</li>
					))}
				</ul>
			) : null}
		</li>
	);
}

const STATES = {
	done: "done",
	now: "stepNow",
	failed: "stateFailed",
	short: "stepShort",
	rejected: "stepRejected",
	next: "stepNext",
} as const;

function Line({
	branch: { name, phase, state, span, error, says },
	open,
	shown = false,
	press,
}: {
	readonly branch: Branch;
	/** Whether what it folds is open. */
	readonly open?: boolean | undefined;
	/** Whether its agent shows beside the run. */
	readonly shown?: boolean;
	readonly press?: (() => void) | undefined;
}) {
	const { t } = useMessages(messages);
	const words = useWords();
	// The words of a judge say more than its state.
	const isLoud = says === undefined && ["failed", "short", "rejected"].includes(state);
	const Arrow = open === undefined ? ChevronRightIcon : open ? ExpandLessIcon : ExpandMoreIcon;

	const content = (
		<>
			<span className={styles.dot} data-state={state}>
				{isLoud ? null : <span className={styles.state}>{t(STATES[state])}</span>}
			</span>
			<span className={styles.label} data-phase={phase ? "" : undefined}>
				<span>{phase ? name : t("workflow", name)}</span>{" "}
				{isLoud || says !== undefined ? (
					<span className={styles.says} data-state={state}>
						{t(says ?? STATES[state])}
					</span>
				) : null}
				{press === undefined ? null : <Arrow />}
				{error === undefined ? null : <span className={styles.error}>{words(error)}</span>}
			</span>
			{span === undefined ? null : (
				<span className={styles.time}>
					<Time span={span} />
				</span>
			)}
		</>
	);

	return press === undefined ? (
		<div className={styles.line}>{content}</div>
	) : (
		<button
			className={styles.line}
			type="button"
			aria-current={shown ? "true" : undefined}
			aria-expanded={open}
			onClick={press}
		>
			{content}
		</button>
	);
}
