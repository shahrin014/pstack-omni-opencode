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
import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { Plugin } from "@opencode/plugin"
import { resolveSyncConfig, type PluginOptions } from "./scope.ts"
import { sync } from "./engine.ts"
import { renderSetup, todoToolNotice } from "./setup.ts"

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
    } catch (err) {
      log.warn?.(`[pstack-omni-opencode] sync failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  },
})
