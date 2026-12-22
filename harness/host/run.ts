/** The process of a host: its lock, its store, its socket, its idle exit and its close when its install changes. */
import { mkdirSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { createEventBus, getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import * as durable from "@earendil-works/pi-durable";
import { createRegistry, type Extension, Harness, type HarnessSettings } from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import { Value } from "typebox/value";
import { childContext, PI_TRUST } from "../children/context.ts";
import type { Place } from "../children/library.ts";
import { piDefaults } from "../children/model.ts";
import { onLines } from "../protocol/lines.ts";
import { statePaths } from "../protocol/paths.ts";
import { errorMessage, HOST_CLOSING, type Reply, STORE_LOCK_WAIT_MS } from "../protocol/requests.ts";
import { savedTrust } from "../protocol/trust.ts";
import type { Send } from "../tool.ts";
import { addAsks, asksChange, dropAsk, readAsks } from "./asks.ts";
import { BASH_TIMEOUT_SECONDS, bashTimeoutExtension } from "./bash-timeout.ts";
import { serveBridge } from "./bridge.ts";
import { deliveryTarget, EntryDelivery, queueDelivery } from "./deliveries.ts";
import { type Base, handleRequest } from "./dispatch.ts";
import { loadEntries } from "./entries.ts";
import { serveEntryRequest } from "./entry-requests.ts";
import { ConversationEnvs } from "./envs.ts";
import { HARNESS_INSTALL, watchInstall } from "./install.ts";
import { type AwakeSystem, keepAwake, NODE_AWAKE_SYSTEM } from "./keep-awake.ts";
import { takeLock } from "./lock.ts";
import { HostMcp } from "./mcp.ts";
import { type Connection, Push } from "./push.ts";
import { CORE_TYPES, isPassive, parseLine } from "./request-lines.ts";
import { SESSION_END_MS, Sessions } from "./sessions.ts";
import { library } from "./targets.ts";
import { subagentTool, todoTool } from "./tools.ts";

/** The host exits after this long with no connection, no work, no sleep that ends, no busy entry and no request. */
const IDLE_EXIT_MS = 5 * 60_000;
const IDLE_CHECK_MS = 60_000;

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
	/** For tests: the system of the hold that keeps the Mac awake. Default the system of this process. */
	readonly keepAwake?: AwakeSystem;
	/** For tests: how long a Pi session may have no open `answers` request before it ends. Default 30 seconds. */
	readonly sessionEndMs?: number;
	/** For tests: the folder of the harness package whose change closes the host. Default the package that holds this module. */
	readonly install?: string;
}): Promise<Host | undefined> {
	const {
		host,
		cwd: hostCwd,
		models,
		idleExitMs = IDLE_EXIT_MS,
		bashTimeoutSeconds = BASH_TIMEOUT_SECONDS,
		keepAwake: awakeSystem = NODE_AWAKE_SYSTEM,
		sessionEndMs = SESSION_END_MS,
		install = HARNESS_INSTALL,
	} = options;

	const { dir: stateDir, socket: socketPath } = statePaths(host);
	mkdirSync(stateDir, { recursive: true, mode: 0o700 });
	const lock = takeLock(stateDir);

	if (lock === undefined) return undefined;
	rmSync(socketPath, { force: true });

	const registry = createRegistry();
	const agentDir = getAgentDir();

	// The settings and the packages of the host directory, as a Pi session there with the saved trust has them.
	const projectTrusted = savedTrust(hostCwd, PI_TRUST);
	const settings = SettingsManager.create(hostCwd, agentDir, { projectTrusted });

	const warn = (cause: unknown) => process.stderr.write(`warning: ${errorMessage(cause)}\n`);

	// The store is there once the harness is open; entries get `place` before, and use the store in their tasks.
	let harness: Harness | undefined;

	const place: Place = {
		get store() {
			if (harness === undefined) throw new Error("The host is not open yet");

			return harness;
		},
		models,
		get registry() {
			return registry.snapshot();
		},
		defaults: () => piDefaults(models, settings, hostCwd),
	};

	let base: Base;

	// A child calls the host in this process, not through the socket, so a long `wait` cannot hold up the requests of a
	// connection.
	const send: Send = (request, signal) => handleRequest(request, { ...base, signal });

	const events = createEventBus();

	const entries = await loadEntries(agentDir, CORE_TYPES, {
		durable,
		children: library,
		place,
		asks: { read: readAsks, add: addAsks, drop: dropAsk, changed: asksChange },
		stateDir,
		cwd: hostCwd,
		settings,
		events,
		deliver: async (tx, delivery) => {
			if (!Value.Check(EntryDelivery, delivery)) throw new Error("Invalid delivery: it needs a key, a to and a text");

			return queueDelivery(tx, await deliveryTarget(tx, delivery.to), delivery);
		},
		warn,
	}).catch((cause: unknown) => {
		lock.close();
		throw cause;
	});

	const envs = new ConversationEnvs(host);
	// The extension of the tasks of the entries, which is the list of the kinds that `start` can create. The registry
	// refuses a task name that two entries give.
	const startable = durable.defineExtension({ name: "harness-entry-tasks", tasks: entries.tasks });
	const bridge = serveBridge(events, warn);

	// Each script runs in a worker thread, in a VM of at most 256 MB, as in Pi.
	const sandbox = new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 });

	// The MCP servers of the host, which connect once the harness is open.
	const mcp = new HostMcp({ registry, sandbox, agentDir, cwd: hostCwd, trusted: projectTrusted, models, warn });

	const selected = [
		childContext(),
		subagentTool(send),
		todoTool(send),
		bashTimeoutExtension(bashTimeoutSeconds),
		...mcp.extensions,
		...entries.extensions,
	];

	try {
		for (const extension of selected) registry.install(extension);
		registry.install(library.extension);
		registry.install(library.answerExtension);
		registry.install(startable);
		// A program that reads the store file can hold its lock, so wait longer than 5 s for it. node:sqlite waits
		// synchronously, so such a wait stops the event loop for as long as it lasts.
		const db = await openNodeSqliteDatabase(join(stateDir, "durable.sqlite"), { busyTimeoutMs: STORE_LOCK_WAIT_MS });

		// The storage owns `db`: it closes it when its open fails and when it closes.
		harness = await Harness.open(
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
	} catch (error) {
		await entries.close();
		lock.close();
		throw error;
	}

	const opened = harness;
	mcp.start();

	// The host's children outlive every request: each has an anchor task in the root conversation.
	const root = await opened.root(context);
	const owner = { kind: "detached", root } as const;

	/** Closes, in order, what the host opened before its socket, when the start fails. */
	const closeOpened = async () => {
		await bridge.close();
		await entries.close();
		await sandbox.close();
		await opened.close(context);
		await mcp.close();
		lock.close();
	};

	// The entries open before any task resumes.
	try {
		await entries.open(opened);
	} catch (error) {
		await closeOpened();
		throw error;
	}

	const push = new Push({ harness, place, owner, warn });
	const sessions = await Sessions.open({ harness, place, owner, warn }, sessionEndMs);

	base = { harness, place, owner, root, startable, settings, agentDir, push, sessions, cwd: hostCwd };
	// The resumed tasks call the host, such as the tool of a child, so they resume only once `base` is set.
	harness.resume();

	const awake = keepAwake({ active: () => opened.wake().active, warn, system: awakeSystem });

	const connections = new Set<Socket>();
	const aborts = new Set<AbortController>();
	/** The request chains in flight, which the close awaits. */
	const inFlight = new Set<Promise<unknown>>();
	/** The reply writes in flight, which the close awaits for at most `REPLY_WRITE_MS`. */
	const writes = new Set<Promise<boolean>>();
	let lastActivity = Date.now();
	let closing: Promise<void> | undefined;

	const track = (promise: Promise<unknown>) => {
		const settle = () => inFlight.delete(promise);
		inFlight.add(promise);
		promise.then(settle, settle);
	};

	const server = createServer((socket) => {
		connections.add(socket);
		const abort = new AbortController();
		aborts.add(abort);
		let queue = Promise.resolve();
		onLines(socket, (line) => {
			// The line acks the reply that waits on this socket when it arrives, before it waits in the queue.
			push.lineOn(socket);
			queue = queue.then(async () => {
				let reply: Reply;
				let afterReply: ((written: Promise<boolean>) => void) | undefined;
				const connection: Connection = { socket, afterReply: (run) => (afterReply = run) };

				try {
					// A line that comes while the host closes runs no handler.
					if (closing !== undefined) throw new Error(HOST_CLOSING);
					const parsed = parseLine(line, entries.requests);

					if (!isPassive(parsed)) lastActivity = Date.now();

					const value =
						parsed.kind === "core"
							? await handleRequest(parsed.request, { ...base, signal: abort.signal, connection })
							: await serveEntryRequest(parsed.served, parsed.request, abort.signal, connection);

					reply = { ok: true, value };
				} catch (error) {
					reply = { ok: false, error: errorMessage(error) };
				}

				// A client that does not read never takes the reply, so the close bounds this wait, and a destroyed socket
				// ends it.
				const written = new Promise<boolean>((resolve) => {
					if (!socket.writable) return resolve(false);
					const onClose = () => resolve(false);
					socket.once("close", onClose);
					socket.write(`${JSON.stringify(reply)}\n`, (error) => {
						socket.off("close", onClose);
						resolve(error == null);
					});
				});

				writes.add(written);
				const settle = () => writes.delete(written);
				written.then(settle, settle);
				afterReply?.(written);
			});
			track(queue);
		});
		socket.on("error", () => socket.destroy());
		socket.on("close", () => {
			connections.delete(socket);
			aborts.delete(abort);
			abort.abort();
		});
	});

	await new Promise<void>((resolveListen, rejectListen) => {
		server.once("error", rejectListen);
		server.listen(socketPath, () => {
			server.off("error", rejectListen);
			resolveListen();
		});
	}).catch(async (cause: unknown) => {
		await push.close();
		await sessions.close();
		awake.close();
		await closeOpened();
		throw cause;
	});

	/**
	 * Stops the requests, those of the kernel servers too, with the error `The host is closing`, waits until their
	 * replies are written, and then closes the sockets, the entries, the sandbox and the harness.
	 */
	const close = () => {
		closing ??= (async () => {
			clearInterval(timer);
			stopWatch();
			const pushClosed = push.close();
			// The socket closes that follow are not session ends.
			const sessionsClosed = sessions.close();
			awake.close();
			server.close();
			const reason = new Error(HOST_CLOSING);

			for (const abort of aborts) abort.abort(reason);

			try {
				// The requests of the kernels stop the same way, before the entries stop the kernels.
				await bridge.close();

				// Each handler reads its signal or ends once the push closes, so this needs no timeout.
				while (inFlight.size > 0) await Promise.allSettled(inFlight);
				await waitAtMost(Promise.allSettled(writes), REPLY_WRITE_MS);

				for (const socket of connections) socket.destroy();

				// Entries close first: an entry may still need the open harness. The sandbox closes before the harness, so a
				// script that runs gets no outcome and continues after a restart.
				await entries.close();
				await sandbox.close();
				await pushClosed;
				await sessionsClosed;
				await opened.close(context);
				await mcp.close();

				await envs.cleanup(context);
			} finally {
				rmSync(socketPath, { force: true });
				lock.close();
			}
		})();

		return closing;
	};

	const timer = setInterval(
		() => {
			// A connection with an open `answers` request alone does not keep the host running, and neither does a task that
			// waits for a signal, such as the answer of a person: the request that brings the signal starts a host.
			const { active, at } = opened.wake();

			const busy =
				active ||
				at !== undefined ||
				[...connections].some((socket) => !push.listens(socket)) ||
				push.delivering() ||
				entries.busy();

			if (!busy && Date.now() - lastActivity >= idleExitMs) close().catch(warn);
		},
		Math.min(IDLE_CHECK_MS, idleExitMs),
	);

	timer.unref();

	// An update of the harness or of an entry closes the host at once, and the next command that starts a host runs the
	// new code. The close does not wait for the turns: a call that runs ends as interrupted at the next start.
	const stopWatch = watchInstall([join(install, "package.json"), ...entries.files], (path) => {
		if (closing === undefined) process.stderr.write(`The host closes: ${path} changed\n`);
		void close();
	});

	// A store failure closes the harness; the host then closes too.
	const closed = opened.closed.then(() => close());

	return { closed, close };
}

/** Waits for `promise`, or for `ms` at most. */
async function waitAtMost(promise: Promise<unknown>, ms: number): Promise<void> {
	let timer: NodeJS.Timeout | undefined;

	await Promise.race([promise, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
	clearTimeout(timer);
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
