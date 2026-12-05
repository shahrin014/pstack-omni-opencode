import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs"
import { join, dirname, resolve, sep } from "node:path"
import { ensureSource, fetchSource, resolveRef, exportSubdirs, presentSubdirs } from "./git.ts"
import { loadManifest, saveManifest, type Manifest } from "./manifest.ts"

export interface SyncConfig {
  sourceUrl: string
  ref: string
  /** Which installation scope this sync targets; project and global keep separate state. */
  scope: "project" | "global"
  /**
   * The OpenCode config directory the sync populates: <project>/.opencode for
   * project scope, ~/.config/opencode for global scope. Subdirectories such as
   * `skills/` and `agents/` are laid out under it.
   */
  targetRoot: string
  /** Adapter-owned state directory, normally <targetRoot>/.pstack-omni. */
  stateDir: string
  /** Source subdirectories to sync, each laid out under the target root. */
  syncSubdirs: string[]
}

export interface SyncResult {
  status: "installed" | "updated" | "up-to-date"
  scope: string
  ref: string
  refType: string
  from: string | null
  to: string
  added: string[]
  updated: string[]
  removed: string[]
}

export interface UninstallResult {
  scope: string
  removedFiles: number
  pruned: string[]
  stateRemoved: boolean
}

const SKILL_STATE_DIR = ".pstack-omni"
const LEGACY_STATE_DIR = ".pstack-slim"

/**
 * The default state directory for a scope. An install from before the rename
 * keeps its manifest and clone: when `.pstack-omni` is absent and the legacy
 * `.pstack-slim` exists, move it so the next sync upgrades the same files
 * instead of orphaning them.
 */
export function defaultStateDir(targetRoot: string): string {
  const next = join(targetRoot, SKILL_STATE_DIR)
  const legacy = join(targetRoot, LEGACY_STATE_DIR)
  if (!existsSync(next) && existsSync(legacy)) {
    try {
      renameSync(legacy, next)
    } catch {
      /* leave the legacy dir; the next sync installs fresh */
    }
  }
  return next
}

/** Recursively list file paths relative to root, depth-limited like OpenCode discovery. */
function listFiles(root: string, base = "", depth = 0): string[] {
  const out: string[] = []
  if (depth > 6) return out
  let entries: string[] = []
  try {
    entries = readdirSync(root)
  } catch {
    return out
  }
  for (const name of entries) {
    const rel = base ? `${base}/${name}` : name
    const full = join(root, name)
    let isDir = false
    try {
      isDir = statSync(full).isDirectory()
    } catch {
      continue
    }
    if (isDir) out.push(...listFiles(full, rel, depth + 1))
    else out.push(rel)
  }
  return out.sort()
}

function isEmptyTree(dir: string): boolean {
  return listFiles(dir).length === 0
}

/**
 * Remove the now-empty directories above a removed file, stopping at root.
 * Only directories with no files anywhere beneath them are removed, so user
 * files, unrelated skills, and the target root itself are never touched.
 */
function pruneEmptyParents(root: string, rel: string): void {
  let dir = dirname(join(root, rel))
  const stop = resolve(root)
  while (dir.startsWith(stop + sep) && existsSync(dir) && isEmptyTree(dir)) {
    rmSync(dir, { recursive: true, force: true })
    dir = dirname(dir)
  }
}

/** Stage a source commit into stateDir/staging/<commit> and report the desired file set. */
function stageCommit(
  cfg: SyncConfig,
  src: string,
  commit: string,
): { stageDir: string; desired: string[]; sourceMap: Map<string, string>; hasSkill: boolean } {
  const stageDir = join(cfg.stateDir, "staging", commit)
  // A clean slate makes resyncs and interrupted-update recovery simple: any
  // orphaned staging trees from a prior crash are discarded.
  rmSync(join(cfg.stateDir, "staging"), { recursive: true, force: true })

  // Only export subdirectories that exist at this commit; `git archive` aborts
  // if any requested pathspec is missing.
  const exportSubs = presentSubdirs(src, commit, cfg.syncSubdirs)
  if (exportSubs.length === 0) {
    throw new Error(
      `source ref ${commit} has no configured subdirectories ${JSON.stringify(cfg.syncSubdirs)}`,
    )
  }
  exportSubdirs(src, commit, exportSubs, stageDir)

  const desired: string[] = []
  const sourceMap = new Map<string, string>()
  let hasSkill = false
  let anyPresent = false

  for (const sub of exportSubs) {
    const subDir = join(stageDir, sub)
    if (!existsSync(subDir)) continue
    anyPresent = true
    for (const rel of listFiles(subDir)) {
      if (rel.split(/[\\/]/).pop() === "SKILL.md") hasSkill = true
      const key = `${sub}/${rel}`
      desired.push(key)
      sourceMap.set(key, join(subDir, rel))
    }
  }

  if (!anyPresent || !hasSkill) {
    throw new Error(
      `source ref ${commit} has no synced skills or agents: expected at least one of ${JSON.stringify(cfg.syncSubdirs)} to contain a SKILL.md`,
    )
  }

  desired.sort()
  return { stageDir, desired, sourceMap, hasSkill }
}

function topDirs(files: string[]): string[] {
  return [...new Set(files.map((f) => f.split("/")[0]))].sort()
}

function applyChanges(cfg: SyncConfig, prev: Manifest | null, staged: { desired: string[]; sourceMap: Map<string, string> }): SyncResult {
  const { desired, sourceMap } = staged
  const prevSet = new Set(prev?.files ?? [])
  const desiredSet = new Set(desired)

  const added = desired.filter((f) => !prevSet.has(f))
  const updated = desired.filter((f) => prevSet.has(f))
  const removed = (prev?.files ?? []).filter((f) => !desiredSet.has(f))

  mkdirSync(cfg.targetRoot, { recursive: true })

  for (const rel of added) {
    const dest = join(cfg.targetRoot, rel)
    mkdirSync(dirname(dest), { recursive: true })
    cpSync(sourceMap.get(rel)!, dest)
  }
  for (const rel of updated) {
    const dest = join(cfg.targetRoot, rel)
    mkdirSync(dirname(dest), { recursive: true })
    cpSync(sourceMap.get(rel)!, dest)
  }
  for (const rel of removed) {
    rmSync(join(cfg.targetRoot, rel), { force: true })
    pruneEmptyParents(cfg.targetRoot, rel)
  }
  // Prune owned dirs that are no longer installed and now empty, so removed skills
  // disappear without touching unrelated or user-authored files.
  const newDirs = new Set(topDirs(desired))
  for (const d of prev?.dirs ?? []) {
    if (!newDirs.has(d)) {
      const full = join(cfg.targetRoot, d)
      if (existsSync(full) && isEmptyTree(full)) rmSync(full, { recursive: true, force: true })
    }
  }

  return {
    status: "up-to-date",
    scope: cfg.scope,
    ref: cfg.ref,
    refType: "",
    from: prev?.resolvedCommit ?? null,
    to: "",
    added,
    updated,
    removed,
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function acquireLock(stateDir: string): Promise<() => void> {
  mkdirSync(stateDir, { recursive: true })
  const lock = join(stateDir, "lock")
  const deadline = Date.now() + 15000
  for (;;) {
    try {
      mkdirSync(lock)
      return () => {
        try {
          rmSync(lock, { recursive: true, force: true })
        } catch {
          /* ignore */
        }
      }
    } catch (e) {
      const err = e as { code?: string }
      if (err && err.code !== "EEXIST") throw e
      try {
        if (Date.now() - statSync(lock).mtimeMs > 120_000) {
          rmSync(lock, { recursive: true, force: true })
          continue
        }
      } catch {
        /* lock vanished; retry */
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for sync lock ${lock}`)
      await sleep(200)
    }
  }
}

/**
 * Synchronize the pstack-omni skills into the target skills root. Safe to run
 * repeatedly, from a crash, or after an interrupted update.
 */
export async function sync(cfg: SyncConfig): Promise<SyncResult> {
  const release = await acquireLock(cfg.stateDir)
  try {
    return await doSync(cfg)
  } finally {
    release()
  }
}

async function doSync(cfg: SyncConfig): Promise<SyncResult> {
  const prev = loadManifest(cfg.stateDir)

  // Pinned refs (tag or full commit) never move: reuse the recorded commit and
  // skip the network so a tag/commit pin cannot drift.
  const pinned = prev && (prev.refType === "tag" || prev.refType === "commit") && prev.ref === cfg.ref
  let resolved = pinned
    ? { refType: prev.refType as "tag" | "commit", commit: prev.resolvedCommit, fullRef: prev.fullRef ?? "" }
    : null

  const src = ensureSource(cfg.stateDir, cfg.sourceUrl)
  if (!pinned) {
    fetchSource(src)
    resolved = resolveRef(src, cfg.ref)
  }

  const commit = resolved.commit

  // Idempotence: nothing to do when the manifest already points at the ref head
  // this run would install.
  if (prev && prev.resolvedCommit === commit && prev.ref === cfg.ref) {
    return {
      status: "up-to-date",
      scope: cfg.scope,
      ref: cfg.ref,
      refType: resolved.refType,
      from: prev.resolvedCommit,
      to: commit,
      added: [],
      updated: [],
      removed: [],
    }
  }

  const staged = stageCommit(cfg, src, commit)
  const result = applyChanges(cfg, prev, staged)
  result.refType = resolved.refType
  result.to = commit
  result.status = !prev
    ? "installed"
    : result.added.length || result.removed.length || prev.resolvedCommit !== commit
      ? "updated"
      : "up-to-date"

  const manifest: Manifest = {
    version: 1,
    sourceUrl: cfg.sourceUrl,
    ref: cfg.ref,
    refType: resolved.refType,
    resolvedCommit: commit,
    updatedAt: new Date().toISOString(),
    files: staged.desired,
    dirs: topDirs(staged.desired),
  }
  saveManifest(cfg.stateDir, manifest)

  return result
}

/**
 * Remove only the files the adapter owns. User-authored files (any file not
 * listed in the manifest) are left alone; directories that become empty are
 * pruned. The adapter's own state directory is removed.
 */
export async function uninstall(cfg: SyncConfig): Promise<UninstallResult> {
  const prev = loadManifest(cfg.stateDir)
  const pruned: string[] = []
  if (prev) {
    for (const rel of prev.files) {
      rmSync(join(cfg.targetRoot, rel), { force: true })
      pruneEmptyParents(cfg.targetRoot, rel)
    }
    for (const d of prev.dirs) {
      const full = join(cfg.targetRoot, d)
      if (existsSync(full) && isEmptyTree(full)) {
        rmSync(full, { recursive: true, force: true })
        pruned.push(d)
      }
    }
  }
  let stateRemoved = false
  try {
    rmSync(cfg.stateDir, { recursive: true, force: true })
    stateRemoved = true
  } catch {
    /* ignore */
  }
  return {
    scope: cfg.scope,
    removedFiles: prev?.files.length ?? 0,
    pruned,
    stateRemoved,
  }
}