# Thermoloop

Durable coding workflows for [Pi](https://pi.dev). Agents build a change on a branch of its own, review it, fix it and judge it. A run goes on after a restart, and needs no process while it waits for an answer.

## Install

You need Node.js 24 or later, Git, and a login for a model provider in Pi (`/login`). For repositories on GitHub, you also need `gh` with a login.

With Pi:

```sh
pi install npm:@vzlentin/pi-workflows
```

This adds the `workflow` tool, `/workflows` and the `workflows` skill, and the `subagent` tool with `/subagent`. For subagents alone, install `npm:@vzlentin/pi-agents`.

For the commands in a terminal, add this line to your shell profile. The folder goes last, because it also has the commands of other packages:

```sh
export PATH="$PATH:$HOME/.pi/agent/npm/node_modules/.bin"
```

Without Pi packages, install only the command, with `npm install -g @vzlentin/workflows` or `npm install -g @vzlentin/harness`.

To update, run `pi update --extensions`. Read [CHANGELOG.md](CHANGELOG.md) before you update from 0.9.

## Use

In Pi, ask for it: "ship the fix of the README typo". `/skill:workflows ship "Fix the README typo"` does the same. The chat shows how the run goes, asks its questions, and says how it ended.

In a terminal:

```sh
workflows ship "Fix the README typo"   # build one change on a new branch, then review and judge it
workflows campaign goal.md             # a larger goal, in parts
workflows thermoloop 74                # review and fix pull request 74
workflows judge                        # judge the current branch
workflows land feat/typo               # bring a branch into main, with its checks, push and CI
workflows factory --lane docs --looks 1   # one round of what .workflows/lanes/docs.md looks for, landed on main
workflows optimize findings.md         # edit the skills from what went wrong, and test the edit
workflows list
workflows show KEY
workflows diff KEY
workflows --help
```

`ship` does not push. `land` and `factory` do, and run only when you say so.

## Settings

`~/.config/workflows/config.json`, and `.workflows/config.json` in a project, which wins key by key:

```json
{
	"roles": { "*": { "model": "anthropic/claude-opus-5-5" }, "judge": { "thinking": "high" } },
	"rounds": 3,
	"land": { "end": "ready", "merge": "squash", "checks": ["npm ci", "npm run check"] }
}
```

In `roles`, the `"*"` of the project also wins over a role that only the global file names. With a `judge` on a strong model in the global file and a `"*"` on a cheap model in the project, the judge runs on the cheap model. To keep the strong one, name `judge` in the project too.

`land.checks` are the commands that `land` runs before it pushes. Without them, an agent reads the checks from `AGENTS.md`.

A project can have more in `.workflows/`:

- `scripts/NAME.js`: a workflow of its own, or one that takes the place of a workflow of the kit.
- `prompts/NAME.md` takes the place of a prompt, and `prompts/NAME.after.md` adds to it.
- `pre-land.mjs` and `pre-land.sh`: `land` runs them in the main checkout before it pushes, with the branch and its head commit as arguments. One that fails refuses the land.

## Development

```sh
npm ci
npm run check
npm test
node extensions/pi-workflows/bin.ts --help   # the command of this checkout
pi -e ./extensions/pi-workflows              # Pi with the extension of this checkout
npm run pack                                 # the npm packages, in dist/
```

[docs/design.md](docs/design.md) says what each folder owns. The same workflows run in Pi Roam, with a board: see [extensions/roam/README.md](extensions/roam/README.md).
