// OpenCode server plugin entrypoint.
//
// Loading this package as an OpenCode plugin (a Git plugin such as
// `github:shahrin014/pstack-slim-opencode#main`, or a directory under
// `.opencode/plugins/` or `~/.config/opencode/plugins/`) runs the pstack-slim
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
import { renderSetup } from "./setup.ts"

export default Plugin.define({
  id: "pstack-slim-opencode",
  async setup(ctx, options?: PluginOptions) {
    const pluginDir = dirname(fileURLToPath(import.meta.url))
    const opts = (options ?? {}) as PluginOptions
    const cfg = resolveSyncConfig(pluginDir, opts)
    const log =
      (ctx as { log?: { info?: (m: string) => void; warn?: (m: string) => void } })?.log ?? {}
    try {
      const result = await sync(cfg)
      if (result.status === "up-to-date") {
        log.info?.(`[pstack-slim-opencode] ${cfg.scope} skills up to date at ${result.to.slice(0, 8)}`)
      } else {
        log.info?.(
          `[pstack-slim-opencode] ${result.status} ${cfg.scope} skills -> ${result.to.slice(0, 8)} ` +
            `(+${result.added.length} ~${result.updated.length} -${result.removed.length})`,
        )
      }
      // Mirror what /setup-pstack does on OpenCode: the pslim agent + default_agent.
      const setup = renderSetup(cfg)
      log.info?.(
        `[pstack-slim-opencode] pslim agent ready (default_agent ${setup.defaultAgent}, ` +
          `subagent ${setup.subAgentModel})`,
      )
    } catch (err) {
      log.warn?.(`[pstack-slim-opencode] sync failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  },
})