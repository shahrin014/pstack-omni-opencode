import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export function tmp(base = "pstack-omni-test-"): string {
  return mkdtempSync(join(tmpdir(), base))
}

export function cleanup(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}

export function git(dir: string, args: string[], capture = true): string {
  const res = execFileSync("git", ["--no-pager", ...args], {
    cwd: dir,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "ignore",
  })
  return res?.trim() ?? ""
}

export type Files = Record<string, string>

export function writeTree(root: string, files: Files): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel)
    mkdirSync(join(root, rel.split("/").slice(0, -1).join("/")), { recursive: true })
    mkdirSync(join(root, rel.split("/")[0]), { recursive: true })
    writeFileSync(full, content)
  }
}

/** A fake pstack-omni source repo built at a versioned skill tree. */
export class SourceRepo {
  dir: string

  constructor() {
    this.dir = tmp("pstack-omni-src-")
    git(this.dir, ["init", "-q", "-b", "main"])
    git(this.dir, ["config", "user.email", "test@example.com"])
    git(this.dir, ["config", "user.name", "T"])
    git(this.dir, ["config", "commit.gpgsign", "false"])
  }

  skills(version: number): Files {
    return {
      "skills/alpha/SKILL.md": `---\nname: alpha\ndescription: alpha skill\n---\n\n# Alpha v${version}\n`,
      "skills/alpha/brand.txt": `brand-v${version}\n`,
      "skills/beta/SKILL.md": `---\nname: beta\ndescription: beta skill\n---\n\n# Beta\n`,
    }
  }

  /** Write the v<version> tree and commit on main, optionally tagging it. */
  version(version: number, opts: { tag?: string } = {}): string {
    writeTree(this.dir, this.skills(version))
    git(this.dir, ["add", "-A"])
    git(this.dir, ["commit", "-q", "-m", `skills v${version}`])
    const sha = git(this.dir, ["rev-parse", "HEAD"])
    if (opts.tag) git(this.dir, ["tag", opts.tag, sha])
    return sha
  }

  emptyCommit(msg = "no skills here"): string {
    rmSync(join(this.dir, "skills"), { recursive: true, force: true })
    writeTree(this.dir, { "skills/blank/README.md": "nothing to see" })
    git(this.dir, ["add", "-A"])
    git(this.dir, ["commit", "-q", "-m", msg])
    return git(this.dir, ["rev-parse", "HEAD"])
  }

  sha(): string {
    return git(this.dir, ["rev-parse", "HEAD"])
  }

  tag(name: string, commit?: string): void {
    git(this.dir, ["tag", name, commit ?? this.sha()])
  }
}