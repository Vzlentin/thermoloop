import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { request } from "../client/client.ts";
import type { Host } from "../host/run.ts";
import type { AskRequest } from "../protocol/requests.ts";
import { askOne, send, setUp, startHost, tearDown } from "./helpers.ts";

const OPTIONS = [
	{ key: "a", label: "In the store" },
	{ key: "b", label: "In files" },
];

let host: Host | undefined;

beforeAll(async () => {
	await setUp();
	host = await startHost();
});

afterAll(async () => {
	await host?.close();
	await tearDown();
});

/** The error of the raw `ask` request `line`, which the types can refuse. */
async function refusal(line: object): Promise<string> {
	const raw: AskRequest = JSON.parse(JSON.stringify({ type: "ask", caller: "cli", ...line }));

	return request(raw, { start: false }).then(
		() => "no error",
		(error: unknown) => String(error),
	);
}

describe("the ask requests", () => {
	it("write, answer, answer again, drop and read asks, also after a restart", async () => {
		const input = { title: "Where?", view: "Both work.", options: OPTIONS };
		const round = await send({ type: "ask", action: "round", caller: "pi-1", asks: [input, { title: "When?" }] });

		if (!("asks" in round)) throw new Error("no asks");
		const [where, when] = round.asks;

		if (where === undefined || when === undefined) throw new Error("no asks");
		const open = { state: "open", asker: "pi-1", at: expect.any(Number), by: "pi-1" };
		expect(round.asks).toEqual([
			{ id: where.id, ...input, ...open },
			{ id: where.id + 1, title: "When?", ...open },
		]);
		expect(await send({ type: "ask", action: "list" })).toEqual(round);

		const answer = (answered: "a" | "b") =>
			send({ type: "ask", action: "answer", caller: "cli", answers: [{ id: where.id, answer: answered }] });

		await answer("a");
		const written = { id: where.id, ...input, ...open, state: "answered", answer: "b", by: "cli" };
		expect(await answer("b")).toEqual({ asks: [written] });
		const dropped = { id: when.id, title: "When?", ...open, state: "dropped", by: "cli" };
		expect(await send({ type: "ask", action: "drop", caller: "cli", id: when.id })).toEqual(dropped);
		expect(await send({ type: "ask", action: "list" })).toEqual({ asks: [] });

		await host?.close();
		host = await startHost();
		expect(await send({ type: "ask", action: "read", id: where.id })).toEqual(written);
		expect(await send({ type: "ask", action: "read", id: when.id })).toEqual(dropped);
	});

	it("refuse a bad ask, a bad answer and an unknown ask, and change nothing", async () => {
		const { id } = await askOne("pi-1", "Only own?");
		const twice = [OPTIONS[0], OPTIONS[0]];

		expect(await refusal({ action: "round", asks: [] })).toContain("Invalid ask request: asks: ");
		expect(await refusal({ action: "round", asks: [{ title: " " }] })).toContain(
			'Invalid ask request: asks/0/title: must match pattern "\\S"',
		);
		expect(await refusal({ action: "round", asks: [{ title: "Twice", options: twice }] })).toContain(
			"must have unique option keys",
		);
		expect(await refusal({ action: "answer", answers: [{ id, answer: "a" }] })).toContain(`Ask ${id} takes own`);
		expect(await refusal({ action: "answer", answers: [{ id, answer: "own" }] })).toContain("label: required");
		const own = { id, answer: "own", label: "Yes" };
		expect(await refusal({ action: "answer", answers: [own, own] })).toContain("must answer each ask once");
		expect(await refusal({ action: "answer", answers: [own, { ...own, id: 999 }] })).toContain("Unknown ask: 999");
		expect(await refusal({ action: "read", id: 999 })).toContain("Unknown ask: 999");
		expect(await send({ type: "ask", action: "read", id })).toMatchObject({ state: "open" });

		await send({ type: "ask", action: "drop", caller: "cli", id });
		expect(await refusal({ action: "answer", answers: [own] })).toContain(`Ask ${id} is dropped: it takes no answer`);
	});
});
