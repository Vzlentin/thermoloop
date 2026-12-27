// A store that the first version of the table of the cards wrote, opened by the present one.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	createHost,
	defineFacet,
	type Facet,
	type Host,
	method,
	obj,
	openStore,
	Server,
	sqliteBackend,
} from "@earendil-works/pi-roam/v1";
import { openNodeSqliteDatabase, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { thermoloopPlugin } from "../plugin.ts";
import type { ServerHost } from "../principal.ts";
import { CardsV1 } from "../server/cards.ts";
import { RunStore, serveRunStore } from "../server/store.ts";

/** The store under its own name, with the table of version 1. */
const OldStore = thermoloopPlugin.local("run-store", {
	version: 1,
	params: {},
	members: { put: method(obj({})) },
});

const project = ids.workspace("home");
const card = { id: "1", title: "Fix it", text: "3 km", project, column: "review", order: 4, run: "fix-it-1" } as const;

type Own = { readonly kind: "server" };

/** Runs `work` on a host with the store at `path`, which `serve` serves. */
async function on<T>(path: string, serve: (host: ServerHost) => void, work: (host: Host<Own>) => Promise<T>) {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);

	const host = createHost<Own>({
		address: Server(),
		principal: { kind: "server" },
		principalKey: ({ kind }) => kind,
		store,
		onError: ({ kind }) => assert.fail(kind),
	});

	try {
		// SAFETY: the store asks nothing of the principal.
		const facet = defineFacet(serve) as unknown as Facet<Own>;

		await host.load([{ name: thermoloopPlugin.name, facet }], context);

		return await work(host);
	} finally {
		await host.close(context);
		await store.close(context);
	}
}

it("reads the cards that the first version wrote, and takes one without a project", async () => {
	const folder = await mkdtemp(join(tmpdir(), "thermoloop-store-"));
	const path = join(folder, "store.db");

	const serveOld = (host: ServerHost) => {
		host.serve(OldStore, (_params, self) => {
			const cards = self.table(CardsV1);

			return {
				put: (_args, ctx) =>
					self.tx(async (tx) => {
						tx.put(cards, card);

						return null;
					}, ctx),
			};
		});
	};

	const serveNow = (host: ServerHost) => {
		// Only a report of a run uses it.
		host.serve(ServerRuntime, { compose: () => ({}) as never });
		serveRunStore(host);
	};

	try {
		await on(path, serveOld, async (host) => (await host.get(OldStore, {}, context)).put({}, context));
		await on(path, serveNow, async (host) => {
			const store = await host.get(RunStore, {}, context);
			const cards = async () => (await store.cards.all.page({}, 10, context)).items;

			assert.deepEqual(await cards(), [card]);
			await store.edit({ id: card.id, title: card.title, text: card.text, goal: "Units" }, context);
			const { project: _gone, ...rest } = card;

			assert.deepEqual(await cards(), [{ ...rest, goal: "Units" }]);
		});
	} finally {
		await rm(folder, { recursive: true });
	}
});
