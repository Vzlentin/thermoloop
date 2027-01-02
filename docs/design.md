# Thermoloop: how it fits together

One repository, `thermoloop`. One kit of workflows and one engine, which run the same way in pi-coding-agent and in Pi Roam.

**Open** marks what is not agreed yet. Everything else is decided or follows from a decision.

## 0. Where this goes

Pi Roam becomes the one place where Val works with agents, from the first idea to merged code, on every project and from every device. He brings the vision and the decisions, and agents do the rest. It replaces tlh, Orda and the OG stack. He wants four things: to see everything at a glance, to be asked only what matters, to trust the result, and to have less to maintain. A part that serves none of them does not belong here.

The order, each step on his real work before the next one:

1. Workflows in Pi Roam: start, watch, answer, read the result.
2. `land`, then the board: what runs, what waits for him, what is next.
3. A chief of staff: an ordinary agent with the workflow tools and the board, not a new system. Its rules are a skill of Val, and nothing in the plugin knows the role.
4. Memory and IPython, once real use shows what is missing.

An idea is thought through in a chat, and what comes out is the text of a card. Pi without Pi Roam keeps the same parts for other people: pi-agents and pi-workflows.

## 1. The idea

Pi Roam and the harness are both hosts of **pi-durable**. So pi-durable is the common language, and thermoloop invents none of its own:

- The workflows are **one pi-durable extension**. A host installs it.
- An agent is a **pi-durable conversation**. The TUI and the page of Pi Roam both show its view.
- A step is a **tool call**. A script calls the tools that its host has.

One conformance suite (`packages/workflows/test/conformance.ts`) runs against every host, so "the same everywhere" is a check.

The rule that keeps it clean: **what pi-durable can express is written once, in the shared part. A host only adds what needs a place, a person or a screen.**

```mermaid
flowchart TB
  KIT["kit: scripts and prompts"] --> WF["workflows: one pi-durable extension and its verbs"]
  WF --> PIW["pi-workflows"]
  WF --> ROAM["Pi Roam plugin, with the board"]
  HAR["harness: agents and store on a machine with Pi"] --> PIA["pi-agents"]
  TUI["tui: shows a conversation"] --> PIA
  PIA --> PIW
```

An arrow means "is part of". Three packages reach a user, and each one only assembles:

| Package | Is |
| --- | --- |
| **pi-agents** | harness + tui |
| **pi-workflows** | pi-agents + workflows + kit |
| **Pi Roam plugin** | workflows + kit + the board |

## 2. How it composes

Each host has its own store. pi-agents and pi-workflows never use the store of Pi Roam, and never need Pi Roam.

| Installed | What works |
| --- | --- |
| **pi-agents alone** | Agents from a Pi chat, `/subagent`, the TUI. No workflows |
| **pi-workflows** | All of that, plus the workflows. It brings pi-agents with it: its `package.json` names the extension and the skills of pi-agents. Pi loads a file once, so both packages of one checkout can be installed |
| **The Pi Roam plugin alone** | The workflows and the board in Pi Roam. Its agents are Pi Roam's own subagents: no pi-agents, no harness |
| **Both on one machine** | Both work side by side, with two stores. Each run lives where it started |

- The shared part is code and configuration: the kit, the engine and the config files. It is never data.
- Both stores are pi-durable stores, and each has one writer: the harness host, or the worker of the session. Two hosts on one store would break that.
- The `workflows` CLI starts runs only in the harness of its machine. It cannot start one in a Pi Roam.

## 3. One run, in both places

| Step | In Pi | In Pi Roam |
| --- | --- | --- |
| **You start it** | `workflows ship plan.md`, or you ask the agent in chat | Start on a card of the board, New run in Runs, or you ask the agent in chat |
| **It gets a home** | The harness host of the project | A new session in the project, which nobody sees |
| **The engine runs the script** | The same | The same |
| **A step needs an agent** | The host starts a conversation | The plugin starts a subagent |
| **You watch** | `/workflows` or `workflows attach <key>` opens an agent of the run in the TUI | Runs in the left bar, on any device: all runs, and a page for each one with its state, its question, its result, what it changed and its steps. An agent or the diff of a file opens beside them. The chat whose agent started a run has one live line of it, which opens the same page beside the chat |
| **It asks you something** | The chat that started it, or the CLI | The chat whose agent started it, first. Then the page of the run and the Inbox, also on the phone, when that chat passes it on or after 30 minutes. A run that you started asks you at once |
| **It waits** | No process | No process |
| **It ends** | The result comes back to the chat that started it | The page of the run has the result, and a message with it comes to the chat whose agent started it |
| **It left a branch** | You ask the agent to land it, or `workflows land` | Land on the page of the run or on its card, or you ask the agent |
| **You ask what it changed** | The end in the chat lists the files, `workflows diff <key>` gives them and their diffs | The page of the run |
| **You want it gone** | `workflows clean <key>` removes its worktrees. The run and its branch stay | Delete on the page of the run |

In Pi, the extension of the chat that started a run follows it with the verbs `show` and `wait`. It posts the end of the run and each question as a message in the chat, once each. Those messages in the session mark what the chat has, so a reload of Pi gives nothing twice, and a run that ended while Pi was closed comes back when the session starts. A message waits while the person types, by the same rule as the answers of subagents (`extensions/pi-agents/typing.ts`). The person sees only the question, or the end: how the run ended, its report, the files that it changed and their branch. The agent also gets how to answer. While a run goes on, two lines above the editor show its count, its time and its phases (`extensions/pi-workflows/chat-runs.ts`).

A view of a run gives its `phase`, `phaseNumber`, how many phases began, and `next`, the phases to come as the script said them. Without `next`, nobody knows the rest. One function, `packages/workflows/phases.ts`, makes the count from them, as `Step 4 of 6`, and no door counts by itself: `workflows show`, `/workflows`, the lines above the editor of the chat and each line of a run in Pi Roam show it. `workflows show`, `/workflows` and the page of a run list the phases to come. A run that ended has no count. A step of an agent gives its `answer` when it is a short one by a schema, such as `SHIP`. A step of `input` gives its whole `question`, and its whole `answer` once it has one.

A view of a run also gives `folder`, the folder that started it, beside `cwd`, the folder that it works in, which is its worktree when it has one. `/workflows` lists the runs whose `folder` is the folder of the chat. After the choice of a run, it shows its steps, state and question, then opens one of its agents, also those of its child runs, with the one that works first. `workflows attach <key>` opens the agent that works, else the last one. Both take the agents and their titles, as `implementer of ship slug-truncate`, from one function, `extensions/pi-workflows/cli/agents.ts`.

A run waits for its machine. While the machine does not answer, the calls of the run and of its agents that need it park, without a process, and look again after a pause that grows to three minutes. The state stays `running`, and `waitsFor` of the view names the machine. When the machine is back:

- A command of a script that was cut off runs again from its start, as after a crash. The work of the engine on the machine goes on too: the worktree, the place of a child run, and the change at the end. The script does not run again for it, and its result is not lost.
- A turn of an agent that had not started starts. The agent gets no prompt before that.
- A call of an agent that had not started runs. One that was cut off ends with the error that it was interrupted and may have partly run, because a repeat could push or publish twice, and the agent decides.

One wait lasts 7 days at most. Then the run fails, also when its script or its agent catches the error, and each run above it fails too. A start does not wait: it is refused.

Every start carries a key. The same key gives the same run, so a retry never starts a second one. The workflows keep the keys: a host does not know them. Every project without a host of its own shares one host, so a start with the key of a run of another folder is refused, and the error names that folder.

## 4. The seam between the workflows and a host

**A host gives two things**, beside the machine of a run, the kit and its pi-durable module:

| | In Pi | In Pi Roam |
| --- | --- | --- |
| `agent`: a tool that runs one turn of an agent and gives its answer | A child of the harness | A subagent |
| Show a question to a person, and take it back when it ends | The extension of the chat that started the run, which follows it with `show`, and the CLI | A Pi request |

The machine of a run is one function of the host. It takes a folder and gives the environment of the machine that the folder is on, with its files and commands, the folder of the runs there, and the folder of the global config there. All that the workflows do with the project, the worktrees, the config and the run folder goes through that environment, Git too. They ask for it again at each use, because a connection can be replaced. In Pi it is the machine of the host. In Pi Roam it is the machine of the session of the run. The function throws `MachineAway`, with the name of the machine, when the machine does not answer after a short look, and any other error when a wait cannot help. The look is a call to the machine, because a connection can seem alive for some time after its link is lost. The link can still drop between the look and the start of an agent: then the agent tool throws `TurnRefused`, and the workflows look again and repeat the turn, three times in a row at most while the machine answers. A host whose machine can be away also names the tools with which its agents use the machine (`machineTools`), and the workflows wrap them for the agents of a run. The rest of the wait is shared: `packages/workflows/run/away.ts` decides it for all callers, and the record of the run keeps it. In Pi the machine is never away, so nothing waits. Only the kit is read on the machine of the host, by one module, `packages/workflows/script/kit.ts`: a lint rule keeps `node:fs` and `node:child_process` out of the others.

The `agent` tool publishes its conversation as soon as it has one, so a person can open an agent that works, and a session goes on after a failed turn.

The question itself, its wait and its answer are part of the workflows: every answer comes back through the verb `answer`. A question that a person declines, that expires, or that the host cannot show, has no answer: the host ends it with `failQuestion`, and its step fails.

In Pi, the harness host loads the workflows as an entry that the `package.json` of the installed `pi-workflows` names. When the package is not installed, as for a command of a checkout, the first verb adds the entry to the `entries.json` of the harness.

The harness entry leaves `showQuestion` and `hideQuestion` unset. A second `answers` listener on one session would replace the listener of pi-agents, so the chat's extension shows the question instead.

A command, the durable wait and the question are steps of the workflows. A command runs in the execution environment that the host gives its tools, as `bash` does. It is not the `bash` tool: that one mixes stdout with stderr, cuts the output and takes no folder.

pi-durable refuses a park that a wrap of a tool makes itself, and takes one that a wrapped tool returned in the same call. So a wrapped machine tool sleeps through the sleep tool of the workflows.

The shared part takes the pi-durable module from the host and imports only its types, because two copies of the module do not share their definitions.

**The workflows give five verbs:** `start`, `list`, `show`, `answer`, `stop`. Four more are for the doors of a person, and no agent gets them: `asked`, `change`, `patch` and `clean`, for what a run left (`packages/workflows/control/left.ts`). Each is defined once, with its schema. Every door only calls them:

| Door | Calls |
| --- | --- |
| The `workflows` CLI and `/workflows` | The verbs, through the socket of the harness. To open an agent, `attach` of pi-agents |
| The `workflow` tool in Pi and in Pi Roam | The verbs, with the same schema |
| A button in Pi Roam, "Start" on a card | The verbs, through the plugin |

The functions that a script can call (`agent`, `session`, `sh`, `ok`, `input`, `run`, `parallel`, `pipeline`, `prompts`, `phase`, `log`) keep their OG names, so the scripts that people wrote keep working. `phase(title, next)` can also say which phases follow.

### One definition each

| Concept | Defined in | Never in |
| --- | --- | --- |
| How a script runs, resumes and waits | workflows | a host, the kit |
| The record of a run and its steps | workflows | the CLI, a page, the TUI |
| The verbs and their schemas | workflows | a door |
| The config: its shape and its reading | workflows | a host |
| What `ship` or `land` does | kit | anywhere else |
| Which run a land belongs to | the Pi Roam plugin, on the server | a page, the verbs |
| What a run came to: whether it did what it was asked, its report, its branch, what a land did | `packages/workflows/outcome.ts`, from the result and the exit code | a door, which reads no result itself |
| When a chat must hear of a run | `packages/workflows/news.ts`. A host decides how the message gets there | a host |
| What a person reads of a result | the `report` of its script | a host, which only shows it. Pi Roam leaves out the line of the branch, which it shows with the change |
| How a land ended, in a word | `landingOf` of the Pi Roam plugin (`extensions/roam/page/pages.ts`) | the board, the page of a run, the list |
| Which workflows can start in a folder | `packages/workflows/catalog.ts`, from the kit and the project. A door chooses how to show them | a door |
| What a workflow is for, and its arguments | the `meta` of its script. A start with an unknown workflow lists them, and one with a wrong argument gives those of its workflow. A script without a description is a part of others, and is not in the list | a door, a skill |
| How an agent runs on a machine with Pi | harness, for `/subagent` and for the workflows | workflows |
| How a conversation looks in a terminal | tui | pi-agents, pi-workflows |
| The words of the `harness` command | harness, and `attach` in pi-agents, which joins it with the tui | pi-workflows |
| The board | the Pi Roam plugin | everything else |

Two things exist twice on purpose: starting an agent and asking a person. That is the difference between the two hosts. A lint rule checks the arrows of section 1, so a shared package cannot import a host.

## 5. Where each fact lives

| Fact | Its one place |
| --- | --- |
| The workflows and prompts | The `thermoloop` repository. A project can add or replace one in its `.workflows/` |
| Settings: the model of each role, more protected paths, rounds, how `land` ends | `config.json`, global then project (section 6) |
| The cards of the board | Pi Roam (section 8) |
| The state of a run and its agents | The store of its host: the project's in Pi, the session's in Pi Roam |
| What the run was asked | The run keeps its own copy of the text, the settings and the kit version |
| The code | Git. A run works in a worktree and a branch of its own |

Both hosts read the same files. A run lives in the host that started it: Pi Roam does not show the runs of the harness, nor the other way round.

## 6. Configuration

One file name, two places. The project wins over the global one, key by key.

| Place | File |
| --- | --- |
| **Global** | `~/.config/workflows/config.json` |
| **Project** | `.workflows/config.json` in the repository |

```json
{
  "roles": { "judge": { "model": "anthropic/claude-opus-5-5", "thinking": "high" } },
  "protected": ["vitest.config.ts", "infra/**"],
  "rounds": 3,
  "land": { "end": "ready", "merge": "merge", "checks": ["npm ci", "npm run check"] }
}
```

- Both hosts read the same files. Pi Roam reads the global file of the machine that the run works on, which can be another one than the machine of its server.
- `roles` takes the place of `agents.json`, with the same content. A folder with an `agents.json` and no `config.json` gives its roles from that file. Beside a `config.json` it counts for nothing.
- The roles merge by name and field, and the `"*"` of the project also wins over a role that only the global file names. With `judge` on a strong model in the global file and `"*"` on a cheap model in the project, the judge runs on the cheap model.
- A start can give `roles` of its own, as `--agents` of the command does. They win over `config.json` field by field, and their `"*"` wins over a name of the config.
- The agents of a run use, in this order, the roles of the start, the roles of `config.json`, the model and thinking level of the chat that started the run, then the default of the host. The run keeps them, also after a restart, and its child runs use them too.
- A project's own scripts and prompts stay beside it, in `.workflows/scripts` and `.workflows/prompts`.
- A run that edits a protected path is stopped by the check of its diff, unless its task allows that path. A fixed list in `packages/kit/lib/selectors.js` is always protected, with `.workflows/`, `.agents/`, `.github/` and `AGENTS.md` in it. `protected` adds paths to that list and removes none: a file, a folder, or a pattern with `*` and `**`.
- `rounds` is the most rounds of review of `ship`, `campaign` and `thermoloop`, 3 by default. `--rounds` wins over it.

## 7. The workflows

```mermaid
flowchart LR
  G["goal"] --> C["check the goal, split, ask once if needed"]
  C --> T["tests first"]
  T --> P["build each part, run the checks"]
  P --> R["thermoloop on the whole branch"]
  R --> J["judge"]
  J -->|fail, once| X["fix"]
  X --> R
  J -->|pass| B["branch ready"]
  B -.->|when you say so| L["land"]
```

- **campaign** is this whole line. One part by default. An extra part needs a reason: it does not fit one agent session, or later parts build on it. Only a part that others build on gets its own review.
- **ship** is a campaign of one part.
- **task** is outside this line: one agent works in the folder itself and answers in words, with no branch and no review. It is the only one that needs no Git repository.
- **thermoloop** and **judge** also run alone, on a branch or a pull request.
- Each round of **thermoloop** is a new reviewer with the same prompt on the whole change, structure included. It does not see the findings of the round before. The loop ends when nothing in the review blocks the merge, so a finding that can follow does not keep it open.
- **land** is separate, runs when Val says so, and does not ask for a judge.
- **factory** lets a repository work on itself, over all of these. Each file of `.workflows/lanes/` is a lane, which says what to look for. A lane finds work, `ship` builds it, and one queue lands it. Its start is Val's word to land. It is one script, because a script is what runs in the same way in Pi and in Pi Roam.
- **optimize** edits the skills and `AGENTS.md` from what went wrong, and says if the edit helps. It lands nothing.

A finished `ship` or `campaign` leaves one commit on its branch, with the tree that was reviewed and judged. Its message says what the whole change does: the implementer writes it, and for a campaign the subject is that of the plan.

The `report` of a result is for a person who sees it below the title and the state of the run, on a phone: the verdict in words, what is wrong with the most important first, then what differs from what was asked. It has no word that only a prompt explains. A script reads the other fields of a result, never the report.

**factory**, the parts that a reader would not expect:

- The queue is an array of the script. It lands what waits as one branch, up to 3 changes, with the `land` below. When that is refused, each half lands alone, so a bad change holds back only itself, with its reason. It keeps its branch.
- A land from elsewhere is safe beside the queue, because `land` starts again when `main` moved.
- A `main` that turns red ends all lanes, because each landing builds on it.
- When the end of `land` is `ready`, each change gets a pull request of its own.
- The finder reads the skills `project-goals` and `design-principles` of the project. It asks Val only what they leave open. The other lanes go on while a question waits.
- A lane looks again with what came of its work and what Val answered. With `--days`, it sleeps between two looks, and reads its file again. Neither Pi nor Pi Roam has a clock that starts a run.
- The lanes use `ship` and not `campaign`, because only a root run can ask.

**optimize** compares the texts before and after an edit on the real cases of the project, `.workflows/evals/<name>.md`: a task, then `## Judge` with what a good answer has, which only the judge reads. The cases come from `main`, so an edit cannot change them. The judge does not know which answer has the edit, and the edit is `better` only when it wins most pairs.

**land**, step by step:

1. Fetch, then rebase onto the latest `main`, in the worktree of the branch, or in a temporary detached worktree when the branch has none. Stop when that worktree has changes, or when a rebase of the branch is in progress. On a conflict, abort the rebase and stop.
2. Run the repository's checks on the rebased code. Stop at the first red one, and when they leave the checkout dirty. In a worktree that the land made, install the dependencies first, with the command that `AGENTS.md` or the lockfile gives. Then run the hooks of the project, `.workflows/pre-land.mjs` and `.workflows/pre-land.sh`, in the main checkout, with the branch and its head. One that fails stops the land.
3. Push the branch, with a lease on the head that the fetch saw. The push replaces that head only when this repository had it on this branch before: the head is in the history of the branch, or in its reflog, as after a rebase by hand. Else step 1 stops: somebody else pushed it. On GitHub, use a pull request into `main` when one of these is true, else push `main` directly:
   - (a) the end is `ready`;
   - (b) `gh api repos/{owner}/{repo}/rules/branches/main` has a rule of type `pull_request`, or `gh api repos/{owner}/{repo}/branches/main` says `protected: true`;
   - (c) no CI run starts for the pushed commit within a short limit, and a file of `.github/workflows` on that commit contains the word `pull_request`.

   Both reads need no admin rights. One function of the script holds (a) to (c). A pull request of the branch into another branch does not count.
4. Wait for the CI of that exact commit, durably, up to a limit. When no CI starts, look for the word of the event in the files of `.github/workflows` on that commit: `push` on the direct route, `pull_request` on the pull request route. With no such file, step 2 is enough. With one, ask the person whether to land without CI: "yes" goes on, any other answer stops. The script does not read the triggers of a workflow file, since only GitHub knows what they do.
5. Merge that exact commit: `gh pr merge --match-head-commit` on the pull request route, else a plain push of the commit to `main`, which is a fast-forward. When `main` moved, go back to step 1. A push to `main` that a rule refuses takes the pull request route. When `main` does not have the result after this step, stop and keep the branch. Then the local `main` moves to the result when that is a fast-forward, in the worktree that has `main` checked out. When that worktree has changes, stop before the merge.
6. Wait for the CI of `main`. When it is red, say so and revert nothing.
7. Delete the branch on the remote, remove its worktree and delete the local branch. Keep each one that moved past the landed commit, and say so. The worktree can be the folder of the run itself, so its removal and that of the local branch are one command, the last one of the run. The land is one run, not a child run, because only a root run can ask.

The status of a land is `landed`, `landed-red`, `ready`, or `refused` for one that stopped. Its result has `pull`, the URL of the pull request of the branch when there is one. From the merge on, also after a later stop, it has `landed: { from, to }`: `from..to` is the change of the branch as `main` has it, in commits that stay in the history of `main` after the cleanup. A land that finds the branch on `main` already, with no merged pull request for it, gives `landed` without `from`, because it does not know where the change begins. `onMain: true` says that `main` has the branch. When the CI of `main` is red, `failed: { phase, why }` names that phase and says why, because the cleanup follows it. When the cleanup then stops, `failed` stays, and the report has the reason of the stop and then that of `failed`. A script of any workflow can give `failed` for that.

A check that fails is a failed step of the run, with its error. A script that runs a check with `ok` would record it as done, because `ok` only asks.

`land.checks` in `config.json` gives the checks, with the install first when they need one. Give there only what is quick, when the CI of the pushed commit runs the rest: nothing merges before that CI passed. Without it, an agent reads `AGENTS.md` of the rebased checkout, and what it points to, and gives the commands that check the code and edit nothing. The script runs them. With no command, the land goes on. Every Git and GitHub step is a plain command of the script, and each one first reads what is true, so a second start goes on where the repository is. Each stop gives one sentence that says what to do next.

A remote that is not on GitHub lands by a direct push of `main`, with no CI wait. A repository with no remote lands on its local `main`.

`land` in `config.json` gives also the end and the merge method. The end is **merge** by default, or **ready**: after step 4, for a colleague to merge, with the URL of the pull request in the report. The method, `merge` by default, `squash` or `rebase`, applies to the pull request route. The direct routes fast-forward. calibre is on "ready".

## 8. The board

A board in Pi Roam, for Val and not for the agents. It is one board for all projects, with a filter by project.

- A card has a title, a text, a project and a column: To do, Doing, To review or Done. Only the title is needed. Val writes, edits, moves and deletes it.
- A card can name a goal, the aim that it shares with other cards. A goal is only that name: it has no text, no state and no row of its own, so nothing about it can be out of date. The page computes how far it is and its time line from the cards and their runs (`extensions/roam/page/goals.tsx`). A card shows the time of its last run, because it keeps no other key.
- Start needs a project. On a card without one it asks for it, and then starts. A new project comes from the dialog of Pi Roam, and the board has no form of its own for it.
- Start runs a workflow in the folder of the project, on its machine. The choice comes from the `meta` of the scripts of the kit and of the project: those with a description whose positional argument is a `text`, `ship` first. The workflow gets `# title`, an empty line and the text of the card.
- New run in Runs starts a workflow with a text and makes no card. It is the same start: one look at the project, one list of workflows, one check of the model (`extensions/roam/server/board.ts`), and one button (`extensions/roam/page/start.tsx`). The form gives each press the same id, and the key of the run comes from it, so two presses give one run. A refusal shows in the form.
- The card follows its run. It is in Doing while the run goes on, and in To review when the run ends in any way, with the reason and Start again.
- Land on a card is the land of its run, so Land on the page of the run moves the card too. When the branch is on `main`, the card goes to Done, also when the CI of `main` is red or the land stopped after the merge. After such a stop, the page of the run still has Land again, for the cleanup. Else it stays in To review, with the link of the pull request, or with what to do next.
- A card that Val moves stays where he puts it until its run changes state.
- A chat can put another run on a card, once the run before it ended. So a run that fixes a rejected one takes its place, and the card says how the work goes, not how each run went.
- A chat can write one note on a card: what it does about it, or, with `asks`, what Val has to do. A new state of the run takes the note away, because the note was about the state before.
- The top of the board says what needs Val, or "Nothing needs you". That is a question that is for him, a note that asks, and a card in To review that no chat has in hand. A chat has the end of a run that its agent started for 30 minutes, and then for as long as its note stands. One function decides it, `holderOf` (`extensions/roam/page/needs.tsx`), and the count in the left bar uses the same rule for questions.
- A run that is deleted leaves its card without a run, and the card can start again.
- A start that is refused puts the card back with the reason. One reason is that no model is on offer. A run gets the model of `"*"` in the roles of the config, else the default of the project, else the first on offer, as a new chat of Pi Roam does. Land gets its model in the same way, with its own role, and is refused in the same way, before a run starts.
- Nothing about the board goes into a prompt: no digest, no rules, no catch-up.
- No contract, no parley, and no second copy of the work: the card's text is the text.
- An agent adds a card when Val asks for it, or for each part of the work that he gave it to drive. On the cards of its own project it lists them, sets the run, the column and the note, and passes on the question of a run that its chat started. The title and the text of a card are Val's: no agent edits, deletes, starts or lands one. An agent starts a run with `start`, so the run reports to its chat, and then puts it on the card.

Pi without Pi Roam has no board. There, a run takes a text or a file.

## 9. Rules

- Agents start runs freely, answer asks and land when Val tells them to. His instruction is the permission.
- Agents work as the owner on the machine. A check of the diff stops a run that edited a protected path (CI, `AGENTS.md`, `.agents/`, `.workflows/`, and what `protected` adds). The risk that `bash` can edit other files is accepted for now.
- A run that waits may not survive an upgrade of the engine or of its host. It then fails with a clear message, and a new run starts from its branch.

## 10. What goes

- **tlh:** the daemon, the web server, the pages and the protocol, about 10,000 source lines, and its own agent harness. The TUI moves.
- **OG projects and pi-projects:** retired, with the board, items, parleys and rules.
- **OG harness:** all that served projects goes too: the host agent and its catch-up, the parley and item hooks, the served web folders, the todo classifier. The TUI replaces the mirror sessions.
- The OG repositories harness and workflows are archived when their code is in `thermoloop`.

## 11. For existing users

- They run `pi update --extensions`. The packages keep their names, and most old command lines still work. Some commands and script functions are gone, and some users must edit a prompt, a script or a hook. `CHANGELOG.md` says what is gone, what works in another way and what to edit.
- What has another name still works: `extensions/pi-workflows/cli/earlier.ts` turns a command line of 0.9 into one of this version. What has no counterpart says so, with what to use: the names are in that file and in `packages/workflows/gone.ts`. Both files can go once nobody comes from 0.9.
- They need Node 24 or later (agreed, 22 Dec).
- The store has another place, so a run of 0.9 does not show. The old version stays on npm and still reads it: `npx @vzlentin/workflows@0.9 resume`. On a machine that has such runs, an unknown key says so, and `list` says so only while the new store has no run.

## 12. The repository

```text
thermoloop/
├── packages/          # the shared parts. None imports another one, or an extension
│   ├── workflows/     # the extension, the engine (psychoscript), the verbs, the config
│   ├── kit/           # scripts and prompts
│   ├── harness/       # agents, their store and their socket on a machine with Pi
│   └── tui/           # shows and steers a conversation
├── extensions/        # what a user installs. Each one assembles packages for a host
│   ├── pi-agents/     # the Pi extension of the harness: /subagent, and the harness command
│   ├── pi-workflows/  # the Pi extension of the workflows, and the workflows CLI
│   └── roam/          # the Pi Roam plugin: workflows + kit + the board. A folder for each process: page, server, session
└── tools/             # the lint rules, and the packages
```

The files at the top of `packages/workflows/` are what a host may import: the contract (`host.ts`, `verbs.ts`), `index.ts`, what can start (`catalog.ts`, `config.ts`, `meta.ts`, `gone.ts`), how to read a run (`outcome.ts`, `news.ts`, `phases.ts`) and `text.ts`. Its folders are modules for itself. Each one has a few doors, the files that the others may import, and hides the rest:

| Module | Hides | Doors |
| --- | --- | --- |
| **machine** | how files and programs of the machine of a run are used | `machine.ts`, `context.ts` |
| **git** | all Git commands: the worktree and the branch of a run, and what a branch changes | `worktree.ts`, `change.ts` |
| **script** | the files of the kit and the project as one bundle, and a source as a program of the sandbox | `bundle.ts`, `program.ts` |
| **run** | the record of a run, how a new one gets its arguments and its folder, and the wait for a machine | `record.ts`, `create.ts`, `away.ts` |
| **steps** | each kind of step: its function in a script, its tool and its wraps | `steps.ts`, `call.ts` |
| **engine** | how a script runs, parks and resumes | `engine.ts` |
| **control** | what the verbs do | `control.ts` |

A module may import only modules above it in this table. `control` does not use `engine`. `MODULES` in `vite.config.ts` has the exact arrows and the doors, and lint checks them. A door has code of its own: no file only passes on names. A test may import any file.

`npm run pack` writes four npm packages of one version into `dist/`, as JavaScript, because Node runs no TypeScript under `node_modules`. The code has the same folders there as here. `@vzlentin/harness` has harness, tui and pi-agents. `@vzlentin/workflows` has workflows, kit and pi-workflows. `@vzlentin/pi-agents` and `@vzlentin/pi-workflows` only name their modules, so that Pi installs them, and a terminal without Pi packages needs only the first two.

## 13. The road

1. `workflows`, `judge` from the kit, and both hosts. Proof: one real judge on calibre and one existing OG script, each from Pi and from Pi Roam.
2. `thermoloop`, `ship` and `land`. The TUI on the harness host.
3. `campaign`, with its questions to Val. The board.
4. Publish pi-agents and pi-workflows. Retire tlh, archive the OG repositories.

tlh and the published OG packages stay as they are until step 4.

## 14. What is proven, and what is not

The conformance suite runs on bare pi-durable, on the harness host and in Pi Roam. It holds what must be the same everywhere: keys, waits without a process, restarts and kills, questions, child runs. The tests of each host hold the rest. pi-durable 1.11.0 is the first version that parks code mode, which a wait without a process needs.

With a real model:

- On the harness host: `judge` on a pull request, also with the host killed while the agent worked, a script that a person wrote for the OG workflows, unchanged, and three campaigns at a time for an hour.
- In a Pi chat: `ship`, a `campaign` with a question, and a Pi that quits while a run works.
- In a real Pi Roam: `judge`, and the same OG script, unchanged.

With a fake model, over a real SSH connection to a second machine: a `ship`, and runs that waited three minutes for a link that was cut in a command and in an agent's turn, also with a restart of the server.

Not proven: a run of many hours, a machine that sleeps, which cuts the link without a word.

Known:

- A Pi Roam plugin may import a sibling folder of its repository by a relative path, and refuses a package linked from outside `node_modules`. So the folders import each other by relative paths, and `extensions/roam/` needs no build step.
- How a run looks in Pi Roam: a thing of Pi, `run-list`, holds the list of the runs, made live from the index on the server. Its page is the list, and each run has an address in it. The page takes the steps from the verb `show`, one call for the run and one for each child run, and draws them as one tree: phases, and below each its agents, the questions that were answered and what its child runs did (`extensions/roam/page/branches.ts`). A run that returned with an exit code that is not 0 has its last phase marked, with the reason from its report, or the phase that `failed` in its result names. When its status is `stopped`, both are marked, each with its own reason. The `start` tool writes an entry with the key in the main conversation of the session that calls it, and the page draws it as one line. An entry that is written starts no turn and adds nothing to the context of the model.
- The task of a question holds it for the chat whose agent started the run. It sleeps until the chat passes the question on, until a person declines it, or for 30 minutes, and only then raises the request. The index keeps which chat started a run and the last question that is for the person, so the page knows who has it. When the index does not answer, the person gets the question.
- The message of a question or an end is for the agent. Pi Roam draws the sender and the bubble of each input that starts a turn, also when its renderer draws nothing, so the person sees one short line of it.
- Nobody sees the session of a run. Pi Roam has no way to leave a place out of its lists. So the sessions are in a place of their own in each project, `run-room`, and the settings of the project come down to it. The icon of that place carries a style rule that hides its item in the left bar and in the choice of the project of a new chat (`extensions/roam/page/rail.module.css`, with a page test on the real lists). A person who types the name of the place in that choice can still pick it with Enter. A session that no list shows cannot be pinned. An address in the session of a run, as from the search or the Inbox, goes on to the page of the run.
- The change of a run is read when a person asks for it, and nothing keeps a copy. The worker of the session of the run reads it with Git on the machine of the run, in the main checkout of the repository, because the worktree can be gone (`packages/workflows/git/change.ts`). The commits are the `landed` of its last land that knows where they begin. In Pi, the lands are in the store of the run. In Pi Roam, each land has a session of its own, so the server takes them from the index. Else they are those since `main` was left, up to the `landed` of its last land, or up to the head of the branch before a land. A branch that is still at the start commit of its worktree has none. When `main` has any other head already, the merge that brought it says where it left, or the reflogs of `main` after a fast-forward. Without them, only the last commit counts, because more could be the work of others. In a repository without a `main`, the change begins at the start commit of the worktree, so after a rebase it has the commits of others too. The page reads the change once, again when a land ends, and every few seconds while the machine is away. The plugin of Pi Roam for version control promises only the branch that is checked out, and does not export the parts that draw a diff. So the page shows the text of the diff as Git writes it, and only colours the lines that were added and removed.
- A land that a person starts from the page of a run is a run of its own. One table on the server links it to that run, and the list shows it as a part of that run. The keys of the lands grow with time, and a land that has not ended is started again under its key, so two presses give one land. Land and Delete of one run go one after the other, so no land outlives its run. A server stop can leave a land with a session and no run: Land starts it again under its key, and Delete removes it.
- The index of the runs keeps the cards, so the new state of a run and the move of its card are one transaction. Only a new state moves a card, not a repeated report.
- A card gets the key of its run before the run starts, and keeps it until the index has the run. So a second press, a press after a refusal and a server that starts again all give the same run. When the server starts, it ends the starts that a stop cut off. It also asks the sessions of the runs and lands of cards that still go on in the index, because a session can stop before it reports an end.
- Delete removes the session of a run and those of its lands. The worker of the session removes the worktrees first, those of child runs before that of their parent, from the record of the run, with a plain `git worktree remove`, which keeps a worktree with changes that are not committed. Delete is refused while the machine of that worktree does not answer, and when the work is only in a clone that goes with the session.

## 15. Open

- This version is not on npm yet, and `latest` is still the old one. An install without a version gets the old one. Each package needs this repository as its trusted publisher there. The workflow `publish` then puts a version on the tag `next`, and a person moves `latest`.
- `land` from the packages ran on a real private repository on GitHub: the direct route, a red CI, the number of a pull request, and the end `ready`. A main with rules or protection, and a merge by `gh pr merge`, ran only against the fake `gh` of the tests.
- A run of 0.9 that waits has no way into the new store, only `npx`.
