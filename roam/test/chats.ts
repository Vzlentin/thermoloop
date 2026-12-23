// The projects and chats of the owner, for the tests of the doors that an agent has.
import assert from "node:assert/strict";
import {
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	idOf,
	type SessionId,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { CodingToolsKind } from "@earendil-works/pi-roam/v1/tools";
import type { RootCtx } from "../principal.ts";
import type { RoamHost } from "./roam-host.ts";

/** The namespace of the workflow tools in code mode. */
export const TOOLS = "tools.vzlentin__thermoloop__workflows";

/** A project of the owner, whose sessions work in the folder of the test, or in the one of another machine. */
export async function makeProject(
	{ server, owner, pi, cwd }: RoamHost,
	input: { readonly folder: FolderPath; readonly machine?: MachineId } = { folder: cwd },
	name = "Home",
): Promise<WorkspaceId> {
	return server.host.root(async (ctx) => {
		const by = { kind: "person", person: owner.person } as const;
		const asked = { workspace: pi, name, input, by };

		return (await makeWorkspace(await ctx.get(Things, {}), Project, asked, ctx)).workspace;
	}, context);
}

export async function makeSession({ server, owner, model }: RoamHost, workspace: WorkspaceId): Promise<SessionId> {
	return server.host.root(async (ctx) => {
		const by = { kind: "person", person: owner.person } as const;
		const asked = { workspace, name: "Chat", input: { model }, by };

		return sessionOf((await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, asked, ctx)).workspace);
	}, context);
}

/** Takes bash from the agents of a session, or of a place. */
export async function withoutBash({ server, owner }: RoamHost, workspace: WorkspaceId): Promise<void> {
	await server.host.root(async (ctx) => {
		const by = { kind: "person", person: owner.person } as const;
		const off = { workspace, name: "Coding tools", input: { disabled: ["bash" as const] }, by };

		await makeThing(await ctx.get(Things, {}), CodingToolsKind, off, ctx);
	}, context);
}

/** The main conversation of a session, as the owner has it. */
export async function mainOf(session: SessionId, ctx: RootCtx) {
	const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
	const [row] = (await until(things.list, ({ rows }) => rows.length > 0, ctx)).rows;

	assert.ok(row);
	const thing = idOf(AgentKind, row);

	assert.ok(thing);
	const agent = await ctx.get(AgentKind.contract, { workspace: session, thing });
	const main = await until(agent.main, (key) => key !== null, ctx);

	assert.ok(main);

	return ctx.get(AgentConversation, { session, conversation: main });
}

/** Sends the main agent of a session to work, as the owner, with the words "Go.". */
export async function go({ asOwner }: RoamHost, session: SessionId): Promise<void> {
	await asOwner(async (ctx) => {
		const send = withTicks(await mainOf(session, ctx), "send");

		await send?.submit({ parts: ["Go."], whenBusy: "steer", requestId: uuidv7() }, ctx);
	});
}

/** The newest entries of the main conversation of a session, newest first. */
export async function entriesIn({ asOwner }: RoamHost, session: SessionId): Promise<unknown[]> {
	return asOwner(async (ctx) => {
		const read = withTicks(await mainOf(session, ctx), "read");

		return ((await read?.entries({ limit: 20, order: "descending" }, ctx)) ?? { items: [] }).items;
	});
}

/** The kinds of the entries in the main conversation of a session. */
export async function kindsIn(host: RoamHost, session: SessionId): Promise<string[]> {
	return (await entriesIn(host, session)).map((entry) => (entry as { kind: string }).kind);
}

/** How many of the newest entries of the main conversation of a session contain `text`. */
export async function countIn(host: RoamHost, session: SessionId, text: string): Promise<number> {
	return (await entriesIn(host, session)).filter((entry) => JSON.stringify(entry).includes(text)).length;
}
