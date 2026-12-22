/**
 * The entries that the host loads: the `piDurable` entries of Pi's packages and the entries of `entries.json`. Each
 * entry is a module whose default export gets the handles of the host, and the options of its key in
 * `entry-options.json` when that file has them, and gives what the entry adds to the host.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve as resolvePath, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { DefaultPackageManager, type EventBus, type SettingsManager } from "@earendil-works/pi-coding-agent";
import type { AnyTask, CommitChange, DocumentReader, Extension, Harness, Tx } from "@earendil-works/pi-durable";
import type * as Durable from "@earendil-works/pi-durable";
import { type Static, type TSchema, Type } from "typebox";
import type { TLocalizedValidationError } from "typebox/error";
import { Value } from "typebox/value";
import type { Children, Place } from "../children/library.ts";
import type { Ask, AskInput, AskList } from "../protocol/asks.ts";
import { readEntries } from "../protocol/entries.ts";
import { type ConfiguredOptions, readEntryOptions } from "../protocol/entry-options.ts";
import { Json } from "../protocol/requests.ts";
import type { EntryDelivery } from "./deliveries.ts";
import type { EntryWatchOptions } from "./entry-requests.ts";

/** A request line of a type that an entry serves: a JSON object with its type. */
export const EntryLine = Type.Intersect([Type.Object({ type: Type.String() }), Type.Record(Type.String(), Json)]);

export type EntryLine = Static<typeof EntryLine>;

/** The fields of a request type of an entry: its type, the schema of its lines, and whether a line is passive. */
const EntryRequestFields = {
	type: Type.String({ minLength: 1 }),
	schema: Type.Unsafe<TSchema>(Type.Object({})),
	/** Whether the line `request` does not count as activity for the idle exit. */
	passive: Type.Unsafe<(request: EntryLine) => boolean>(Type.Function([Type.Unknown()], Type.Unknown())),
};

/**
 * A request type of an entry, with exactly one of `handle`, which gives the reply, and `watch`, which gives the state
 * as the reply and then sends events.
 */
const EntryRequest = Type.Union([
	Type.Object({
		...EntryRequestFields,
		handle: Type.Unsafe<(request: EntryLine, options: { readonly signal: AbortSignal }) => Promise<JsonValue>>(
			Type.Function([Type.Unknown(), Type.Unknown()], Type.Unknown()),
		),
		watch: Type.Optional(Type.Never()),
	}),
	Type.Object({
		...EntryRequestFields,
		watch: Type.Unsafe<(request: EntryLine, options: EntryWatchOptions) => Promise<JsonValue>>(
			Type.Function([Type.Unknown(), Type.Unknown()], Type.Unknown()),
		),
		handle: Type.Optional(Type.Never()),
	}),
]);

export type EntryRequest = Static<typeof EntryRequest>;

/** What the default export of an entry returns: what the entry adds to the host. */
const EntryResult = Type.Object({
	/** The pi-durable extensions that every conversation of the host selects. */
	extensions: Type.Unsafe<readonly Extension[]>(Type.Array(Type.Unknown())),
	/** The tasks that `start` runs. */
	tasks: Type.Optional(Type.Unsafe<readonly AnyTask[]>(Type.Array(Type.Unknown()))),
	/** The request types that the entry serves on the socket. */
	requests: Type.Optional(Type.Array(EntryRequest)),
	/** Runs once the store is open, before any task resumes. */
	open: Type.Optional(
		Type.Unsafe<(opened: { readonly harness: Harness }) => Promise<void>>(
			Type.Function([Type.Unknown()], Type.Unknown()),
		),
	),
	/** Keeps the host from its idle exit while it is true. */
	busy: Type.Optional(Type.Unsafe<() => boolean>(Type.Function([], Type.Unknown()))),
	/** Runs before the store closes. */
	close: Type.Unsafe<() => Promise<void>>(Type.Function([], Type.Unknown())),
});

export type Entry = Static<typeof EntryResult>;

/** The entries that the host loaded, as one. */
export type LoadedEntries = {
	readonly extensions: readonly Extension[];
	readonly tasks: readonly AnyTask[];
	readonly requests: ReadonlyMap<string, EntryRequest>;
	/** Opens each entry in load order. */
	open(harness: Harness): Promise<void>;
	/** Whether an entry is busy. */
	busy(): boolean;
	/** The `package.json` of each Pi package that gives an entry, and each loaded module of `entries.json`. */
	readonly files: readonly string[];
	close(): Promise<void>;
};

/** The asks of the store. The writes take the `Tx` of a commit of the entry, so they go in one commit with its writes. */
export type EntryAsks = {
	/** Every ask, in ID order. */
	readonly read: (reader: Pick<DocumentReader, "snapshot">, context: Context) => Promise<AskList>;
	/** Adds an open ask for each of `inputs`, asked now by the caller `by`, each with the next ID, and gives them. */
	readonly add: (tx: Tx, inputs: readonly AskInput[], by: string) => Promise<Ask[]>;
	/** Drops the open ask `id` for the caller `by`, and gives it. An ask that is not open fails. */
	readonly drop: (tx: Tx, id: number, by: string) => Promise<Ask>;
	/** Whether `change`, a change of a commit, can change an ask. */
	readonly changed: (change: CommitChange) => boolean;
};

/** The handles of the host that the default export of each entry gets, the same object for each. */
export type EntryHandles = {
	/** The pi-durable module of the host: a second copy would not share its definitions. */
	readonly durable: typeof Durable;
	/** The children library, which opens and drives agents in `place`. */
	readonly children: Children;
	/** The store, the models and the tools of the host. Its store throws until the host is open. */
	readonly place: Place;
	readonly asks: EntryAsks;
	/** The state directory of the host. */
	readonly stateDir: string;
	/** The working directory of the host. */
	readonly cwd: string;
	/** Pi's settings for the host directory, as the host reads them. */
	readonly settings: SettingsManager;
	/** The event bus of the entries, which pi-ipython needs: it emits its kernels and its cells on it. */
	readonly events: EventBus;
	/**
	 * Queues `delivery` in the commit `tx` of the entry, so that the push sends its text once for its key to its `to`:
	 * as input to a conversation that the children library opened, or in the reply to the `answers` request of a Pi
	 * session. Another `to` of digits, and `cli`, throw. Any other `to` is a Pi session: its delivery waits, also when
	 * the host does not know the session now, until a caller with that ID opens an `answers` request, for at most 7
	 * days, after which it expires unsent. It gives whether it queued the delivery: false when the key waits for `to`,
	 * or `to` got it.
	 */
	readonly deliver: (tx: Tx, delivery: EntryDelivery) => Promise<boolean>;
	/** Writes a warning to the host's log. */
	readonly warn: (cause: unknown) => void;
};

/** A `package.json`, which is a JSON object. */
const PackageJson = Type.Object({});

/** The name of a package, the key of its entries in `entry-options.json`. */
const PackageName = Type.Object({ name: Type.String() });

/** The part of a package's `package.json` that names its entries. */
const Manifest = Type.Object({
	piDurable: Type.Optional(Type.Object({ extensions: Type.Optional(Type.Array(Type.String())) })),
});

/**
 * The `piDurable` entries of the installed packages in Pi's settings for the host directory, then the entries of
 * `entries.json` (see `readEntries`), as one entry whose `close()` closes each of them and passes its errors to
 * `handles.warn`. When an entry fails to load, returns an invalid result, or serves a request type of an earlier entry
 * or of `coreTypes`, which the host owns, the entries loaded before it close. Missing packages are skipped, not
 * installed, and so is an entry module of `entries.json` that does not exist, such as one of an uninstalled package,
 * with a warning. Each entry gets the options of its key in `entry-options.json` (see `readEntryOptions`) as the second
 * argument of its default export, or undefined when the file has none for its key. The key is the `name` of the package
 * of a `piDurable` entry and the name of an `entries.json` entry. An invalid options file throws before any entry
 * loads.
 */
export async function loadEntries(
	agentDir: string,
	coreTypes: ReadonlySet<string>,
	handles: EntryHandles,
): Promise<LoadedEntries> {
	const { warn, cwd, settings } = handles;
	const options = readEntryOptions();
	/** The options of each module. */
	const modules = new Map<string, ConfiguredOptions | undefined>();
	const files = new Set<string>();

	const roots = new DefaultPackageManager({ cwd, agentDir, settingsManager: settings })
		.listConfiguredPackages()
		.flatMap((found) => found.installedPath ?? []);

	for (const root of new Set(roots)) {
		const path = join(root, "package.json");
		const manifest: unknown = JSON.parse(await readFile(path, "utf8").catch(() => "{}"));

		if (!Value.Check(PackageJson, manifest)) {
			warn(`${path} is not a valid package.json`);
			continue;
		}

		if (!Value.Check(Manifest, manifest)) {
			warn(`${path} has an invalid piDurable field`);
			continue;
		}

		const extensions = manifest.piDurable?.extensions ?? [];

		if (extensions.length > 0) files.add(path);

		const configured = Value.Check(PackageName, manifest) ? options.get(manifest.name) : undefined;

		for (const extension of extensions) {
			const module = resolvePath(root, extension);

			if (!modules.has(module)) modules.set(module, configured);
		}
	}

	for (const [name, module] of Object.entries(readEntries())) {
		if (existsSync(module)) {
			if (!modules.has(module)) modules.set(module, options.get(name));
			files.add(module);
			continue;
		}

		warn(`The entry ${name} has no module at ${module}; the host skips it`);
	}

	const entries: Entry[] = [];
	/** The module that serves each request type. */
	const owners = new Map<string, string>();
	const requests = new Map<string, EntryRequest>();

	const close = async () => {
		for (const result of await Promise.allSettled(entries.map((entry) => entry.close()))) {
			if (result.status === "rejected") warn(result.reason);
		}
	};

	try {
		for (const [module, configured] of modules) {
			const entry = await importEntry(module);
			const result: unknown = await entry.default(handles, configured);

			if (!Value.Check(EntryResult, result)) {
				throw new Error(
					`The entry ${module} returned an invalid result: ${invalidReason(Value.Errors(EntryResult, result))}`,
				);
			}

			entries.push(result);

			for (const request of result.requests ?? []) {
				const { type } = request;
				const other = owners.get(type);

				if (coreTypes.has(type)) {
					throw new Error(`The entry ${module} serves the request type ${type}, which the host owns`);
				}

				if (other !== undefined) {
					throw new Error(`The entries ${other} and ${module} both serve the request type ${type}`);
				}

				owners.set(type, module);
				requests.set(type, request);
			}
		}
	} catch (error) {
		await close();
		throw error;
	}

	return {
		extensions: entries.flatMap((entry) => entry.extensions),
		tasks: entries.flatMap((entry) => entry.tasks ?? []),
		requests,
		open: async (harness) => {
			for (const entry of entries) await entry.open?.({ harness });
		},
		busy: () => entries.some((entry) => entry.busy?.() === true),
		files: [...files],
		close,
	};
}

/** Why a value does not match its schema: the path and the message of its first error in `errors`. */
function invalidReason([error]: readonly TLocalizedValidationError[]): string {
	return [error?.instancePath, error?.message].filter((part) => part).join(" ");
}

/**
 * Imports the entry `module`. Node does not strip types under `node_modules`, where Pi installs npm packages, so jiti
 * loads a TypeScript entry there.
 */
async function importEntry(module: string): Promise<{
	default: (handles: EntryHandles, configured?: ConfiguredOptions) => Entry | Promise<Entry>;
}> {
	if (module.endsWith(".ts") && module.split(sep).includes("node_modules")) {
		const { createJiti } = await import("jiti");

		return createJiti(import.meta.url).import(module);
	}

	return import(pathToFileURL(module).href);
}
