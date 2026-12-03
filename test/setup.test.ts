import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { renderSetup, resolveModelFor } from "../src/setup.ts"
import { cleanup, tmp } from "./helpers.ts"

function cfg(opts: { targetRoot?: string } = {}): { targetRoot: string; stateDir: string } {
  const targetRoot = opts.targetRoot ?? tmp()
  return { targetRoot, stateDir: join(targetRoot, ".pstack-slim") }
}

const OPUS = { model: "claude-opus-5-5", level: "xhigh", variant: "fast" }

test("renderSetup writes a primary pslim agent that loads pslim-mode, no model by default", () => {
  const c = cfg()
  try {
    const res = renderSetup(c, {})
    assert.equal(res.pslimAgent, true)
    assert.equal(res.pslimModel, null)
    const text = readFileSync(join(c.targetRoot, "agents/pslim.md"), "utf8")
    assert.match(text, /mode: primary/)
    assert.match(text, /Load the `pslim-mode` skill by its id/)
    assert.ok(!/^model:/m.test(text), "no model line without a confirmed model")
  } finally {
    cleanup(c.targetRoot)
  }
})

test("model resolution maps a recognized family to provider/model#level", () => {
  assert.equal(resolveModelFor("judgment and prose", { "judgment and prose": OPUS }), "anthropic/claude-opus-5-5#xhigh")
  assert.equal(resolveModelFor("feature, refactoring", { "feature, refactoring": { model: "gemini-4-neon", level: "high" } }), "google/gemini-4-neon#high")
  assert.equal(resolveModelFor("swarm workers", { "swarm workers": { model: "inherit-parent" } }), null)
  assert.equal(resolveModelFor("swarm workers", { "swarm workers": { model: "unknown-family", level: "high" } }), null)
  assert.equal(resolveModelFor("swarm workers", null), null)
})

test("renderSetup writes the model line when a confirmed role exists", () => {
  const c = cfg()
  try {
    renderSetup(c, { roleModels: { "judgment and prose": OPUS } })
    const text = readFileSync(join(c.targetRoot, "agents/pslim.md"), "utf8")
    assert.match(text, /model: anthropic\/claude-opus-5-5#xhigh/)
  } finally {
    cleanup(c.targetRoot)
  }
})

test("default_agent is set into an existing opencode.json without touching other keys", () => {
  const c = cfg()
  try {
    writeFileSync(join(c.targetRoot, "opencode.json"), '{\n  "model": "foo",\n  "instructions": ["x"]\n}\n')
    renderSetup(c, {})
    const text = readFileSync(join(c.targetRoot, "opencode.json"), "utf8")
    assert.match(text, /"default_agent"\s*:\s*"pslim"/)
    assert.match(text, /"model": "foo"/)
    assert.match(text, /"instructions": \["x"\]/)
  } finally {
    cleanup(c.targetRoot)
  }
})

test("default_agent is created in opencode.jsonc when no config exists", () => {
  const c = cfg()
  try {
    renderSetup(c, {})
    const text = readFileSync(join(c.targetRoot, "opencode.jsonc"), "utf8")
    assert.match(text, /"default_agent"\s*:\s*"pslim"/)
  } finally {
    cleanup(c.targetRoot)
  }
})

test("re-running setup is idempotent (no duplicate default_agent)", () => {
  const c = cfg()
  try {
    renderSetup(c, {})
    const first = readFileSync(join(c.targetRoot, "opencode.jsonc"), "utf8")
    renderSetup(c, {})
    const second = readFileSync(join(c.targetRoot, "opencode.jsonc"), "utf8")
    assert.equal((second.match(/"default_agent"/g) ?? []).length, 1)
    assert.equal(first, second)
  } finally {
    cleanup(c.targetRoot)
  }
})

test("applyModelLine sets a Cursor-slug pslim-agent file's model for OpenCode", () => {
  const c = cfg()
  try {
    const agents = join(c.targetRoot, "agents")
    mkdirSync(agents, { recursive: true })
    const p = join(agents, "pslim-agent.md")
    const agentFile = "---\nname: pslim-agent\ndescription: delegate\nis_background: true\nmodel: claude-opus-5-5-xhigh-fast\n---\n\nbody\n"
    writeFileSync(p, agentFile)
    renderSetup(c, { roleModels: { "feature, refactoring": OPUS } })
    const text = readFileSync(p, "utf8")
    assert.match(text, /model: anthropic\/claude-opus-5-5#xhigh/)
    assert.ok(!/claude-opus-5-5-xhigh-fast/.test(text), "Cursor slug replaced")
    assert.match(text, /name: pslim-agent/)
  } finally {
    cleanup(c.targetRoot)
  }
})

test("applyModelLine removes the model line when the role is inherit-parent", () => {
  const c = cfg()
  try {
    const agents = join(c.targetRoot, "agents")
    mkdirSync(agents, { recursive: true })
    const p = join(agents, "pslim-agent.md")
    writeFileSync(p, "---\nname: pslim-agent\nmodel: claude-opus-5-5-xhigh-fast\n---\n\nbody\n")
    renderSetup(c, { roleModels: { "feature, refactoring": { model: "inherit-parent" } } })
    assert.doesNotMatch(readFileSync(p, "utf8"), /model:/)
  } finally {
    cleanup(c.targetRoot)
  }
})

test("renderSetup adds mode: subagent so pslim-mode can spawn the delegate", () => {
  const c = cfg()
  try {
    const agents = join(c.targetRoot, "agents")
    mkdirSync(agents, { recursive: true })
    const p = join(agents, "pslim-agent.md")
    writeFileSync(p, "---\nname: pslim-agent\ndescription: delegate\n---\n\nbody\n")
    const res = renderSetup(c, {})
    assert.equal(res.subAgentMode, true)
    assert.match(readFileSync(p, "utf8"), /mode: subagent/)
  } finally {
    cleanup(c.targetRoot)
  }
})