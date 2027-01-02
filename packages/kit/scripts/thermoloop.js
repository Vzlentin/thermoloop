// The thermoloop: the review loop of a change. `workflows thermoloop [<change>]` reviews the change that `changeOf`
// finds: the current branch from its merge base with `--base`, a PR number, a branch, a ref or a range. It commits the changes
// of the checkout first as `wip`, takes the intent from `--item`, the PR or the commit messages, and fixes the change
// in rounds until the reviewer answers SHIP. ESCALATE ends the loop with the reason and the findings for a person, and a
// loop that ends without SHIP keeps the findings of its last review. Each fix round commits with the Conventional Commit subject and the body
// that the implementer writes for the work item, and the result has the last one as `message`. A change on another branch runs again as a child run in the worktree
// that has that branch, else in a worktree of its own on it; a dirty worktree of that branch fails the run. A caller
// gives `start`, the commit that its change starts from, with `item`, and may give `plan`, the plan of the implement
// before, `memory`, the `ref` of a run memory to go on with, and `patches`, the folder of the round patches. Without
// `memory`, the run opens its own memory. The loop starts with a review and fixes only what its own reviews find.
// Each round is a new reviewer with the same prompt on the full change. It gets the notes of the memory, and not the
// findings of the round before, so a review does not only check the last fixes.
// Before each review, the germline tripwire escalates a change to a selector path that the work item does not allow,
// then the deleted-test check gives the reviewer an F0 finding for each test that the change deletes while its target
// file still exists.
// `--repo <path>` runs it in the checkout of that local repository, as from its directory, and commits there.
// Every Git step is safe to repeat: a resume runs a step again when its result was not saved.
export const meta = {
	description: "Review a change (a PR number, a branch, a ref or a range A..B, else the current branch), and fix it in rounds until the reviewer answers SHIP.",
	args: {
		change: { type: "string", description: "A pull request, a branch, a ref or a range A..B", positional: true },
		item: { type: "text", description: "What the change was asked to do", label: "work item" },
		base: { type: "string", description: "The branch that the change starts from", default: "main" },
		rounds: { type: "number", description: "At most this many rounds of review, else `rounds` of config.json, else 3" },
	},
	repo: true,
	exit: { approved: 0, blocked: 1, stopped: 1, escalated: 1 },
}

const rounds = args.rounds ?? config.rounds ?? 3
const patches = String(args.patches ?? runDir)
const change = await changeOf(args, { wip: true })

if (change.checkout !== undefined) return await inCheckout("thermoloop", change, { rounds })

// The `change` of the results, `{ repository, branch }` of this checkout. Undefined on a detached HEAD, and then the
// results leave out `change`.
const ownChange = await checkoutChange()

const { start, intent: item } = change

// In the script, and not in a template, so that a template edit cannot remove them.
const VERDICTS = { enum: ["SHIP", "FIX", "ESCALATE"] }

const VERDICT =
	"When you are done, answer with respond: SHIP if nothing in your review blocks the merge, FIX if something does, " +
	"ESCALATE if a finding needs a decision of a person that the work item and the plan do not give, or a change " +
	"outside the work item. A restructuring of the code that the change touches is inside the work item."

// The rule of the F0 findings of the deleted-test check.
const CHECK_F0 =
	"The change deletes these tests while their target file still exists. Check each F0: confirm that the tested " +
	"behavior is gone by design, or report a finding to restore the test."

// One F0 finding of the deleted-test check.
const f0Of = ({ file, name, targets }) => {
	const target =
		targets.length === 0
			? ""
			: targets.length === 1
				? `; target ${targets[0]} still exists`
				: `; targets ${targets.join(", ")} still exist`

	return `F0: deleted test "${name}" in ${file}${target}.`
}

const EVERY_FINDING = "Give every finding of your review, each with its fix. The next round fixes all of them."

// The findings that end the loop: no round fixes them, and a person reads them.
const LAST_FINDINGS =
	"Give every finding of your review, each with its fix. No round fixes them: a person reads them. Write one line for " +
	"each, the one that matters most first: a plain sentence with its file:line."

const REASON =
	"the decision or the change outside the work item that a person must give, or the contested rebuttal: the " +
	"finding, the evidence of the reply and why you disagree, in one line, for a person who did not read the review."

const NOTES =
	"the findings, each with its fix, and notes are what your review checked and found sound, and the lessons that " +
	"later work needs, one in each note. Do not repeat the findings in the notes."

const notes = await memory(args.memory)

// The plan of the change, the same in every round, and the findings of the last FIX review.
const plan = args.plan ?? ""
let findings = ""

// The commit message of the last fix, for the whole change.
let message

// What the last implement round followed: the plan, then the findings that it fixed.
const handoff = () => [plan, findings === "" ? "" : `## findings\n${findings}`].filter((part) => part !== "").join("\n\n")

// One exit of the loop: the results of the run, with the notes of its memory.
const end = async (status, rounds, fields, report) =>
	notes.finish(item, { status, change: ownChange, rounds, message, ...fields, memory: await noteLines(notes), report })

// Each line of `text`, the findings of a review, as an item of a report without its number.
const plain = (text) =>
	text
		.split("\n")
		.map((line) => line.trim().replace(/^(?:[-*] )?(?:\**F\d+\b[*:.)]*\s*)?/, ""))
		.filter((line) => line !== "")
		.map((line) => `  ${line}`)

const DECIDE = "Not ready to merge: this needs your decision."

// Each round reviews the change, and on FIX the reviewer's findings are implemented, with the plan, as the next round.
// One phase holds the fix and the review of a round. It names no phase to come: nobody knows how many rounds follow.
for (let round = 1; ; round++) {
	phase(`review, round ${round}`)
	const paths = await changedPaths(start)
	const tripped = trippedOf(paths, item ?? "", config.protected)

	if (tripped.length > 0) {
		log("ESCALATE")
		const listed = tripped.map(({ path }) => path)
		const reason = `the change edits selector paths that the work item does not allow: ${listed.join(", ")}`

		const found = tripped
			.map(({ path, pattern }) => `${path} matches the selector ${pattern}, and the work item does not allow it.`)
			.join("\n")

		const report = [`${DECIDE} The task does not allow a change of these protected files:`, ...listed.map((path) => `  ${path}`)]

		return end("escalated", round, { handoff: handoff(), findings: found, reason }, report)
	}

	const f0 = (await deletedTests(start, paths)).map(f0Of).join("\n")
	const change = await writePatch(`${patches}/round-${round}.patch`, start)
	const reviewer = notes.session("reviewer")
	const review = await prompts.review({ item, plan, change, tests: f0 === "" ? "" : `${CHECK_F0}\n\n${f0}` })
	const verdict = await reviewer.ask(`${review}\n\n${VERDICT}`, { schema: VERDICTS })
	log(verdict)

	if (verdict === "SHIP") {
		const fixes = round === 2 ? "1 round" : `${round - 1} rounds`

		return end("approved", round, {}, [
			`The review found nothing that blocks a merge${round === 1 ? "" : `, after ${fixes} of fixes`}.`,
		])
	}

	if (verdict === "ESCALATE" || round === rounds) {
		const escalated = verdict === "ESCALATE"
		const status = escalated ? "escalated" : "stopped"
		const { text: last, reason } = await reviewer.noted(round, LAST_FINDINGS, NOTES, escalated ? { reason: REASON } : {})
		const said = escalated ? `${DECIDE} ${reason}` : "Not ready to merge: the last review still found something to fix."
		const report = [said, ...plain(last)]

		const fields = { handoff: handoff(), findings: last }

		if (escalated) fields.reason = reason

		return end(status, round, fields, report)
	}

	findings = await reviewer.noted(round, EVERY_FINDING, NOTES)
	const head = await sh(["git", "rev-parse", "HEAD"])
	const next = round + 1

	phase(`review, round ${next}`)
	const fixed = await run("implement", { plan, findings, round: next, start: head, item, memory: notes.ref })
	message = fixed.message ?? message

	if (fixed.status !== "implemented") {
		const report = [
			"Not ready to merge: the agent changed nothing for what the review found.",
			...plain(findings),
			`The agent says: ${fixed.reply}`,
		]

		return end(fixed.status, next, { reply: fixed.reply, handoff: handoff() }, report)
	}
}
