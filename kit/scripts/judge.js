// The judge of a change: the fixed rubric of `prompts/judge.md`. `workflows judge [<change>]` judges the change that
// `changeOf` finds, as `thermoloop.js` does, against the intent from `--item`, the PR or the commit messages. It
// commits nothing: it says that it does not judge the changes of the checkout that are not committed. A change on
// another branch runs again as a child run in the worktree that has that branch, else in a worktree of its own on it. A
// caller gives `start`, the commit that its change starts from, with `item`. The result also gives `divergence`, one
// line on how the change differs from its intent, or `none`. The report is for a person who does not know the rubric. Any
// FAIL answer is `rejected`, and exits 1: only seven PASS answers are `judged`. The score is the passing fraction of
// the seven answers. A judge that gives no verdict fails the run, and a resume judges again. `finishBranch` runs it on
// the whole change of a ship or a campaign, and again after the fix of a rejected one.
// `--repo <path>` runs it in the checkout of that local repository, as from its directory.
export const meta = {
	description: "Judge a change (a PR number, a branch, a ref or a range A..B, else the current branch) against its intent with the fixed rubric.",
	args: {
		change: { type: "string", description: "A pull request, a branch, a ref or a range A..B", positional: true },
		item: { type: "text", description: "What the change was asked to do", label: "work item" },
		base: { type: "string", description: "The branch that the change starts from", default: "main" },
	},
	repo: true,
	exit: { judged: 0, rejected: 1 },
	outline: [{ kind: "agent", role: "judge", label: "judge" }],
}

phase("judge")

const change = await changeOf(args)

if (change.checkout !== undefined) return await inCheckout("judge", change, {})

const { start, intent: item } = change
const notes = change.dirty ? ["The changes that are not committed were not judged."] : []

for (const note of notes) log(note)

const head = await sh(["git", "rev-parse", "HEAD"])

// The descriptions are here, and not in the rubric, so that a rubric of a project has them too.
const VERDICT = {
	type: "object",
	required: ["answers", "findings", "divergence"],
	properties: {
		answers: { type: "array", minItems: 7, maxItems: 7, items: { enum: ["PASS", "FAIL"] } },
		findings: {
			type: "array",
			items: { type: "string" },
			description:
				"The finding that matters most first. A person who does not know the questions reads each reason: write one " +
				"plain sentence that says what goes wrong, and do not name a question.",
		},
		divergence: { type: "string", description: "The same person reads it: a plain sentence, or exactly `none`." },
	},
}

const judge = session("judge")
const verdict = await judge.ask(prompts.judge({ item, base: start, head }), { schema: VERDICT })

const { answers, findings } = verdict
const passed = answers.filter((answer) => answer === "PASS").length
const score = passed / answers.length
const status = passed === answers.length ? "judged" : "rejected"
const divergence = oneLine(verdict.divergence)

log(`judge ${score.toFixed(2)}`)

const report = [
	status === "judged"
		? `Ready to merge: all ${passed} checks passed.`
		: `Not ready to merge: ${passed} of the ${answers.length} checks passed.`,
	...findings.map(plain),
	...(diverged(divergence) ? [`Differs from what was asked: ${divergence}`] : []),
	...notes,
]

return { status, change: await checkoutChange(), score, answers, findings, divergence, report }

// The finding `<n> FAIL <file>:<line> <reason>` for a person: the reason, then its place.
function plain(finding) {
	const [, place, reason] = /^(?:\d+ FAIL )?(?:(\S+:\d+(?:[:,-]\d+)*)[:,]? )?(.*)$/.exec(oneLine(finding))

	return place === undefined ? `  ${reason}` : `  ${reason.replace(/\.$/, "")} (${place}).`
}
