import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  createIsolatedWorktree,
  finalizeIsolatedWorktree,
  resolveDefaultBranch
} from "../src/chat/worktreeIsolation.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function git(cwd: string, args: ReadonlyArray<string>): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  }).trim()
}

function configureGitIdentity(cwd: string): void {
  git(cwd, ["config", "user.name", "Test User"])
  git(cwd, ["config", "user.email", "test@example.com"])
}

function setupOriginAndLaggingClone(defaultBranch = "main"): {
  readonly bareDir: string
  readonly cloneDir: string
  readonly c1: string
  readonly c2: string
} {
  const root = makeTempDir("psionic-wt-origin-test-")
  const bareDir = path.join(root, "origin.git")
  const seedDir = path.join(root, "seed")
  const cloneDir = path.join(root, "work")

  git(root, ["init", "--bare", "--initial-branch", defaultBranch, bareDir])
  git(root, ["clone", bareDir, seedDir])
  configureGitIdentity(seedDir)
  git(seedDir, ["checkout", "-B", defaultBranch])
  fs.writeFileSync(path.join(seedDir, "README.md"), "v1\n", "utf8")
  git(seedDir, ["add", "README.md"])
  git(seedDir, ["commit", "-m", "c1: initial"])
  const c1 = git(seedDir, ["rev-parse", "HEAD"])
  git(seedDir, ["push", "-u", "origin", defaultBranch])

  // Clone into work directory while origin is at C1
  git(root, ["clone", bareDir, cloneDir])
  configureGitIdentity(cloneDir)
  git(cloneDir, ["remote", "set-head", "origin", defaultBranch])

  // Advance origin to C2 from seedDir so cloneDir's local HEAD lags origin/<defaultBranch>
  fs.writeFileSync(path.join(seedDir, "remote-only.txt"), "from origin\n", "utf8")
  git(seedDir, ["add", "remote-only.txt"])
  git(seedDir, ["commit", "-m", "c2: ahead on origin"])
  const c2 = git(seedDir, ["rev-parse", "HEAD"])
  git(seedDir, ["push", "origin", defaultBranch])

  return { bareDir, cloneDir, c1, c2 }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("worktreeIsolation base ref & branch handling (#14867)", () => {
  it("bases isolated worktree on origin/main (ahead of lagging local HEAD), surfaces base ref in notice, and cleans up unused branch", () => {
    const { cloneDir, c1, c2 } = setupOriginAndLaggingClone("main")
    expect(git(cloneDir, ["rev-parse", "HEAD"])).toBe(c1)

    const created = createIsolatedWorktree({
      parentCwd: cloneDir,
      subagentId: "worker-ahead"
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return

    const wt = created.worktree
    expect(wt.baseRef).toBe("origin/main")
    expect(wt.baseCommit).toBe(c2)
    expect(wt.baseHead).toBe(c2)
    expect(wt.branchName).toMatch(/^worktree-worker-ahead-/)

    // Worktree is on the named branch at C2 (not detached, not lagging C1)
    expect(git(wt.worktreePath, ["rev-parse", "HEAD"])).toBe(c2)
    expect(git(wt.worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe(wt.branchName)
    expect(fs.readFileSync(path.join(wt.worktreePath, "remote-only.txt"), "utf8")).toBe(
      "from origin\n"
    )

    // Main checkout local HEAD is untouched
    expect(git(cloneDir, ["rev-parse", "HEAD"])).toBe(c1)
    expect(fs.existsSync(path.join(cloneDir, "remote-only.txt"))).toBe(false)

    // <worktree_notice> surfaces baseRef, short SHA, branchName, and no-reset guidance
    expect(wt.worktreeNotice).toContain("<worktree_notice>")
    expect(wt.worktreeNotice).toContain(`Worktree branch: ${wt.branchName}`)
    expect(wt.worktreeNotice).toContain(`Base ref: origin/main (${c2.slice(0, 10)})`)
    expect(wt.worktreeNotice).toContain("do NOT run `git reset --hard`")

    // Finalizing an unchanged worktree removes both directory and temporary branch
    const finalized = finalizeIsolatedWorktree(wt)
    expect(finalized.changed).toBe(false)
    expect(finalized.removed).toBe(true)
    expect(fs.existsSync(wt.worktreePath)).toBe(false)
    expect(() =>
      git(cloneDir, ["show-ref", "--verify", "--quiet", `refs/heads/${wt.branchName}`])
    ).toThrow()
  })

  it("leaves a dirty main checkout untouched while creating a clean worktree at origin/main, and preserves branch on commit", () => {
    const { cloneDir, c1, c2 } = setupOriginAndLaggingClone("main")

    // Dirty the main checkout (unstaged, staged, and untracked changes)
    fs.writeFileSync(path.join(cloneDir, "README.md"), "dirty-unstaged\n", "utf8")
    fs.writeFileSync(path.join(cloneDir, "staged.txt"), "dirty-staged\n", "utf8")
    git(cloneDir, ["add", "staged.txt"])
    fs.writeFileSync(path.join(cloneDir, "untracked.txt"), "dirty-untracked\n", "utf8")

    const created = createIsolatedWorktree({
      parentCwd: cloneDir,
      subagentId: "worker-dirty-main"
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return

    const wt = created.worktree
    // Worktree starts completely clean at C2
    expect(git(wt.worktreePath, ["rev-parse", "HEAD"])).toBe(c2)
    expect(git(wt.worktreePath, ["status", "--porcelain"])).toBe("")

    // Main checkout remains at C1 with all uncommitted changes preserved
    expect(git(cloneDir, ["rev-parse", "HEAD"])).toBe(c1)
    expect(fs.readFileSync(path.join(cloneDir, "README.md"), "utf8")).toBe("dirty-unstaged\n")
    expect(fs.readFileSync(path.join(cloneDir, "staged.txt"), "utf8")).toBe("dirty-staged\n")
    expect(fs.readFileSync(path.join(cloneDir, "untracked.txt"), "utf8")).toBe("dirty-untracked\n")

    // Commit a change inside the worktree and verify finalize preserves it
    fs.writeFileSync(path.join(wt.worktreePath, "feature.txt"), "new feature\n", "utf8")
    git(wt.worktreePath, ["add", "feature.txt"])
    git(wt.worktreePath, ["commit", "-m", "feat: add feature"])
    const c3 = git(wt.worktreePath, ["rev-parse", "HEAD"])

    const finalized = finalizeIsolatedWorktree(wt)
    expect(finalized.changed).toBe(true)
    expect(finalized.removed).toBe(false)
    expect(finalized.headSha).toBe(c3)
    expect(finalized.branchLabel).toBe(wt.branchName)
    expect(finalized.diffSummary).toContain("feat: add feature")

    // Cleanup preserved worktree & branch after assertions
    git(cloneDir, ["worktree", "remove", "--force", wt.worktreePath])
    git(cloneDir, ["branch", "-D", wt.branchName])
    fs.rmSync(wt.tempBaseDir, { recursive: true, force: true })
  })

  it("uses existing local origin/main when remote is unreachable (offline fallback)", () => {
    const { cloneDir, c1, c2 } = setupOriginAndLaggingClone("main")
    // Fetch once while reachable, then break origin URL to simulate offline
    git(cloneDir, ["fetch", "origin", "main"])
    git(cloneDir, ["remote", "set-url", "origin", "file:///nonexistent/offline-origin.git"])
    expect(git(cloneDir, ["rev-parse", "HEAD"])).toBe(c1)

    const created = createIsolatedWorktree({
      parentCwd: cloneDir,
      subagentId: "worker-offline",
      fetchTimeoutMs: 2_000
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return

    const wt = created.worktree
    expect(wt.baseRef).toBe("origin/main")
    expect(wt.baseCommit).toBe(c2)
    expect(git(wt.worktreePath, ["rev-parse", "HEAD"])).toBe(c2)

    const finalized = finalizeIsolatedWorktree(wt)
    expect(finalized.removed).toBe(true)
  })

  it("falls back cleanly to local HEAD when repository has no origin remote", () => {
    const repoDir = makeTempDir("psionic-wt-no-remote-")
    git(repoDir, ["init", "--initial-branch", "main"])
    configureGitIdentity(repoDir)
    fs.writeFileSync(path.join(repoDir, "file.txt"), "local only\n", "utf8")
    git(repoDir, ["add", "file.txt"])
    git(repoDir, ["commit", "-m", "initial local commit"])
    const c1 = git(repoDir, ["rev-parse", "HEAD"])

    const created = createIsolatedWorktree({
      parentCwd: repoDir,
      subagentId: "worker-local-only"
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return

    const wt = created.worktree
    expect(wt.baseRef).toBe("HEAD")
    expect(wt.baseCommit).toBe(c1)
    expect(git(wt.worktreePath, ["rev-parse", "HEAD"])).toBe(c1)
    expect(git(wt.worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe(wt.branchName)
    expect(wt.worktreeNotice).toContain(`Base ref: HEAD (${c1.slice(0, 10)})`)

    const finalized = finalizeIsolatedWorktree(wt)
    expect(finalized.changed).toBe(false)
    expect(finalized.removed).toBe(true)
    expect(() =>
      git(repoDir, ["show-ref", "--verify", "--quiet", `refs/heads/${wt.branchName}`])
    ).toThrow()
  })

  it("resolves non-main default branch (master) via origin/HEAD", () => {
    const { cloneDir, c2 } = setupOriginAndLaggingClone("master")
    expect(resolveDefaultBranch(cloneDir)).toBe("master")

    const created = createIsolatedWorktree({
      parentCwd: cloneDir,
      subagentId: "worker-master"
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return

    const wt = created.worktree
    expect(wt.baseRef).toBe("origin/master")
    expect(wt.baseCommit).toBe(c2)
    expect(git(wt.worktreePath, ["rev-parse", "HEAD"])).toBe(c2)

    const finalized = finalizeIsolatedWorktree(wt)
    expect(finalized.removed).toBe(true)
  })
})
