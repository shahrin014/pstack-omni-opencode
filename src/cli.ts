// Manual driver for the pstack-omni-opencode adapter.
//
// The OpenCode plugin runs a sync at server startup. This CLI lets you trigger
// a sync, an update, a status check, or an uninstall by hand, from cron, or
// when you want the result on the terminal.
//
// Usage (run from anywhere with this repo checked out):
//
//   node src/cli.ts sync   --scope=project --target=/path/to/project/.opencode/skills
//   node src/cli.ts status --scope=global
//   node src/cli.ts update --ref=v1.0.0
//   node src/cli.ts uninstall --scope=project --target=...
//
// `--target` overrides the per-scope default skills root. `--state-dir`
// overrides where adapter state lives (default <target>/.pstack-omni).
import { resolveSyncConfig, type PluginOptions } from "./scope.ts"
import { sync, uninstall, type SyncConfig } from "./engine.ts"
import { renderSetup, todoToolNotice } from "./setup.ts"

const OPTS: Record<string, { hasValue: boolean }> = {
  scope: { hasValue: true },
  target: { hasValue: true },
  "state-dir": { hasValue: true },
  ref: { hasValue: true },
  "source-url": { hasValue: true },
}

function parseArgs(argv: string[]): { command: string; args: Record<string, string> } {
  const command = argv[0] ?? "sync"
  const args: Record<string, string> = {}
  for (const a of argv.slice(1)) {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a)
    if (!m) throw new Error(`unexpected argument: ${a}`)
    const key = m[1]
    const spec = OPTS[key]
    if (!spec) throw new Error(`unknown option: --${key}`)
    const value = spec.hasValue ? (m[2] ?? "") : "true"
    if (spec.hasValue && value === "" && m[2] === undefined) throw new Error(`option --${key} needs a value`)
    args[key] = value
  }
  if (!["sync", "update", "status", "uninstall"].includes(command)) {
    throw new Error(`unknown command: ${command} (use sync, update, status, or uninstall)`)
  }
  return { command, args }
}

function buildConfig(pluginDir: string, args: Record<string, string>): SyncConfig {
  const opts: PluginOptions = {}
  if (args.scope) opts.scope = args.scope as PluginOptions["scope"]
  if (args.target) opts.target = args.target
  if (args["state-dir"]) opts.stateDir = args["state-dir"]
  if (args.ref) opts.ref = args.ref
  if (args["source-url"]) opts.sourceUrl = args["source-url"]
  return resolveSyncConfig(pluginDir, opts)
}

async function main(): Promise<void> {
  const { command, args } = parseArgs(process.argv.slice(2))
  const pluginDir = process.cwd()
  const cfg = buildConfig(pluginDir, args)

  if (command === "status") {
    const { loadManifest } = await import("./manifest.ts")
    const m = loadManifest(cfg.stateDir)
    if (!m) {
      console.log(`pstack-omni-opencode: not installed (scope=${cfg.scope}, target=${cfg.targetRoot})`)
      return
    }
    console.log(
      `pstack-omni-opencode: installed\n` +
        `  scope        ${cfg.scope}\n` +
        `  target       ${cfg.targetRoot}\n` +
        `  ref          ${m.ref}\n` +
        `  refType      ${m.refType}\n` +
        `  commit       ${m.resolvedCommit}\n` +
        `  updatedAt    ${m.updatedAt}\n` +
        `  owned files  ${m.files.length}`,
    )
    return
  }

  if (command === "uninstall") {
    const res = await uninstall(cfg)
    console.log(
      `pstack-omni-opencode: removed ${res.removedFiles} owned files, pruned ${res.pruned.length} dirs, ` +
        `state removed=${res.stateRemoved}`,
    )
    return
  }

  const result = await sync(cfg)
  const setup = renderSetup(cfg)
  const todoNotice = todoToolNotice(setup.todoTool)
  console.log(
    `pstack-omni-opencode: ${result.status}\n` +
      `  scope     ${result.scope}\n` +
      `  ref       ${result.ref} (${result.refType})\n` +
      `  commit    ${result.from?.slice(0, 8) ?? "(none)"} -> ${result.to.slice(0, 8)}\n` +
      `  files     +${result.added.length} ~${result.updated.length} -${result.removed.length}\n` +
      `  agent     pstack-omni (subagent, model ${setup.model ?? "inherit"})\n` +
      `  todo      ${todoNotice ? `off - ${todoNotice}` : "on (todowrite)"}`,
  )
}

main().catch((err) => {
  console.error(`pstack-omni-opencode: ${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
})
