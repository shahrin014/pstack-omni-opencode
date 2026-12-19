# pstack-omni-opencode

An [OpenCode](https://opencode.ai) Git plugin that installs the `shahrin014/pstack-omni`
skills and the `pstack-omni` agent into OpenCode, and keeps them up to date with the
`pstack-omni` repository. It also does what the pstack-omni `/setup-pstack` skill does for
OpenCode, so one install leaves you with a working agent.

It is an adapter, not a copy. The pstack-omni content is fetched from Git and never
committed here. Nothing is published to npm and no npm package is required to install it.

## What it installs

From `shahrin014/pstack-omni`, into the OpenCode config directory for the chosen scope:

| Source subdirectory | Installed to (project)       | Installed to (global)       |
| ------------------- | ---------------------------- | --------------------------- |
| `skills/`           | `<project>/.opencode/skills/` | `~/.config/opencode/skills/` |
| `agents/`           | `<project>/.opencode/agents/` | `~/.config/opencode/agents/` |

`skills/pstack-mode`, the twenty-two playbooks, `skills/pstack-help`, and every sister skill
install as OpenCode skills. Every synced `agents/*.md` file installs as an OpenCode
**subagent**: the adapter sets `mode: subagent` on each owned agent file, because OpenCode
otherwise registers a markdown agent as primary and refuses to spawn it. The adapter then
mirrors what the pstack-omni `/setup-pstack` skill does for OpenCode:

- **`pstack-omni`** (the delegate) is installed from `agents/pstack-omni.md`. Upstream ships
  it harness-neutral since v0.24.5 (`mode: subagent`, no model), so the adapter only applies a
  `provider/model#variant` model line from the `feature, refactoring` role in
  `~/.config/pstack/models.json` when one is confirmed. If you pin an older ref, the adapter
  also strips its Cursor-only `is_background` and `model:` slug. It is a **delegate** that
  `pstack-mode` spawns for code and helper tasks. A session gets the pstack-omni style by
  asking for `@pstack-mode`; a delegate cannot be the default agent, so no `default_agent`
  is set (an older adapter version set one, and upgrading removes the leftover
  `"default_agent": "pslim"` or `"default_agent": "pstack-omni"`).
- **The named review agents** (`thermo-nuclear-review-subagent`,
  `thermo-nuclear-code-quality-review-subagent`, and `comment-sicko`) ship with the same
  body and no model, so the adapter only adds `mode: subagent`; they inherit the session
  model when spawned.

Model lines are resolved from `~/.config/pstack/models.json` (the file `/setup-pstack`
writes) for the `feature, refactoring` role. Since upstream v0.25 the config records a
`models` map from family name to the harness's native id; the adapter uses that id when
present and falls back to its built-in family ids for a config written before the map
existed. When the file is absent or the role is `inherit-parent`, the agent gets no model
line and inherits the session model; the adapter never writes a model it has not confirmed.

Project and global installs each get their own target directories and their own state, so
the two never collide.

The adapter owns only the files it wrote. It keeps a manifest (`.pstack-omni/manifest.json`)
listing every file it owns, so an update or uninstall can never touch a file it did not write.
An install from before the rename is migrated in place: `.pstack-slim/` is moved to
`.pstack-omni/` so the existing manifest and clone carry over.

## Tool dependencies

The installed skills keep a task list in their mode and playbook steps. On OpenCode the
tool that backs it is `todowrite`, which OpenCode 1.4.3 exposes only when the scope's
`opencode.json(c)` enables it:

```jsonc
{
  "experimental": { "todo": true }
}
```

The adapter does not turn this on for you. After each sync it reports the state. When the
key is off or absent, the skills keep the list in the reply and update it at each phase, so
nothing breaks but the session has no tracked todo list. When the key is on, those steps map
to `todowrite`. The mapping is still open upstream in
[shahrin014/pstack-omni#9](https://github.com/shahrin014/pstack-omni/issues/9).

## Do not install pstack-claude beside it

pstack-omni and pstack-claude both register `pstack-` ids: this project installs the
`pstack-mode` and `pstack-help` skills and the `pstack-omni` agent, and pstack-claude's
OpenCode plugin registers its own skills and agents under the same prefix. Two installs in
one environment therefore read like one plugin and can target the same skill or agent
paths. Use only one of the two projects per scope.

Before writing, this adapter checks every skill directory and agent file it would install.
If one already exists and this adapter's manifest does not own it, the sync stops with a
conflict listing those paths and writes nothing. Removing the other install, or pointing
this adapter at a different `--scope` or `--target`, resolves it. Owned paths still update
normally, and unrelated skills in the same config directory are left alone.

## Install

Both installs use OpenCode's Git plugin support; pick one or both.

### Global

```sh
opencode plugin add github:shahrin014/pstack-omni-opencode#main
```

`opencode plugin add` clones the adapter from Git and loads it for every project. On
startup it syncs `skills/` and `agents/` into the active global OpenCode config directory.
The target is resolved in this order: an explicit plugin `target` option or CLI `--target`,
then `OPENCODE_CONFIG_DIR`, then `XDG_CONFIG_HOME/opencode`, then `~/.config/opencode`.

### Project-local

Clone the adapter where OpenCode discovers it and sync that project:

```sh
git clone https://github.com/shahrin014/pstack-omni-opencode .opencode/plugins/pstack-omni-opencode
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
release tag `v0.28.0`, the latest pstack-omni release. Set it in the plugin `options`
block or pass `--ref` on the CLI.

- **Pinned ref (a tag or a full commit SHA).** The adapter resolves the ref once, records
  the resolved commit, and stops re-fetching it. A tag or commit cannot drift, so a pinned
  install never moves skill content on its own. Bump the pin explicitly to upgrade, e.g.
  point it at a newer release tag or at `main` to follow the latest.
- **Moving ref (a branch, e.g. `main`).** Every sync fetches the branch and, when the
  head commit differs from the manifest, stages and applies the change. This follows the
  current head, which moves on every upstream merge.

Pinning matters when pstack-omni's head changes often and you want a stable installation.

## Routing

By default the plugin adds one short instruction to root-session context. It tells the main
chat to invoke `pstack-mode` when work spans more than one file, changes a signature or its
callers, needs a design or architecture choice, has an unknown cause, concerns performance,
or is otherwise substantial. Small contained edits, one-line changes, and straightforward
questions proceed directly, and explicit user instructions or direct skill requests win.

Routing is added only when the registry exposes the installed `pstack-mode` skill. It is
skipped for child and subagent sessions, so a delegate never routes itself, and it never
changes the `pstack-omni` delegate or sets a `default_agent`. Turn it off in the plugin
`options` without affecting skill sync or the subagent:

```jsonc
{
  "plugins": [
    {
      "package": "github:shahrin014/pstack-omni-opencode#main",
      "options": { "routing": false }
    }
  ]
}
```

## When updates happen

- **Startup.** Loading the plugin runs one sync in the server's `setup`.
- **On demand.** `node src/cli.ts update` (or `sync`).
- **Scheduled.** Any cron or systemd timer that runs `node /path/to/clone/src/cli.ts sync --scope=...`.

Adapter updates themselves are handled by OpenCode: `opencode plugin update` moves the
adapter to a newer Git ref exactly as with any Git plugin.

## Updating the installed plugin

Run these from the directory where you normally start OpenCode, usually your home
directory. Do not pass `--standalone`: it starts a separate, fresh OpenCode with none of the
running install's plugins, so `check` reports nothing. For a project-local install, run from
that project instead.

```sh
cd ~
opencode plugin list      # confirm the plugin is installed
opencode plugin check     # "update available" or "current"
opencode plugin update    # install the newer Git ref
opencode plugin check     # "current" means it is done
```

`plugin check` prints the resolved commit, for example:

```
Server
  pstack-omni-opencode 03df4a7 (current)
```

The update moves the adapter to the head of the configured ref (`#main`). The plugin's next
`setup` run syncs the skills and agents to its pinned pstack-omni ref, so one update covers
both. If an OpenCode session was already open, run `/reload` or reopen it. An update only
appears after the adapter's release tag exists; pushing a `feat:` commit is not enough by
itself, because the release workflow first bumps and tags the version.

If `plugin list` still says no plugins, confirm the entry is in the config you expect
(global `~/.config/opencode/opencode.json(c)`, `$OPENCODE_CONFIG_DIR/opencode.json(c)`, or
the project's own config) and that you are running the command from that scope's directory.

## Manual CLI

From a checkout of this repository:

```sh
node src/cli.ts sync   --scope=global                 # sync now
node src/cli.ts update --ref=v0.28.0                  # move a pin / refresh
node src/cli.ts status --scope=global                 # show installed ref + commit
node src/cli.ts uninstall --scope=project --target=/path/to/project/.opencode
```

`--scope` chooses the default target; `--target` overrides the config directory and
`--state-dir` overrides where adapter state lives. Without `--target`, a global sync uses
`OPENCODE_CONFIG_DIR` when set, then `XDG_CONFIG_HOME/opencode`, then `~/.config/opencode`.

## Update, reinstall, clean up

- **Update** is a normal sync when the ref resolves to a different commit. It stages the
  incoming tree first, validates it (the tree must contain at least one `SKILL.md`), checks
  that no target skill or agent path belongs to another install, then applies, and writes
  the manifest last. It is idempotent: a repeated run with no new
  commit is a no-op, and a run resumed after an interrupted update converges to the same
  end state.
- **Reinstall** is an install over the current one. Owned files are refreshed; user files
  are never overwritten or removed.
- **Clean up / uninstall** removes exactly the files in the manifest plus the adapter's
  `.pstack-omni/` state. Unrelated skills, user edits, and files you added beside a skill
  are left in place.

## Discovery and reload

OpenCode discovers `skills/` and `agents/` under the config directories automatically and
watches them, so changes apply on the next reload without reinstalling. Editing the plugin
itself may need `opencode service restart`. `/reload` forces a full reload if a skill or the
`pstack-omni` agent does not appear immediately.

`agents/pstack-omni.md` ships harness-neutral since upstream v0.24.5: `mode: subagent` and
no model line. The adapter keeps that shape and applies `provider/model#variant` from
`/setup-pstack`'s config (resolving the family through its `models` map), or leaves the model
line absent so the delegate inherits the session model; it still drops the Cursor-only
`is_background` and `model:` slug when you pin an older ref. The other owned agent files get
`mode: subagent` with their body untouched, so OpenCode can spawn them by id. There is no
separate `/setup-pstack` step to run, and no `default_agent` is set (a delegate cannot be the
default; sessions load the pstack-omni style with `@pstack-mode`).

`pstack-omni.md` is a synced upstream file, so it is owned by the adapter like any other
installed skill and is removed by uninstall. That means any local edit you make to it is
overwritten on the next update (the manifest lists it as owned); to keep a custom model, set
the role in `~/.config/pstack/models.json` instead, which the adapter reads and applies.

## Development

See [AGENTS.md](./AGENTS.md). Tests run without building and without npm dependencies:

```sh
node --test test/
```

The engine (`src/engine.ts`) has no `@opencode/plugin` import, so it runs and is tested
directly; the plugin entry (`src/index.ts`) is a thin wrapper.
