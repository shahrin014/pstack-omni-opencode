import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { renderSetup, resolveModelFor } from "../src/setup.ts"
import { cleanup, tmp } from "./helpers.ts"

function cfg(): { targetRoot: string; stateDir: string } {
  const targetRoot = tmp()
  return { targetRoot, stateDir: join(targetRoot, ".pstack-slim") }
}

function writeDelegate(targetRoot: string, content: string): void {
  mkdirSync(join(targetRoot, "agents"), { recursive: true })
  writeFileSync(join(targetRoot, "agents/pslim.md"), content)
}

const OPUS = { model: "claude-opus-5-5", level: "xhigh", variant: "fast" }

// A pslim.md as v0.21.0 ships it: a delegate with Cursor-only fields.
const DELEGATE = [
  "---",
  "name: pslim",
  "description: delegate subagent",
  "is_background: true",
  "model: claude-opus-5-5-xhigh-fast",
  "---",
  "",
  "# Pslim subagent",
  "",
  "body",
].join("\n")

test("model resolution maps a recognized family to provider/model#level", () => {
  assert.equal(resolveModelFor("feature, refactoring", { "feature, refactoring": OPUS }), "anthropic/claude-opus-5-5#xhigh")
  assert.equal(resolveModelFor("swarm workers", { "swarm workers": { model: "gemini-4-neon", level: "high" } }), "google/gemini-4-neon#high")
  assert.equal(resolveModelFor("swarm workers", { "swarm workers": { model: "inherit-parent" } }), null)
  assert.equal(resolveModelFor("swarm workers", { "swarm workers": { model: "unknown-family", level: "high" } }), null)
  assert.equal(resolveModelFor("swarm workers", null), null)
})

test("adaptPslimAgent turns the v0.21.0 delegate into an OpenCode subagent", () => {
  const c = cfg()
  try {
    writeDelegate(c.targetRoot, DELEGATE)
    const res = renderSetup(c, { roleModels: { "feature, refactoring": OPUS } })
    assert.equal(res.pslimAgent, true)
    assert.equal(res.model, "anthropic/claude-opus-5-5#xhigh")
    const text = readFileSync(join(c.targetRoot, "agents/pslim.md"), "utf8")
    assert.match(text, /mode: subagent/)
    assert.ok(!/is_background/.test(text), "Cursor is_background removed")
    assert.ok(!/claude-opus-5-5-xhigh-fast/.test(text), "Cursor slug replaced")
    assert.match(text, /model: anthropic\/claude-opus-5-5#xhigh/)
    assert.match(text, /# Pslim subagent/, "body left alone")
  } finally {
    cleanup(c.targetRoot)
  }
})

test("adaptPslimAgent removes the model line for inherit-parent, keeps body", () => {
  const c = cfg()
  try {
    const p = join(c.targetRoot, "agents/pslim.md")
    writeDelegate(c.targetRoot, DELEGATE)
    const res = renderSetup(c, { roleModels: { "feature, refactoring": { model: "inherit-parent" } } })
    assert.equal(res.model, null)
    assert.doesNotMatch(readFileSync(p, "utf8"), /model:/)
    assert.match(readFileSync(p, "utf8"), /# Pslim subagent/)
  } finally {
    cleanup(c.targetRoot)
  }
})

test("no default_agent is introduced when the config already has one for another agent", () => {
  const c = cfg()
  try {
    writeFileSync(join(c.targetRoot, "opencode.json"), '{\n  "default_agent": "something-else"\n}\n')
    writeDelegate(c.targetRoot, DELEGATE)
    const res = renderSetup(c, {})
    assert.equal(res.defaultAgent, "left")
    assert.match(readFileSync(join(c.targetRoot, "opencode.json"), "utf8"), /"default_agent": "something-else"/)
  } finally {
    cleanup(c.targetRoot)
  }
})

test("a leftover default_agent: pslim is removed (delegate cannot be a default)", () => {
  const c = cfg()
  try {
    writeFileSync(join(c.targetRoot, "opencode.json"), '{\n  "default_agent": "pslim",\n  "model": "foo"\n}\n')
    writeDelegate(c.targetRoot, DELEGATE)
    renderSetup(c, {})
    const text = readFileSync(join(c.targetRoot, "opencode.json"), "utf8")
    assert.ok(!/"default_agent"/.test(text))
    assert.match(text, /"model": "foo"/, "other keys preserved")
  } finally {
    cleanup(c.targetRoot)
  }
})

test("renderSetup is a no-op for the agent when pslim.md is absent (sync owns it)", () => {
  const c = cfg()
  try {
    const res = renderSetup(c, {})
    assert.equal(res.pslimAgent, false)
    assert.equal(res.model, null)
    assert.ok(!existsSync(join(c.targetRoot, "agents/pslim.md")))
  } finally {
    cleanup(c.targetRoot)
  }
})