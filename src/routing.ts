// Routing policy for the installed pstack skills.
//
// The adapter adds a short instruction to root-session context telling the main
// chat when to invoke `pstack-mode`. This module keeps that policy pure: callers
// pass in the option flag, the session, and the skill-registry answer, and the
// OpenCode runtime calls live in `index.ts`. Everything here is testable without
// the plugin runtime.
import { existsSync, realpathSync } from "node:fs"
import { join, resolve } from "node:path"

export interface RoutingOptions {
  /** Set `routing: false` to stop adding the context instruction. Defaults on. */
  routing?: boolean
}

/** Routing is on unless the plugin options explicitly turn it off. */
export function routingEnabled(options: RoutingOptions = {}): boolean {
  return options.routing !== false
}

/** A session with no parent is a root session; child and subagent sessions are skipped. */
export function isRootSession(session: { parentID?: string | null } | null | undefined): boolean {
  return !!session && !session.parentID
}

function canonical(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

/**
 * Confirm the skill registry points at the installed copy. Without a registered
 * path the routing context is not added, because the model could not load the
 * skill it was told to invoke.
 */
export function pstackModeAvailable(input: {
  installedPath: string
  registeredPath?: string | null
}): boolean {
  if (!existsSync(input.installedPath)) return false
  if (!input.registeredPath) return false
  const installed = canonical(input.installedPath)
  const registered = canonical(input.registeredPath)
  return installed === registered || canonical(join(input.registeredPath, "SKILL.md")) === installed
}

export type RoutingSkipReason = "disabled" | "not-root" | "skill-unavailable"

export interface RoutingDecision {
  route: boolean
  reason: "route" | RoutingSkipReason
}

/** Decide whether this request gets the routing instruction. */
export function routingDecision(input: {
  enabled: boolean
  session: { parentID?: string | null } | null | undefined
  skill: { installedPath: string; registeredPath?: string | null }
}): RoutingDecision {
  if (!input.enabled) return { route: false, reason: "disabled" }
  if (!isRootSession(input.session)) return { route: false, reason: "not-root" }
  if (!pstackModeAvailable(input.skill)) return { route: false, reason: "skill-unavailable" }
  return { route: true, reason: "route" }
}

/**
 * The task signals the routing instruction names. Routing is model-driven, but
 * this classifier keeps the criteria in one place and is easy to test.
 */
export interface TaskSignals {
  /** Files the task is expected to touch; more than one is substantial. */
  fileCount?: number
  /** A signature, type, or call site changes. */
  affectsSignatureOrCaller?: boolean
  /** The task needs a design or architecture decision. */
  designChoice?: boolean
  /** A bug whose cause is not known yet. */
  unknownBugCause?: boolean
  /** A performance issue or regression. */
  performanceIssue?: boolean
  /** Large but otherwise unclassified work. */
  substantial?: boolean
  /** The user named a skill to use, so that request wins over routing. */
  directSkillRequest?: boolean
  /** The user asked for a small, contained edit. */
  smallContained?: boolean
}

export function taskQualifies(signals: TaskSignals): boolean {
  if (signals.directSkillRequest || signals.smallContained) return false
  return (
    (signals.fileCount ?? 0) > 1 ||
    !!signals.affectsSignatureOrCaller ||
    !!signals.designChoice ||
    !!signals.unknownBugCause ||
    !!signals.performanceIssue ||
    !!signals.substantial
  )
}

/** The context line appended to eligible root sessions. Keep it short. */
export const ROUTING_INSTRUCTION = [
  "pstack routing is available in this session.",
  "",
  "Invoke the pstack-mode skill for work that spans more than one file, changes a signature or its callers, needs a design or architecture choice, has an unknown cause, concerns performance, or is otherwise substantial.",
  "",
  "Small, contained edits, one-line changes, and straightforward questions can proceed directly. Explicit user instructions and direct skill requests take precedence. When a task qualifies, invoke pstack-mode before manually assembling playbooks or a skill sequence; it owns the playbook and the todo list. Load it with @pstack-mode or the skill tool.",
].join("\n")
