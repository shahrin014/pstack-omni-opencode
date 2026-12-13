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
import { loadManifest } from "./manifest.ts"

export interface RoleEntry {
  model?: string
  level?: string
  variant?: string
}
export type RoleModels = Record<string, RoleEntry | RoleEntry[]>
/** Family name -> the harness's native model id, from the config's `models` map. */
export type FamilyModels = Record<string, string>

export interface PstackConfig {
  roles: RoleModels
  models: FamilyModels | null
}

export interface SetupOptions {
  /** Per-role model choices; tests inject these. Defaults to ~/.config/pstack/models.json. */
  roleModels?: RoleModels
  /** Family name -> native model id; tests inject these. Defaults to the config's `models` map. */
  familyModels?: FamilyModels | null
  /** Adapter-owned files relative to the config root; tests inject these. Defaults to the manifest. */
  ownedFiles?: string[]
}

/** Whether OpenCode's experimental todo tool is enabled for a scope. */
export type TodoToolState = "on" | "off"

export interface RenderResult {
  /** Whether the delegate agent file exists and was adapted for OpenCode. */
  agent: boolean
  /** The model line applied to the delegate, if any. */
  model: string | null
  /** Owned agent files adapted to OpenCode in this run, relative to the config root. */
  agents: string[]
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

/** Read `~/.config/pstack/models.json` for its roles and native family ids. */
export function loadPstackConfig(env: NodeJS.ProcessEnv = process.env, path = defaultModelsPath(env)): PstackConfig | null {
  try {
    if (!existsSync(path)) return null
    const cfg = JSON.parse(readFileSync(path, "utf8"))
    if (cfg && typeof cfg.roles === "object") {
      const models =
        cfg.models && typeof cfg.models === "object" && !Array.isArray(cfg.models)
          ? (cfg.models as FamilyModels)
          : null
      return { roles: cfg.roles as RoleModels, models }
    }
  } catch {
    /* unreadable config just means no model resolution */
  }
  return null
}

export function loadRoleModels(env: NodeJS.ProcessEnv = process.env, path = defaultModelsPath(env)): RoleModels | null {
  return loadPstackConfig(env, path)?.roles ?? null
}

// Fallback family name -> provider/model for a config written before the
// `models` map existed (v0.25). The config's own map wins because provider ids
// vary; unknown families resolve to no model.
const FAMILY_TO_PROVIDER: Record<string, string> = {
  "claude-opus-5-5": "anthropic/claude-opus-5-5",
  "claude-fable-5-2": "anthropic/claude-fable-5-2",
  "gemini-4-neon": "google/gemini-4-neon",
}

/**
 * Resolve a single role to `provider/model#level`, or null for inherit/no model.
 * The config's `models` map wins over the built-in fallback, so a detected
 * provider id is used as-is instead of guessing one.
 */
export function resolveModelFor(
  role: string,
  roleModels: RoleModels | null,
  familyModels: FamilyModels | null = null,
): string | null {
  if (!roleModels) return null
  const entry = roleModels[role]
  if (!entry) return null
  const single = Array.isArray(entry) ? entry[0] : entry
  if (!single || !single.model || single.model === "inherit-parent") return null
  const mapped = familyModels?.[single.model]
  const provider = typeof mapped === "string" && mapped.length > 0 ? mapped : FAMILY_TO_PROVIDER[single.model]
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
 * Adapt one synced agent for OpenCode. Every pstack agent is a delegate, so set
 * `mode: subagent` (without it OpenCode registers a markdown agent as primary)
 * and drop Cursor's `is_background`. Pass a model to set or replace the line,
 * null to remove it for `inherit-parent`, or nothing to leave it alone. The
 * body is never touched, matching setup.
 */
export function adaptAgentFile(
  filePath: string,
  model?: string | null,
): { applied: boolean; model: string | null } {
  if (!existsSync(filePath)) return { applied: false, model: null }
  const text = readFileSync(filePath, "utf8")
  if (!/^---/.test(text)) return { applied: false, model: null }
  let out = setFrontmatterLine(text, "mode", "subagent")
  out = setFrontmatterLine(out, "is_background", null)
  if (model !== undefined) out = setFrontmatterLine(out, "model", model)
  writeFileSync(filePath, out)
  return { applied: true, model: model ?? null }
}

/**
 * Adapt the `pstack-omni` delegate and apply the `feature, refactoring` role's
 * model line, or remove it when that role is `inherit-parent`.
 */
export function adaptDelegateAgent(
  filePath: string,
  roleModels: RoleModels | null,
  familyModels: FamilyModels | null = null,
): { applied: boolean; model: string | null } {
  const model = resolveModelFor("feature, refactoring", roleModels, familyModels)
  return adaptAgentFile(filePath, model)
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

/** Agent files this adapter owns: the delegate plus every synced `agents/*.md`. */
function ownedAgentFiles(cfg: SyncConfig, opts: SetupOptions): string[] {
  const owned = opts.ownedFiles ?? loadManifest(cfg.stateDir)?.files ?? []
  const files = new Set([`agents/${DELEGATE_FILE}`])
  for (const file of owned) {
    if (file.startsWith("agents/") && file.endsWith(".md")) files.add(file)
  }
  return [...files]
}

/** Render the agents for the scope's config dir. */
export function renderSetup(cfg: SyncConfig, opts: SetupOptions = {}): RenderResult {
  const loaded = opts.roleModels === undefined ? loadPstackConfig() : null
  const roleModels = opts.roleModels ?? loaded?.roles ?? null
  const familyModels = opts.familyModels ?? loaded?.models ?? null
  const agentsDir = join(cfg.targetRoot, "agents")
  mkdirSync(agentsDir, { recursive: true })

  const delegateRel = `agents/${DELEGATE_FILE}`
  const model = resolveModelFor("feature, refactoring", roleModels, familyModels)
  const agents: string[] = []
  for (const rel of ownedAgentFiles(cfg, opts)) {
    const res = adaptAgentFile(join(cfg.targetRoot, rel), rel === delegateRel ? model : undefined)
    if (res.applied) agents.push(rel)
  }
  const defaultAgent = removeDefaultAgentForDelegate(cfg.targetRoot)
  const delegateApplied = agents.includes(delegateRel)

  return {
    agent: delegateApplied,
    model: delegateApplied ? model : null,
    agents,
    defaultAgent,
    todoTool: todoToolState(cfg.targetRoot),
  }
}
