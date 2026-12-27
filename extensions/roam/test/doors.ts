// Runs and Board as the tests reach them. All names that the tests need of their contracts are in this file, so another
// name is a change of this file alone.
import assert from "node:assert/strict";
import {
	type AnyKind,
	idOf,
	type PiRoamPrincipal,
	RequestInbox,
	type SessionId,
	ThingsList,
	until,
	type Watchable,
	Workspace,
	type WorkspaceId,
	type WorkspaceKind,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { RunView, StepView } from "../../../packages/workflows/verbs.ts";
import * as contract from "../contract.ts";
import type { RootCtx } from "../principal.ts";
import type { RoamHost } from "./roam-host.ts";
import { eventually } from "./roam-host.ts";

/** A line of the list of runs. */
export interface RunRow {
	readonly key: string;
	readonly workflow: string;
	readonly title: string;
	readonly state: RunView["state"];
	/** The status of a completed run that did not do what was asked, for example `rejected`. */
	readonly short?: string;
	readonly phase?: string;
	/** How many phases began, the current one included. */
	readonly phaseNumber?: number;
	/** The phases to come, when the script said them. */
	readonly next?: readonly string[];
	/** The machine that the run waits for. */
	readonly waitsFor?: string;
	/** The question, the error or the first line of the report. */
	readonly says?: string;
	readonly startedAt: number;
	readonly endedAt?: number;
	readonly session: SessionId;
	/** The project. */
	readonly place?: WorkspaceId;
	readonly folder: string;
	/** The branch that the run left. */
	readonly branch?: string;
	/** Whether that branch is on main. */
	readonly landed?: boolean;
	/** The URL of the pull request of a land. */
	readonly pull?: string;
	/** The chat whose agent started the run. */
	readonly chat?: WorkspaceId;
	/** The question is still with that chat. */
	readonly held?: boolean;
	/** The runs that land that branch, the newest last. */
	readonly lands?: readonly RunRow[];
}

/** A step, whose kind `input` has the whole question and the answer to it. */
export type AskedStep = StepView & { readonly question?: string };

/** A file that a run changed. */
export interface ChangedFile {
	readonly path: string;
	/** Its path before a rename. */
	readonly previous?: string;
	readonly added: number;
	readonly removed: number;
	readonly binary?: boolean;
}

/** What the branch of a run changes, or why nobody can read it now. */
export type RunChange =
	| {
			readonly kind: "change";
			readonly title: string;
			readonly text: string;
			readonly files: readonly ChangedFile[];
			readonly pull?: string;
	  }
	| { readonly kind: "away"; readonly machine: string }
	| { readonly kind: "gone" };

/** The unified diff of one file, and whether its end is cut off. */
export interface FilePatch {
	readonly text: string;
	readonly cut: boolean;
	readonly binary?: boolean;
}

export type Column = "todo" | "doing" | "review" | "done";

export interface Card {
	readonly id: string;
	readonly title: string;
	readonly text: string;
	readonly project?: WorkspaceId;
	/** The aim that it shares with other cards. */
	readonly goal?: string;
	readonly column: Column;
	readonly order: number;
	/** The key of its run. */
	readonly run?: string;
	readonly starting?: boolean;
	/** Why its last start started nothing. */
	readonly refused?: string;
	/** What a chat says on it. */
	readonly note?: { readonly text: string; readonly asks?: boolean; readonly from: WorkspaceId };
}

export type CardText = Pick<Card, "title" | "text" | "project" | "goal">;

export interface Board {
	readonly cards: Watchable<readonly Card[]>;
	add(input: CardText, ctx: RootCtx): Promise<unknown>;
	edit(input: { id: string } & CardText, ctx: RootCtx): Promise<unknown>;
	move(input: { id: string; column: Column; before?: string }, ctx: RootCtx): Promise<unknown>;
	remove(input: { id: string }, ctx: RootCtx): Promise<unknown>;
	start(input: { id: string; workflow: string }, ctx: RootCtx): Promise<unknown>;
	land(input: { id: string }, ctx: RootCtx): Promise<unknown>;
	/** The workflows that a card of `project` can start, in the order of the choice. */
	workflows(input: { project: WorkspaceId }, ctx: RootCtx): Promise<readonly { readonly name: string }[]>;
}

/** The questions that the owner can answer in his Inbox now. */
export async function inbox({ asOwner }: RoamHost) {
	return asOwner(async (ctx) => (await (await ctx.get(RequestInbox, {})).actionablePage({ limit: 10 }, ctx)).rows);
}

/** What a person does with a run on its page, beside the verbs. */
interface RunActs {
	land(input: { key: string }, ctx: RootCtx): Promise<unknown>;
	remove(input: { key: string }, ctx: RootCtx): Promise<unknown>;
	decline(input: { key: string; question: number }, ctx: RootCtx): Promise<unknown>;
	/** What the run was asked, as Markdown. */
	asked(input: { key: string }, ctx: RootCtx): Promise<string>;
	change(input: { key: string }, ctx: RootCtx): Promise<RunChange>;
	patch(input: { key: string; path: string }, ctx: RootCtx): Promise<FilePatch>;
}

const { RunsKind, BoardKind, RunRoom } = contract as unknown as {
	readonly RunsKind?: AnyKind;
	readonly BoardKind?: AnyKind;
	readonly RunRoom?: WorkspaceKind;
};

function built<T>(value: T | undefined, what: string): T {
	assert.ok(value !== undefined, `Pi Roam has no ${what} of thermoloop`);

	return value;
}

/** The thing of the list of runs, whose member `runs` has the rows. */
export const runsKind = () => built(RunsKind, "list of runs");

/** The thing of the board, with the members of `Board`. */
export const boardKind = () => built(BoardKind, "board");

/** The kinds of the pages that there are, so a page test needs only the page that it is about. */
export const pageKinds = () => [RunsKind, BoardKind].filter((kind) => kind !== undefined);

/** The place in a project that holds the sessions of its runs. */
export const roomKind = () => built(RunRoom, "place for the sessions of runs");

/** The only thing of `kind` in Pi, as the caller of `ctx` holds it, with its ticks. */
async function thingOf(kind: AnyKind, pi: WorkspaceId, ctx: RootCtx): Promise<object> {
	const { list } = await ctx.get(ThingsList, { workspace: pi, kind: kind.name, from: "" });
	const { rows } = await until(list, (now) => now.rows.length > 0, ctx);

	assert.equal(rows.length, 1);

	return ctx.get(kind.contract, { workspace: pi, thing: idOf(kind, rows[0]!)! } as never);
}

/** The list of runs, as the owner sees it. */
export async function runRows({ asOwner, pi }: RoamHost): Promise<readonly RunRow[]> {
	return asOwner(async (ctx) => {
		const { runs } = (await thingOf(runsKind(), pi, ctx)) as { runs: Watchable<readonly RunRow[]> };

		return until(runs, () => true, ctx);
	});
}

/** The line of the run `key`, once there is one. */
export async function runRow(host: RoamHost, key: string): Promise<RunRow> {
	const row = (await runRows(host)).find((run) => run.key === key);

	assert.ok(row, `the list has no run ${key}`);

	return row;
}

/** What a person does on the page of all runs. */
interface RunList {
	start(input: { id: string; text: string; project: WorkspaceId; workflow: string }, ctx: RootCtx): Promise<string>;
}

/** Presses Start in the form of a new run, whose `id` is the same for each press. It gives the key of the run. */
export async function startRun({ asOwner, pi }: RoamHost, input: Parameters<RunList["start"]>[0]): Promise<string> {
	return asOwner(async (ctx) => ((await thingOf(runsKind(), pi, ctx)) as RunList).start(input, ctx));
}

/** Calls the board as the owner. */
export async function onBoard<T>({ asOwner, pi }: RoamHost, call: (board: Board, ctx: RootCtx) => Promise<T>) {
	return asOwner(async (ctx) => call((await thingOf(boardKind(), pi, ctx)) as Board, ctx));
}

/** Calls the board as the worker of `session` does, for an agent. */
export async function onBoardAsAgent(
	{ server, pi }: RoamHost,
	session: SessionId,
	call: (board: Board, ctx: RootCtx) => Promise<unknown>,
	context: Parameters<typeof server.host.root>[1],
): Promise<unknown> {
	const principal: PiRoamPrincipal = { kind: "worker", session };

	return server.host.root(async (ctx) => call((await thingOf(boardKind(), pi, ctx)) as Board, ctx), context, {
		principal,
	});
}

/** Presses Land on the page of the run `key`. */
export const landRun = (host: RoamHost, key: string) => onRuns(host, (runs, ctx) => runs.land({ key }, ctx));

/** Presses Delete on the page of the run `key`. */
export const removeRun = (host: RoamHost, key: string) => onRuns(host, (runs, ctx) => runs.remove({ key }, ctx));

/** Presses Decline on the page of the run `key`. */
export const declineRun = (host: RoamHost, key: string, question: number) =>
	onRuns(host, (runs, ctx) => runs.decline({ key, question }, ctx));

/** What the page of the run `key` says that it was asked. */
export const askedOf = (host: RoamHost, key: string) => onRuns(host, (runs, ctx) => runs.asked({ key }, ctx));

/** What the page of the run `key` says that it changed. */
export const changeOf = (host: RoamHost, key: string) => onRuns(host, (runs, ctx) => runs.change({ key }, ctx));

/** The diff of one file of that change. */
export const patchOf = (host: RoamHost, key: string, path: string) =>
	onRuns(host, (runs, ctx) => runs.patch({ key, path }, ctx));

/** Calls what a person does with a run as the worker of `session` does, for an agent. */
export async function onRunsAsAgent(
	{ server }: RoamHost,
	session: SessionId,
	call: (runs: RunActs, ctx: RootCtx) => Promise<unknown>,
	context: Parameters<typeof server.host.root>[1],
): Promise<unknown> {
	const principal: PiRoamPrincipal = { kind: "worker", session };

	return server.host.root(
		async (ctx) => call((await ctx.get(contract.Runs, { workspace: session })) as unknown as RunActs, ctx),
		context,
		{ principal },
	);
}

async function onRuns<T>({ asOwner, pi }: RoamHost, call: (runs: RunActs, ctx: RootCtx) => Promise<T>) {
	return asOwner(async (ctx) => call((await ctx.get(contract.Runs, { workspace: pi })) as unknown as RunActs, ctx));
}

/** A session, and the place that holds it. */
export interface Lived {
	readonly name: string;
	readonly session: WorkspaceId;
	readonly parent: WorkspaceId;
}

/** The sessions in a place and in the places below it. */
export async function sessionsBelow({ asOwner }: RoamHost, place: WorkspaceId): Promise<Lived[]> {
	return asOwner(async (ctx) => {
		const found: Lived[] = [];
		const places = [place];

		for (const parent of places) {
			const { children } = await ctx.get(Workspace, { workspace: parent });

			for (const { name, kind, workspace } of (await until(children, () => true, ctx)).rows) {
				if (kind === SessionWorkspace.name) found.push({ name, session: workspace, parent });
				else places.push(workspace);
			}
		}

		return found;
	});
}

/** The names of the sessions below a place, with those of the runs. */
export async function sessionsIn(host: RoamHost, workspace: WorkspaceId): Promise<string[]> {
	return (await sessionsBelow(host, workspace)).map(({ name }) => name);
}

/** Removes a session, as the owner does. */
export async function removeSession({ asOwner }: RoamHost, { session, parent }: Lived): Promise<void> {
	await asOwner(async (ctx) => {
		await withTicks(await ctx.get(Workspace, { workspace: parent }), "move")?.removeWorkspace(
			{ workspace: session },
			ctx,
		);
	});
}

/** Removes the only model provider of the Pi, so that no model is on offer. */
export async function removeModels({ asOwner, pi, model }: RoamHost): Promise<void> {
	await asOwner(async (ctx) => {
		const workspace = withTicks(await ctx.get(Workspace, { workspace: pi }), "move");

		assert.ok(workspace);
		await workspace.removeThing({ thing: model.provider }, ctx);
	});
}

/** Resolves once the run is in `state`. */
export const untilState = (host: RoamHost, key: string, state: string) =>
	eventually(
		() => host.show(key),
		({ run }) => run.state === state,
	);

/** Answers the question of a run, and resolves once it ended. */
export async function answerRun(host: RoamHost, key: string, text: string): Promise<void> {
	const { run } = await untilState(host, key, "waiting");

	await host.answer(key, run.question?.id ?? 0, text);
	await eventually(
		() => host.show(key),
		(detail) => detail.run.endedAt !== undefined,
	);
}
