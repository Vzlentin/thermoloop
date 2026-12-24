// The card of the question of a run on Pi Roam's page stand-ins: the things plugin draws the card, the form is the
// plugin's, and `Request` and `RequestInbox` are stand-ins of the test.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import {
	allow,
	BACKGROUND_CONTEXT as context,
	constant,
	type JsonValue,
	Request,
	RequestInbox,
	type RequestView,
} from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
	type PageStandIns,
	pageStandIns,
	type StandIn,
	type StandInValue,
	standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { RequestCard } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { RunQuestion } from "../contract.ts";
import roamWeb from "../web.tsx";
import { BUILT_INS, errorsOf } from "./page.tsx";

const person = ids.person("anna");
const session = ids.session("run-session");
const at = { session, conversation: "main", entry: "entry-1" };
const request = "request-1" as RequestView["request"];

const TEXT = `Pick the \`blue\` one or the red one.

- The blue one keeps the old parser.
- The red one replaces it, and the tests of the parser change with it.`;

const input = { run: "campaign-3", question: 1, text: TEXT };

/** The request as the server reads it to Anna, open. */
const OPEN: RequestView = {
	request,
	type: RunQuestion.name,
	workspace: session,
	place: "Root › campaign: campaign-3",
	asker: "Agent",
	why: "",
	input,
	description: RunQuestion.describeInput(input),
	rule: { kind: "first" },
	atLeast: "participant",
	raisedAt: 1 as RequestView["raisedAt"],
	expiresAt: (Date.now() + 86_400_000) as RequestView["expiresAt"],
	eligible: 1,
	answered: 0,
	canAnswer: true,
	canWithdraw: false,
	outcome: null,
	available: true,
	conversation: { session, key: at.conversation, entry: at.entry },
	youAnswered: false,
};

/** The request after Anna answered `text`. */
function answered(text: string): RequestView {
	const answer = { text };
	const at = 2 as RequestView["raisedAt"];

	return {
		...OPEN,
		answered: 1,
		canAnswer: false,
		youAnswered: true,
		yourAnswer: answer,
		answers: [{ person, name: "Anna", at, answer }],
		outcome: { request, at, kind: "resolved", result: answer, answers: [{ person, name: "Anna", at, answer }] },
	};
}

/** What `read` answers now, and a gate that holds the reads back while it is closed. */
class Read {
	view: RequestView = OPEN;
	/** How many reads began, and how many got their answer. */
	began = 0;
	served = 0;
	#gate: PromiseWithResolvers<void> | undefined;

	hold(): void {
		this.#gate = Promise.withResolvers();
	}

	release(): void {
		this.#gate?.resolve();
		this.#gate = undefined;
	}

	async next(): Promise<RequestView> {
		this.began += 1;
		await this.#gate?.promise;
		this.served += 1;

		return this.view;
	}
}

function requestStandIns(read: Read, revision: StandInValue<string>): StandIn {
	return {
		serve: (host, calls) => {
			host.serve(
				Request,
				(params) => {
					const call = (method: string, args: unknown) => ({
						contract: Request.name,
						params: params as unknown as Record<string, JsonValue>,
						method,
						args,
					});

					return {
						read: () => read.next(),
						answer: (args, ctx) => calls.answer(call("answer", args), ctx),
						decline: (args, ctx) => calls.answer(call("decline", args), ctx),
						withdraw: (args, ctx) => calls.answer(call("withdraw", args), ctx),
					};
				},
				{ admit: () => constant(allow({ granted: ["view", "respond"] })) },
			);
			host.serve(
				RequestInbox,
				(_params, _principal, _admitted, self) => ({
					revision: revision.watch(self),
					count: async () => 1,
					page: async () => ({ rows: [] }),
					actionablePage: async () => ({ rows: [] }),
				}),
				{ admit: () => constant(allow({})) },
			);
		},
	};
}

let page: PageStandIns | undefined;
let read: Read | undefined;

afterEach(async () => {
	read?.release();
	await page?.close(context);
	page = undefined;
	read = undefined;
});

/** The card of the request in the main conversation of the session of the run. */
async function opened(view = OPEN): Promise<{ page: PageStandIns; read: Read; revision: StandInValue<string> }> {
	read = new Read();
	read.view = view;
	const revision = standInValue("1.0:a");

	page = await pageStandIns(
		{
			as: { person, name: "Anna" },
			serve: [requestStandIns(read, revision)],
			builtIns: BUILT_INS,
			facets: [{ name: "vzlentin.thermoloop", facet: roamWeb }],
			// An answer of the stand-in is a call that the test answers.
			answers: () => null,
		},
		context,
	);
	page.render(<RequestCard request={request} at={at} />);

	return { page, read, revision };
}

const field = () => document.querySelector<HTMLTextAreaElement>("textarea");

const occurrences = (text: string) => (document.body.textContent ?? "").split(text).length - 1;

it("renders the Markdown of the question as text, under a short title", async () => {
	const { page: on } = await opened();

	await waitFor(() => assert.ok(field() !== null, "the card with its field"));
	assert.equal(document.querySelector("form code")?.textContent, "blue", "Markdown");
	assert.equal(document.querySelectorAll("form li").length, 2, "a list");
	assert.ok(!(document.body.textContent ?? "").includes("`blue`"), "no Markdown marks");
	assert.deepEqual(
		[...document.querySelectorAll("h1, h2, h3, h4, h5, h6")].map((heading) => heading.textContent),
		["Question"],
	);
	assert.deepEqual(errorsOf(on), []);
});

it("shows a question of one line once", async () => {
	const text = "Which colour?";
	const { page: on } = await opened({ ...OPEN, input: { ...input, text }, description: text });

	await waitFor(() => assert.ok(field() !== null, "the card with its field"));
	assert.equal(occurrences(text), 1);
	assert.deepEqual(errorsOf(on), []);
});

it("shows the answer of a resolved card once", async () => {
	const { page: on, read: reads, revision } = await opened();

	await waitFor(() => assert.ok(field() !== null, "the field"));
	reads.view = answered("Take the blue one");
	revision.set("2.0:a");
	await waitFor(() => assert.ok(field() === null && occurrences("Take the blue one") > 0, "the answer shows"));
	assert.equal(occurrences("Take the blue one"), 1);
	assert.equal(occurrences("keeps the old parser"), 0, "the long question is folded");
	await on.user.click(on.screen.getByRole("button", { name: "What it asked" }));
	await waitFor(() => assert.equal(occurrences("keeps the old parser"), 1));
	assert.deepEqual(errorsOf(on), []);
});

it("keeps the words and the focus of the field while the card reads the request again", async () => {
	const { page: on, read: reads, revision } = await opened();

	await waitFor(() => assert.ok(field() !== null, "the field"));
	await on.user.click(field()!);
	await on.user.type(field()!, "The blue one");

	// Another request changes the Inbox, so the card reads its request again, slowly.
	const began = reads.began;

	reads.hold();
	revision.set("2.0:a");
	await waitFor(() => assert.ok(reads.began > began, "the card reads again"));
	assert.ok(document.activeElement === field(), "the field keeps the focus while the card reads");
	assert.equal(field()?.value, "The blue one");

	const served = reads.served;

	reads.release();
	await waitFor(() => assert.ok(reads.served > served, "the read is back"));
	assert.ok(document.activeElement === field(), "the field keeps the focus after the read");
	assert.equal(field()?.value, "The blue one");
	assert.deepEqual(errorsOf(on), []);
});

it("asks before Decline ends the run", async () => {
	const { page: on } = await opened();
	const declined = () => on.log.calls.filter(({ method }) => method === "decline").length;

	await waitFor(() => assert.ok(field() !== null, "the card with its field"));
	await on.user.click(on.screen.getByRole("button", { name: "Decline" }));
	const act = await on.screen.findByRole("button", { name: "End the run" });

	assert.equal(declined(), 0);
	await on.user.click(act);
	await waitFor(() => assert.equal(declined(), 1));
	assert.deepEqual(errorsOf(on), []);
});
