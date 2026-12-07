import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { defaultStateDir, sync, uninstall, SyncConflictError, type SyncConfig } from "../src/engine.ts"
import { SourceRepo, cleanup, tmp, writeTree, git } from "./helpers.ts"
import { DEFAULT_REF } from "../src/scope.ts"

// The shipped default source ref must be pinned (a release tag or full commit),
// not a moving branch, so a default install never follows a moving head.
test("the default source ref is pinned (release tag), not a moving branch", () => {
  assert.match(DEFAULT_REF, /^v\d+\.\d+\.\d+$/, "default ref should be a v-semver tag")
})

test("a legacy .pstack-slim state directory is migrated to .pstack-omni", () => {
  const target = tmp()
  try {
    mkdirSync(join(target, ".pstack-slim"), { recursive: true })
    writeFileSync(join(target, ".pstack-slim/manifest.json"), "{}")
    const state = defaultStateDir(target)
    assert.equal(state, join(target, ".pstack-omni"))
    assert.ok(existsSync(join(target, ".pstack-omni/manifest.json")))
    assert.ok(!existsSync(join(target, ".pstack-slim")))
  } finally {
    cleanup(target)
  }
})

test("an existing .pstack-omni state directory is not replaced by the legacy one", () => {
  const target = tmp()
  try {
    mkdirSync(join(target, ".pstack-omni"), { recursive: true })
    writeFileSync(join(target, ".pstack-omni/manifest.json"), "new")
    mkdirSync(join(target, ".pstack-slim"), { recursive: true })
    writeFileSync(join(target, ".pstack-slim/manifest.json"), "old")
    assert.equal(defaultStateDir(target), join(target, ".pstack-omni"))
    assert.equal(readFileSync(join(target, ".pstack-omni/manifest.json"), "utf8"), "new")
    assert.ok(existsSync(join(target, ".pstack-slim/manifest.json")))
  } finally {
    cleanup(target)
  }
})

// targetRoot is an OpenCode config directory (<proj>/.opencode or ~/.config/opencode).
function cfg(source: string, opts: Partial<SyncConfig> = {}): SyncConfig {
  const targetRoot = opts.targetRoot ?? tmp()
  return {
    sourceUrl: source,
    ref: "main",
    scope: "project",
    targetRoot,
    stateDir: join(targetRoot, ".pstack-omni"),
    syncSubdirs: ["skills", "agents"],
    ...opts,
    targetRoot,
    stateDir: opts.stateDir ?? join(opts.targetRoot ?? targetRoot, ".pstack-omni"),
  }
}

const PKG_AGENTS = {
  "agents/pstack-omni.md": "---\nmodel: claude-opus-5-5\nmode: subagent\n---\n\npstack-omni agent v1\n",
}

const TARGETS: { name: string; scope: "project" | "global" }[] = [
  { name: "project", scope: "project" },
  { name: "global", scope: "global" },
]

// ---------------------------------------------------------------- installs

for (const t of TARGETS) {
  test(`clean ${t.name} install syncs skills and the PStack Omni agent`, async () => {
    const src = new SourceRepo()
    src.version(1)
    writeTree(src.dir, PKG_AGENTS)
    gitCommit(src.dir, "agents v1")
    const target = tmp()
    const c = cfg(src.dir, { scope: t.scope, targetRoot: target, stateDir: join(target, ".pstack-omni") })
    try {
      const res = await sync(c)
      assert.equal(res.status, "installed")
      assert.equal(res.refType, "branch")
      // Skills land where OpenCode scans them.
      assert.ok(readFileSync(join(target, "skills/alpha/SKILL.md"), "utf8").includes("# Alpha v1"))
      assert.ok(existsSync(join(target, "skills/beta/SKILL.md")))
      // The PStack Omni agent lands where OpenCode registers agents.
      assert.ok(existsSync(join(target, "agents/pstack-omni.md")))
      assert.ok(existsSync(join(target, ".pstack-omni/manifest.json")))
      const m = JSON.parse(readFileSync(join(target, ".pstack-omni/manifest.json"), "utf8"))
      assert.equal(m.resolvedCommit, src.sha())
      assert.equal(m.ref, "main")
      assert.ok(m.files.includes("skills/alpha/SKILL.md"))
      assert.ok(m.files.includes("agents/pstack-omni.md"))
    } finally {
      cleanup(src.dir)
      cleanup(target)
    }
  })
}

function gitCommit(dir: string, msg: string): void {
  git(dir, ["add", "-A"])
  git(dir, ["commit", "-q", "-m", msg])
}

test("a removed skill's empty directory is pruned on update", async () => {
  const src = new SourceRepo()
  src.version(1)
  writeTree(src.dir, { "skills/old/SKILL.md": "---\nname: old\ndescription: old\n---\n\n# Old\n" })
  gitCommit(src.dir, "old skill")
  const target = tmp()
  const c = cfg(src.dir, { targetRoot: target, stateDir: join(target, ".pstack-omni") })
  try {
    await sync(c)
    assert.ok(existsSync(join(target, "skills/old/SKILL.md")))

    rmSync(join(src.dir, "skills/old"), { recursive: true, force: true })
    writeTree(src.dir, { "skills/new/SKILL.md": "---\nname: new\ndescription: new\n---\n\n# New\n" })
    gitCommit(src.dir, "replace old with new")

    const res = await sync(c)
    assert.equal(res.status, "updated")
    assert.ok(!existsSync(join(target, "skills/old")), "empty removed skill directory is pruned")
    assert.ok(existsSync(join(target, "skills/new/SKILL.md")))
  } finally {
    cleanup(src.dir)
    cleanup(target)
  }
})

// ---------------------------------------------------------------- idempotent

test("repeated sync is idempotent (up-to-date)", async () => {
  const src = new SourceRepo()
  src.version(1)
  writeTree(src.dir, PKG_AGENTS)
  gitCommit(src.dir, "agents v1")
  const target = tmp()
  const c = cfg(src.dir, { targetRoot: target, stateDir: join(target, ".pstack-omni") })
  try {
    await sync(c)
    const res = await sync(c)
    assert.equal(res.status, "up-to-date")
    assert.deepEqual(res.added, [])
    assert.deepEqual(res.removed, [])
  } finally {
    cleanup(src.dir)
    cleanup(target)
  }
})

// ---------------------------------------------------------------- moving ref

test("a moving branch applies an upgrade when the source head changes", async () => {
  const src = new SourceRepo()
  const v1 = src.version(1)
  writeTree(src.dir, PKG_AGENTS)
  gitCommit(src.dir, "agents v1")
  const target = tmp()
  const c = cfg(src.dir, { targetRoot: target, stateDir: join(target, ".pstack-omni") })
  try {
    const first = await sync(c)
    assert.equal(first.status, "installed")
    assert.equal(first.to, src.sha())

    src.version(2) // main moves; changes alpha skill content
    const res = await sync(c)
    assert.equal(res.status, "updated")
    assert.equal(res.to, src.sha())
    assert.ok(readFileSync(join(target, "skills/alpha/SKILL.md"), "utf8").includes("# Alpha v2"))
  } finally {
    cleanup(src.dir)
    cleanup(target)
  }
})

// ---------------------------------------------------------------- pinned

test("a pinned commit does not move when the branch advances", async () => {
  const src = new SourceRepo()
  const v1 = src.version(1)
  const target = tmp()
  const c = cfg(src.dir, { ref: v1, targetRoot: target, stateDir: join(target, ".pstack-omni") })
  try {
    const first = await sync(c)
    assert.equal(first.refType, "commit")
    assert.equal(first.to, v1)
    src.version(2) // main moves past the pin
    const res = await sync(c)
    assert.equal(res.status, "up-to-date")
    assert.equal(res.to, v1)
    assert.ok(readFileSync(join(target, "skills/alpha/SKILL.md"), "utf8").includes("# Alpha v1"))
  } finally {
    cleanup(src.dir)
    cleanup(target)
  }
})

test("a pinned tag does not move when the branch advances", async () => {
  const src = new SourceRepo()
  const v1 = src.version(1, { tag: "v1.0.0" })
  const target = tmp()
  const c = cfg(src.dir, { ref: "v1.0.0", targetRoot: target, stateDir: join(target, ".pstack-omni") })
  try {
    const first = await sync(c)
    assert.equal(first.refType, "tag")
    assert.equal(first.to, v1)
    src.version(2)
    const res = await sync(c)
    assert.equal(res.status, "up-to-date")
    assert.equal(res.to, v1)
  } finally {
    cleanup(src.dir)
    cleanup(target)
  }
})

// ---------------------------------------------------------------- invalid ref / content

test("an unresolvable ref throws and installs nothing", async () => {
  const src = new SourceRepo()
  src.version(1)
  const target = tmp()
  const c = cfg(src.dir, { ref: "does-not-exist", targetRoot: target, stateDir: join(target, ".pstack-omni") })
  try {
    await assert.rejects(() => sync(c), /cannot resolve source ref/)
    assert.ok(!existsSync(join(target, "skills/alpha/SKILL.md")))
    assert.ok(!existsSync(join(target, ".pstack-omni/manifest.json")))
  } finally {
    cleanup(src.dir)
    cleanup(target)
  }
})

test("a source commit with no SKILL.md is rejected and leaves the install untouched", async () => {
  const src = new SourceRepo()
  const good = src.version(1, { tag: "good" })
  const target = tmp()
  const c = cfg(src.dir, { ref: "good", targetRoot: target, stateDir: join(target, ".pstack-omni") })
  try {
    await sync(c)
    const bad = src.emptyCommit() // skills/blank/README.md only, no SKILL.md
    const cBad = cfg(src.dir, { ref: bad, targetRoot: target, stateDir: join(target, ".pstack-omni") })
    await assert.rejects(() => sync(cBad), /no synced skills or agents/)
    // Installed content is unchanged; manifest still points at the good commit.
    assert.ok(readFileSync(join(target, "skills/alpha/SKILL.md"), "utf8").includes("# Alpha v1"))
    const m = JSON.parse(readFileSync(join(target, ".pstack-omni/manifest.json"), "utf8"))
    assert.equal(m.resolvedCommit, good)
  } finally {
    cleanup(src.dir)
    cleanup(target)
  }
})

// ---------------------------------------------------------------- recovery from interruption

test("a stale staging dir and a partial apply are recovered by a later sync", async () => {
  const src = new SourceRepo()
  src.version(1)
  const target = tmp()
  const state = join(target, ".pstack-omni")
  const c = cfg(src.dir, { targetRoot: target, stateDir: state })
  try {
    await sync(c)
    // Simulate damage from an interrupted update: corrupt an owned file and
    // leave an orphaned staging dir.
    writeTree(target, { "skills/alpha/SKILL.md": "corrupt partial write" })
    writeTree(state, { "staging/definitely-stale/SKILL.md": "junk" })

    src.version(2)
    const res = await sync(c)
    assert.equal(res.status, "updated")
    assert.ok(readFileSync(join(target, "skills/alpha/SKILL.md"), "utf8").includes("# Alpha v2"))
    assert.equal(res.to, src.sha(), "resolved commit is the new main head")
    // Orphaned staging is gone.
    assert.ok(!existsSync(join(state, "staging/definitely-stale")))
  } finally {
    cleanup(src.dir)
    cleanup(target)
  }
})

// ---------------------------------------------------------------- user files

test("user-authored files survive updates and uninstall", async () => {
  const src = new SourceRepo()
  src.version(1)
  const target = tmp()
  const state = join(target, ".pstack-omni")
  const c = cfg(src.dir, { targetRoot: target, stateDir: state })
  try {
    await sync(c)
    // A user file at the config root and one nested inside an owned skills dir.
    writeTree(target, {
      "private/note.md": "mine, version one",
      "skills/alpha/user-file.txt": "also mine",
    })

    src.version(2)
    const res = await sync(c)
    assert.equal(res.status, "updated")
    assert.equal(readFileSync(join(target, "private/note.md"), "utf8"), "mine, version one")
    assert.equal(readFileSync(join(target, "skills/alpha/user-file.txt"), "utf8"), "also mine")

    const un = await uninstall(c)
    assert.ok(un.removedFiles >= 3)
    // Owned files are gone.
    assert.ok(!existsSync(join(target, "skills/alpha/SKILL.md")))
    assert.ok(!existsSync(join(target, "skills/beta/SKILL.md")))
    // User files remain.
    assert.ok(existsSync(join(target, "private/note.md")))
    assert.ok(existsSync(join(target, "skills/alpha/user-file.txt")))
    // Adapter state is gone.
    assert.ok(!existsSync(join(target, ".pstack-omni")))
  } finally {
    cleanup(src.dir)
    cleanup(target)
  }
})

// ---------------------------------------------------------------- install collisions

// Both pstack-omni and pstack-claude register `pstack-` ids. A target skill or
// agent that exists but is not in this adapter's manifest belongs to another
// install, so sync must stop before writing rather than overwrite or coexist.
test("an unowned skill path is a conflict and nothing is written", async () => {
  const src = new SourceRepo()
  src.version(1)
  const target = tmp()
  const c = cfg(src.dir, { targetRoot: target, stateDir: join(target, ".pstack-omni") })
  try {
    writeTree(target, { "skills/alpha/SKILL.md": "---\nname: alpha\n---\n\n# Someone else's alpha\n" })
    await assert.rejects(
      () => sync(c),
      (err: unknown) => {
        assert.ok(err instanceof SyncConflictError)
        assert.deepEqual(err.conflicts, ["skills/alpha"])
        return true
      },
    )
    // The foreign file is untouched, no sibling skill was written, no manifest.
    assert.ok(readFileSync(join(target, "skills/alpha/SKILL.md"), "utf8").includes("Someone else's alpha"))
    assert.ok(!existsSync(join(target, "skills/beta")))
    assert.ok(!existsSync(join(target, ".pstack-omni/manifest.json")))
  } finally {
    cleanup(src.dir)
    cleanup(target)
  }
})

test("an unowned agent file is a conflict", async () => {
  const src = new SourceRepo()
  src.version(1)
  writeTree(src.dir, PKG_AGENTS)
  gitCommit(src.dir, "agents v1")
  const target = tmp()
  const c = cfg(src.dir, { targetRoot: target, stateDir: join(target, ".pstack-omni") })
  try {
    writeTree(target, { "agents/pstack-omni.md": "another install's delegate\n" })
    await assert.rejects(
      () => sync(c),
      (err: unknown) => {
        assert.ok(err instanceof SyncConflictError)
        assert.deepEqual(err.conflicts, ["agents/pstack-omni.md"])
        return true
      },
    )
    assert.equal(readFileSync(join(target, "agents/pstack-omni.md"), "utf8"), "another install's delegate\n")
    assert.ok(!existsSync(join(target, ".pstack-omni/manifest.json")))
  } finally {
    cleanup(src.dir)
    cleanup(target)
  }
})

test("an unowned skill directory with foreign files is a conflict, not silent coexistence", async () => {
  const src = new SourceRepo()
  src.version(1)
  const target = tmp()
  const c = cfg(src.dir, { targetRoot: target, stateDir: join(target, ".pstack-omni") })
  try {
    // No exact path collision, but populating skills/alpha would share the
    // directory with another install's skill.
    writeTree(target, { "skills/alpha/notes.md": "another install's file\n" })
    await assert.rejects(() => sync(c), /not owned by pstack-omni-opencode/)
    assert.equal(readFileSync(join(target, "skills/alpha/notes.md"), "utf8"), "another install's file\n")
    assert.ok(!existsSync(join(target, "skills/alpha/SKILL.md")))
  } finally {
    cleanup(src.dir)
    cleanup(target)
  }
})

test("owned paths keep updating normally and an unrelated sibling skill is left alone", async () => {
  const src = new SourceRepo()
  src.version(1)
  const target = tmp()
  const c = cfg(src.dir, { targetRoot: target, stateDir: join(target, ".pstack-omni") })
  try {
    writeTree(target, { "skills/mine/SKILL.md": "---\nname: mine\n---\n\n# Mine\n" })
    await sync(c)
    src.version(2)
    const res = await sync(c)
    assert.equal(res.status, "updated")
    assert.ok(readFileSync(join(target, "skills/alpha/SKILL.md"), "utf8").includes("# Alpha v2"))
    assert.equal(readFileSync(join(target, "skills/mine/SKILL.md"), "utf8"), "---\nname: mine\n---\n\n# Mine\n")
  } finally {
    cleanup(src.dir)
    cleanup(target)
  }
})

test("a byte-identical leftover from an interrupted first install is adopted, not rejected", async () => {
  const src = new SourceRepo()
  src.version(1)
  const target = tmp()
  const c = cfg(src.dir, { targetRoot: target, stateDir: join(target, ".pstack-omni") })
  try {
    // A crash after apply but before the manifest leaves our own files with no
    // ownership record. Identical content identifies them as ours.
    writeTree(target, src.skills(1))
    const res = await sync(c)
    assert.equal(res.status, "installed")
    assert.ok(existsSync(join(target, ".pstack-omni/manifest.json")))
  } finally {
    cleanup(src.dir)
    cleanup(target)
  }
})

// ---------------------------------------------------------------- discovery layout

test("installed content lands where OpenCode discovers skills and agents", async () => {
  const src = new SourceRepo()
  src.version(1)
  writeTree(src.dir, PKG_AGENTS)
  gitCommit(src.dir, "agents v1")
  const target = tmp()
  const state = join(target, ".pstack-omni")
  const c = cfg(src.dir, { targetRoot: target, stateDir: state })
  try {
    await sync(c)
    // A skill is a <config-root>/skills/<skill>/SKILL.md directory.
    assert.ok(existsSync(join(target, "skills/alpha/SKILL.md")))
    assert.ok(existsSync(join(target, "skills/beta/SKILL.md")))
    // The agent file is under agents/.
    assert.ok(existsSync(join(target, "agents/pstack-omni.md")))
    // The state dir is hidden and holds no SKILL.md, so it is not scanned.
    const stateFiles = readdirSync(state)
    assert.equal(stateFiles.includes("SKILL.md"), false)
  } finally {
    cleanup(src.dir)
    cleanup(target)
  }
})