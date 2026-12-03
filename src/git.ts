import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export type RefType = "branch" | "tag" | "commit"

export interface ResolvedRef {
  refType: RefType
  commit: string
  fullRef: string
}

function run(cwd: string, args: string[], allowFail = false): { stdout: string; code: number } {
  try {
    const stdout = execFileSync(
      "git",
      ["-c", "advice.detachedHead=false", "--no-pager", ...args],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    )
    return { stdout: stdout.trim(), code: 0 }
  } catch (e) {
    const err = e as { stdout?: Buffer; stderr?: Buffer; status?: number }
    if (allowFail) return { stdout: (err.stdout ?? "").toString().trim(), code: err.status ?? 1 }
    const msg = (err.stderr ?? err.stdout ?? "").toString().trim()
    throw new Error(`git ${args[0]} failed: ${msg}`)
  }
}

/** Clone the source repository into stateDir/src on first use. */
export function ensureSource(stateDir: string, sourceUrl: string): string {
  const src = join(stateDir, "src")
  if (!existsSync(join(src, ".git"))) {
    mkdirSync(stateDir, { recursive: true })
    rmSync(src, { recursive: true, force: true })
    run(stateDir, ["clone", "--no-checkout", sourceUrl, "src"])
  }
  return src
}

/** Update the source clone's refs from the remote. */
export function fetchSource(src: string): void {
  run(src, ["fetch", "origin", "--prune", "--tags", "--force"])
}

const FULL_COMMIT = /^[0-9a-f]{40}$/
const LOOKS_LIKE_SHA = /^[0-9a-f]{4,40}$/

/** Resolve a user-supplied ref to a concrete commit and its ref type. */
export function resolveRef(src: string, ref: string): ResolvedRef {
  if (FULL_COMMIT.test(ref)) {
    const r = run(src, ["rev-parse", "--verify", `${ref}^{commit}`], true)
    if (r.code === 0) return { refType: "commit", commit: r.stdout, fullRef: ref }
    throw new Error(`cannot resolve source ref: ${ref}`)
  }

  if (LOOKS_LIKE_SHA.test(ref)) {
    const r = run(src, ["rev-parse", "--verify", `${ref}^{commit}`], true)
    if (r.code === 0) return { refType: "commit", commit: r.stdout, fullRef: ref }
  }

  // Tags are pinned. Prefer them over a branch of the same name.
  let r = run(src, ["rev-parse", "--verify", `refs/tags/${ref}^{commit}`], true)
  if (r.code === 0) return { refType: "tag", commit: r.stdout, fullRef: `refs/tags/${ref}` }

  // Branches are moving. Prefer the remote-tracking ref, which fetch keeps current.
  r = run(src, ["rev-parse", "--verify", `refs/remotes/origin/${ref}^{commit}`], true)
  if (r.code === 0) return { refType: "branch", commit: r.stdout, fullRef: `refs/remotes/origin/${ref}` }
  r = run(src, ["rev-parse", "--verify", `refs/heads/${ref}^{commit}`], true)
  if (r.code === 0) return { refType: "branch", commit: r.stdout, fullRef: `refs/heads/${ref}` }

  throw new Error(`cannot resolve source ref: ${ref}`)
}

/**
 * Return the subset of `subdirs` that exist in the tree at `commit`, so an
 * archive never asks git for a missing pathspec (which aborts the whole call).
 */
export function presentSubdirs(src: string, commit: string, subdirs: string[]): string[] {
  const r = run(src, ["ls-tree", "-d", "--name-only", commit], true)
  if (r.code !== 0) return []
  const dirs = new Set(r.stdout.split(/\n/).filter(Boolean))
  return subdirs.filter((s) => dirs.has(s))
}

/**
 * Export the given paths at `commit` into destDir using `git archive`.
 * The archive lays each path out under its name (e.g. `skills/...`).
 */
export function exportSubdirs(src: string, commit: string, subdirs: string[], destDir: string): void {
  mkdirSync(destDir, { recursive: true })
  const tar = execFileSync("git", ["--no-pager", "archive", "--format=tar", commit, ...subdirs], {
    cwd: src,
    maxBuffer: 512 * 1024 * 1024,
  })
  const tarPath = join(destDir, ".stage.tar")
  writeFileSync(tarPath, tar)
  try {
    execFileSync("tar", ["-xf", tarPath, "-C", destDir], { stdio: "ignore" })
  } finally {
    rmSync(tarPath, { force: true })
  }
}