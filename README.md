# pstack-slim-opencode

An [OpenCode](https://opencode.ai) Git plugin that installs the `shahrin014/pstack-slim`
skills and the `pslim` agent into OpenCode, and keeps them up to date with the
`pstack-slim` repository. It also does what the pstack-slim `/setup-pstack` skill does for
OpenCode, so one install leaves you with a working agent.

It is an adapter, not a copy. The pstack-slim content is fetched from Git and never
committed here. Nothing is published to npm and no npm package is required to install it.

## What it installs

From `shahrin014/pstack-slim`, into the OpenCode config directory for the chosen scope:

| Source subdirectory | Installed to (project)       | Installed to (global)       |
| ------------------- | ---------------------------- | --------------------------- |
| `skills/`           | `<project>/.opencode/skills/` | `~/.config/opencode/skills/` |
| `agents/`           | `<project>/.opencode/agents/` | `~/.config/opencode/agents/` |

`skills/pslim-mode`, the twenty-two playbooks, and every sister skill install as OpenCode
skills. The adapter then renders the OpenCode agents and default app the way `/setup-pstack`
does:

- **`pslim`** (the agent, `mode: primary`) is written to `agents/pslim.md`. It loads the
  `pslim-mode` skill every session and is set as `"default_agent": "pslim"` in the scope's
  `opencode.json(c)`, so sessions start as Pslim.
- **`pslim-agent`** (the delegate, `mode: subagent`) is the file `pslim-mode` spawns for
  code and helper tasks. It is registered with `mode: subagent`.
- Model lines are resolved from `~/.config/pstack/models.json` (the file `/setup-pstack`
  writes) for the `judgment and prose` role on `pslim` and the `feature, refactoring` role
  on `pslim-agent`. When the file is absent or a role is `inherit-parent`, the agent gets no
  model line and inherits the session model; the adapter never writes a model it has not
  confirmed.

Project and global installs each get their own target directories and their own state, so
the two never collide.

The adapter owns only the files it wrote. It keeps a manifest (`.pstack-slim/manifest.json`)
listing every file it owns, so an update or uninstall can never touch a file it did not write.

## Install

Both installs use OpenCode's Git plugin support; pick one or both.

### Global

```sh
opencode plugin add github:shahrin014/pstack-slim-opencode#main
```

`opencode plugin add` clones the adapter from Git and loads it for every project. On
startup it syncs `skills/` and `agents/` into `~/.config/opencode/`.

### Project-local

Clone the adapter where OpenCode discovers it and sync that project:

```sh
git clone https://github.com/shahrin014/pstack-slim-opencode .opencode/plugins/pstack-slim-opencode
```

A plugin directory under `.opencode/plugins/` loads automatically for that project. It
syncs into that project's `.opencode/skills/` and `.opencode/agents/`. You can also point
the `plugins` array in the project's `opencode.json(c)` at the clone's path.

The plugin infers its scope from where it is loaded: a `.opencode/plugins/` install is
project-scope, a global install is global-scope. `--scope` and `--target` on the CLI
override the inference explicitly.

Install both and each scope updates independently with its own state.

## Choosing a source ref and update behavior

The adapter picks the source from the `ref` option, which defaults to the pinned
release tag `v0.20.0`. Set it in the plugin `options` block or pass `--ref` on the CLI.

- **Pinned ref (the default, a tag or a full commit SHA).** The adapter resolves the
  ref once, records the resolved commit, and stops re-fetching it. A tag or commit cannot
  drift, so a pinned install never moves skill content on its own. Bump the pin explicitly
  to upgrade, e.g. point it at a newer release tag or at `main` to follow the latest.
- **Moving ref (a branch, e.g. `main`).** Every sync fetches the branch and, when the
  head commit differs from the manifest, stages and applies the change. This follows the
  current head, which moves on every upstream merge.

Pinning matters when pstack-slim's head changes often and you want a stable installation.

## When updates happen

- **Startup.** Loading the plugin runs one sync in the server's `setup`.
- **On demand.** `node src/cli.ts update` (or `sync`).
- **Scheduled.** Any cron or systemd timer that runs `node /path/to/clone/src/cli.ts sync --scope=...`.

Adapter updates themselves are handled by OpenCode: `opencode plugin update` moves the
adapter to a newer Git ref exactly as with any Git plugin.

## Manual CLI

From a checkout of this repository:

```sh
node src/cli.ts sync   --scope=global                 # sync now
node src/cli.ts update --ref=v0.18.0                  # move a pin / refresh
node src/cli.ts status --scope=global                 # show installed ref + commit
node src/cli.ts uninstall --scope=project --target=/path/to/project/.opencode
```

`--scope` chooses the default target; `--target` overrides the config directory and
`--state-dir` overrides where adapter state lives.

## Update, reinstall, clean up

- **Update** is a normal sync when the ref resolves to a different commit. It stages the
  incoming tree first, validates it (the tree must contain at least one `SKILL.md`), then
  applies, and writes the manifest last. It is idempotent: a repeated run with no new
  commit is a no-op, and a run resumed after an interrupted update converges to the same
  end state.
- **Reinstall** is an install over the current one. Owned files are refreshed; user files
  are never overwritten or removed.
- **Clean up / uninstall** removes exactly the files in the manifest plus the adapter's
  `.pstack-slim/` state. Unrelated skills, user edits, and files you added beside a skill
  are left in place.

## Discovery and reload

OpenCode discovers `skills/` and `agents/` under the config directories automatically and
watches them, so changes apply on the next reload without reinstalling. Editing the plugin
itself may need `opencode service restart`. `/reload` forces a full reload if a skill or the
`pslim` agent does not appear immediately.

`pstack-slim` comes from a Cursor-oriented upstream, so `agents/pslim-agent.md` ships with a
Cursor `model:` slug and no `mode`. The adapter rewrites it for OpenCode: it sets
`mode: subagent`, replaces the Cursor `model:` with `provider/model#variant` from
`/setup-pstack`'s config, or drops the model line so the delegate inherits the session model.
`pslim.md` is written by the adapter itself, so there is no separate `/setup-pstack` step to
run. Skill content is harness-neutral and loads as-is.

The `pslim` agent written by the adapter is not tracked in the sync manifest (it is a setup
artifact, not an upstream file), so it survives until you remove it yourself. Re-running any
sync or update re-renders it, keeps `default_agent: "pslim"`, and refreshes model lines if
`~/.config/pstack/models.json` changed.

## Development

See [AGENTS.md](./AGENTS.md). Tests run without building and without npm dependencies:

```sh
node --test test/
```

The engine (`src/engine.ts`) has no `@opencode/plugin` import, so it runs and is tested
directly; the plugin entry (`src/index.ts`) is a thin wrapper.