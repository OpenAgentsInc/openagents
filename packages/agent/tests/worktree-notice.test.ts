import { describe, expect, it } from "vitest"
import { buildWorkerWorktreeNotice } from "../src/harness/subagentArchetypes.ts"

describe("buildWorkerWorktreeNotice", () => {
  it("preserves compact path-translation notice when optional git metadata is omitted", () => {
    const notice = buildWorkerWorktreeNotice({
      parentCwd: "/workspace/repo",
      worktreeCwd: "/tmp/wt/worker-1"
    })
    expect(notice).toContain("<worktree_notice>")
    expect(notice).toContain("</worktree_notice>")
    expect(notice).toContain("Isolated worker worktree root: /tmp/wt/worker-1")
    expect(notice).toContain("Parent workspace root: /workspace/repo")
    expect(notice).not.toContain("Base ref:")
    expect(notice).not.toContain("Worktree branch:")
  })

  it("includes resolved base ref, short commit SHA, branch name, and no-reset guidance", () => {
    const notice = buildWorkerWorktreeNotice({
      parentCwd: "/workspace/repo",
      worktreeCwd: "/tmp/wt/worker-1",
      baseRef: "origin/main",
      baseCommit: "16d038c5be1234567890abcdef1234567890abcd",
      branchName: "worktree-worker-1-abc123"
    })
    expect(notice).toContain("Worktree branch: worktree-worker-1-abc123")
    expect(notice).toContain("Base ref: origin/main (16d038c5be)")
    expect(notice).toContain("already branched from origin/main")
    expect(notice).toContain("do NOT run `git reset --hard`")
  })
})
