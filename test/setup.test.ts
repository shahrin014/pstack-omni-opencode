import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  adaptDelegateAgent,
  loadPstackConfig,
  renderSetup,
  resolveModelFor,
  todoToolNotice,
  todoToolState,
} from "../src/setup.ts"
import { saveManifest } from "../src/manifest.ts"
import { cleanup, tmp } from "./helpers.ts"

function cfg(): { targetRoot: string; stateDir: string } {
  const targetRoot = tmp()
  return { targetRoot, stateDir: join(targetRoot, ".pstack-omni") }
}

function writeDelegate(targetRoot: string, content: string): void {
  mkdirSync(join(targetRoot, "agents"), { recursive: true })
  writeFileSync(join(targetRoot, "agents/pstack-omni.md"), content)
}

const OPUS = { model: "claude-opus-5-5", level: "xhigh", variant: "fast" }

// A pstack-omni.md as it ships: a delegate with Cursor-only fields.
const DELEGATE = [
  "---",
  "name: pstack-omni",
  "description: delegate subagent",
  "is_background: true",
  "model: claude-opus-5-5-xhigh-fast",
  "---",
  "",
  "# PStack Omni subagent",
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

test("the config's models map wins over the built-in family fallback", () => {
  const roles = { "feature, refactoring": OPUS }
  assert.equal(
    resolveModelFor("feature, refactoring", roles, { "claude-opus-5-5": "openrouter/anthropic/claude-opus-5.5" }),
    "openrouter/anthropic/claude-opus-5.5#xhigh",
  )
  assert.equal(
    resolveModelFor("swarm workers", { "swarm workers": { model: "claude-fable-5-2" } }, { "claude-fable-5-2": "google/fable" }),
    "google/fable",
  )
  assert.equal(
    resolveModelFor("feature, refactoring", roles, { "claude-opus-5-5": "" }),
    "anthropic/claude-opus-5-5#xhigh",
    "an empty mapping falls back instead of writing a broken model",
  )
})

test("loadPstackConfig reads roles and the models map, and loadRoleModels stays compatible", () => {
  const home = tmp()
  try {
    const dir = join(home, ".config", "pstack")
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, "models.json"),
      JSON.stringify({
        version: 1,
        models: { "claude-opus-5-5": "openrouter/anthropic/claude-opus-5.5" },
        roles: { "feature, refactoring": OPUS },
      }),
    )
    const cfg = loadPstackConfig({ HOME: home })
    assert.deepEqual(cfg?.models, { "claude-opus-5-5": "openrouter/anthropic/claude-opus-5.5" })
    assert.deepEqual(cfg?.roles, { "feature, refactoring": OPUS })
  } finally {
    cleanup(home)
  }
})

test("adaptDelegateAgent turns the delegate into an OpenCode subagent", () => {
  const c = cfg()
  try {
    writeDelegate(c.targetRoot, DELEGATE)
    const res = renderSetup(c, { roleModels: { "feature, refactoring": OPUS } })
    assert.equal(res.agent, true)
    assert.equal(res.model, "anthropic/claude-opus-5-5#xhigh")
    const text = readFileSync(join(c.targetRoot, "agents/pstack-omni.md"), "utf8")
    assert.match(text, /mode: subagent/)
    assert.ok(!/is_background/.test(text), "Cursor is_background removed")
    assert.ok(!/claude-opus-5-5-xhigh-fast/.test(text), "Cursor slug replaced")
    assert.match(text, /model: anthropic\/claude-opus-5-5#xhigh/)
    assert.match(text, /# PStack Omni subagent/, "body left alone")
  } finally {
    cleanup(c.targetRoot)
  }
})

test("adaptDelegateAgent removes the model line for inherit-parent, keeps body", () => {
  const c = cfg()
  try {
    const p = join(c.targetRoot, "agents/pstack-omni.md")
    writeDelegate(c.targetRoot, DELEGATE)
    const res = renderSetup(c, { roleModels: { "feature, refactoring": { model: "inherit-parent" } } })
    assert.equal(res.model, null)
    assert.doesNotMatch(readFileSync(p, "utf8"), /model:/)
    assert.match(readFileSync(p, "utf8"), /# PStack Omni subagent/)
  } finally {
    cleanup(c.targetRoot)
  }
})

const REVIEW_AGENT = [
  "---",
  "name: thermo-nuclear-review-subagent",
  "description: branch audit",
  "is_background: true",
  "---",
  "",
  "# Thermo Nuclear Review",
  "",
  "body",
].join("\n")

test("every owned agent becomes a subagent; only the delegate gets a model line", () => {
  const c = cfg()
  try {
    writeDelegate(c.targetRoot, DELEGATE)
    writeFileSync(join(c.targetRoot, "agents/thermo-nuclear-review-subagent.md"), REVIEW_AGENT)
    writeFileSync(join(c.targetRoot, "agents/user-owned.md"), REVIEW_AGENT)
    saveManifest(c.stateDir, {
      version: 1,
      sourceUrl: "https://github.com/shahrin014/pstack-omni",
      ref: "v0.28.0",
      refType: "tag",
      resolvedCommit: "abc123",
      updatedAt: new Date().toISOString(),
      files: ["agents/pstack-omni.md", "agents/thermo-nuclear-review-subagent.md"],
      dirs: ["agents"],
    })

    const res = renderSetup(c, { roleModels: { "feature, refactoring": OPUS } })
    assert.deepEqual(res.agents.sort(), ["agents/pstack-omni.md", "agents/thermo-nuclear-review-subagent.md"])

    const delegate = readFileSync(join(c.targetRoot, "agents/pstack-omni.md"), "utf8")
    assert.match(delegate, /mode: subagent/)
    assert.match(delegate, /model: anthropic\/claude-opus-5-5#xhigh/)

    const review = readFileSync(join(c.targetRoot, "agents/thermo-nuclear-review-subagent.md"), "utf8")
    assert.match(review, /mode: subagent/, "OpenCode would otherwise register it as primary")
    assert.ok(!/is_background/.test(review), "Cursor is_background removed")
    assert.doesNotMatch(review, /^model:/m, "only the delegate carries the role model")
    assert.match(review, /# Thermo Nuclear Review/, "body left alone")

    const user = readFileSync(join(c.targetRoot, "agents/user-owned.md"), "utf8")
    assert.equal(user, REVIEW_AGENT, "a file the manifest does not own is never edited")
  } finally {
    cleanup(c.targetRoot)
  }
})

test("no default_agent is introduced when the config already has one for another agent", () => {
  const c = cfg()
  try {
    writeFileSync(join(c.targetRoot, "opencode.json"), '{\n  "default_agent": "something-else"\n}\n')
    writeDelegate(c.targetRoot, DELEGATE)
    const res = renderSetup(c, { roleModels: {} })
    assert.equal(res.defaultAgent, "left")
    assert.match(readFileSync(join(c.targetRoot, "opencode.json"), "utf8"), /"default_agent": "something-else"/)
  } finally {
    cleanup(c.targetRoot)
  }
})

for (const name of ["pstack-omni", "pslim"]) {
  test(`a leftover default_agent: ${name} is removed (delegate cannot be a default)`, () => {
    const c = cfg()
    try {
      writeFileSync(join(c.targetRoot, "opencode.json"), `{\n  "default_agent": "${name}",\n  "model": "foo"\n}\n`)
      writeDelegate(c.targetRoot, DELEGATE)
      renderSetup(c, { roleModels: {} })
      const text = readFileSync(join(c.targetRoot, "opencode.json"), "utf8")
      assert.ok(!/"default_agent"/.test(text))
      assert.match(text, /"model": "foo"/, "other keys preserved")
    } finally {
      cleanup(c.targetRoot)
    }
  })
}

test("renderSetup is a no-op for the agent when no delegate file exists (sync owns it)", () => {
  const c = cfg()
  try {
    const res = renderSetup(c, { roleModels: {} })
    assert.equal(res.agent, false)
    assert.equal(res.model, null)
    assert.ok(!existsSync(join(c.targetRoot, "agents/pstack-omni.md")))
  } finally {
    cleanup(c.targetRoot)
  }
})

test("adaptDelegateAgent returns applied=false for a file without frontmatter", () => {
  const c = cfg()
  try {
    const p = join(c.targetRoot, "plain.md")
    writeFileSync(p, "no frontmatter")
    const res = adaptDelegateAgent(p, null)
    assert.equal(res.applied, false)
    assert.equal(res.model, null)
  } finally {
    cleanup(c.targetRoot)
  }
})

test("todoToolState is off with no config, a false flag, or an unreadable file", () => {
  const c = cfg()
  try {
    assert.equal(todoToolState(c.targetRoot), "off")
    writeFileSync(join(c.targetRoot, "opencode.json"), '{\n  "experimental": { "todo": false }\n}\n')
    assert.equal(todoToolState(c.targetRoot), "off")
    writeFileSync(join(c.targetRoot, "opencode.json"), "{ not json")
    assert.equal(todoToolState(c.targetRoot), "off")
  } finally {
    cleanup(c.targetRoot)
  }
})

test("todoToolState reads experimental.todo from JSON and JSONC", () => {
  const c = cfg()
  try {
    writeFileSync(join(c.targetRoot, "opencode.json"), '{\n  "experimental": { "todo": true }\n}\n')
    assert.equal(todoToolState(c.targetRoot), "on")
  } finally {
    cleanup(c.targetRoot)
  }

  const d = cfg()
  try {
    writeFileSync(
      join(d.targetRoot, "opencode.jsonc"),
      '{\n  // give skills a task list\n  "experimental": {\n    "todo": true,\n  },\n}\n',
    )
    assert.equal(todoToolState(d.targetRoot), "on")
  } finally {
    cleanup(d.targetRoot)
  }
})

test("renderSetup reports the todo tool and the notice names the config fix", () => {
  const c = cfg()
  try {
    writeDelegate(c.targetRoot, DELEGATE)
    assert.equal(renderSetup(c, { roleModels: {} }).todoTool, "off")
    const notice = todoToolNotice("off")
    assert.match(notice ?? "", /experimental/)
    assert.match(notice ?? "", /"todo": true/)
    assert.match(notice ?? "", /todowrite/)
    assert.match(notice ?? "", /reply/)

    writeFileSync(join(c.targetRoot, "opencode.json"), '{\n  "experimental": { "todo": true }\n}\n')
    assert.equal(renderSetup(c, { roleModels: {} }).todoTool, "on")
    assert.equal(todoToolNotice("on"), null)
  } finally {
    cleanup(c.targetRoot)
  }
})
