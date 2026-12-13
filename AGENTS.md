# AGENTS.md

Read this before changing anything. This adapter repo installs and updates the
pstack-omni skills into OpenCode without copying the content here.

## What this repo is

`pstack-omni-opencode` is an OpenCode Git plugin. Its one job is to keep an OpenCode
installation's pstack-omni content current by syncing `skills/` and `agents/` from
`shahrin014/pstack-omni`. The canonical skill and agent content stays upstream; nothing
here duplicates it.

The meaningful code is the **engine** at `src/engine.ts`, which is pure TypeScript and has
no `@opencode/plugin` dependency so it runs and is tested directly with `node`. Everything
else is a thin shell around it:

- `src/git.ts` - the only place that talks to the `git` CLI (clone, fetch, resolve a ref,
  `git archive` a subtree).
- `src/manifest.ts` - the ownership manifest types and I/O.
- `src/scope.ts` - maps an install location and options to a `SyncConfig` (which config
  dir to populate for project vs global scope).
- `src/routing.ts` - the routing policy: whether routing is enabled, whether a session is a
  root, whether the registry exposes the installed `pstack-mode`, the task criteria, and the
  context instruction. No OpenCode runtime calls.
- `src/setup.ts` - mirrors what `/setup-pstack` does on OpenCode: marks every owned
  `agents/*.md` file as `mode: subagent`, applies the resolved model to the
  `agents/pstack-omni.md` delegate, resolves a model family through the config's `models`
  map, cleans up any leftover `default_agent`, and reports whether the scope enables
  OpenCode's experimental todo tool (`todowrite`), the adapter's first declared tool
  dependency.
- `src/index.ts` - the OpenCode plugin entrypoint, a thin un-verified runtime wrapper.
- `src/cli.ts` - a manual `sync` / `update` / `status` / `uninstall` driver.

## The sync contract

A sync must be safe to run repeatedly, mid-edit, or after a crash. The contract, which the
tests in `test/engine.test.ts` pin down:

1. Fetch and resolve the requested ref to a commit before touching the install.
2. Stage that commit's `skills/` and `agents/` into `stateDir/staging/<commit>` and
   validate it contains at least one `SKILL.md`.
3. Diff the staged file set against the manifest, apply only owned files, and write the
   manifest last.
4. Refuse to write into a target skill or agent path that exists but is not in the
   manifest. Both this project and pstack-claude register `pstack-` ids, so an unowned
   path means a second install: sync stops with `SyncConflictError` listing the paths
   instead of overwriting it or coexisting with it. The one exception is an interrupted
   first install, where every existing file is byte-identical to the staged source, so
   the next run adopts its own leftovers.
5. Never write to or delete a file that is not in the manifest. A user file is preserved
   through update and uninstall.
6. A pinned ref (tag or commit) never re-fetches and never moves on its own; a branch ref
   moves.

Two invariants matter most: **only files in the manifest are touched**, and **a manifest is
only written after a successful apply**, so an interrupted update converges on the next run.

The state directory is `.pstack-omni`. An install from before the rename is migrated in
place: when `.pstack-omni` is absent and the legacy `.pstack-slim` exists,
`defaultStateDir` moves it, so the manifest and clone carry over and the next sync
upgrades the same files instead of orphaning them.

## Conventions

- The engine imports only `node:` builtins, so tests run with plain `node` type-stripping
  and no dependencies. Do not add npm imports to `src/engine.ts`, `src/git.ts`, or
  `src/manifest.ts`. Only `src/index.ts` may import `@opencode/plugin`.
- Keep `@opencode/plugin` usage guarded and unverified; the runtime cannot be tested in
  this repo's test harness.
- Tool dependencies are declared, not assumed. When a synced skill needs an optional
  OpenCode tool, name it and its fallback in the README and report its state from setup.
  `todowrite` is the first: `todoToolState` reads the scope's `opencode.json(c)` for
  `experimental.todo`, and the plugin logs the fallback when it is off.
- Every synced agent is a delegate. OpenCode registers a markdown agent without `mode` as
  primary and refuses to spawn it, so setup writes `mode: subagent` to each owned
  `agents/*.md` file and never edits an agent file the manifest does not own.
- Routing is additive and guarded. `src/routing.ts` owns the policy; `src/index.ts` only
  registers the runtime hook and must never let a routing failure affect sync or setup.
  Routing defaults on, requires the registry to expose the installed `pstack-mode`, and is
  skipped for child sessions. The `pstack-omni` delegate and `default_agent` contract do not
  change.
- Every behavior claim in this file and the README should be backed by a test in
  `test/engine.test.ts` or `test/setup.test.ts` (build the fixture source repo with
  `test/helpers.ts`).

## Verify before commit

```bash
node --test test/
```

All tests must pass. A green engine is the definition of done here.
