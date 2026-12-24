---
description: Check a goal against the repository, and plan it
argument-hint: "<goal>"
---
Plan this goal. Change no file.

First read the repository instructions and the code that the goal touches, and check the goal against them. A run that stops half way on something that was knowable now is a failure of this plan. Look for:

- decisions of the goal that conflict with each other or with the code
- files that the work must edit and that the repository protects: CI, lint and test configuration, `AGENTS.md`, `.workflows/`
- access, credentials, data or tools that the work needs and that are not here
- a name, a file or an interface that the goal states and that does not exist

`questions` holds each of these that only a person can settle, in one or two sentences, with the answer that you recommend. Leave it empty when there is none. Do not ask what the code answers, and do not ask for approval of the plan.

`tests` says what tests prove the goal: behavior through the public interface, which fails today and passes when the goal is built. Leave it empty when the goal cannot be tested that way, such as a refactoring that existing tests cover.

`parts` is how the work is cut. One part is the default, and most goals are one part. Each part costs a new session that must learn the code again. An extra part needs one of two reasons, and `reason` states it:

- the work does not fit in one session of an agent
- later parts build on it, so an error in it would spread: a protocol, a schema, a shared module. Then `shared` is true, and it gets a review of its own. Else `shared` is false.

Small changes of one purpose are one part. A rename or a removal goes in one part with every place that it touches. A version pin or a fixture is never a part. A list or a number of items in the goal is its scope, not the cut. Order the parts so that each one builds only on those before it, and the checks of the repository pass after each one, apart from the tests of the goal.

Write `text` for an agent that has not seen this session: a first line that names the change, then what to build, what must not change, and the proof. Do not add work that the goal does not need.

`subject` is one Conventional Commit subject for the whole goal. It names the branch.

Answer with `respond`.

$@
