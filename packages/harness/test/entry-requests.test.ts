import { existsSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { requestEntry } from "../client/client.ts";
import type { Host } from "../host/run.ts";
import { runHost } from "../host/run.ts";
import { entriesPath, readEntries, setEntry } from "../protocol/entries.ts";
import { statePaths } from "../protocol/paths.ts";
import { onLines } from "../protocol/requests.ts";
import { createHost, models, root, setSettings, setUp, startHost, tearDown, until } from "./helpers.ts";

const HOST_NAME = "entries";
const TYPEBOX = import.meta.resolve("typebox");

let host: Host | undefined;

/** The entry of the tests, with requests of each kind. */
const FIXTURE_ENTRY = `import { Type } from ${JSON.stringify(TYPEBOX)};
export default function fixtureEntry() {
	return {
		extensions: [],
		requests: [
			{
				type: "fixture.echo",
				schema: Type.Object({ text: Type.String({ minLength: 1 }) }),
				passive: (request) => request.text === "poll",
				handle: async (request) => ({ echo: request.text }),
			},
			{
				type: "fixture.watch",
				schema: Type.Object({ count: Type.Integer() }),
				passive: () => true,
				watch: async (request, { emit, end }) => {
					emit({ n: 0 });
					setTimeout(() => {
						for (let n = 1; n <= request.count; n++) emit({ n });
						end();
					}, 20);
					return { count: request.count };
				},
			},
		],
		close: async () => {},
	};
}
`;

/** What the entry of the open and busy calls shares with the tests, through `globalThis`: it runs in this process. */
type Seams = {
	/** Whether the harness that each open call got is the store of the host. */
	opened: boolean[];
	/** What the busy call gives. */
	busy: boolean;
};

const seams: Seams = { opened: [], busy: false };

Object.assign(globalThis, { harnessSeams: seams });

/** The entry of the open and busy calls, which records each open and is busy while `seams.busy` is true. */
const SEAMS_ENTRY = `export default function seamsEntry(handles) {
	const seams = globalThis.harnessSeams;
	return {
		extensions: [],
		open: async ({ harness }) => {
			seams.opened.push(harness === handles.place.store);
		},
		busy: () => seams.busy,
		close: async () => {},
	};
}
`;

/** Each line that the socket of `host` sends for `lines`, until it ends, or until `count` lines came. */
function exchange(host: string, lines: readonly unknown[], count?: number): Promise<unknown[]> {
	const socket = createConnection(statePaths(host).socket);
	const received: unknown[] = [];

	return new Promise((resolve, reject) => {
		socket.once("error", reject);
		socket.once("end", () => resolve(received));
		onLines(socket, (line) => {
			received.push(JSON.parse(line));

			if (received.length === count) {
				socket.destroy();
				resolve(received);
			}
		});
		socket.write(lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
	});
}

/** Writes the entry module `name`.mjs with `source`, and gives its path. */
async function entryModule(name: string, source: string): Promise<string> {
	const module = join(root, `${name}.mjs`);
	await writeFile(module, source);

	return module;
}

/** A module whose entry serves `types`, and writes `<module>.closed` when it closes. */
async function servingEntry(name: string, types: readonly string[]): Promise<string> {
	const module = join(root, `${name}.mjs`);

	const requests = types.map(
		(type) => `{ type: ${JSON.stringify(type)}, schema: {}, passive: () => true, handle: async () => null }`,
	);

	await writeFile(
		module,
		`import { mkdir, rename, writeFile } from "node:fs/promises";
export default () => ({
	extensions: [],
	requests: [${requests.join(", ")}],
	close: () => writeFile(${JSON.stringify(`${module}.closed`)}, ""),
});
`,
	);

	return module;
}

/**
 * Starts a new host with only the entries `entries`, by name, and gives it. `entries.json` then has its
 * entries from before again.
 */
async function startWith(host: string, entries: Record<string, string>): Promise<Host> {
	await createHost(host);
	const before = readEntries();
	await writeFile(entriesPath(), JSON.stringify(entries));

	try {
		return await startHost(host);
	} finally {
		await writeFile(entriesPath(), JSON.stringify(before));
	}
}

/** Starts a new host with only the entries `entries`, by name, and gives the error of its start. */
async function startError(host: string, entries: Record<string, string>): Promise<string> {
	try {
		const started = await startWith(host, entries);
		await started.close();
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}

	throw new Error(`The host of ${host} started`);
}

beforeAll(async () => {
	await setUp();
	setEntry("fixture", await entryModule("fixture-entry", FIXTURE_ENTRY));
	await createHost(HOST_NAME);
	host = await startHost(HOST_NAME);
});

afterAll(async () => {
	await host?.close();
	await tearDown();
});

describe("entry requests", () => {
	it("routes a line of an entry type to its handler, and checks it against the schema of the entry", async () => {
		const replies = await exchange(
			HOST_NAME,
			[
				{ type: "fixture.echo", text: "hi" },
				{ type: "fixture.echo" },
				{ type: "fixture.echo", text: "" },
				{ type: "fixture.none" },
				{ type: "list", caller: "cli" },
			],
			5,
		);

		expect(replies).toEqual([
			{ ok: true, value: { echo: "hi" } },
			{ ok: false, error: "Invalid fixture.echo request: text: required" },
			{ ok: false, error: "Invalid fixture.echo request: text: must not have fewer than 1 characters" },
			{ ok: false, error: 'no loaded entry serves request type "fixture.none"' },
			{ ok: true, value: [] },
		]);
	});

	it("serves a request of the client, and rejects with the error of the host", async () => {
		const options = { start: false, host: HOST_NAME };
		expect(await requestEntry({ type: "fixture.echo", text: "hi" }, options)).toEqual({ echo: "hi" });
		await expect(requestEntry({ type: "fixture.none" }, options)).rejects.toThrow(
			'no loaded entry serves request type "fixture.none"',
		);
	});

	it("sends the events of an entry watch after its reply, in order, and ends the connection at its end", async () => {
		expect(await exchange(HOST_NAME, [{ type: "fixture.watch", count: 2 }])).toEqual([
			{ ok: true, value: { count: 2 } },
			{ event: { n: 0 } },
			{ event: { n: 1 } },
			{ event: { n: 2 } },
		]);
	});

	it("counts an entry line as activity for the idle exit only when its passive rule says so", async () => {
		const host = "entries-idle";
		const dir = await createHost(host);
		// The host exits once it had no connection and no activity for 1 s.
		const idle = await runHost({ host, cwd: dir, models, idleExitMs: 1000 });

		if (idle === undefined) throw new Error("no host");
		let closed = false;
		void idle.closed.then(() => (closed = true));

		try {
			for (const end = Date.now() + 2500; Date.now() < end;) {
				await exchange(host, [{ type: "fixture.echo", text: "work" }], 1);
				await new Promise((resolve) => setTimeout(resolve, 50));
			}

			expect(closed).toBe(false);

			const polling = (async () => {
				while (!closed) {
					await exchange(host, [{ type: "fixture.echo", text: "poll" }], 1).catch(() => undefined);
					await new Promise((resolve) => setTimeout(resolve, 50));
				}
			})();

			await until(() => closed);
			await polling;
		} finally {
			await idle.close();
		}
	});
});

describe("entry load errors", () => {
	it("refuses two entries that serve the same request type, and closes the entry loaded before", async () => {
		const first = await servingEntry("first-type", ["shared.type"]);
		const second = await servingEntry("second-type", ["shared.type"]);

		expect(await startError("dup-type", { first, second })).toBe(
			`The entry ${second} serves the request type shared.type, which the host has already`,
		);
		expect(existsSync(`${first}.closed`)).toBe(true);
	});

	it("skips an entry of entries.json that serves a request type of an installed package", async () => {
		const packaged = await servingEntry("packaged", ["packed.type"]);
		const named = await servingEntry("named", ["packed.type", "other.type"]);
		const dir = join(root, "packed");

		await mkdir(dir);
		await rename(packaged, join(dir, "entry.mjs"));
		await writeFile(join(dir, "package.json"), JSON.stringify({ piDurable: { extensions: ["./entry.mjs"] } }));
		await setSettings({ packages: [dir] });
		await createHost("packed");
		const before = readEntries();

		// The host closes when the file changes, so it stays until the end.
		await writeFile(entriesPath(), JSON.stringify({ named }));

		try {
			const started = await startHost("packed");

			expect(await exchange("packed", [{ type: "packed.type" }, { type: "other.type" }], 2)).toEqual([
				{ ok: true, value: null },
				{ ok: false, error: 'no loaded entry serves request type "other.type"' },
			]);
			expect(existsSync(`${named}.closed`)).toBe(true);
			await started.close();
		} finally {
			await writeFile(entriesPath(), JSON.stringify(before));
			await setSettings({});
		}
	});

	it("refuses an entry that serves a request type of the host", async () => {
		const first = await servingEntry("first-core", []);
		const core = await servingEntry("core-type", ["status"]);

		expect(await startError("core-type", { first, core })).toBe(
			`The entry ${core} serves the request type status, which the host has already`,
		);
		expect(existsSync(`${first}.closed`)).toBe(true);
	});

	it("refuses a request type with both a handler and a watch", async () => {
		const both = await entryModule(
			"both-entry",
			`export default () => ({
	extensions: [],
	requests: [{ type: "both", schema: {}, passive: () => true, handle: async () => null, watch: async () => null }],
	close: async () => {},
});
`,
		);

		expect(await startError("both", { both })).toMatch(
			new RegExp(`^The entry ${both.replaceAll(".", "\\.")} returned an invalid result: /requests/0`),
		);
	});
});

describe("the open and busy calls of an entry", () => {
	it("opens the entry once with the store of the host", async () => {
		const opened = await startWith("seams-open", { seams: await entryModule("seams-entry", SEAMS_ENTRY) });

		try {
			expect(seams.opened).toEqual([true]);
		} finally {
			await opened.close();
			seams.opened.length = 0;
		}
	});

	it("keeps the host from its idle exit while the entry is busy", async () => {
		const host = "seams-busy";
		const dir = await createHost(host);
		const before = readEntries();
		await writeFile(entriesPath(), JSON.stringify({ seams: await entryModule("seams-entry", SEAMS_ENTRY) }));
		seams.busy = true;

		// The host exits once it had no connection and no activity for 1 s, and the entry is not busy.
		const idle = await runHost({ host, cwd: dir, models, idleExitMs: 1000 });

		if (idle === undefined) throw new Error("no host");
		let closed = false;
		void idle.closed.then(() => (closed = true));

		try {
			await new Promise((resolve) => setTimeout(resolve, 2500));
			expect(closed).toBe(false);
			seams.busy = false;
			await until(() => closed);
		} finally {
			seams.busy = false;
			seams.opened.length = 0;
			await idle.close();
			await writeFile(entriesPath(), JSON.stringify(before));
		}
	});
});
