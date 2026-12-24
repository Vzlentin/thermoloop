# harness

The host of agents on a machine with Pi. One background process per project folder keeps the agents and their work in a store, so they outlive the Pi session or the command that started them, and a restart.

- A **child** is an agent with a context of its own. A Pi session, a terminal or another child spawns it.
- An **entry** is a module of another package that adds itself to the host.

## Commands

```sh
harness spawn --name review --prompt "Review the diff"   # prints the handle of the child
harness send <handle> [--follow-up] "Focus on errors"    # steers a busy child, prompts an idle one
harness wait <handle> [--timeout <seconds>]              # the answers that no wait and no message gave yet
harness status <handle>
harness list                                             # the children of the caller
harness rename <handle> <name>
harness query <handle> "Which files did it change?"      # a model reads the transcript and answers
harness stop <handle>                                    # ends the child and its children; a send resumes it
harness create <name> --cwd <dir>                        # gives a project folder a host of its own
harness hosts
```

A handle is that of a child, `session:<caller>` for a Pi session, or `conversation:<id>` for another agent of the host, such as one of a workflow. A Pi session only takes a send.

`harness` without a command prints every option. In a checkout, run `node extensions/pi-agents/cli.ts`. It adds `harness attach [--host <name>] <handle>`, which shows an agent in the terminal, to the commands of `harness/cli.ts`. Esc or `/quit` leaves the view and lets the agent work on. `/abort` stops its turn.

A command starts the host when none runs. The host of a command is `--host <name>`, else `HARNESS_HOST`, else the host whose folder holds the current directory, else `main`, whose folder is the home folder. The host exits after 5 minutes with no connection, no work, no sleep that ends, no busy entry and no answer that waits for a connected Pi session. Work that waits for a person does not keep it. The host also closes when its `package.json`, `entries.json` or an entry changes, and the next command starts the new code.

In the bash of an agent, the caller of a command is that agent. The `subagent` tool of a child does what the commands do. When a child finishes, the host sends its answer to its caller: as input to a child, or in the reply of the open `answers` request of a Pi session (`client/answers.ts`).

A program that shows an agent opens a `watch` on it (`Client.watch` of `client/client.ts`): the whole conversation, then the ops of each change, which `applyImmutable` of `@earendil-works/chord/delta` applies. An `input` request sends the words of the user, and `abort` stops the turn.

A child sees its folder as a Pi session there does: `AGENTS.md`, skills, trust and the MCP servers of `mcp.json`, which its codemode scripts call. It gets no Pi extensions. These keys of Pi's `settings.json` count: `subagentModel`, `subagentThinkingLevel`, `agentDepthLimit` (default 4) and `queryModel`.

## Files

| File                                             | Holds                                                                                   |
| ------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `~/.config/pi-agents/hosts.json`                 | The hosts: name to folder                                                               |
| `~/.config/pi-agents/entries.json`               | The entries: name to module                                                             |
| `~/.config/pi-agents/entry-options.json`         | The options of an entry, by its name or the name of its package                         |
| `~/.local/state/pi-agents/<host>/durable.sqlite` | The store: the agents                                                                   |
| `~/.local/state/pi-agents/<host>/host.sock`      | The socket: one JSON request per line, one JSON reply per line (`protocol/requests.ts`) |
| `~/.local/state/pi-agents/<host>/host.log`       | The warnings                                                                            |

`XDG_CONFIG_HOME` and `XDG_STATE_HOME` move them. Only the host writes the store.

## Add an entry

An entry is a module whose default export gets the handles of the host and gives what it adds. This one adds the tasks of reviews, and a request that starts one:

```ts
import type { EntryHandles } from "../harness/host/entries.ts";
import { ReviewLine, reviewTask, startReview } from "./review.ts";

export default function reviewEntry(handles: EntryHandles) {
	const task = reviewTask(handles);

	return {
		extensions: [handles.durable.defineExtension({ name: "review", tasks: [task] })],
		requests: [{ type: "review", schema: ReviewLine, passive: () => false, handle: startReview(handles, task) }],
		close: async () => {},
	};
}
```

Name it in one of two ways:

- `setEntry("review", "/path/to/entry.ts")` of `protocol/entries.ts` writes it to `entries.json`.
- An installed Pi package lists it in its `package.json`: `"piDurable": { "extensions": ["./entry.ts"] }`.

| The entry gives     | For                                                                                                                              |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `extensions`        | pi-durable extensions that every conversation of the host selects                                                                |
| `requests`          | Request types of its own on the socket: `type`, `schema`, `passive` (it does not keep the host running), and `handle` or `watch` |
| `open({ harness })` | A step once the store is open, before any task resumes                                                                           |
| `busy()`            | Work of its own that keeps the host running                                                                                      |
| `close()`           | A step before the store closes                                                                                                   |

`EntryHandles` in `host/entries.ts` says what each handle does: `durable`, `children`, `place`, `stateDir`, `cwd`, `events`, `deliver` and `warn`.

A client sends the requests of an entry with `requestEntry` of `client/client.ts`.
