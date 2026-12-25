// The index of the runs: the session of each run, and how the run was when its session last reported it.
import {
	and,
	arr,
	bool,
	BACKGROUND_CONTEXT,
	checkValue,
	eq,
	gt,
	int,
	invalid,
	json,
	method,
	nul,
	obj,
	opt,
	queries,
	query,
	isNull,
	not,
	reportError,
	SessionId,
	sessionOf,
	str,
	type Tx,
	union,
	unknown,
	uuidv7,
	Workspace,
	WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { type News, newsOf } from "../../../packages/workflows/news.ts";
import { factsOf, goesOn, landOf } from "../../../packages/workflows/outcome.ts";
import { LandFacts, RunView } from "../../../packages/workflows/verbs.ts";
import { AskedOf, roamSchema, RunLine, schemasOf } from "../contract.ts";
import { thermoloopPlugin } from "../plugin.ts";
import type { ServerHost } from "../principal.ts";
import { CARD_MEMBERS, followRun, forgetRuns, serveCards } from "./cards.ts";
import { tell } from "./news.ts";
import { runLineOf } from "./run-list.ts";

const View = roamSchema<RunView>(RunView);
const Views = schemasOf("list").output;

const Facts = roamSchema<LandFacts>(LandFacts);

/** Where a run was put: the project of its session, or Pi, and the machine that it works on. */
const Home = obj({ place: WorkspaceId, machine: MachineId });

/** `land` lands the branch of `run`. */
const Landing = obj({ land: str(), run: str() });

/** The chat whose agent started a run, and the last question of the run that is for the person. */
const Chat = obj({ key: str(), chat: WorkspaceId, asked: opt(int()) });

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
		claim: method(obj({ key: str(), session: SessionId, from: WorkspaceId, home: opt(Home) })),
		/** The session of a run, how it was at its last report, and its machine. */
		find: method(
			obj({ key: str() }),
			union([obj({ session: SessionId, view: opt(View), machine: opt(MachineId) }), nul()]),
		),
		/** The runs that are not child runs, the newest first, the lands among them. */
		lines: queries(union([RunLine, nul()]), { newest: obj({}) }),
		homes: queries(obj({ key: str(), place: WorkspaceId }), { all: obj({}) }),
		landings: queries(Landing, { all: obj({}) }),
		chats: queries(Chat, { all: obj({}) }),
		/** Whether the chat that started the run still holds this question. */
		isHeld: method(AskedOf, bool()),
		toPerson: method(AskedOf),
		/** Whether an agent of `chat` started the run. */
		isOf: method(obj({ key: str(), chat: WorkspaceId }), bool()),
		/** The key of the next land of `run`: the one of its last land until that has ended, so two starts give one land. */
		nextLand: method(obj({ run: str() }), str()),
		/** The lands of `run` that have a session. */
		landsOf: method(obj({ run: str() }), arr(obj({ key: str(), session: SessionId }))),
		/** What the lands of `run` did: each fact is that of the last land that has it, a `landed` with `from` first. */
		landFacts: method(obj({ run: str() }), Facts),
		/**
		 * Keeps the runs with the moves of their cards, names the session after the title of its run, and tells the chat
		 * whose agent started a run when that run asks a question or ends.
		 */
		report: method(obj({ session: SessionId, runs: arr(View) })),
		/** The runs that a session reported, the newest first. */
		list: method(obj({ limit: opt(int()) }), Views),
		/** Forgets the runs of a session. */
		forget: method(obj({ session: SessionId })),
		...CARD_MEMBERS,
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

const RunHomeRows = thermoloopPlugin.table("run-homes", {
	version: 1,
	columns: { key: str(), place: WorkspaceId, machine: str<MachineId>() },
	key: ["key"],
});

/** The one link between a run and the lands of its branch. The key of a later land is greater. */
const LandRows = thermoloopPlugin.table("run-lands", {
	version: 1,
	columns: { land: str(), run: str() },
	key: ["land"],
	indexes: { by_run: ["run"] },
});

/** The runs that the agent of a chat started. A chat that is gone holds nothing. */
const ChatRows = thermoloopPlugin.table("run-chats", {
	version: 1,
	columns: { key: str(), chat: WorkspaceId, asked: opt(int()) },
	key: ["key"],
	indexes: { by_chat: ["chat"] },
});

/** The view in a row, when it has the shape of this version. */
function readView(view: unknown): RunView | undefined {
	// SAFETY: the schema checked it.
	return checkValue(View, view) === undefined ? (view as RunView) : undefined;
}

/** The state in a view, also in one of another version. */
function stateOf(view: unknown): unknown {
	// SAFETY: the reports of any version are objects, and a claim without a report is null.
	return (view as { state?: unknown } | null | undefined)?.state;
}

export function serveRunStore(host: ServerHost): void {
	host.serve(RunStore, (_params, self) => {
		const rows = self.table(RunRows);
		const homes = self.table(RunHomeRows);
		const lands = self.table(LandRows);
		const chats = self.table(ChatRows);
		const runtime = self.registry(ServerRuntime);

		/** The keys of the lands of `run`, the newest last. */
		const landKeys = async (tx: Tx, run: string): Promise<string[]> => {
			const keys: string[] = [];

			// `by_run`.
			for await (const { land } of tx.rows(
				lands,
				query(LandRows).where((row) => eq(row.run, run)),
			)) {
				keys.push(land);
			}

			return keys.sort();
		};

		/** The run, or its last land, that goes on. */
		const openRunOf = async (tx: Tx, run: string): Promise<string | undefined> => {
			for (const key of [run, ...(await landKeys(tx, run)).slice(-1)]) {
				if (goesOn({ state: stateOf((await tx.get(rows, { key }))?.view) })) return key;
			}

			return undefined;
		};

		const isOpenIn = async (tx: Tx, key: string, project: WorkspaceId): Promise<boolean | undefined> => {
			const place = (await tx.get(homes, { key }))?.place;

			// A land shows on the card of its run.
			if (place !== project || (await tx.get(lands, { land: key })) !== undefined) return undefined;

			return goesOn({ state: stateOf((await tx.get(rows, { key }))?.view) });
		};

		const { cards, members } = serveCards(self, openRunOf, isOpenIn);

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
			...members,
			sessionOf: ({ key }, ctx) => self.tx(async (tx) => (await tx.get(rows, { key }))?.session ?? null, ctx),
			isWithin: ({ key, session }, ctx) =>
				self.tx(async (tx) => {
					const asking = (await tx.get(rows, { key }))?.session;

					if (asking === undefined) return false;

					return (await lineOf(tx, asking)).includes(session) || (await lineOf(tx, session)).includes(asking);
				}, ctx),
			find: ({ key }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(rows, { key });

					if (row === undefined) return null;
					const view = readView(row.view);
					const machine = (await tx.get(homes, { key }))?.machine;

					return {
						session: row.session,
						...(view === undefined ? {} : { view }),
						...(machine === undefined ? {} : { machine }),
					};
				}, ctx),
			lines: self.queries(
				rows,
				{
					reads: ["session", "view"],
					map: ({ session, view }) => {
						const known = readView(view);

						return known === undefined ? null : runLineOf(session, known);
					},
				},
				{
					// `by_start`.
					newest: (_args: Record<string, never>) =>
						query(RunRows)
							.where((row) => and(gt(row.startedAt, 0), not(isNull(row.from))))
							.orderBy((row) => row.startedAt, "desc"),
				},
			),
			homes: self.queries(
				homes,
				{ reads: ["key", "place"], map: ({ key, place }) => ({ key, place }) },
				{ all: (_args: Record<string, never>) => query(RunHomeRows) },
			),
			landings: self.queries(
				lands,
				{ reads: ["land", "run"], map: ({ land, run }) => ({ land, run }) },
				{ all: (_args: Record<string, never>) => query(LandRows) },
			),
			chats: self.queries(
				chats,
				{
					reads: ["key", "chat", "asked"],
					map: ({ key, chat, asked }) => ({ key, chat, ...(asked === undefined ? {} : { asked }) }),
				},
				{ all: (_args: Record<string, never>) => query(ChatRows) },
			),
			isHeld: ({ run, question }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(chats, { key: run });

					return row !== undefined && row.asked !== question;
				}, ctx),
			toPerson: ({ run, question }, ctx) =>
				self.tx(async (tx) => {
					if ((await tx.get(chats, { key: run })) !== undefined) tx.update(chats, { key: run }, { asked: question });

					return null;
				}, ctx),
			isOf: ({ key, chat }, ctx) => self.tx(async (tx) => (await tx.get(chats, { key }))?.chat === chat, ctx),
			nextLand: ({ run }, ctx) =>
				self.tx(async (tx) => {
					const last = (await landKeys(tx, run)).at(-1);

					if (last !== undefined) {
						const view = readView((await tx.get(rows, { key: last }))?.view);

						if (view === undefined || goesOn(view)) return last;

						if (landOf(view)?.isDone === true) throw invalid("args", "the branch of this run is on main already");
					}

					const land = `land-${uuidv7()}`;

					tx.put(lands, { land, run });

					return land;
				}, ctx),
			landsOf: ({ run }, ctx) =>
				self.tx(async (tx) => {
					const found: { key: string; session: SessionId }[] = [];

					for (const key of await landKeys(tx, run)) {
						const session = (await tx.get(rows, { key }))?.session;

						if (session !== undefined) found.push({ key, session });
					}

					return found;
				}, ctx),
			landFacts: ({ run }, ctx) =>
				self.tx(async (tx) => {
					const views: RunView[] = [];

					for (const key of await landKeys(tx, run)) {
						const view = readView((await tx.get(rows, { key }))?.view);

						if (view !== undefined) views.push(view);
					}

					return factsOf(views);
				}, ctx),
			claim: ({ key, session, from, home }, ctx) =>
				self.tx(async (tx) => {
					if ((await tx.get(rows, { key })) === undefined) {
						const isChat = home !== undefined && from !== home.place && !(await hasRuns(tx, sessionOf(from)));

						if (isChat) tx.put(chats, { key, chat: from });
						tx.put(rows, { key, session, from, startedAt: 0, view: null });

						if (home !== undefined) tx.put(homes, { key, ...home });
					}

					return null;
				}, ctx),
			report: async ({ session, runs }, ctx) => {
				// The news before the write, so a crash between the two sends them again, with the same ids.
				const { told, titles } = await self.tx(async (tx) => {
					const told: { from: WorkspaceId; run: RunView; news: News[] }[] = [];
					const titles: string[] = [];

					for (const run of runs) {
						const known = await tx.get(rows, { key: run.key });

						if (known?.session !== session || known.from === undefined) continue;
						const before = readView(known.view);
						const news = newsOf(before, run);

						if (run.title !== before?.title) titles.push(run.title);

						if (news.length > 0 && !(await hasRuns(tx, sessionOf(known.from)))) {
							told.push({ from: known.from, run, news });
						}
					}

					return { told, titles };
				}, ctx);

				for (const { from, run, news } of told) {
					// The session of a run that asks can close its link while the chat still takes the news, so they do not end
					// with its call. A chat that is gone takes no news, and the index goes on.
					await tell(runtime, from, session, run, news, BACKGROUND_CONTEXT).catch((error: unknown) =>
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

						// A repeated report moves no card, because the person can have moved it since.
						if (stateOf(known?.view) !== run.state) {
							await followRun(tx, cards, run, (await tx.get(lands, { land: run.key }))?.run);
						}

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
						const known = readView(view);

						if (known !== undefined) views.push(known);
					}

					return views;
				}, ctx),
			forget: ({ session }, ctx) =>
				self.tx(async (tx) => {
					const keys: string[] = [];

					// `by_session`.
					for await (const { key } of tx.rows(
						rows,
						query(RunRows).where((run) => eq(run.session, session)),
					)) {
						keys.push(key);
					}

					await forgetRuns(tx, cards, keys);
					// `by_chat`.
					tx.deleteWhere(chats, (row) => eq(row.chat, session));

					for (const key of keys) {
						tx.delete(rows, { key });
						tx.delete(homes, { key });
						tx.delete(chats, { key });
						tx.delete(lands, { land: key });
						// `by_run`.
						tx.deleteWhere(lands, (row) => eq(row.run, key));
					}

					return null;
				}, ctx),
		};
	});
}
