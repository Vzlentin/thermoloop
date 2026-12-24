import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { it } from "vite-plus/test";
import { connect, requestEntry } from "../../../packages/harness/client/client.ts";
import { setEntry } from "../../../packages/harness/protocol/entries.ts";
import { root, setUp, startHostProcess, tearDown } from "../../../packages/harness/test/helpers.ts";
import type { FakeAnswer, FakeTurn, HostUnderTest } from "../../../packages/workflows/test/conformance.ts";
import { MODELS, PROVIDER } from "../../../packages/workflows/test/protocol.ts";
import { harnessDoor } from "../door.ts";

const PACKAGE = fileURLToPath(new URL("..", import.meta.url));

/** The entry that serves the fake model. */
export const FAKE_MODEL = fileURLToPath(new URL("fixtures/fake-model.ts", import.meta.url));

/**
 * What the fake model got: `users` counts the user messages of the conversation, and `thinking` is the thinking level
 * of the request, when it has one.
 */
export type Turn = FakeTurn & {
	readonly model: string;
	readonly thinking?: string;
	readonly users: number;
	readonly system: string;
	readonly tools: readonly string[];
};

/** A host process of the harness with the installed package, in temporary folders. */
export type HarnessHost = Omit<HostUnderTest, "turns"> & {
	turns(answer: (turn: Turn, gone: AbortSignal) => FakeAnswer | Promise<FakeAnswer>): void;
};

/** A test on a harness host of its own. */
export function onHarness(name: string, run: (host: HarnessHost) => Promise<void>): void {
	it(name, async () => {
		await setUp();
		let answer: Parameters<HarnessHost["turns"]>[0] = () => ({ fail: "the test expects no turn" });

		const server = createServer(async (request, response) => {
			const gone = new AbortController();

			response.on("close", () => gone.abort());
			response.end(JSON.stringify(await answer(JSON.parse(await text(request)), gone.signal)));
		});

		try {
			await once(server.listen(0, "127.0.0.1"), "listening");
			// SAFETY: a server on a port has an address.
			process.env.FAKE_MODEL_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
			setEntry("fake-model", FAKE_MODEL);
			await writeFile(
				join(root, "agent", "settings.json"),
				JSON.stringify({
					retry: { maxRetries: 5, baseDelayMs: 10 },
					defaultProvider: PROVIDER,
					defaultModel: MODELS[0],
					packages: [PACKAGE],
				}),
			);
			const [cwd, configDir] = [join(root, "work"), join(root, "config", "workflows")];

			await mkdir(cwd);
			await mkdir(configDir, { recursive: true });

			(await startHostProcess()).close();

			await run({
				cwd,
				configDir,
				defaultModel: `${PROVIDER}/${MODELS[0]}`,
				otherModel: `${PROVIDER}/${MODELS[1]}`,
				turns(next) {
					answer = next;
				},
				start: (request) => harnessDoor.call("start", request),
				list: () => harnessDoor.call("list", {}),
				show: (key, wait) => harnessDoor.call("show", wait === undefined ? { key } : { key, wait }),
				answer: (key, question, given) => harnessDoor.call("answer", { key, question, text: given }),
				stop: (key) => harnessDoor.call("stop", { key }),
				person: {
					asked: (input) => harnessDoor.call("asked", input),
					change: (input) => harnessDoor.call("change", input),
					patch: (input) => harnessDoor.call("patch", input),
				},
				idle: async () => (await requestEntry({ type: "fake.idle" }, { start: true })) === true,
				async restart() {
					await kill();
					(await startHostProcess()).close();
				},
			});
		} finally {
			await kill();
			server.closeAllConnections();
			server.close();
			await tearDown();
		}
	});
}

/** Kills the host, when one runs, and waits for its end. */
export async function kill(): Promise<void> {
	const client = await connect({ start: false });

	if (client === undefined) return;
	process.kill(client.pid, "SIGKILL");

	while (runs(client.pid)) await new Promise((resolve) => setTimeout(resolve, 10));
}

function runs(pid: number): boolean {
	try {
		return process.kill(pid, 0);
	} catch {
		return false;
	}
}
