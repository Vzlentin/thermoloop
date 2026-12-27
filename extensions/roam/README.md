# Thermoloop

Runs workflows in Pi Roam: durable scripts whose steps are agents, commands and questions to a person. A run goes on
after a restart. It needs no process while it waits for a person or for its machine.

A plugin source that is a folder needs `npm install` in that folder first.

## What it adds

- **Runs, in the left bar.** Below Search, with the count of the runs that wait for a person. The list has what waits,
  what works and what ended, of all runs that a person started, or an agent. A run that a run started shows in that run.
  Only an owner of the Pi sees the runs.
- **New run.** The button in Runs starts a run without a card. It asks what to do, the project, the last used one first,
  and how: the workflows that can run in the folder of that project, each with its description. The first one is chosen.
  Then the page of the run opens. When nothing can start, the form says why and keeps the text.
- **A page for each run.** It has the state, the project, the time and Stop, the question with its answer field, the
  result, what changed, what was asked, and the steps. An error of a model is in words, such as "The model refused the
  key", with the error in full in a fold.
- **The steps are a tree:** a line for each phase, below it its agents and those of its child runs, and in grey the
  phases to come. A reviewer and a judge have what they said beside them. The phase that a run did not pass has a mark
  and the reason in one line, and a judge that rejected has a mark of its own with its first finding. A question that was
  answered is a line that opens to the question and the answer. A phase that ended can be folded. A press on an agent
  opens it beside the steps. The commands of a phase that ended are one line, which opens. A command that
  failed has its exit code there. Commands of Git other than a fetch, those of `gh` and the helpers of the kit are left
  out, unless one failed and is why its phase failed.
- **The count of the steps,** such as `Step 4 of 6`, on the page of a run, in Runs, on its card and in the chat, while
  the run goes on. A run whose script does not say which phases follow has no count.
- **What changed.** The page of a run that left a branch shows first the message of its commit, without a type such as
  `feat:`, the files with their added and removed lines, and the link of the pull request. A press on a file opens its diff beside the run, or in its place on a
  phone, at an address of its own. After a land the page shows what was landed. All of it is read on the machine of the
  run, and only for people. When the machine is away or the branch is gone, one sentence says so. The link comes from the
  land, else from `gh` on that machine when origin is on GitHub. Without a `gh` that answers in 3 seconds, there is no
  link.
- **Land.** It is with the change. It starts the workflow `land` for that branch, on the machine of the run, and the page
  shows how that goes: "Landed on main", "Ready to merge", or "Not landed" with what to do next and Land again. A land
  that stopped after the merge is "Landed on main" too, with what is left to do. The card and the row in Runs say the
  same word. The agents of a land get their model as those of a start from the board.
- **Board, below Runs.** One board for all projects, with a filter when there is more than one: To do, Doing, To review
  and Done. It shows one column at a time where it has no room for four. A card needs only a title: it also has a text,
  and a project once the person knows it. Delete asks first, because the text of the card is lost; a run that goes on
  does so without the card. Only an owner of the Pi sees the board.
- **A new project.** Each list of projects to choose from ends with New project…. It opens the dialog of Pi Roam, and
  the new project is then the chosen one.
- **What needs you, at the top of the board.** One line for each thing that you have to do, or "Nothing needs you". It has
  the questions that are for you, also those of runs without a card, the notes that ask you something, and the cards in
  To review that no chat has in hand. A press opens the run, or the chat that asks.
- **Goals.** A card can have a goal, the name of the aim that it shares with other cards. The button Goals then shows
  each goal in place of the columns: how many of its cards are done, how long their runs worked, and each card with its
  column and a time line of its run and its landings. A press on a card opens its run. All of it comes from the cards and
  the runs. The cards of a goal can be in several projects, and those without one are in the columns alone.
- **A note on a card.** The chat that drives the work says there what it does, or what you have to do. A press opens that
  chat. A new state of the run takes the note away.
- **Start on a card.** On a card without a project it first asks for one, and then starts. It runs a workflow of
  the project or of the kit that has a description and takes a text by its place, with the text of the card: `ship`, or
  `task` in a folder that is in no Git repository, or another one that the person chooses. The run works in the folder of the project, on its machine. The card is in Doing while the run goes on, and in To
  review when it ends, with the reason when it did not do its work, and Start again. A start that is refused puts the
  card back and says why. A press on the run opens it on the board, so its way back goes to the board.
- **Land on a card.** The same as Land on the page of its run. A card whose branch is on main goes to Done. A card that a
  person moves stays there until its run changes state. A card whose run passed and left nothing to land has Done.
- **Delete.** On a run that ended. It removes the session of the run and those of its lands, and its worktree when
  nothing in it is uncommitted. It keeps the branch. It is refused when the machine of the worktree does not answer, and
  when the work is only in a clone that the run made for itself.
- **The run in the chat that started it.** The chat whose agent started a run shows one live line of it, where the agent
  started it. When a subagent started it, that is the main conversation of its session. A press opens the run beside the
  chat, and on a desktop a new run opens there by itself, once.
- **A session for each run,** which no list of Pi Roam shows. It is in a place of its own in the project that the run
  starts from, so the settings of the project come down to it. It works in the folder of the request, on the machine of
  the agent that starts it. For a person, that is the machine that the sessions of the project start on. The same key
  gives the same run and the same session. A start that is refused leaves no session. A link to the session, as from the
  search, opens the page of the run.
- **Agents as subagents.** Each agent of a run is a subagent of the session of the run.
- **The chat first.** The question of a run that an agent started goes to its chat, and not to your Inbox. The run then
  says "The chat has its question". You get it when the chat passes it on, or after 30 minutes. You can answer or decline
  it on the page of the run before that. In the same way the chat has 30 minutes to look at a run that ended before the
  board says that it needs you.
- **Questions as requests.** A question of a run is on its page and in the Inbox, as Markdown. The first answer goes to
  the run. A question that got its answer elsewhere leaves the Inbox. Decline asks first, because it ends the run of a
  script that needs the answer. When a person declines it, or when it expires after 90 days, its step fails with "the
  question was declined" or "the question expired", and the script can catch that. It also fails, with "the question was
  not shown", when Pi Roam takes no card for 5 minutes. When the session comes back from the archive, the question gets
  a new card as soon as the session opens.
- **A wait for a machine that is away.** When the machine of a run sleeps or loses its link, the run waits and says so by
  name on its page, for example "Waiting for Studio". It goes on by itself, at most three minutes after the machine is
  back. A command of a script that was cut off runs again from its start. A call of an agent that had not started runs
  then. One that was cut off does not run again: the agent gets the error that it was interrupted and may have partly
  run, and decides. After 7 days of one wait the run fails, and the error names the machine. Stop ends a wait at once.
- **Workflows** (`vzlentin.thermoloop.workflows`): the agent tools for runs, with one switch per tool in the Settings of a place.

People read "review" for the workflow `thermoloop`. Its name for agents, scripts and the CLI stays.

## For agents

The tools are in the namespace `vzlentin__thermoloop__workflows`:

- `start({ key, workflow, args?, script?, cwd })` starts a run and answers at once. An unknown `workflow` is refused with
  the list of the workflows of the project and of the kit, and a wrong argument with the arguments of its workflow. When the
  run asks a question or ends, a message comes to the chat of the agent that started it and starts a turn, once each,
  also after a restart of the server. The chat shows one short line of it, because the page of the run has the
  rest. So the agent need not wait with `show`. A run that a person started, or that an agent in the session of a run
  started, sends no message.
- `list({ limit? })` gives the runs of this Pi, the newest first.
- `show({ key, wait? })` gives a run with its steps and its log. With `wait`, it waits until the run ends or asks.
- `answer({ key, question, text })` answers the open question of a run. It refuses the agents of the session of that run,
  and of a run above or below it: one whose agent started that run, or that an agent of that run started. A person
  answers on the page of the run.
- `stop({ key })` stops a run with its agents and commands.

The tools of the board are in the namespace `vzlentin__thermoloop__board`:

- `add({ title, text, project?, goal? })` adds a card to To do and gives its `id`. An agent uses it when the person asks for a
  card, or for the parts of work that he gave it to drive.
- `list({})` gives the cards of the project of the agent.
- `update({ id, run?, column?, note? })` puts a run of that project on such a card, moves it, or sets its note
  `{ text, asks? }`. It is refused while another run of the card goes on.
- `ask({ run, question })` passes the question of a run on to the person. Only the chat that started the run can.

No tool changes the text of a card, and none deletes, starts or lands one.

An agent of any session can start a run when it has bash. The run works on the machine that this bash works on. Without
bash the start is refused, so a run gives no agent a power that it does not have. The agents of the run use the model of
the agent that started it, unless a role in the config has another one.

## Configuration

- `~/.config/workflows/config.json` on the machine of the run, and `.workflows/config.json` of the project. The project
  wins.
- A model is `<provider>/<id>`. The provider is the type of a model provider that the session may use, for example
  `anthropic`.
- A start from the board or from New run takes the model of `"*"` in the roles of the config, else the default model of
  the project, else the first model on offer, as a new chat does. It is refused when no model is on offer.

## Rules

- Stop the active runs before you switch the plugin off or remove it. A step that runs at that moment fails its run, and
  its shell command goes on.
- All of a run is on its machine: its worktree, its commands, its agents and its own folder. The folder of a request is a
  folder of that machine. A start is refused when the machine does not answer, or when the agents may not work there.
- A run keeps its own files, such as its clone of a repository, in a folder of its session. On the device of the server
  that is the private folder of the session, which Pi Roam removes with the session. On another machine it is
  `thermoloop/<session>` in the data folder of Pi, beside the uploads. Nothing removes it, as with the scratch folders of
  Pi Roam.
- The index of the runs is on the server, so `list` starts no session.
