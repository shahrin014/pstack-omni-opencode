import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

// Manifest records what the adapter owns and which source ref it synchronized.
export type RefType = "branch" | "tag" | "commit"

export interface Manifest {
  version: 1
  sourceUrl: string
  ref: string
  refType: RefType
  resolvedCommit: string
  updatedAt: string
  /** Files owned by the adapter, relative to the target skills root. */
  files: string[]
  /** Owned top-level directories under the target skills root. */
  dirs: string[]
}

const MANIFEST_VERSION = 1

export function manifestPath(stateDir: string): string {
  return join(stateDir, "manifest.json")
}

export function loadManifest(stateDir: string): Manifest | null {
  const p = manifestPath(stateDir)
  if (!existsSync(p)) return null
  try {
    const m = JSON.parse(readFileSync(p, "utf8")) as Manifest
    if (m && m.version === MANIFEST_VERSION && Array.isArray(m.files)) return m
  } catch {
    // corrupted manifest falls through to null; a fresh sync rebuilds it
  }
  return null
}

export function saveManifest(stateDir: string, m: Manifest): void {
  mkdirSync(stateDir, { recursive: true })
  writeFileSync(manifestPath(stateDir), JSON.stringify(m, null, 2) + "\n")
}