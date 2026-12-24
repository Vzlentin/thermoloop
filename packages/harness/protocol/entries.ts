/**
 * The entries of `entries.json`, by name, and the options of each entry. The host also loads the `piDurable` entries of
 * Pi's packages, so only a module that no installed package names needs an entry here.
 */
import { isAbsolute } from "node:path";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { readJsonFile, updateJsonFile } from "./json-file.ts";
import { configPath } from "./paths.ts";

const Entries = Type.Record(Type.String(), Type.String());

/** The options of one entry. */
const EntryOptions = Type.Record(Type.String(), Type.Unknown());

export type EntryOptions = Static<typeof EntryOptions>;

/** The file of the entries. */
export function entriesPath(): string {
	return configPath("entries.json");
}

/** The entries, name to absolute module path. It is empty when the file does not exist. */
export function readEntries(): Record<string, string> {
	const path = entriesPath();
	const entries = readJsonFile(path);

	if (!Value.Check(Entries, entries) || !Object.values(entries).every((module) => isAbsolute(module))) {
		throw new Error(`${path} is not an object of entry names to absolute module paths`);
	}

	return entries;
}

/**
 * Sets the module of the entry `name` to the absolute path `module`. It is true when it changed the file: a host that
 * runs then closes, and the next one loads the new module.
 */
export function setEntry(name: string, module: string): boolean {
	if (!isAbsolute(module)) throw new Error(`An entry module must be an absolute path: ${module}`);

	return updateJsonFile(entriesPath(), readEntries, (entries) =>
		entries[name] === module ? undefined : { ...entries, [name]: module },
	);
}

/** The file of the options. */
export function entryOptionsPath(): string {
	return configPath("entry-options.json");
}

/** The options of the entries, by the name of the entry or of its package. It is empty when the file does not exist. */
export function readEntryOptions(): ReadonlyMap<string, EntryOptions> {
	const path = entryOptionsPath();
	const invalid = new Error(`${path} is not an object of entry keys to JSON objects`);
	let options: unknown;

	try {
		options = readJsonFile(path);
	} catch (error) {
		throw error instanceof SyntaxError ? invalid : error;
	}

	if (!Value.Check(Type.Record(Type.String(), EntryOptions), options)) throw invalid;

	return new Map(Object.entries(options));
}
