// Script lib: the end of a change, for `ship.js` and `campaign.js`.

/**
 * Reviews the change from `start` in rounds, judges it, and when the judge rejects it, fixes its findings once, then
 * reviews and judges again. `intent` is what the change must build. Gives `status`, `done` when the judge passed it,
 * else that of the loop or `rejected`, with `head`, `findings`, `reason` and `report`.
 */
async function finishBranch(intent, start, rounds) {
	for (let pass = 1; ; pass++) {
		phase(pass === 1 ? "review the branch" : "review the fix");
		const loop = await run("thermoloop", { item: intent, start, rounds });

		if (loop.status !== "approved")
			return { status: loop.status, findings: loop.findings, reason: loop.reason, report: loop.report };
		phase("judge");
		const judge = await run("judge", { item: intent, start });
		const head = await sh(["git", "rev-parse", "--short", "HEAD"]);

		if (judge.status === "judged") return { status: "done", head, score: judge.score, report: judge.report };

		if (pass === 2) return { status: "rejected", head, score: judge.score, findings: judge.findings.join("\n"), report: judge.report };
		phase("fix what the judge found");
		const findings = [...judge.findings, ...(diverged(judge.divergence) ? [`Divergence: ${judge.divergence}`] : [])];

		await run("implement", { plan: intent, item: intent, findings: findings.join("\n"), start: head, round: 1 });
	}
}
