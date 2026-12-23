// Script lib: the end of a change, for `ship.js` and `campaign.js`.

/**
 * Reviews the change from `start` in rounds, judges it, and when the judge rejects it, fixes its findings once, then
 * reviews and judges again. `intent` is what the change must build, and `message` the commit message of all of it, which
 * a fix replaces by its own. At each end, the branch is one commit since `start`. Gives `status`, `done` when the judge
 * passed it, else that of the loop or `rejected`, with `head`, `subject`, `score`, `findings`, `reason` and `report`.
 */
async function finishBranch(intent, start, rounds, message) {
	const end = async (result) => {
		// What an agent staged and no round committed is not in the change that was judged.
		await sh(["git", "reset", "-q"]);

		return { ...result, ...(await squash(start, message)) };
	};

	for (let pass = 1; ; pass++) {
		phase(pass === 1 ? "review the branch" : "review the fix");
		const loop = await run("thermoloop", { item: intent, start, rounds });
		message = loop.message ?? message;

		if (loop.status !== "approved")
			return end({ status: loop.status, findings: loop.findings, reason: loop.reason, report: loop.report });
		phase("judge");
		const judge = await run("judge", { item: intent, start });

		if (judge.status === "judged") return end({ status: "done", score: judge.score, report: judge.report });

		if (pass === 2)
			return end({ status: "rejected", score: judge.score, findings: judge.findings.join("\n"), report: judge.report });
		phase("fix what the judge found", ["review the fix", "judge"]);
		const findings = [...judge.findings, ...(diverged(judge.divergence) ? [`Divergence: ${judge.divergence}`] : [])];
		const head = await sh(["git", "rev-parse", "HEAD"]);
		const fixed = await run("implement", { plan: intent, item: intent, findings: findings.join("\n"), start: head, round: 1 });
		message = fixed.message ?? message;
	}
}
