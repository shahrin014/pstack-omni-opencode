import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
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

/**
 * A sync was refused because a target skill or agent already exists and this
 * adapter does not own it. Another installer (such as pstack-claude) can
 * register the same `pstack-` ids in the same config directory; overwriting it
 * or coexisting silently would leave two installs fighting over one path.
 */
export class SyncConflictError extends Error {
  /** The target paths (a skill directory or an agent file) that are not owned. */
  readonly conflicts: string[]

  constructor(conflicts: string[]) {
    super(
      `refusing to sync, target path${conflicts.length === 1 ? "" : "s"} already present but not owned by pstack-omni-opencode: ` +
        `${conflicts.join(", ")}. Another install may register the same ids; remove it or point this adapter at a different target.`,
    )
    this.name = "SyncConflictError"
    this.conflicts = conflicts
  }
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

/**
 * The install unit a file belongs to: a skill is the whole `<sub>/<name>`
 * directory (`skills/pstack-mode`), while a flat file such as
 * `agents/pstack-omni.md` is its own unit.
 */
function unitOf(rel: string, syncSubdirs: string[]): string {
  const [sub, ...rest] = rel.split("/")
  if (syncSubdirs.includes(sub) && rest.length > 1) return `${sub}/${rest[0]}`
  return rel
}

/** Whether the manifest already owns this path or anything beneath it. */
function ownsPath(owned: Set<string>, unit: string): boolean {
  if (owned.has(unit)) return true
  const prefix = `${unit}/`
  for (const file of owned) if (file.startsWith(prefix)) return true
  return false
}

function sameFileContent(a: string, b: string): boolean {
  try {
    if (statSync(a).size !== statSync(b).size) return false
    return readFileSync(a).equals(readFileSync(b))
  } catch {
    return false
  }
}

/**
 * Paths this sync would write that already exist but are not in the manifest.
 *
 * Owned paths are skipped so normal updates and user files inside an owned
 * skill directory keep working. An unowned path is allowed only when every
 * file already present is byte-identical to the staged source: that is the
 * leftover of an interrupted first install, which the next run should adopt
 * rather than reject. Anything else is another install's content.
 */
function findConflicts(
  cfg: SyncConfig,
  prev: Manifest | null,
  staged: { desired: string[]; sourceMap: Map<string, string> },
): string[] {
  const owned = new Set(prev?.files ?? [])
  const units = new Map<string, string[]>()
  for (const rel of staged.desired) {
    const unit = unitOf(rel, cfg.syncSubdirs)
    const rels = units.get(unit) ?? []
    rels.push(rel)
    units.set(unit, rels)
  }

  const conflicts: string[] = []
  for (const [unit, rels] of units) {
    const full = join(cfg.targetRoot, unit)
    if (!existsSync(full) || ownsPath(owned, unit)) continue

    let isDir = false
    try {
      isDir = statSync(full).isDirectory()
    } catch {
      continue
    }

    if (!isDir) {
      const source = staged.sourceMap.get(rels[0])
      if (!source || !sameFileContent(full, source)) conflicts.push(unit)
      continue
    }

    const leftover = listFiles(full).every((sub) => {
      const rel = `${unit}/${sub}`
      const source = staged.sourceMap.get(rel)
      return source !== undefined && sameFileContent(join(full, sub), source)
    })
    if (!leftover) conflicts.push(unit)
  }
  return conflicts.sort()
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

  // Refuse before writing anything when a target skill or agent is present but
  // not ours. This is the pstack-claude collision guard: both projects register
  // `pstack-` ids, so an unowned path means a second install, not an upgrade.
  const conflicts = findConflicts(cfg, prev, staged)
  if (conflicts.length > 0) throw new SyncConflictError(conflicts)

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