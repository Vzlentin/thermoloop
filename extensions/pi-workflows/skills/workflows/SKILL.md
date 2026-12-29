---
name: workflows
description: Use it when the user asks to ship, run a campaign, review, fix or judge a change, or asks about a workflow run, its question or its result.
---

# workflows

The `workflow` tool starts and follows workflow runs. A run works alone, in its own agents, for minutes or hours, and
costs model calls.

## The rules

When the `chief-of-staff` skill is loaded, it says who starts, answers and lands, and it wins over this file.

- Start a run only when the user asks for that run in his message. A goal file or a plan is not a go. To answer a
  question about a run, use `list` or `show`. Do not start a run.
- Call `start` once. It answers at once with the run. Do not poll the run: when it ends or asks a question, a message
  comes to this chat.
- Do not edit or commit in the worktree of a run while the run goes on.

## Show a run to the person

- `list` gives the runs of all folders, newest first. Each run has the `folder` that started it. The runs of this
  project are those whose `folder` is the cwd.
- To watch or steer an agent of a run, the person types `/workflows`. It lists the runs of this folder. After the
  choice of a run, it shows the run, then opens one of its agents, also those of its child runs, in the terminal view.
- Name no shell command to the person. Name `/workflows`.

## Choose the workflow

| The user wants                                                                   | Workflow     |
| -------------------------------------------------------------------------------- | ------------ |
| one change, from an idea, an issue or a file, on a new branch                    | `ship`       |
| one agent to do something in the folder itself, also without Git                 | `task`       |
| a larger goal, in parts, on one new branch                                       | `campaign`   |
| a review of a change that exists, then fixes of what the review finds, in rounds | `thermoloop` |
| a score of a change that exists, with no edit                                    | `judge`      |
| a finished branch brought into main, with its push, CI and cleanup               | `land`       |
| the repository to find, build and land work by itself                            | `factory`    |
| better skills or a better `AGENTS.md`, tested on real cases                      | `optimize`   |

Start `land` only when the user says to land in his message. The start is his permission to push. A finished run, a
good judge score or a goal file is not. The same holds for `factory`, which lands without another question.

A project can have more. Give only the args that the workflow needs or that the user asks for.

```json
{
	"start": {
		"key": "<a new short name>",
		"workflow": "ship",
		"cwd": "<the absolute path of the project>",
		"args": {}
	}
}
```

## Answer a question

A message gives the key of the run, the id of the question and its text. When the `chief-of-staff` skill is loaded, it
says who answers. Else answer what the person or the repository already settled, and tell the person what you answered.
Ask him the rest, and answer that with his words, not yours. The recommendation of a run settles nothing. A question
takes one answer, so wait until you have all its parts:

```json
{ "answer": { "key": "<key>", "question": <id>, "text": "<the answer>" } }
```
