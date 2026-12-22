# Thermoloop

Runs workflows in Pi Roam: durable scripts whose steps are agents, commands and questions to a person. A run goes on
after a restart. It needs no process while it waits for a person.

A plugin source that is a folder needs `npm install` in that folder first.

## What it adds

- **A session for each run.** It is in the project or place that the run starts from, and it works in the folder of the
  request. The same key gives the same run and the same session. A start that is refused leaves no session.
- **The run in its session.** The chat of the session starts with the run: its title, its state, its phase, its steps
  with the time each took, its question, and its result or its error. It changes while the run goes on. Commands are
  folded. A press on an agent step opens its subagent, and a press on a run that the run started opens that run below
  it. Only an owner of the Pi sees the run there, and can stop it.
- **Agents as subagents.** Each agent of a run is in the Subagents bar of its session. A person can open it and write to
  it.
- **Questions as requests.** A question of a run is a card in its session and in the Inbox. The card shows the question
  as Markdown under a short title, "Question 1", and the Inbox shows the title. The first answer goes to the run. A question that got its answer
  elsewhere leaves the Inbox. When a person declines it, or when it expires after 90 days, its step fails with "the
  question was declined" or "the question expired", and the script can catch that. It also fails, with "the question was
  not shown", when Pi Roam takes no card for 5 minutes. When the session comes back from the archive, the question gets
  a new card as soon as the session opens.
- **Workflows** (`vzlentin.thermoloop.workflows`): the agent tools, with one switch per tool in the Settings of a place.

## For agents

The tools are in the namespace `vzlentin__thermoloop__workflows`:

- `start({ key, workflow, args?, script?, cwd })` starts a run and answers at once. An unknown `workflow` is refused with
  the list of the workflows of the project and of the kit, and a wrong argument with the arguments of its workflow. When the
  run asks a question or ends, a message comes to the chat of the agent that started it and starts a turn, once each,
  also after a restart of the server. So the agent need not wait with `show`. A run that a person started, or that an
  agent of a run started, sends no message.
- `list({ limit? })` gives the runs of this Pi, the newest first.
- `show({ key, wait? })` gives a run with its steps and its log. With `wait`, it waits until the run ends or asks.
- `answer({ key, question, text })` answers the open question of a run. It refuses the agents of the session of that run,
  and of a run above or below it: one whose agent started that run, or that an agent of that run started. A person in
  that session answers on the card.
- `stop({ key })` stops a run with its agents and commands.

An agent of any session can start a run when it has bash on the machine of the server, where the run works. Else the start
is refused, so a run gives no agent a power that it does not have. The agents of the run use the model of the agent that
started it, unless a role in the config has another one.

## Configuration

- `~/.config/workflows/config.json` and `.workflows/config.json` of the project. The project wins.
- A model is `<provider>/<id>`. The provider is the type of a model provider that the session may use, for example
  `anthropic`.

## Rules

- Stop the active runs before you switch the plugin off or remove it. A step that runs at that moment fails its run, and
  its shell command goes on.
- The runs work on the machine of the server. The folder of a request is a folder of that machine.
- A run keeps its clone of a repository in the private folder of its session. Pi Roam removes it with the session.
- The index of the runs is on the server, so `list` starts no session.
