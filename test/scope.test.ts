import { test } from "node:test"
import assert from "node:assert/strict"
import { join, resolve } from "node:path"
import { detectScope, globalConfigDir, resolveSyncConfig } from "../src/scope.ts"

test("OPENCODE_CONFIG_DIR wins over XDG_CONFIG_HOME and HOME", () => {
  assert.equal(
    globalConfigDir({
      OPENCODE_CONFIG_DIR: "/shared/opencode",
      XDG_CONFIG_HOME: "/xdg",
      HOME: "/home/user",
    }),
    resolve("/shared/opencode"),
  )
})

test("OPENCODE_CONFIG_DIR resolves relative paths predictably", () => {
  const env = { OPENCODE_CONFIG_DIR: "relative/opencode", XDG_CONFIG_HOME: "/xdg", HOME: "/home/user" }
  assert.equal(globalConfigDir(env), resolve("relative/opencode"))
})

test("empty or whitespace OPENCODE_CONFIG_DIR falls back to XDG_CONFIG_HOME", () => {
  for (const value of ["", "   ", "\t\n"]) {
    assert.equal(
      globalConfigDir({ OPENCODE_CONFIG_DIR: value, XDG_CONFIG_HOME: "/xdg", HOME: "/home/user" }),
      join("/xdg", "opencode"),
    )
  }
})

test("missing OPENCODE_CONFIG_DIR and XDG_CONFIG_HOME falls back to HOME/.config/opencode", () => {
  assert.equal(globalConfigDir({ HOME: "/home/user" }), join("/home/user", ".config", "opencode"))
})

test("explicit options.target wins over OPENCODE_CONFIG_DIR", () => {
  const env = { OPENCODE_CONFIG_DIR: "/shared/opencode", XDG_CONFIG_HOME: "/xdg", HOME: "/home/user" }
  const cfg = resolveSyncConfig("/some/cached/plugin", { scope: "global", target: "/explicit/target" }, env)
  assert.equal(cfg.targetRoot, "/explicit/target")
  assert.equal(cfg.stateDir, join("/explicit/target", ".pstack-omni"))
})

test("detectScope classifies a plugin under OPENCODE_CONFIG_DIR/plugins as global", () => {
  const env = { OPENCODE_CONFIG_DIR: "/shared/opencode", XDG_CONFIG_HOME: "/xdg", HOME: "/home/user" }
  assert.equal(detectScope("/shared/opencode/plugins/pstack-omni-opencode", env), "global")
})

test("resolveSyncConfig with a cached plugin path targets OPENCODE_CONFIG_DIR", () => {
  const env = { OPENCODE_CONFIG_DIR: "/shared/opencode", XDG_CONFIG_HOME: "/xdg", HOME: "/home/user" }
  const cfg = resolveSyncConfig("/root/.cache/opencode/npm/pstack-omni-opencode", {}, env)
  assert.equal(cfg.scope, "global")
  assert.equal(cfg.targetRoot, resolve("/shared/opencode"))
  assert.equal(cfg.stateDir, join(resolve("/shared/opencode"), ".pstack-omni"))
})
