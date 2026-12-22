// The index of the runs: the session of each run, and how the run was when its session last reported it.
import {
	arr,
	bool,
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
	type Schema,
	SessionId,
	sessionOf,
	str,
	union,
	unknown,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { RunView } from "../workflows/verbs.ts";
import { schemasOf } from "./contract.ts";
import { thermoloopPlugin } from "./plugin.ts";
import type { ServerHost } from "./principal.ts";

const View = RunView as unknown as Schema<RunView>;
const Views = schemasOf("list").output;

export const RunStore = thermoloopPlugin.local("run-store", {
	version: 1,
	params: {},
	members: {
		sessionOf: method(obj({ key: str() }), union([SessionId, nul()])),
		/** Whether `session` is the session of the run `key`, or of a run above it: one whose agent started it. */
		isWithin: method(obj({ key: str(), session: SessionId }), bool()),
		/** Gives the run a session, unless it has one. `from` is the session or the place that it starts from. */
		claim: method(obj({ key: str(), session: SessionId, from: WorkspaceId })),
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
		/** Only for the run that the session was made for, and not for its child runs. */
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

		return {
			sessionOf: ({ key }, ctx) => self.tx(async (tx) => (await tx.get(rows, { key }))?.session ?? null, ctx),
			isWithin: ({ key, session }, ctx) =>
				self.tx(async (tx) => {
					let at: WorkspaceId | undefined = (await tx.get(rows, { key }))?.session;

					while (at !== undefined) {
						const holder = sessionOf(at);
						let from: WorkspaceId | undefined;

						// `by_session`.
						for await (const row of tx.rows(
							rows,
							query(RunRows).where((run) => eq(run.session, holder)),
						)) {
							from ??= row.from;
						}

						// A session that no run was made in is a chat.
						if (from === undefined) return false;

						if (holder === session) return true;
						at = from;
					}

					return false;
				}, ctx),
			claim: ({ key, session, from }, ctx) =>
				self.tx(async (tx) => {
					if ((await tx.get(rows, { key })) === undefined) {
						tx.put(rows, { key, session, from, startedAt: 0, view: null });
					}

					return null;
				}, ctx),
			report: ({ session, runs }, ctx) =>
				self.tx(async (tx) => {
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
				}, ctx),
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
