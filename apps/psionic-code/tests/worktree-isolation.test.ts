import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  allocateUniqueWorktreeBranch,
  cloneOptInWorktreeCaches,
  createIsolatedWorktree,
  finalizeIsolatedWorktree,
  listCheckedOutWorktreeBranches
} from "../src/chat/worktreeIsolation.ts"
import { MainSessionWorktreeManager } from "../src/tools/worktreeTools.ts"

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
    timeout: 15_000,
    stdio: ["ignore", "pipe", "pipe"]
  }).trim()
}

function makeTempGitRepo(): string {
  const repoDir = makeTempDir("omp07-wt-repo-")
  git(repoDir, ["init", "--initial-branch", "main"])
  git(repoDir, ["config", "user.name", "OMP07 Test"])
  git(repoDir, ["config", "user.email", "omp07@openagents.test"])
  fs.writeFileSync(path.join(repoDir, "README.md"), "# OMP-07\n", "utf8")
  git(repoDir, ["add", "README.md"])
  git(repoDir, ["commit", "-m", "initial"])
  return fs.realpathSync.native(repoDir)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("OMP-07 — Collision-free parallel Git worktree isolation & APFS cache cloning (#14890)", () => {
  it("spawns 8 concurrent subagent worktrees sharing identical task/branch slugs with zero collisions", async () => {
    const repoDir = makeTempGitRepo()
    // Pre-create a colliding branch checked out in an existing worktree to reproduce `tb-14741-readimage`
    const existingWtBase = makeTempDir("omp07-existing-wt-")
    const existingWtPath = path.join(existingWtBase, "preexisting")
    git(repoDir, ["worktree", "add", "-b", "tb-14741-readimage", existingWtPath, "HEAD"])

    const checkedOutBefore = listCheckedOutWorktreeBranches(repoDir)
    expect(checkedOutBefore.has("tb-14741-readimage")).toBe(true)

    const allocated = allocateUniqueWorktreeBranch(repoDir, "tb-14741-readimage")
    expect(allocated.collided).toBe(true)
    expect(allocated.branchName).not.toBe("tb-14741-readimage")

    // Launch 8 concurrent isolated worktrees with the exact same subagentId + preferredBranchName
    const createdResults = await Promise.all(
      Array.from({ length: 8 }, () =>
        Promise.resolve().then(() =>
          createIsolatedWorktree({
            parentCwd: repoDir,
            subagentId: "tb-14741-readimage",
            preferredBranchName: "tb-14741-readimage",
            skipFetch: true
          })
        )
      )
    )

    const branches = new Set<string>()
    const paths = new Set<string>()
    for (const res of createdResults) {
      expect(res.ok).toBe(true)
      if (!res.ok) continue
      branches.add(res.worktree.branchName)
      paths.add(res.worktree.worktreePath)
      expect(res.worktree.worktreeNotice).toContain(`Worktree branch: ${res.worktree.branchName}`)
      expect(res.worktree.worktreeNotice).toContain(
        `Stay on your pre-assigned unique branch "${res.worktree.branchName}"`
      )
      expect(res.worktree.worktreeNotice).toContain("git status --porcelain")
    }

    expect(branches.size).toBe(8)
    expect(paths.size).toBe(8)

    for (const res of createdResults) {
      if (res.ok) {
        const fin = finalizeIsolatedWorktree(res.worktree)
        expect(fin.removed).toBe(true)
      }
    }
    git(repoDir, ["worktree", "remove", "--force", existingWtPath])
  })

  it("allocates collision-free branches across 5 concurrent MainSessionWorktreeManager.enter calls sharing the same explicit branch slug", () => {
    const repoDir = makeTempGitRepo()
    const wtBaseDir = makeTempDir("omp07-mgr-wt-")
    const managers = Array.from(
      { length: 5 },
      () => new MainSessionWorktreeManager({ initialCwd: repoDir, worktreesBaseDir: wtBaseDir })
    )

    const results = managers.map((m) =>
      m.enter({ name: "tb-14741-readimage", branch: "tb-14741-readimage" })
    )

    const assignedBranches = new Set<string>()
    for (const r of results) {
      expect(r.ok).toBe(true)
      if (!r.ok) continue
      expect(r.worktree.branchName).toBeDefined()
      assignedBranches.add(r.worktree.branchName!)
    }
    expect(assignedBranches.size).toBe(5)

    for (const m of managers) {
      const ex = m.exit({ action: "remove", force: true })
      expect(ex.ok).toBe(true)
    }
  })

  it("clones opt-in build caches via APFS CoW on macOS and falls back cleanly on non-APFS errors while rejecting path traversal", () => {
    const repoDir = makeTempGitRepo()
    const cacheBinDir = path.join(repoDir, "vendor", "coax", "coax", "bin")
    fs.mkdirSync(cacheBinDir, { recursive: true })
    fs.writeFileSync(path.join(cacheBinDir, "coax"), "#!/bin/sh\necho coax-ok\n", { mode: 0o755 })

    const created = createIsolatedWorktree({
      parentCwd: repoDir,
      subagentId: "cache-clone-worker",
      cloneCachePaths: ["vendor/coax/coax/bin", "../outside-escape", ".git/config"],
      skipFetch: true
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return

    const clonedBin = path.join(created.worktree.worktreePath, "vendor", "coax", "coax", "bin", "coax")
    expect(fs.existsSync(clonedBin)).toBe(true)
    expect(fs.readFileSync(clonedBin, "utf8")).toContain("coax-ok")

    const receipts = created.worktree.clonedCaches ?? []
    expect(receipts[0]?.ok).toBe(true)
    if (process.platform === "darwin") {
      expect(["apfs_cow", "copy"]).toContain(receipts[0]?.method)
    }
    expect(receipts[1]?.ok).toBe(false)
    expect(receipts[2]?.ok).toBe(false)

    // Verify graceful fallback to copy when APFS `cp -c` throws ENOTSUP
    const fallbackDestWt = makeTempDir("omp07-non-apfs-wt-")
    const fallbackReceipts = cloneOptInWorktreeCaches({
      repoRoot: repoDir,
      worktreePath: fallbackDestWt,
      relativePaths: ["vendor/coax/coax/bin"],
      platform: "darwin",
      cpCloneImpl: () => {
        throw new Error("cp: clonefile failed: Operation not supported on socket (ENOTSUP)")
      }
    })
    expect(fallbackReceipts).toEqual([
      {
        relativePath: path.normalize("vendor/coax/coax/bin"),
        ok: true,
        method: "copy"
      }
    ])
    expect(
      fs.readFileSync(path.join(fallbackDestWt, "vendor", "coax", "coax", "bin", "coax"), "utf8")
    ).toContain("coax-ok")

    finalizeIsolatedWorktree(created.worktree)
  })
})
