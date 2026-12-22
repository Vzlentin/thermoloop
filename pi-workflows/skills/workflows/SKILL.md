---
name: workflows
description: Use it when the user asks to ship, run a campaign, review, fix or judge a change, or asks about a workflow run, its question or its result.
---

# workflows

The `workflow` tool starts and follows workflow runs. A run works alone, in its own agents, for minutes or hours, and
costs model calls.

## The rules

- Start a run only when the user asks for that run in his message. A goal file or a plan is not a go. To answer a
  question about a run, use `list` or `show`. Do not start a run.
- Call `start` once. It answers at once with the run. Do not poll the run: when it ends or asks a question, a message
  comes to this chat.
- Do not edit or commit in the worktree of a run while the run goes on.

## Choose the workflow

| The user wants                                                                   | Workflow     | `args`                    |
| -------------------------------------------------------------------------------- | ------------ | ------------------------- |
| one change, from an idea, an issue or a file, on a new branch                    | `ship`       | `item`                    |
| a larger goal, in parts, on one new branch                                       | `campaign`   | `goal`                    |
| a review of a change that exists, then fixes of what the review finds, in rounds | `thermoloop` | `change`, optional `item` |
| a score of a change that exists, with no edit                                    | `judge`      | `change`, optional `item` |

- `item` and `goal` take the text itself, or the path of a `.md` file.
- Leave out `change` for the current branch. Else give a pull request number, a branch, a ref or a range `A..B`.
- Give only the args that the user asks for, such as `rounds` or `base`.

```json
{
	"start": {
		"key": "<a new short name>",
		"workflow": "ship",
		"cwd": "<the absolute path of the project>",
		"args": { "item": "<text or file.md>" }
	}
}
```

## Answer a question

A message gives the key of the run, the id of the question and its text. Show the question to the person. Then answer
with his words, not yours:

```json
{ "answer": { "key": "<key>", "question": <id>, "text": "<his answer>" } }
```
