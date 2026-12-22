/** The process of a host: its lock, its store, its socket, its idle exit and its close when its install changes. */
import { once } from "node:events";
import { mkdirSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { createEventBus, getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import * as durable from "@earendil-works/pi-durable";
import { createRegistry, type Extension, Harness, type HarnessSettings } from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import { childContext } from "../children/context.ts";
import { library, type Place } from "../children/library.ts";
import { piDefaults } from "../children/model.ts";
import { savedTrust } from "../children/trust.ts";
import { statePaths } from "../protocol/paths.ts";
import { errorMessage, HOST_CLOSING, onLines, type Reply, STORE_LOCK_WAIT_MS } from "../protocol/requests.ts";
import type { Send } from "../tool.ts";
import { type Connection, serveWatch, type WatchOptions } from "./connection.ts";
import { deliver } from "./deliveries.ts";
import { type Base, handleRequest } from "./dispatch.ts";
import { loadEntries, type LoadedEntries } from "./entries.ts";
import { ConversationEnvs } from "./envs.ts";
import { fileStamp, HARNESS_INSTALL, watchInstall } from "./install.ts";
import { takeLock } from "./lock.ts";
import { HostMcp } from "./mcp.ts";
import { Push } from "./push.ts";
import { CORE_TYPES, isPassive, type Line, parseLine } from "./request-lines.ts";
import { SESSION_END_MS, Sessions } from "./sessions.ts";
import { subagentTool } from "./tools.ts";

/**
 * The host exits after this long with no connection, no work, no sleep that ends, no busy entry, no delivery that waits
 * for a connected Pi session and no request.
 */
const IDLE_EXIT_MS = 5 * 60_000;

/** The time after which a bash call that sets no timeout stops. */
const BASH_TIMEOUT_SECONDS = 300;

/** How long the close waits for the replies to reach clients that do not read them. */
const REPLY_WRITE_MS = 2000;

const context = BACKGROUND_CONTEXT;

export type Host = {
	/** Resolves once the host has closed, by `close()`, the idle exit, or a store failure. */
	readonly closed: Promise<void>;
	close(): Promise<void>;
};

/**
 * Runs the host `host` of the directory `cwd` in this process: the store and the socket in the host's state directory
 * (`statePaths`), and the children's models from `models`. It is undefined when another host holds the lock.
 */
export async function runHost(options: {
	readonly host: string;
	readonly cwd: string;
	readonly models: Models;
	/** For tests: the idle time before the host exits. Default 5 minutes. */
	readonly idleExitMs?: number;
	/** For tests: the time after which a bash call that sets no timeout stops. Default 300 seconds. */
	readonly bashTimeoutSeconds?: number;
	/** For tests: how long a Pi session may have no open `answers` request before it ends. Default 30 seconds. */
	readonly sessionEndMs?: number;
	/** For tests: the folder of the harness package whose change closes the host. Default the package that holds this module. */
	readonly install?: string;
}): Promise<Host | undefined> {
	const {
		host,
		cwd,
		models,
		idleExitMs = IDLE_EXIT_MS,
		bashTimeoutSeconds = BASH_TIMEOUT_SECONDS,
		sessionEndMs = SESSION_END_MS,
		install = HARNESS_INSTALL,
	} = options;

	const manifest = join(install, "package.json");
	const manifestStamp = fileStamp(manifest);
	const { dir: stateDir, socket: socketPath } = statePaths(host);
	mkdirSync(stateDir, { recursive: true, mode: 0o700 });
	const lock = takeLock(stateDir);

	if (lock === undefined) return undefined;
	rmSync(socketPath, { force: true });

	const warn = (cause: unknown) => process.stderr.write(`warning: ${errorMessage(cause)}\n`);
	const registry = createRegistry();
	const agentDir = getAgentDir();
	const envs = new ConversationEnvs(host);
	// Each script runs in a worker thread, in a VM of at most 256 MB, as in Pi.
	const sandbox = new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 });
	let entries: LoadedEntries | undefined;
	let mcp: HostMcp | undefined;
	let harness: Harness | undefined;
	let push: Push | undefined;
	let sessions: Sessions | undefined;

	/** Closes what is open, in order, and gives the lock back. */
	const closeOpened = async () => {
		try {
			// Entries close first: an entry may still need the open harness. The sandbox closes before the harness, so a
			// script that runs gets no outcome and continues after a restart.
			await entries?.close();
			await sandbox.close();
			await push?.close();
			await sessions?.close();
			await harness?.close(context);
			await mcp?.close();
			await envs.cleanup(context);
		} finally {
			rmSync(socketPath, { force: true });
			lock.close();
		}
	};

	/** Opens the host up to its socket. */
	const open = async () => {
		// The settings and the packages of the host directory, as a Pi session there with the saved trust has them.
		const trusted = savedTrust(cwd);
		const settings = SettingsManager.create(cwd, agentDir, { projectTrusted: trusted });

		// Entries get `place` before the harness is open, and use its store later.
		const place: Place = {
			get store() {
				if (harness === undefined) throw new Error("The host is not open yet");

				return harness;
			},
			models,
			get registry() {
				return registry.snapshot();
			},
			defaults: () => piDefaults(models, settings, cwd),
		};

		const loaded = await loadEntries(agentDir, settings, CORE_TYPES, {
			durable,
			children: library,
			place,
			stateDir,
			cwd,
			events: createEventBus(),
			deliver,
			warn,
		});

		entries = loaded;
		mcp = new HostMcp({ registry, sandbox, agentDir, cwd, trusted, models, warn });

		// A child calls the host in this process, not through the socket, so a long `wait` cannot hold up the requests of
		// a connection.
		const send: Send = (request, signal) => handleRequest(request, { ...base, signal });
		const selected = [childContext(bashTimeoutSeconds), subagentTool(send), ...mcp.extensions, ...loaded.extensions];

		for (const extension of [...selected, library.extension, library.answerExtension]) registry.install(extension);
		// A program that reads the store file can hold its lock, so wait longer than 5 s for it. node:sqlite waits
		// synchronously, so such a wait stops the event loop for as long as it lasts.
		const db = await openNodeSqliteDatabase(join(stateDir, "durable.sqlite"), { busyTimeoutMs: STORE_LOCK_WAIT_MS });

		const opened = await Harness.open(
			// The storage owns `db`: it closes it when its open fails and when it closes.
			await SqliteStorage.open(db),
			{
				models,
				registry,
				settings: piSettings(settings, selected),
				env: (target, envContext) => envs.env(target, envContext),
				onReport: (report) => warn(report.error),
			},
			context,
		);

		harness = opened;
		mcp.start();
		await loaded.open(opened);

		// The children outlive every request: each has an anchor task in the root conversation.
		const owner = { kind: "detached", root: await opened.root(context) } as const;
		const pushHost = { harness: opened, place, owner, warn };
		push = new Push(pushHost);
		sessions = await Sessions.open(pushHost, sessionEndMs);
		const base: Base = { ...pushHost, settings, agentDir, push, sessions, cwd };
		// The resumed tasks call the host, such as the tool of a child, so they resume only once `base` is set.
		opened.resume();

		return { base, entries: loaded };
	};

	const opened = await open().catch(async (cause: unknown) => {
		await closeOpened();
		throw cause;
	});

	const { base } = opened;

	/** The signal of each open connection. */
	const connections = new Map<Socket, AbortController>();
	/** The request chains in flight, which the close awaits. */
	const inFlight = new Set<Promise<unknown>>();
	/** The reply writes in flight, which the close awaits for at most `REPLY_WRITE_MS`. */
	const writes = new Set<Promise<unknown>>();
	/** The time of the last request, or of the last idle check that found the host busy. */
	let lastActivity = Date.now();
	let closing: Promise<void> | undefined;

	const track = (set: Set<Promise<unknown>>, promise: Promise<unknown>) => {
		const settle = () => set.delete(promise);
		set.add(promise);
		promise.then(settle, settle);
	};

	/** The reply to `line`. A line that comes while the host closes runs no handler. */
	const answer = async (text: string, connection: Connection): Promise<Reply> => {
		try {
			// A client can set an entry and send its request before the watch sees the file.
			if (closing === undefined && opened.entries.stale()) void close();

			if (closing !== undefined) throw new Error(HOST_CLOSING);
			const line = parseLine(text, opened.entries.requests);

			if (!isPassive(line)) lastActivity = Date.now();

			return { ok: true, value: await serve(line, connection) };
		} catch (error) {
			return { ok: false, error: errorMessage(error) };
		}
	};

	const serve = (line: Line, connection: Connection): Promise<unknown> => {
		const { signal } = connection;

		if (line.kind === "core") return handleRequest(line.request, { ...base, signal, connection });
		const { request, served } = line;

		return served.handle === undefined
			? serveWatch(connection, (watch: WatchOptions) => served.watch(request, watch))
			: served.handle(request, { signal });
	};

	const server = createServer((socket) => {
		const abort = new AbortController();
		connections.set(socket, abort);
		let queue = Promise.resolve();
		onLines(socket, (line) => {
			// The line acks the reply that waits on this socket when it arrives, before it waits in the queue.
			base.push.lineOn(socket);
			queue = queue.then(async () => {
				let afterReply: ((written: Promise<boolean>) => void) | undefined;
				const reply = await answer(line, { socket, signal: abort.signal, afterReply: (run) => (afterReply = run) });
				const written = writeLine(socket, reply);
				track(writes, written);
				afterReply?.(written);
			});
			track(inFlight, queue);
		});
		socket.on("error", () => socket.destroy());
		socket.on("close", () => {
			connections.delete(socket);
			abort.abort();
		});
	});

	server.listen(socketPath);

	// It rejects with the error of a server that cannot listen.
	await once(server, "listening").catch(async (cause: unknown) => {
		await closeOpened();
		throw cause;
	});

	/** Stops the requests with the error `The host is closing`, waits until their replies are written, then closes. */
	const close = () => {
		closing ??= (async () => {
			clearInterval(timer);
			stopWatch();
			// The waits of the push end, and the socket closes that follow are not session ends.
			void base.push.close();
			void base.sessions.close();
			server.close();

			for (const abort of connections.values()) abort.abort(new Error(HOST_CLOSING));

			// Each handler reads its signal or ends once the push closes, so this needs no timeout.
			while (inFlight.size > 0) await Promise.allSettled(inFlight);
			await Promise.race([Promise.allSettled(writes), sleep(REPLY_WRITE_MS, undefined, { ref: false })]);

			for (const socket of connections.keys()) socket.destroy();
			await closeOpened();
		})();

		return closing;
	};

	const timer = setInterval(
		() => {
			// A connection with an open `answers` request keeps the host running only while a delivery waits for its caller. A
			// task that waits for a signal, such as the answer of a person, does not: the request that brings the signal starts
			// a host.
			const { active, at } = base.harness.wake();

			const busy =
				active ||
				at !== undefined ||
				[...connections.keys()].some((socket) => !base.push.listens(socket)) ||
				base.push.delivering() ||
				opened.entries.busy();

			if (busy) lastActivity = Date.now();
			else if (Date.now() - lastActivity >= idleExitMs) close().catch(warn);
		},
		// Often enough that the host closes soon after its idle time: each minute by default.
		idleExitMs / 5,
	);

	timer.unref();

	// An update of the harness or of an entry closes the host at once, and the next command that starts a host runs the
	// new code. The close does not wait for the turns: a call that runs ends as interrupted at the next start.
	const stopWatch = watchInstall(new Map([[manifest, manifestStamp], ...opened.entries.files]), (path) => {
		if (closing === undefined) process.stderr.write(`The host closes: ${path} changed\n`);
		void close();
	});

	// A store failure closes the harness; the host then closes too.
	const closed = base.harness.closed.then(() => close());

	return { closed, close };
}

/** Writes `reply` to `socket`: true once it went, and false when the write failed or the socket closed first. */
function writeLine(socket: Socket, reply: Reply): Promise<boolean> {
	return new Promise((resolve) => {
		if (!socket.writable) return resolve(false);
		const onClose = () => resolve(false);
		socket.once("close", onClose);
		socket.write(`${JSON.stringify(reply)}\n`, (error) => {
			socket.off("close", onClose);
			resolve(error == null);
		});
	});
}

/** Pi's run settings from `settings`, read at every use, with `extensions` as the default selection. */
function piSettings(settings: SettingsManager, extensions: readonly Extension[]): HarnessSettings {
	return {
		extensions,
		get stream() {
			const provider = settings.getProviderRetrySettings();
			const idle = settings.getHttpIdleTimeoutMs();

			const stream = {
				timeoutMs: provider.timeoutMs ?? (idle === 0 ? 2147483647 : idle),
				maxRetryDelayMs: provider.maxRetryDelayMs,
			};

			return provider.maxRetries === undefined ? stream : { ...stream, maxRetries: provider.maxRetries };
		},
		get retry() {
			return settings.getRetrySettings();
		},
		get compaction() {
			return settings.getCompactionSettings();
		},
	};
}
