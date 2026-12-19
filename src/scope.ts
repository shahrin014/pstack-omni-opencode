import { homedir } from "node:os"
import { existsSync } from "node:fs"
import { join, resolve, sep, dirname, basename } from "node:path"
import type { SyncConfig } from "./engine.ts"
import { defaultStateDir } from "./engine.ts"

export interface PluginOptions {
  scope?: "project" | "global"
  target?: string
  stateDir?: string
  sourceUrl?: string
  ref?: string
  syncSubdirs?: string[]
  /** Add pstack routing context to root sessions. Defaults on; set false to opt out. */
  routing?: boolean
}

export const DEFAULT_SOURCE_URL = "https://github.com/shahrin014/pstack-omni"
/**
 * The default source ref to install. A tag (or full commit) is pinned: the
 * adapter resolves it once and never moves skill content on its own. Set `ref`
 * to a branch name (e.g. "main") to follow the moving head instead.
 *
 * v0.28.0 is the latest release: the agent ships harness-neutral
 * (`mode: subagent`, no model), `models.json` records a native id per model
 * family, and `agents/` carries named review subagents. The adapter applies the
 * configured model line, resolves families through the config's `models` map,
 * marks every owned agent as a subagent, and treats a second `pstack-` install
 * as a collision.
 */
export const DEFAULT_REF = "v0.28.0"
/** Subdirectories synced from pstack-omni. `skills` and `agents` are the pstack-omni content OpenCode loads. */
export const DEFAULT_SUBDIRS = ["skills", "agents"]

/**
 * The active OpenCode global config directory. Precedence: OPENCODE_CONFIG_DIR,
 * then XDG_CONFIG_HOME/opencode, then HOME/.config/opencode.
 */
export function globalConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.OPENCODE_CONFIG_DIR?.trim()
  if (explicit) return resolve(explicit)
  const home = env.HOME ?? homedir()
  return env.XDG_CONFIG_HOME ? join(env.XDG_CONFIG_HOME, "opencode") : join(home, ".config", "opencode")
}

function findDotOpendcodeAncestor(start: string): string | null {
  let dir = resolve(start)
  for (;;) {
    if (basename(dir) === ".opencode" && existsSync(join(dir, "plugins"))) return dir
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/**
 * Infer the installation scope from where the plugin lives.
 * - Under a project's `.opencode/plugins/` -> project scope.
 * - Under (or equal to) the global OpenCode config dir -> global scope.
 * - Anything else falls back to global.
 */
export function detectScope(pluginDir: string, env: NodeJS.ProcessEnv = process.env): "project" | "global" {
  const norm = resolve(pluginDir)
  const conf = resolve(globalConfigDir(env))
  if (norm === conf || norm.startsWith(conf + sep)) return "global"
  if (findDotOpendcodeAncestor(norm)) return "project"
  return "global"
}

/**
 * Resolve a full SyncConfig for an installation. The target config directory,
 * skills/agents sub-directories, and state directory are chosen per scope so
 * project and global installs never share state.
 */
export function resolveSyncConfig(pluginDir: string, opts: PluginOptions = {}, env: NodeJS.ProcessEnv = process.env): SyncConfig {
  const scope = opts.scope ?? detectScope(pluginDir, env)
  const configHome = globalConfigDir(env)

  let targetRoot = opts.target
  if (!targetRoot) {
    targetRoot = scope === "project"
      ? join(projectRootFor(pluginDir, env), ".opencode")
      : configHome
  }

  const syncSubdirs = opts.syncSubdirs && opts.syncSubdirs.length > 0 ? opts.syncSubdirs : DEFAULT_SUBDIRS

  return {
    sourceUrl: opts.sourceUrl ?? DEFAULT_SOURCE_URL,
    ref: opts.ref ?? DEFAULT_REF,
    scope,
    targetRoot,
    stateDir: opts.stateDir ?? defaultStateDir(targetRoot),
    syncSubdirs,
  }
}

function projectRootFor(pluginDir: string, env: NodeJS.ProcessEnv): string {
  const dot = findDotOpendcodeAncestor(resolve(pluginDir))
  return dot ? dirname(dot) : (env.PWD ?? process.cwd())
}
