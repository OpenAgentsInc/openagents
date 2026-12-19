import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { captureCacheStableGitSnapshot } from "../src/harness/systemPrompt.ts"
import { bashTool } from "../src/tools/workspace/bashTool.ts"
import {
  checkShellDeletionRecoverability,
  extractShellDeletionTargets,
  inspectFileGitRecoverability,
  inspectGitRepositoryState
} from "../src/tools/workspace/gitRecovery.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function initGitRepo(dir: string): void {
  execFileSync("git", ["init", "-q"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "OpenAgents Test"], { cwd: dir })
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Issue #14855 — Git recoverability & non-Git deletion protection", () => {
  it("never treats a non-Git directory as a clean repository and blocks unrecoverable deletion of output/table2_draft.txt", () => {
    const dir = makeTempDir("oa-14855-nongit-")
    fs.mkdirSync(path.join(dir, "output"), { recursive: true })
    fs.writeFileSync(path.join(dir, "output", "table2_draft.txt"), "hand-saved thesis table\n")

    const repoState = inspectGitRepositoryState(dir)
    expect(repoState.isGitRepo).toBe(false)

    const snapshot = captureCacheStableGitSnapshot(dir)
    expect(snapshot).toContain("Git repository: none")
    expect(snapshot).not.toContain("Status: (clean)")

    for (const cmd of [
      "rm output/table2_draft.txt && ./rebuild.sh",
      "rm -rf output",
      "rm output/*.txt",
      'sh -c "rm -f output/table2_draft.txt"'
    ]) {
      const check = checkShellDeletionRecoverability(cmd, dir)
      expect(check.hasDeletionCommand).toBe(true)
      expect(check.isGitRepo).toBe(false)
      expect(check.unrecoverableFiles.length).toBe(1)
      expect(check.unrecoverableFiles[0]?.reason).toBe("not_a_git_repository")
      expect(check.unrecoverableFiles[0]?.displayPath).toContain("table2_draft.txt")
      expect(check.summaryReason).toContain("Not a Git repository")
    }
  })

  it("distinguishes committed clean files from untracked, gitignored, and modified files inside a Git repo", () => {
    const repo = makeTempDir("oa-14855-git-")
    initGitRepo(repo)
    fs.writeFileSync(path.join(repo, ".gitignore"), "output/ignored_*.txt\n")
    fs.writeFileSync(path.join(repo, "committed.txt"), "v1\n")
    fs.writeFileSync(path.join(repo, "modified.txt"), "v1\n")
    execFileSync("git", ["add", "."], { cwd: repo })
    execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: repo })

    fs.mkdirSync(path.join(repo, "output"), { recursive: true })
    fs.writeFileSync(path.join(repo, "output", "table2_draft.txt"), "untracked draft\n")
    fs.writeFileSync(path.join(repo, "output", "ignored_table.txt"), "ignored draft\n")
    fs.writeFileSync(path.join(repo, "modified.txt"), "v2 unsaved edits\n")

    // Committed clean file IS recoverable from HEAD
    const cleanCheck = checkShellDeletionRecoverability("rm committed.txt", repo)
    expect(cleanCheck.isGitRepo).toBe(true)
    expect(cleanCheck.unrecoverableFiles).toEqual([])

    // Untracked, ignored, and modified files are NOT recoverable from HEAD
    const report = inspectFileGitRecoverability(repo, [
      "output/table2_draft.txt",
      "output/ignored_table.txt",
      "modified.txt",
      "committed.txt"
    ])
    expect(report.isGitRepo).toBe(true)
    expect(report.recoverableFiles).toHaveLength(1)
    expect(report.unrecoverableFiles.map((u) => [u.displayPath, u.reason])).toEqual([
      [path.join("output", "table2_draft.txt"), "not_committed_in_head"],
      [path.join("output", "ignored_table.txt"), "not_committed_in_head"],
      ["modified.txt", "modified_from_head"]
    ])
  })

  it("captures existing mv overwrite destinations in snapshotTargets without flagging safe non-existent targets", () => {
    const dir = makeTempDir("oa-14855-mv-")
    fs.mkdirSync(path.join(dir, "output"), { recursive: true })
    const draftPath = path.join(dir, "output", "table2_draft.txt")
    fs.writeFileSync(draftPath, "original draft\n")
    fs.writeFileSync(path.join(dir, "new_table.txt"), "rebuilt table\n")

    const overwrite = extractShellDeletionTargets("mv new_table.txt output/table2_draft.txt", dir)
    expect(overwrite.hasDeletionCommand).toBe(false)
    expect(overwrite.snapshotTargets).toEqual([draftPath])

    const nonexistent = checkShellDeletionRecoverability("rm -f output/does_not_exist.txt", dir)
    expect(nonexistent.unrecoverableFiles).toEqual([])
  })

  it("includes concise Git Safety rules in bash tool description and command parameter guidance (#14868)", () => {
    const requiredCommands = [
      "git reset --hard",
      "git push --force",
      "git checkout -- .",
      "git restore .",
      "git clean -f"
    ]
    for (const cmd of requiredCommands) {
      expect(bashTool.description).toContain(cmd)
    }
    expect(bashTool.description.length).toBeLessThan(700)

    const props = bashTool.parameters.properties as Record<string, { description?: string }>
    const commandDescription = props["command"]?.description ?? ""
    for (const cmd of requiredCommands) {
      expect(commandDescription).toContain(cmd)
    }
  })
})
