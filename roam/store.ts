// The index of the runs: the session of each run, and how the run was when its session last reported it.
import {
	arr,
	bool,
	BACKGROUND_CONTEXT,
	checkValue,
	eq,
	gt,
	int,
	json,
	method,
	nul,
	obj,
	opt,
	query,
	reportError,
	type Schema,
	SessionId,
	sessionOf,
	str,
	type Tx,
	union,
	unknown,
	Workspace,
	WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { RunView } from "../workflows/verbs.ts";
import { schemasOf } from "./contract.ts";
import { type News, newsOf, tell } from "./news.ts";
import { thermoloopPlugin } from "./plugin.ts";
import type { ServerHost } from "./principal.ts";

const View = RunView as unknown as Schema<RunView>;
const Views = schemasOf("list").output;

export const RunStore = thermoloopPlugin.local("run-store", {
	version: 1,
	params: {},
	members: {
		sessionOf: method(obj({ key: str() }), union([SessionId, nul()])),
		/**
		 * Whether `session` is the session of the run `key`, or of a run above or below it. A run is above another one when
		 * one of its agents started that run, or a run above that run.
		 */
		isWithin: method(obj({ key: str(), session: SessionId }), bool()),
		/** Gives the run a session, unless it has one. `from` is the session of the agent that starts it, else a place. */
		claim: method(obj({ key: str(), session: SessionId, from: WorkspaceId })),
		/**
		 * Keeps the runs, names the session after the title of its run, and tells the chat whose agent started a run when
		 * that run asks a question or ends.
		 */
		report: method(obj({ session: SessionId, runs: arr(View) })),
		/** The runs that a session reported, the newest first. */
		list: method(obj({ limit: opt(int()) }), Views),
		/** Forgets the runs of a session. */
		forget: method(obj({ session: SessionId })),
	},
});

const RunRows = thermoloopPlugin.table("runs", {
	version: 1,
	columns: {
		key: str(),
		session: SessionId,
		/**
		 * The session of the agent that started the run, else the place of its session. Only for the run that the session
		 * was made for, and not for its child runs.
		 */
		from: opt(WorkspaceId),
		/** 0 before the first report. */
		startedAt: int(),
		/** A `RunView`. Its shape is checked at each read, because the session reports a run again when it opens. */
		view: json(unknown(), { version: 1 }),
	},
	key: ["key"],
	indexes: { by_session: ["session"], by_start: ["startedAt"] },
});

export function serveRunStore(host: ServerHost): void {
	host.serve(RunStore, (_params, self) => {
		const rows = self.table(RunRows);
		const runtime = self.registry(ServerRuntime);

		/** Whether a run lives in `session`. Its main agent works for no one, so it gets no news. */
		const hasRuns = async (tx: Tx, session: SessionId): Promise<boolean> => {
			// `by_session`.
			for await (const _ of tx.rows(
				rows,
				query(RunRows).where((run) => eq(run.session, session)),
			)) {
				return true;
			}

			return false;
		};

		/** The session `at` and the sessions of the runs above it. A session that no run was made in is a chat: none. */
		const lineOf = async (tx: Tx, at: WorkspaceId): Promise<SessionId[]> => {
			const line: SessionId[] = [];

			for (let next: WorkspaceId | undefined = at; next !== undefined;) {
				const holder = sessionOf(next);
				let from: WorkspaceId | undefined;

				// `by_session`.
				for await (const row of tx.rows(
					rows,
					query(RunRows).where((run) => eq(run.session, holder)),
				)) {
					from ??= row.from;
				}

				if (from !== undefined) line.push(holder);
				next = from;
			}

			return line;
		};

		return {
			sessionOf: ({ key }, ctx) => self.tx(async (tx) => (await tx.get(rows, { key }))?.session ?? null, ctx),
			isWithin: ({ key, session }, ctx) =>
				self.tx(async (tx) => {
					const asking = (await tx.get(rows, { key }))?.session;

					if (asking === undefined) return false;

					return (await lineOf(tx, asking)).includes(session) || (await lineOf(tx, session)).includes(asking);
				}, ctx),
			claim: ({ key, session, from }, ctx) =>
				self.tx(async (tx) => {
					if ((await tx.get(rows, { key })) === undefined) {
						tx.put(rows, { key, session, from, startedAt: 0, view: null });
					}

					return null;
				}, ctx),
			report: async ({ session, runs }, ctx) => {
				// The news before the write, so a crash between the two sends them again, with the same ids.
				const { told, titles } = await self.tx(async (tx) => {
					const told: { from: WorkspaceId; news: News[] }[] = [];
					const titles: string[] = [];

					for (const run of runs) {
						const known = await tx.get(rows, { key: run.key });

						if (known?.session !== session || known.from === undefined) continue;
						const before = checkValue(View, known.view) === undefined ? (known.view as RunView) : undefined;
						const news = newsOf(session, before, run);

						if (run.title !== before?.title) titles.push(run.title);

						if (news.length > 0 && !(await hasRuns(tx, sessionOf(known.from)))) {
							told.push({ from: known.from, news });
						}
					}

					return { told, titles };
				}, ctx);

				for (const { from, news } of told) {
					// A session that is gone takes no news, and the index goes on.
					await tell(runtime, from, news, ctx).catch((error: unknown) =>
						reportError("thermoloop: tell the chat of a run", error, BACKGROUND_CONTEXT),
					);
				}

				for (const title of titles) {
					await runtime.value.host
						.root(async (root) => {
							const named = await root.get(Workspace, { workspace: session });

							// The server has every tick.
							await withTicks(named, "rename")!.setName({ name: title.slice(0, 200) }, root);
						}, ctx)
						.catch((error: unknown) => reportError("thermoloop: name the session of a run", error, BACKGROUND_CONTEXT));
				}

				return self.tx(async (tx) => {
					for (const run of runs) {
						const known = await tx.get(rows, { key: run.key });

						// The key of a child run can be the key of a run that has another session.
						if (known !== undefined && known.session !== session) continue;
						const { from } = known ?? {};

						tx.put(rows, {
							key: run.key,
							session,
							...(from === undefined ? {} : { from }),
							startedAt: run.startedAt,
							view: run,
						});
					}

					return null;
				}, ctx);
			},
			list: ({ limit = Number.POSITIVE_INFINITY }, ctx) =>
				self.tx(async (tx) => {
					const views: RunView[] = [];

					// `by_start`.
					const newest = query(RunRows)
						.where((row) => gt(row.startedAt, 0))
						.orderBy((row) => row.startedAt, "desc");

					for await (const { view } of tx.rows(rows, newest)) {
						if (views.length >= limit) break;

						if (checkValue(View, view) === undefined) views.push(view as RunView);
					}

					return views;
				}, ctx),
			forget: ({ session }, ctx) =>
				self.tx(async (tx) => {
					// `by_session`.
					tx.deleteWhere(rows, (row) => eq(row.session, session));

					return null;
				}, ctx),
		};
	});
}
