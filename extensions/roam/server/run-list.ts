// The list of runs that people see, from the index of the runs. A run that lands the branch of another one is a part of
// that one.
import type { SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { bodyOf, landOf, outcomeOf } from "../../../packages/workflows/outcome.ts";
import type { RunView } from "../../../packages/workflows/verbs.ts";
import type { RunLine, RunRow } from "../contract.ts";

/** The most characters of a report or an error on a line. The page of the run has all of it. */
const SAYS_CHARS = 1_000;

/** How the list shows a run. */
export function runLineOf(session: SessionId, view: RunView): RunLine {
	const { key, workflow, title, state, phase, phaseNumber, next, waitsFor, startedAt, endedAt, folder } = view;
	const outcome = outcomeOf(view);
	const { kind, status, error, change } = outcome;
	const says = view.question?.text ?? error ?? bodyOf(outcome).join("\n");
	const land = landOf(view);

	return {
		key,
		workflow,
		title,
		state,
		startedAt,
		session,
		folder,
		...(kind === "short" && status !== undefined ? { short: status } : {}),
		...(phase === undefined ? {} : { phase }),
		...(phaseNumber === undefined ? {} : { phaseNumber }),
		...(next === undefined ? {} : { next }),
		...(waitsFor === undefined ? {} : { waitsFor }),
		...(view.question === undefined ? {} : { question: view.question.id }),
		...(says === "" ? {} : { says: says.slice(0, SAYS_CHARS) }),
		...(endedAt === undefined ? {} : { endedAt }),
		...(change === undefined ? {} : { branch: change.branch }),
		...(land?.onMain === true ? { landed: true } : {}),
		...(land?.facts.pull === undefined ? {} : { pull: land.facts.pull }),
	};
}

/**
 * The list from `lines`, the newest first, the places of the runs, `landings`: each land with the run it lands, and
 * `chats`: the chat that started a run, with the last question that is for the person.
 */
export function listOf(
	lines: readonly RunLine[],
	homes: readonly { readonly key: string; readonly place: WorkspaceId }[],
	landings: readonly { readonly land: string; readonly run: string }[],
	chats: readonly { readonly key: string; readonly chat: WorkspaceId; readonly asked?: number }[],
): RunRow[] {
	const places = new Map(homes.map(({ key, place }) => [key, place]));
	const chatOf = new Map(chats.map((each) => [each.key, each]));
	const landsWhat = new Map(landings.map(({ land, run }) => [land, run]));
	const landsOf = Map.groupBy(lines, ({ key }) => landsWhat.get(key));

	return lines.flatMap((line) => {
		if (landsWhat.has(line.key)) return [];
		const place = places.get(line.key);
		const lands = landsOf.get(line.key)?.toReversed() ?? [];
		const chat = chatOf.get(line.key);
		const isHeld = chat !== undefined && line.question !== undefined && line.question !== chat.asked;

		return [
			{
				...line,
				...(place === undefined ? {} : { place }),
				...(chat === undefined ? {} : { chat: chat.chat }),
				...(isHeld ? { held: true } : {}),
				...(lands.length === 0 ? {} : { lands }),
				...(lands.some(({ landed }) => landed) ? { landed: true } : {}),
			},
		];
	});
}
