// The index of the runs: the session of each run, and how the run was when its session last reported it.
import {
	arr,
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
	str,
	union,
	unknown,
} from "@earendil-works/p4/v1";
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
		/** Gives the run a session, unless it has one. */
		claim: method(obj({ key: str(), session: SessionId })),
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
			claim: ({ key, session }, ctx) =>
				self.tx(async (tx) => {
					if ((await tx.get(rows, { key })) === undefined) tx.put(rows, { key, session, startedAt: 0, view: null });

					return null;
				}, ctx),
			report: ({ session, runs }, ctx) =>
				self.tx(async (tx) => {
					for (const run of runs) {
						const known = await tx.get(rows, { key: run.key });

						// The key of a child run can be the key of a run that has another session.
						if (known !== undefined && known.session !== session) continue;
						tx.put(rows, { key: run.key, session, startedAt: run.startedAt, view: run });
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
