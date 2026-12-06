// OpenCode server plugin entrypoint.
//
// Loading this package as an OpenCode plugin (a Git plugin such as
// `github:shahrin014/pstack-omni-opencode#main`, or a directory under
// `.opencode/plugins/` or `~/.config/opencode/plugins/`) runs the pstack-omni
// skill sync at server startup. Scope is inferred from where the plugin lives:
// a project `.opencode/plugins/` install syncs that project's skills, a global
// install syncs `~/.config/opencode/skills`.
//
// The heavy lifting lives in `./engine.ts`, which is dependency-free and tested
// directly. This file is deliberately thin so the un-verified runtime surface
// stays minimal. Validate `ctx`/`options` against your OpenCode release; each
// access is guarded.
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Plugin } from "@opencode/plugin"
import { resolveSyncConfig, type PluginOptions } from "./scope.ts"
import { sync, type SyncConfig } from "./engine.ts"
import { renderSetup, todoToolNotice } from "./setup.ts"
import { pstackModeAvailable, routingDecision, routingEnabled, ROUTING_INSTRUCTION } from "./routing.ts"

interface Log {
  info?: (message: string) => void
  warn?: (message: string) => void
}

interface SkillEntry {
  id?: string
  path?: string
}

interface SessionInfo {
  parentID?: string | null
}

interface RoutingContext {
  skill?: { list?: () => Promise<unknown> }
  session?: {
    hook?: (name: string, handler: (event: RoutingEvent) => Promise<void> | void) => Promise<unknown>
    get?: (input: { sessionID: string }) => Promise<SessionInfo | null>
  }
}

interface RoutingEvent {
  sessionID?: string
  system?: Array<{ type: "text"; text: string }>
}

async function listSkills(ctx: unknown): Promise<SkillEntry[]> {
  const skill = (ctx as RoutingContext).skill
  if (!skill || typeof skill.list !== "function") return []
  try {
    const result = await skill.list()
    if (Array.isArray(result)) return result as SkillEntry[]
    const wrapped = result as { skills?: SkillEntry[] } | null
    return Array.isArray(wrapped?.skills) ? wrapped.skills : []
  } catch {
    return []
  }
}

/** The registered path of `pstack-mode`, by id or by its installed file name. */
function registeredPstackModePath(skills: SkillEntry[]): string | null {
  const byId = skills.find((entry) => entry.id === "pstack-mode")
  if (byId?.path) return byId.path
  const byPath = skills.find(
    (entry) => typeof entry.path === "string" && entry.path.replace(/\\/g, "/").endsWith("/pstack-mode/SKILL.md"),
  )
  return byPath?.path ?? null
}

/**
 * Add the routing instruction to root-session context. Registration is best
 * effort: a missing hook, registry, or skill logs and leaves sync/setup alone.
 */
async function registerRouting(ctx: unknown, cfg: SyncConfig, opts: PluginOptions, log: Log): Promise<void> {
  if (!routingEnabled(opts)) {
    log.info?.("[pstack-omni-opencode] routing off (options.routing=false)")
    return
  }

  const c = ctx as RoutingContext
  if (typeof c.session?.hook !== "function") {
    log.warn?.("[pstack-omni-opencode] routing skipped: this runtime has no session context hook")
    return
  }

  const installedPath = join(cfg.targetRoot, "skills", "pstack-mode", "SKILL.md")
  const registeredPath = registeredPstackModePath(await listSkills(ctx))
  if (pstackModeAvailable({ installedPath, registeredPath })) {
    log.info?.(`[pstack-omni-opencode] routing on (root sessions, pstack-mode at ${installedPath})`)
  } else {
    log.warn?.(
      `[pstack-omni-opencode] routing waits for pstack-mode to be registered at ${installedPath}; ` +
        "it stays off until discovery finds it",
    )
  }

  try {
    await c.session.hook("context", async (event) => {
      try {
        const sessionID = typeof event?.sessionID === "string" ? event.sessionID : undefined
        if (!sessionID || typeof c.session?.get !== "function") return
        const session = await c.session.get({ sessionID })
        const current = registeredPstackModePath(await listSkills(ctx))
        const decision = routingDecision({
          enabled: true,
          session,
          skill: { installedPath, registeredPath: current },
        })
        if (!decision.route) return
        if (Array.isArray(event.system)) event.system.push({ type: "text", text: ROUTING_INSTRUCTION })
      } catch {
        // A routing failure must never break the model request.
      }
    })
  } catch (err) {
    log.warn?.(
      `[pstack-omni-opencode] routing hook not registered: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

export default Plugin.define({
  id: "pstack-omni-opencode",
  async setup(ctx, options?: PluginOptions) {
    const pluginDir = dirname(fileURLToPath(import.meta.url))
    const opts = (options ?? {}) as PluginOptions
    const cfg = resolveSyncConfig(pluginDir, opts)
    const log =
      (ctx as { log?: { info?: (m: string) => void; warn?: (m: string) => void } })?.log ?? {}
    try {
      const result = await sync(cfg)
      if (result.status === "up-to-date") {
        log.info?.(`[pstack-omni-opencode] ${cfg.scope} skills up to date at ${result.to.slice(0, 8)}`)
      } else {
        log.info?.(
          `[pstack-omni-opencode] ${result.status} ${cfg.scope} skills -> ${result.to.slice(0, 8)} ` +
            `(+${result.added.length} ~${result.updated.length} -${result.removed.length})`,
        )
      }
      // Mirror what /setup-pstack does on OpenCode: ensure the delegate agent.
      const setup = renderSetup(cfg)
      log.info?.(
        `[pstack-omni-opencode] pstack-omni agent ready (mode subagent, model ${setup.model ?? "inherit"})`,
      )
      // The skills' task-list step needs OpenCode's experimental todo tool. It
      // degrades to a prose list when off, so report the state and the fix.
      const todoNotice = todoToolNotice(setup.todoTool)
      if (todoNotice) log.info?.(`[pstack-omni-opencode] todo tool off: ${todoNotice}`)
      // Routing is separate from sync/setup and must not fail either of them.
      await registerRouting(ctx, cfg, opts, log)
    } catch (err) {
      log.warn?.(`[pstack-omni-opencode] sync failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  },
})
