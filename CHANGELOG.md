# Changelog

## Unreleased

- Cards of the board can share a goal. The board shows each goal with how far it is and a time line of its runs.
- `factory` lets a repository work on itself: each file of `.workflows/lanes/` says what to look for, and the work that passes its review and its judge lands on `main` without a question.
- A review stops at a change of `.agents/` that the task does not allow, so a run cannot edit the skills and goals that judge it.
- `land.checks` in `config.json` gives the commands that `land` runs before it pushes, in place of those that `AGENTS.md` names.
- Each round of `thermoloop` is a full review with the same prompt, which also asks for a simpler structure and for bugs and slowdowns against the start commit. A review can take longer, and the loop ends when nothing blocks the merge. `ship` and `campaign` use it too.
- `optimize` edits the skills from what went wrong, and a blind judge says on real cases if the edit helps.

## 0.10.0

The workflows and the harness are written again on one engine, which Pi and Pi Roam share. The packages keep their names, and all four have the same version.

### Before you update from 0.9

- **Let your runs end.** This version has a store of its own and does not show the runs of 0.9. A run that still waits is not lost: `npx @vzlentin/workflows@0.9 list` shows it, and `npx @vzlentin/workflows@0.9 resume RUN-ID --answer TEXT` goes on with it.
- **Update Node.** You need Node 24 or later.

### What is new

- A chat shows its runs above the editor, and says at the end how a run ended, what it changed and on which branch.
- `workflows diff KEY` shows the change of a run, also after it landed. `workflows clean KEY` removes its worktree.
- `campaign` asks its questions before it builds, and writes the tests first.
- `land` runs the checks that `AGENTS.md` names, can open a pull request, and can end when it is ready to merge.
- `config.json` has all settings. An `agents.json` still gives the models where there is no `config.json`.

### What works in another way

- `ship` does no research and no plan first. `--direct` has no effect.
- `sweep` is `clean KEY`: it takes one run, removes its worktree and keeps its branch. `land` still removes what it lands. A `post-merge` hook of `sweep --install-hook` does nothing now, so remove it.
- `--background` is `--detach`, `log --follow` is `wait`, and `resume` without `--answer` only follows the run. The old forms still work.
- `attach` opens the agent in this terminal, also with `--side`.
- `land` takes a branch or the number of a pull request, and no run ID. A land that can end `ready` is new, and `refused` also stands for an error on the way.
- A review stops at a change of `.workflows/` that the task does not allow, as it does for `AGENTS.md` and `.github/`. `protected` in `config.json` adds more paths.
- The `workflow` tool has other parameters: `start`, `list`, `show`, `answer` and `stop`. A prompt that spells out a call needs an edit.
- The output of `--json` has other fields.

### What is gone

- The workflows `rpi` and `fix`: use `ship` and `thermoloop`.
- The commands `save`, `check` and `outline`, and the option `--serves`.
- In scripts: `pastRuns`, `todo`, `harness`, `workflowsCommand`, and the arguments `from` and `overlay` of `run()`.
- `/todo`, `/harness`, the todo tool, and the bridge to the kernels of pi-ipython.

Each one that a script or a command still uses says so in its error.
