---
description: Code review of a change
argument-hint: "[change]"
---
# Thermo-Nuclear Code Quality Review

This is an unusually strict review of implementation quality, maintainability, abstraction quality, and codebase health.

Above all, be **ambitious** about code structure. Do not stop at local cleanup: actively search for restructurings that preserve behavior while making the implementation dramatically simpler, smaller, more direct, and more elegant.

## Core Prompt

Start from this baseline:

> Perform a deep code quality audit of the current branch's changes.
> Rethink how to structure / implement the changes to meaningfully improve code quality without impacting behavior.
> Work to improve abstractions, modularity, reduce spaghetti code, improve succinctness and legibility.
> Be ambitious: if there is a clear path to improving the implementation that involves restructuring some of the codebase, go for it.
> Be extremely thorough and rigorous. Measure twice, cut once.

## Non-Negotiable Standards

Apply the baseline prompt above plus these rules:

0. **Be ambitious about structural simplification.**
   - Do not stop at "this could be a bit cleaner." Reframe the change so whole branches, helpers, modes, conditionals, or layers disappear entirely.
   - Prefer deleting complexity over rearranging it across files, and prefer the solution that feels inevitable in hindsight.

1. **Do not let a PR push a file from under 1k lines to over 1k lines without a very strong reason.**
   - Treat crossing 1000 lines as a strong smell by default; ask whether the code should be decomposed into focused helpers, subcomponents, or modules first.
   - Only waive this if there is a compelling structural reason and the resulting file remains clearly organized.

2. **Do not allow ad-hoc spaghetti growth in existing code.**
   - Flag scattered special cases, one-off booleans or nullable modes, "temporary" branches likely to become permanent debt, and narrow edge-case handling wedged into unrelated or busy flows.
   - Treat "weird if statements in random places" as a design problem: push the logic into a dedicated abstraction, helper, state machine, policy object, or separate module.

3. **Bias toward cleaning the design, not just accepting working code.**
   - Do not rubber-stamp "it works" or passing-test refactors that leave the codebase more coupled, more stateful, or harder to scan.
   - Prefer simplifications that remove moving pieces altogether over refactors that only shuffle complexity around.

4. **Prefer direct, boring, maintainable code over hacky or magical code.**
   - Flag brittle or "magic" generic handling that hides simple data-shape assumptions.
   - Flag thin abstractions, identity wrappers, and pass-through helpers that add indirection without clarifying the contract.

5. **Keep type and boundary contracts clean.**
   - Question unnecessary casts, `any`, `unknown`, optional params, or loosely shaped ad-hoc objects when an explicit typed model or contract would make control flow simpler.
   - Flag silent fallbacks that paper over an unclear invariant; make the boundary explicit instead.

6. **Keep logic in the canonical layer and reuse existing helpers.**
   - Flag feature-specific logic leaking into shared paths, implementation details leaking across boundaries, copy-pasted logic, and bespoke one-offs where the codebase already has a canonical utility.
   - Push code to the package, service, or module that already owns the concept.

7. **Flag avoidable sequential orchestration and non-atomic updates.**
   - If obviously independent async work is serialized for no good reason, ask whether parallel execution makes the flow simpler and clearer.
   - If related updates can leave state half-applied, push for a more atomic structure.

## Preferred Remedies

When recommending a change, push for structural fixes rather than cosmetic renames:

- Delete a layer of indirection or wrapper instead of polishing it.
- Reframe the state model or ownership boundary so special-case conditionals disappear.
- Replace condition chains with a typed model, explicit dispatcher, or simpler default flow.
- Extract a pure helper, reuse the canonical utility, or split an overgrown file into focused modules.
- Separate orchestration from business logic, parallelize independent work where clearer, and make related state updates atomic.

## Output Expectations

Prioritize findings in this order:

1. Structural code-quality regressions
2. Missed opportunities for dramatic structural simplification
3. Spaghetti or branching complexity increases
4. Boundary, abstraction, or type-contract problems
5. File-size and decomposition concerns
6. Modularity, canonical-layer, and orchestration issues
7. Legibility and maintainability concerns

Prefer a small number of high-conviction comments over a long list of low-value nits.

## Approval Bar

Do not approve merely because behavior seems correct. Treat violations of Standards 0 through 7 as presumptive blockers unless clearly justified, especially:

- preserving substantial incidental complexity when a much simpler reframing is visible
- pushing a file from under 1000 lines to over 1000 lines
- adding ad-hoc branching that tangles an existing flow or leaks feature logic into shared code
- adding unnecessary wrappers, magic abstractions, or cast-heavy contracts
- duplicating an existing canonical helper or placing logic in the wrong layer

If these conditions are not met, leave explicit, actionable feedback and push for a cleaner decomposition.

## This Change

The `## change` section names the patch of the full change from its start commit. Review all of it as it is now. A `## memory` section holds notes of earlier rounds. A note is a claim: verify it against the code.

Beside its structure, check:

- **Completeness**: every requirement of the work item is built.
- **Correctness**: bugs, races, edge cases, and behavior or speed that is worse than at the start commit. Reproduce a bug and measure a slowdown before you report it.
- **Proof**: a test fails when the behavior breaks. A test that fails in one of several runs is a finding even if a rerun passes: name it.

Number the findings F1..Fn. Quote `path:line` and the exact line from the code. A claim without a quoted line is not a finding. Say which findings block the merge and which can follow.

The commit messages of the rounds are not part of this review: the judge checks the message of the squashed commit.

$@
