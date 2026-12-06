import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  isRootSession,
  pstackModeAvailable,
  routingDecision,
  routingEnabled,
  ROUTING_INSTRUCTION,
  taskQualifies,
} from "../src/routing.ts"
import { cleanup, tmp } from "./helpers.ts"

function skillFile(): { root: string; installedPath: string } {
  const root = tmp("pstack-routing-")
  const installedPath = join(root, "skills", "pstack-mode", "SKILL.md")
  mkdirSync(join(root, "skills", "pstack-mode"), { recursive: true })
  writeFileSync(installedPath, "---\nname: pstack-mode\n---\n")
  return { root, installedPath }
}

test("routing is enabled by default and only an explicit false disables it", () => {
  assert.equal(routingEnabled(), true)
  assert.equal(routingEnabled({}), true)
  assert.equal(routingEnabled({ routing: true }), true)
  assert.equal(routingEnabled({ routing: false }), false)
})

test("root sessions are accepted and child/subagent sessions are rejected", () => {
  assert.equal(isRootSession({ parentID: undefined }), true)
  assert.equal(isRootSession({}), true)
  assert.equal(isRootSession({ parentID: "ses_child" }), false)
  assert.equal(isRootSession(null), false)
  assert.equal(isRootSession(undefined), false)
})

test("pstack-mode availability requires the installed file and a matching registry path", () => {
  const { root, installedPath } = skillFile()
  try {
    assert.equal(pstackModeAvailable({ installedPath, registeredPath: installedPath }), true)
    assert.equal(pstackModeAvailable({ installedPath, registeredPath: join(root, "skills", "pstack-mode") }), true)
    assert.equal(pstackModeAvailable({ installedPath, registeredPath: null }), false)
    assert.equal(pstackModeAvailable({ installedPath, registeredPath: join(root, "elsewhere", "SKILL.md") }), false)
    assert.equal(pstackModeAvailable({ installedPath: join(root, "missing", "SKILL.md"), registeredPath: installedPath }), false)
  } finally {
    cleanup(root)
  }
})

test("routingDecision skips a disabled router, child session, or missing/unregistered skill", () => {
  const { root, installedPath } = skillFile()
  try {
    const skill = { installedPath, registeredPath: installedPath }
    assert.deepEqual(routingDecision({ enabled: true, session: {}, skill }), { route: true, reason: "route" })
    assert.deepEqual(routingDecision({ enabled: false, session: {}, skill }), { route: false, reason: "disabled" })
    assert.deepEqual(routingDecision({ enabled: true, session: { parentID: "ses_child" }, skill }), {
      route: false,
      reason: "not-root",
    })
    assert.deepEqual(routingDecision({ enabled: true, session: {}, skill: { installedPath, registeredPath: null } }), {
      route: false,
      reason: "skill-unavailable",
    })
  } finally {
    cleanup(root)
  }
})

test("multi-file, signature, design, unknown-cause, and performance tasks qualify", () => {
  assert.equal(taskQualifies({ fileCount: 2 }), true)
  assert.equal(taskQualifies({ affectsSignatureOrCaller: true }), true)
  assert.equal(taskQualifies({ designChoice: true }), true)
  assert.equal(taskQualifies({ unknownBugCause: true }), true)
  assert.equal(taskQualifies({ performanceIssue: true }), true)
  assert.equal(taskQualifies({ substantial: true }), true)
})

test("direct skill requests and explicit small tasks are not routed", () => {
  assert.equal(taskQualifies({ directSkillRequest: true, designChoice: true }), false)
  assert.equal(taskQualifies({ smallContained: true, fileCount: 2 }), false)
  assert.equal(taskQualifies({ fileCount: 1 }), false)
  assert.equal(taskQualifies({}), false)
})

test("the routing instruction states the criteria, precedence, and how to load the skill", () => {
  assert.match(ROUTING_INSTRUCTION, /pstack-mode/)
  assert.match(ROUTING_INSTRUCTION, /more than one file/i)
  assert.match(ROUTING_INSTRUCTION, /signature/i)
  assert.match(ROUTING_INSTRUCTION, /design or architecture/i)
  assert.match(ROUTING_INSTRUCTION, /unknown cause/i)
  assert.match(ROUTING_INSTRUCTION, /performance/i)
  assert.match(ROUTING_INSTRUCTION, /take precedence/i)
  assert.match(ROUTING_INSTRUCTION, /@pstack-mode|skill tool/)
  assert.ok(ROUTING_INSTRUCTION.length < 900, "the instruction stays short")
})
