// Pi Roam's real server with the plugin, whose sessions run in real processes, so `restart` is a real kill. The verbs
// go through the server, as for a person. The test answers the model.
import { once } from "node:events";
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	type SessionId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import {
	ids,
	owner as ownerOf,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import type { FakeTurn, HostUnderTest } from "../../../packages/workflows/test/conformance.ts";
import type { RunView, StartRequest } from "../../../packages/workflows/verbs.ts";
import { Runs } from "../contract.ts";
import type { RootCtx } from "../principal.ts";
import { FOLDER } from "./fake-machine/contract.ts";
import { ADDRESS, type ModelAnswer, type ModelRequest, Probe } from "./fake-model/contract.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** What an install of the plugin has: the package.json that lists it, its folders, and the packages that they import. */
const INSTALLED = [
	"package.json",
	"extensions/roam",
	"packages/workflows",
	"packages/kit",
	"node_modules/@earendil-works/pi-schema",
	"node_modules/psychoscript",
	"node_modules/acorn",
];

/** The plugins of the tests. */
const FAKES = ["fake-model", "fake-machine"];

/** The compiled code of the server and the workers. V8 checks each file against its source before it takes it. */
const COMPILED = join(ROOT, "node_modules", ".cache", "roam-tests");

// Each server builds all plugins with esbuild. Its garbage collector and its threads took most of the CPU of a run, and
// the test files run side by side.
process.env.GOGC ??= "800";

process.env.GOMAXPROCS ??= "4";

/** A request to the model, with the system prompt. */
type RoamTurn = FakeTurn & Pick<ModelRequest, "system">;

export interface RoamHost extends Omit<HostUnderTest, "turns"> {
	/** Starts a run from `from`, or from Pi itself. */
	start(request: StartRequest, from?: WorkspaceId): Promise<RunView>;
	readonly server: TestServer;
	readonly owner: PagePerson;
	/** The place right below which the runs get their sessions. */
	readonly pi: WorkspaceId;
	readonly cwd: FolderPath;
	readonly model: ModelChoice;
	/** The folder of the fake machine, which `openStudio` makes. */
	readonly machineDir: string;
	turns(answer: (turn: RoamTurn) => ModelAnswer | Promise<ModelAnswer>): void;
	/** Runs `call` as the owner, over a link as a page has. */
	asOwner<T>(call: (ctx: RootCtx) => Promise<T>): Promise<T>;
	/** The sessions that have a process now. */
	sessions(): Promise<SessionId[]>;
	/** Stops the server and starts it again on the same data, as `TestServer.restart` does. */
	restartServer(): Promise<void>;
	close(): Promise<void>;
}

let installed: string | undefined;

/** The folder of the plugins as they are installed: one copy for all servers of this process, which only read it. */
function install(): string {
	if (installed !== undefined) return installed;
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "thermoloop-installed-")));

	process.once("exit", () => rmSync(folder, { recursive: true, force: true }));

	// A plugin cannot import the contracts of the running Pi Roam when that is in the node_modules of the plugin.
	for (const path of INSTALLED) cpSync(join(ROOT, path), join(folder, "thermoloop", path), { recursive: true });

	// Pi Roam refuses a plugin inside another one.
	for (const name of FAKES) {
		cpSync(fileURLToPath(new URL(name, import.meta.url)), join(folder, name), { recursive: true });
	}

	installed = folder;

	return folder;
}

export async function openRoamHost(): Promise<RoamHost> {
	const folder = await realpath(await mkdtemp(join(tmpdir(), "thermoloop-roam-")));
	const configDir = join(folder, "home", ".config", "workflows");
	const cwd = join(folder, "work");
	const dataDir = join(folder, "data");
	const plugins = install();
	const machineDir = join(folder, "studio");
	const environment = { HOME: process.env.HOME, PATH: process.env.PATH };
	let answer: (turn: RoamTurn) => ModelAnswer | Promise<ModelAnswer> = () => ({ fail: "the test expects no turn" });

	await mkdir(configDir, { recursive: true });
	await mkdir(cwd);
	await mkdir(dataDir, { mode: 0o700 });
	await mkdir(COMPILED, { recursive: true });
	await symlink(COMPILED, join(dataDir, "cache"));

	const model = createServer(async (request, response) => {
		const chunks: Buffer[] = [];

		for await (const chunk of request) chunks.push(chunk);
		const { prompt, model: id, system }: ModelRequest = JSON.parse(Buffer.concat(chunks).toString());

		response.end(JSON.stringify(await answer({ prompt, model: `faux/${id}`, system })));
	});

	model.listen(0, "127.0.0.1");
	await once(model, "listening");
	// The processes of the sessions inherit the environment of the test.
	process.env.HOME = join(folder, "home");
	process.env[FOLDER] = machineDir;
	process.env[ADDRESS] = `http://127.0.0.1:${(model.address() as AddressInfo).port}`;

	const closeModel = async () => {
		model.closeAllConnections();
		model.close();
		Object.assign(process.env, environment);
		await rm(folder, { recursive: true, force: true });
	};

	let server = await testServer(
		{
			dataDir,
			plugins: [TEST_MODEL_PROVIDER, ...["thermoloop", ...FAKES].map((name) => join(plugins, name))],
		},
		context,
	).catch(async (error: unknown) => {
		await closeModel();
		throw error;
	});

	const owner = await ownerOf(server, context);
	const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const provider = await testModelProvider(server, { workspace: pi, by: owner }, context);
	let page = await server.client(owner, context);
	const choice = { provider, model: ids.model("faux-1"), thinking: "off" } as const;

	const asOwner = <T>(call: (ctx: RootCtx) => Promise<T>) => page.root(call, context);

	const processes = async () =>
		Object.entries(await server.workers(context)).flatMap(([session, worker]) =>
			"pid" in worker ? [{ session: session as SessionId, pid: worker.pid }] : [],
		);

	const active = (session: SessionId) =>
		server.host.root(async (ctx) => (await ctx.get(Probe, { session })).active({}, ctx), context);

	return {
		get server() {
			return server;
		},
		owner,
		pi,
		cwd: ids.folder(cwd),
		configDir,
		model: choice,
		machineDir,
		defaultModel: "faux/faux-1",
		otherModel: "faux/faux-thinking",
		asOwner,
		turns(next) {
			answer = next;
		},
		start: (request, from = pi) =>
			asOwner(async (ctx) => (await ctx.get(Runs, { workspace: from })).start({ request, model: choice }, ctx)),
		list: () => asOwner(async (ctx) => (await ctx.get(Runs, { workspace: pi })).list({}, ctx)),
		show: (key, wait) =>
			asOwner(async (ctx) =>
				(await ctx.get(Runs, { workspace: pi })).show(wait === undefined ? { key } : { key, wait }, ctx),
			),
		answer: (key, question, text) =>
			asOwner(async (ctx) => (await ctx.get(Runs, { workspace: pi })).answer({ key, question, text }, ctx)),
		stop: (key) => asOwner(async (ctx) => (await ctx.get(Runs, { workspace: pi })).stop({ key }, ctx)),
		person: {
			asked: (input) => asOwner(async (ctx) => (await ctx.get(Runs, { workspace: pi })).asked(input, ctx)),
			change: ({ key }) => asOwner(async (ctx) => (await ctx.get(Runs, { workspace: pi })).change({ key }, ctx)),
			patch: ({ key, path }) =>
				asOwner(async (ctx) => (await ctx.get(Runs, { workspace: pi })).patch({ key, path }, ctx)),
		},
		sessions: async () => (await processes()).map(({ session }) => session),
		async restartServer() {
			server = await server.restart(context);
			page = await server.client(owner, context);
		},
		async restart() {
			const killed = await processes();
			const runtime = await server.host.registry(ServerRuntime, context);
			const runner = await runtime.value.runner(context);

			for (const { pid } of killed) process.kill(pid, "SIGKILL");

			for (const { session, pid } of killed) {
				while ((await processes()).some((now) => now.pid === pid)) await delay(10);
				// A session that crashed waits before it starts again, longer after each crash.
				runner?.retry(session);
			}

			await Promise.all(killed.map(({ session }) => active(session)));
		},
		async idle() {
			const states = await Promise.all((await processes()).map(({ session }) => active(session)));

			return states.every((state) => !state);
		},
		async close() {
			try {
				await server.close(context);
			} finally {
				await closeModel();
			}
		},
	};
}

/** Runs a test on a host of its own. */
export async function onRoam(run: (host: RoamHost) => Promise<void>): Promise<void> {
	const host = await openRoamHost();

	try {
		await run(host);
	} finally {
		await host.close();
	}
}

/** Repeats `read` until `done` holds. It gives up before the timeout of the test, which would leave the server open. */
export async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
	const end = Date.now() + 60_000;

	for (;;) {
		const value = await read();

		if (done(value)) return value;

		if (Date.now() > end) throw new Error(`gave up on ${JSON.stringify(value)}`);
		await delay(50);
	}
}
