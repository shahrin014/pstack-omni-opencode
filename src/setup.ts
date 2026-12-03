// Render the OpenCode `pslim` agent, mirroring what pstack-slim's latest
// `/setup-pstack` skill does for OpenCode. Since the v0.21.0 upstream renamed
// the delegate to `agents/pslim.md`, `pslim` is a *delegate* subagent, not a
// primary agent, and no `default_agent` is set. The plugin runs this after
// every sync so a single install leaves OpenCode with a working `pslim` agent.
//
// Model lines come from `~/.config/pstack/models.json`, the file `/setup-pstack`
// writes. When the role is absent or `inherit-parent`, or maps to a family this
// module does not know, the agent gets no model line and inherits the session
// model, matching setup's "never write a model you have not confirmed" rule.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { SyncConfig } from "./engine.ts"

export interface RoleEntry {
  model?: string
  level?: string
  variant?: string
}
export type RoleModels = Record<string, RoleEntry | RoleEntry[]>

export interface SetupOptions {
  /** Per-role model choices; tests inject these. Defaults to ~/.config/pstack/models.json. */
  roleModels?: RoleModels
}

export interface RenderResult {
  /** Whether agents/pslim.md exists and was adapted for OpenCode. */
  pslimAgent: boolean
  /** The model line applied to pslim.md, if any. */
  model: string | null
  /** Whether this scope's opencode config still points default_agent at pslim. */
  defaultAgent: "left" | "removed"
}

export function defaultModelsPath(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.HOME ?? homedir()
  return join(home, ".config", "pstack", "models.json")
}

export function loadRoleModels(env: NodeJS.ProcessEnv = process.env, path = defaultModelsPath(env)): RoleModels | null {
  try {
    if (!existsSync(path)) return null
    const cfg = JSON.parse(readFileSync(path, "utf8"))
    if (cfg && typeof cfg.roles === "object") return cfg.roles as RoleModels
  } catch {
    /* unreadable config just means no model resolution */
  }
  return null
}

// Family name -> provider/model, the families setup recognizes. Keep this in
// sync with the pstack-slim defaults; unknown families resolve to no model.
const FAMILY_TO_PROVIDER: Record<string, string> = {
  "claude-opus-5-5": "anthropic/claude-opus-5-5",
  "claude-fable-5-2": "anthropic/claude-fable-5-2",
  "gemini-4-neon": "google/gemini-4-neon",
}

/** Resolve a single role to `provider/model#level`, or null for inherit/no model. */
export function resolveModelFor(role: string, roleModels: RoleModels | null): string | null {
  if (!roleModels) return null
  const entry = roleModels[role]
  if (!entry) return null
  const single = Array.isArray(entry) ? entry[0] : entry
  if (!single || !single.model || single.model === "inherit-parent") return null
  const provider = FAMILY_TO_PROVIDER[single.model]
  if (!provider) return null
  return single.level ? `${provider}#${single.level}` : provider
}

/** Set, replace, or remove a frontmatter field (`value === null` removes it). */
function setFrontmatterLine(text: string, field: string, value: string | null): string {
  const lines = text.split("\n")
  let inFm = false
  let closed = false
  let found = false
  const out: string[] = []
  for (const line of lines) {
    if (!inFm) {
      if (line.trim() === "---") {
        inFm = true
        out.push(line)
      } else {
        out.push(line)
      }
      continue
    }
    if (line.trim() === "---") {
      if (value !== null && !found) out.push(`${field}: ${value}`)
      out.push(line)
      inFm = false
      closed = true
      continue
    }
    const m = /^([A-Za-z0-9_]+)\s*:/.exec(line)
    if (m && m[1] === field) {
      if (value !== null) out.push(`${field}: ${value}`)
      found = true
      continue
    }
    out.push(line)
  }
  return closed ? out.join("\n") : text
}

/**
 * Adapt the synced `agents/pslim.md` delegate for OpenCode. Since the
 * v0.21.0 file ships Cursor-only fields (`is_background`, a Cursor `model:`
 * slug) and no `mode`, set `mode: subagent`, drop `is_background`, and replace
 * the model line from the `feature, refactoring` role (or remove it when that
 * role is `inherit-parent`). Leave the body alone, matching setup.
 */
export function adaptPslimAgent(filePath: string, roleModels: RoleModels | null): { applied: boolean; model: string | null } {
  if (!existsSync(filePath)) return { applied: false, model: null }
  const text = readFileSync(filePath, "utf8")
  if (!/^---/.test(text)) return { applied: false, model: null }
  const model = resolveModelFor("feature, refactoring", roleModels) ?? null
  let out = setFrontmatterLine(text, "mode", "subagent")
  out = setFrontmatterLine(out, "is_background", null)
  out = setFrontmatterLine(out, "model", model ?? null)
  writeFileSync(filePath, out)
  return { applied: true, model }
}

/**
 * A delegate cannot be a default agent, so ensure the scope's opencode config no
 * longer points `default_agent` at `pslim` (an earlier adapter version set it).
 * Only that exact key is touched.
 */
export function removeDefaultAgentPslim(configRoot: string): "left" | "removed" {
  const candidates = ["opencode.jsonc", "opencode.json"]
  const file = candidates.find((f) => existsSync(join(configRoot, f)))
  if (!file) return "left"
  const p = join(configRoot, file)
  const text = readFileSync(p, "utf8")
  if (!/"default_agent"\s*:\s*"pslim"/.test(text)) return "left"
  const cleaned = text
    .replace(/^\s*"default_agent"\s*:\s*"pslim",?\s*$/gm, "")
    .replace(/,\s*,/g, ",")
    .replace(/,(?=\s*[}\]])/g, "")
  writeFileSync(p, cleaned)
  return "removed"
}

/** Render the pslim agent for the scope's config dir. */
export function renderSetup(cfg: SyncConfig, opts: SetupOptions = {}): RenderResult {
  const roleModels = opts.roleModels ?? loadRoleModels()
  const agentsDir = join(cfg.targetRoot, "agents")
  mkdirSync(agentsDir, { recursive: true })

  const { applied, model } = adaptPslimAgent(join(agentsDir, "pslim.md"), roleModels)
  const defaultAgent = removeDefaultAgentPslim(cfg.targetRoot)

  return { pslimAgent: applied, model, defaultAgent }
}