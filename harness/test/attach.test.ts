import { once } from "node:events";
import { realpathSync } from "node:fs";
import { createConnection } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { applyImmutable } from "@earendil-works/chord/delta";
import type { ConversationView } from "@earendil-works/pi-durable";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { type Client, connect } from "../client/client.ts";
import type { Host } from "../host/run.ts";
import { statePaths } from "../protocol/paths.ts";
import type { WatchLine } from "../protocol/requests.ts";
import { called, cli, gates, handleOf, root, setUp, startHost, tearDown, textOf, until } from "./helpers.ts";

/** The text of each user and assistant message in `view`. */
function textsOf(view: ConversationView | undefined): string[] {
	return (view?.entries ?? []).flatMap((entry) => {
		const message = entry.model?.[0];

		return message !== undefined && (message.role === "user" || message.role === "assistant") ? [textOf(message)] : [];
	});
}

/** Pushes each event of `lines` to `into`, until the connection closes. */
async function collect(lines: AsyncIterable<WatchLine>, into: WatchLine[]): Promise<void> {
	for await (const line of lines) into.push(line);
}

/** A client of the running host. */
async function hostClient(): Promise<Client> {
	const client = await connect({ start: false });

	if (client === undefined) throw new Error("no host");

	return client;
}

let host: Host | undefined;

beforeAll(async () => {
	await setUp();
	host = await startHost();
});

afterAll(async () => {
	await host?.close();
	await tearDown();
});

describe("subagent", () => {
	it("watches a child: a snapshot, then the change of each commit, which rebuilds the view", async () => {
		gates.set("Task:\nWatched", Promise.withResolvers());
		const handle = handleOf(await cli(["spawn", "--name", "watched", "--prompt", "Watched"]));
		await until(() => called("Task:\nWatched") === 1);
		const client = await hostClient();
		const first = await client.watch({ kind: "child", handle });
		const lines: WatchLine[] = [];
		void collect(first.lines, lines);

		// The view of the first watch after the changes of all the lines so far.
		const rebuilt = () => lines.reduce((view, line) => applyImmutable(view, line.ops), first.view);

		try {
			expect(first.child).toMatchObject({ handle, name: "watched", state: "busy", cwd: realpathSync(root) });
			expect(textsOf(first.view)).toEqual(["Task:\nWatched"]);
			gates.get("Task:\nWatched")?.resolve();
			await until(() => lines.some((line) => line.child.state === "idle"));
			expect(textsOf(rebuilt())).toEqual(["Task:\nWatched", "Answer to Task:\nWatched"]);

			const second = await connect({ start: false });

			try {
				const fresh = await second?.request({ type: "watch", handle });
				expect(fresh?.child.state).toBe("idle");
				expect(textsOf(fresh?.view)).toEqual(["Task:\nWatched", "Answer to Task:\nWatched"]);
				// The changes rebuild the whole view of a new watch: the entries, the documents and the conversation.
				await until(() => isDeepStrictEqual(rebuilt(), fresh?.view));
			} finally {
				second?.close();
			}
		} finally {
			client.close();
		}
	});

	it("sends a watch line when the child is renamed", async () => {
		const handle = handleOf(await cli(["spawn", "--prompt", "Rename me"]));
		await cli(["wait", handle]);
		const client = await hostClient();
		const watched = await client.watch({ kind: "child", handle });
		const lines: WatchLine[] = [];
		void collect(watched.lines, lines);

		try {
			expect(watched.child.state).toBe("idle");
			expect((await cli(["rename", handle, "renamed"])).code).toBe(0);
			await until(() => lines.some((line) => line.child.name === "renamed"));
		} finally {
			client.close();
		}
	});

	it("keeps the name and the state of a renamed child on its watch lines", async () => {
		gates.set("Task:\nFail", Promise.withResolvers());
		const handle = handleOf(await cli(["spawn", "--prompt", "Fail"]));
		await until(() => called("Task:\nFail") === 1);
		const client = await hostClient();
		const watched = await client.watch({ kind: "child", handle });
		const lines: WatchLine[] = [];
		void collect(watched.lines, lines);

		try {
			expect(watched.child.state).toBe("busy");
			expect((await cli(["rename", handle, "busy name"])).code).toBe(0);
			await until(() => lines.some((line) => line.child.name === "busy name"));
			expect(lines.find((line) => line.child.name === "busy name")).toMatchObject({
				child: { state: "busy" },
			});
			gates.get("Task:\nFail")?.resolve();
			await until(() => lines.some((line) => line.child.state === "error" && line.child.name === "busy name"));
			expect((await client.request({ type: "status", handle })).state).toBe("error");
		} finally {
			client.close();
		}
	});

	it("keeps watching after a watch connection closes during setup", async () => {
		const handle = handleOf(await cli(["spawn", "--prompt", "Closed watch"]));
		await cli(["wait", handle]);
		const stderr = vi.spyOn(process.stderr, "write");

		try {
			const socket = createConnection(statePaths("main").socket);
			socket.write(`${JSON.stringify({ type: "watch", handle })}\n`, () => socket.destroy());
			await once(socket, "close");
			const client = await hostClient();
			const watched = await client.watch({ kind: "child", handle });
			const lines: WatchLine[] = [];
			void collect(watched.lines, lines);

			try {
				expect((await cli(["rename", handle, "renamed after close"])).code).toBe(0);
				await until(() => lines.some((line) => line.child.name === "renamed after close"));
			} finally {
				client.close();
			}

			expect(stderr.mock.calls.filter(([text]) => String(text).includes("warning:"))).toEqual([]);
		} finally {
			stderr.mockRestore();
		}
	});

	it("answers requests on a watch connection, between the watch events", async () => {
		const handle = handleOf(await cli(["spawn", "--prompt", "Idle"]));
		await cli(["wait", handle]);
		const client = await hostClient();

		try {
			const watched = await client.watch({ kind: "child", handle });
			expect(watched.child.state).toBe("idle");
			const lines: WatchLine[] = [];
			void collect(watched.lines, lines);

			const sent = await client.request({
				type: "input",
				requestId: "watch-connection-send",
				handle,
				message: "On the watch connection",
				followUp: false,
			});

			expect(sent.verb).toBe("Prompted");
			const busy = () => lines.findIndex((line) => line.child.state === "busy");
			await until(() => busy() !== -1);
			await until(() => lines.slice(busy() + 1).some((line) => line.child.state === "idle"));
			expect((await client.request({ type: "status", handle })).state).toBe("idle");
		} finally {
			client.close();
		}
	});

	it("aborts a busy child, which keeps its history and answers later", async () => {
		gates.set("Task:\nAbort me", Promise.withResolvers());
		const handle = handleOf(await cli(["spawn", "--prompt", "Abort me"]));
		await until(() => called("Task:\nAbort me") === 1);
		const client = await connect({ start: false });

		if (client === undefined) throw new Error("no host");

		try {
			expect((await client.request({ type: "abort", handle })).state).toBe("idle");
			expect(await client.request({ type: "abort", handle })).toMatchObject({ handle, state: "idle" });
			expect((await cli(["status", handle])).stdout).toBe(`${handle}: idle (faux/faux-1, medium)\n`);
			expect((await cli(["wait", handle])).stdout).toBe(
				`${handle} finished\n\nThe user aborted the turn of ${handle}.\n`,
			);
			expect((await cli(["send", handle, "After abort"])).stdout).toBe(`Prompted ${handle}\n`);
			expect((await cli(["wait", handle])).stdout).toBe(`${handle} finished\n\nAnswer to After abort\n`);
			const watched = await client.request({ type: "watch", handle });
			expect(textsOf(watched.view)).toContain("Task:\nAbort me");
			expect(textsOf(watched.view)).toContain("Answer to After abort");
		} finally {
			client.close();
		}
	});
});
