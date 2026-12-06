// Render the OpenCode `pstack-omni` agent, mirroring what the pstack-omni
// `/setup-pstack` skill does for OpenCode. The delegate is `agents/pstack-omni.md`,
// and it is a *delegate* subagent, not a primary agent, so no `default_agent` is
// set. The plugin runs this after every sync so a single install leaves OpenCode
// with a working `pstack-omni` agent.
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

/** Whether OpenCode's experimental todo tool is enabled for a scope. */
export type TodoToolState = "on" | "off"

export interface RenderResult {
  /** Whether the delegate agent file exists and was adapted for OpenCode. */
  agent: boolean
  /** The model line applied to the delegate, if any. */
  model: string | null
  /** Whether this scope's opencode config still points default_agent at the delegate. */
  defaultAgent: "left" | "removed"
  /** Whether the scope's opencode config enables the `todowrite` tool. */
  todoTool: TodoToolState
}

const DELEGATE_FILE = "pstack-omni.md"
const CONFIG_FILES = ["opencode.jsonc", "opencode.json"] as const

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
// sync with the pstack-omni defaults; unknown families resolve to no model.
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
 * Adapt the synced delegate for OpenCode. The upstream file ships Cursor-only
 * fields (`is_background`, a Cursor `model:` slug) and no `mode`, so set
 * `mode: subagent`, drop `is_background`, and replace the model line from the
 * `feature, refactoring` role (or remove it when that role is `inherit-parent`).
 * Leave the body alone, matching setup.
 */
export function adaptDelegateAgent(filePath: string, roleModels: RoleModels | null): { applied: boolean; model: string | null } {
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
 * longer points `default_agent` at it. Also clears the pre-rename `pslim`
 * leftover that an older adapter version set. Only that exact key is touched.
 */
export function removeDefaultAgentForDelegate(configRoot: string): "left" | "removed" {
  const file = CONFIG_FILES.find((f) => existsSync(join(configRoot, f)))
  if (!file) return "left"
  const p = join(configRoot, file)
  const text = readFileSync(p, "utf8")
  const key = /"default_agent"\s*:\s*"(?:pslim|pstack-omni)"/
  if (!key.test(text)) return "left"
  const cleaned = text
    .replace(/^\s*"default_agent"\s*:\s*"(?:pslim|pstack-omni)",?\s*$/gm, "")
    .replace(/,\s*,/g, ",")
    .replace(/,(?=\s*[}\]])/g, "")
  writeFileSync(p, cleaned)
  return "removed"
}

/** Strip JSONC comments and trailing commas so the file parses with `JSON.parse`. */
function stripJsonc(text: string): string {
  let out = ""
  let inString = false
  let inLine = false
  let inBlock = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    const next = text[i + 1]
    if (inLine) {
      if (ch === "\n") {
        inLine = false
        out += ch
      }
      continue
    }
    if (inBlock) {
      if (ch === "*" && next === "/") {
        inBlock = false
        i++
      }
      continue
    }
    if (inString) {
      out += ch
      if (ch === "\\") {
        out += next ?? ""
        i++
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === "/" && next === "/") {
      inLine = true
      i++
      continue
    }
    if (ch === "/" && next === "*") {
      inBlock = true
      i++
      continue
    }
    out += ch
  }
  return out.replace(/,\s*([}\]])/g, "$1")
}

/** Parse the scope's `opencode.json(c)`, or return null when absent or unreadable. */
export function readOpencodeConfig(configRoot: string): Record<string, unknown> | null {
  for (const file of CONFIG_FILES) {
    const p = join(configRoot, file)
    if (!existsSync(p)) continue
    try {
      const parsed = JSON.parse(stripJsonc(readFileSync(p, "utf8")))
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null
    } catch {
      return null
    }
  }
  return null
}

/**
 * Whether this scope turns on OpenCode's experimental todo tool. OpenCode 1.4.3
 * exposes `todowrite` only when `experimental.todo` is true; it defaults to false.
 */
export function todoToolState(configRoot: string): TodoToolState {
  const experimental = readOpencodeConfig(configRoot)?.experimental
  const on =
    !!experimental &&
    typeof experimental === "object" &&
    !Array.isArray(experimental) &&
    (experimental as Record<string, unknown>).todo === true
  return on ? "on" : "off"
}

/**
 * The fallback line to report when the todo tool is off, or null when it is on.
 * The skills keep their list in the reply when the tool is unavailable.
 */
export function todoToolNotice(state: TodoToolState): string | null {
  if (state === "on") return null
  return 'the skills keep their task list in the reply; set "experimental": { "todo": true } in opencode.json to expose todowrite'
}

/** Render the delegate agent for the scope's config dir. */
export function renderSetup(cfg: SyncConfig, opts: SetupOptions = {}): RenderResult {
  const roleModels = opts.roleModels ?? loadRoleModels()
  const agentsDir = join(cfg.targetRoot, "agents")
  mkdirSync(agentsDir, { recursive: true })

  const { applied, model } = adaptDelegateAgent(join(agentsDir, DELEGATE_FILE), roleModels)
  const defaultAgent = removeDefaultAgentForDelegate(cfg.targetRoot)

  return { agent: applied, model, defaultAgent, todoTool: todoToolState(cfg.targetRoot) }
}
