// Render the OpenCode agents and default-agent setting, mirroring what the
// pstack-slim `/setup-pstack` skill does for OpenCode. The plugin runs this
// after every sync so a single install leaves OpenCode with a working `pslim`
// agent (the session agent named "Pslim") plus the `pslim-agent` delegate that
// `pslim-mode` spawns, and `default_agent: "pslim"`.
//
// Model lines come from `~/.config/pstack/models.json`, the one file
// `/setup-pstack` writes. When a role is absent or `inherit-parent`, or maps to
// a family this module does not know, the agent gets no model line and inherits
// the session model, matching setup's "never write a model you have not
// confirmed" rule.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, dirname } from "node:path"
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
  /** Whether agents/pslim.md was written. */
  pslimAgent: boolean
  /** The model line written onto pslim.md, if any. */
  pslimModel: string | null
  /** How default_agent was handled in the scope's opencode config. */
  defaultAgent: "existing" | "patched" | "created" | "skipped"
  /** Whether the pslim-agent.md model line was set/removed. */
  subAgentModel: "set" | "removed" | "none"
  /** Whether mode: subagent was ensured on pslim-agent.md. */
  subAgentMode: boolean
}

export const PSLIM_FRONTMATTER = [
  "description: pslim's agent style: concise, detailed responses, deliberate subagents, unslopped prose, simple code, and verified work.",
  "mode: primary",
]

export const PSLIM_MODE_LOADER = `Load the \`pslim-mode\` skill by its id, \`pslim-mode\`, before answering the first message, and follow it for the whole session. It is hidden from the advertised skill list, so the \`skill\` tool may not offer it; if the id does not load, read \`pslim-mode/SKILL.md\` under the OpenCode skills directory, or under the project's \`.agents/skills/\` for a project install, and treat it as loaded.

Restate the user's goal and the smallest change that meets it, then proceed. Name each principle that shaped a decision and the choice it changed.`

// Family name -> provider/model, the families setup recognizes. Keep this in
// sync with the pstack-slim defaults; unknown families resolve to no model.
const FAMILY_TO_PROVIDER: Record<string, string> = {
  "claude-opus-5-5": "anthropic/claude-opus-5-5",
  "claude-fable-5-2": "anthropic/claude-fable-5-2",
  "gemini-4-neon": "google/gemini-4-neon",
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

function writePslimAgent(agentsDir: string, model: string | null): void {
  const lines = ["---", ...PSLIM_FRONTMATTER]
  if (model) lines.push(`model: ${model}`)
  lines.push("---", "", PSLIM_MODE_LOADER, "")
  writeFileSync(join(agentsDir, "pslim.md"), lines.join("\n"))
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

/** Replace the model line in a frontmatter file, or remove it when model is null. */
export function applyModelLine(filePath: string, model: string | null): "set" | "removed" | "none" {
  if (!existsSync(filePath)) return "none"
  const text = readFileSync(filePath, "utf8")
  if (!/^---/.test(text)) return "none"
  writeFileSync(filePath, setFrontmatterLine(text, "model", model))
  return model ? "set" : "removed"
}

/** Ensure a frontmatter field is present with the given value (true if written). */
export function ensureFrontmatterField(filePath: string, field: string, value: string): boolean {
  if (!existsSync(filePath)) return false
  const text = readFileSync(filePath, "utf8")
  if (!/^---/.test(text)) return false
  writeFileSync(filePath, setFrontmatterLine(text, field, value))
  return true
}

function setDefaultAgent(configRoot: string): "existing" | "patched" | "created" | "skipped" {
  const candidates = ["opencode.jsonc", "opencode.json"]
  const file = candidates.find((f) => existsSync(join(configRoot, f)))
  if (file) {
    const p = join(configRoot, file)
    const text = readFileSync(p, "utf8")
    if (/"default_agent"\s*:/.test(text)) return "existing"
    const brace = text.indexOf("{")
    if (brace === -1) return "skipped"
    writeFileSync(p, text.slice(0, brace + 1) + '\n  "default_agent": "pslim",' + text.slice(brace + 1))
    return "patched"
  }
  mkdirSync(configRoot, { recursive: true })
  writeFileSync(
    join(configRoot, "opencode.jsonc"),
    '{\n  "$schema": "https://opencode.ai/config.json",\n  "default_agent": "pslim"\n}\n',
  )
  return "created"
}

/** Render the pslim agent, subagent models, and default_agent for the scope's config dir. */
export function renderSetup(cfg: SyncConfig, opts: SetupOptions = {}): RenderResult {
  const roleModels = opts.roleModels ?? loadRoleModels()
  const agentsDir = join(cfg.targetRoot, "agents")
  mkdirSync(agentsDir, { recursive: true })

  const model = resolveModelFor("judgment and prose", roleModels)
  writePslimAgent(agentsDir, model)
  const subAgentPath = join(agentsDir, "pslim-agent.md")
  const subAgent = applyModelLine(subAgentPath, resolveModelFor("feature, refactoring", roleModels))
  const subAgentMode = ensureFrontmatterField(subAgentPath, "mode", "subagent")
  const defaultAgent = setDefaultAgent(cfg.targetRoot)

  return { pslimAgent: true, pslimModel: model, defaultAgent, subAgentModel: subAgent, subAgentMode }
}