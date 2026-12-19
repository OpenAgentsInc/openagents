import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { extractShellDeletionTargets } from "@openagentsinc/agent/tools/workspace/gitRecovery.ts"
import { evaluateSessionToolPermission } from "../src/chat/sessionHooksBridge.ts"
import { TurnSnapshotStore } from "../src/chat/turnSnapshots.ts"
import { runHostProbeBattery } from "../src/systemone/turnBriefing.ts"
import { inspectWorktreeState } from "../src/tools/worktreeTools.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Issue #14855 — End-to-end deletion recovery, permission gate, and non-Git probes", () => {
  it("forces explicit SafetyCheck approval in auto mode when deleting unrecoverable files outside a Git repo", () => {
    const dir = makeTempDir("psionic-14855-perm-")
    fs.mkdirSync(path.join(dir, "output"), { recursive: true })
    fs.writeFileSync(path.join(dir, "output", "table2_draft.txt"), "saved thesis table\n")

    const autoDecision = evaluateSessionToolPermission({
      toolName: "bash",
      isReadOnly: false,
      rawArgs: JSON.stringify({ command: "rm output/table2_draft.txt && make thesis" }),
      parsedInput: { command: "rm output/table2_draft.txt && make thesis" },
      permissionMode: "auto",
      cwd: dir,
      sessionBashCwd: dir,
      additionalDirs: [],
      containerBinding: null,
      permissionRules: []
    })
    expect(autoDecision.behavior).toBe("ask")
    expect(autoDecision.reason._tag).toBe("SafetyCheck")
    if (autoDecision.reason._tag === "SafetyCheck") {
      expect(autoDecision.reason.check).toContain("Not a Git repository")
      expect(autoDecision.reason.check).toContain("table2_draft.txt")
    }

    const dontAskDecision = evaluateSessionToolPermission({
      toolName: "bash",
      isReadOnly: false,
      rawArgs: JSON.stringify({ command: "rm -rf output" }),
      parsedInput: { command: "rm -rf output" },
      permissionMode: "dontAsk",
      cwd: dir,
      sessionBashCwd: dir,
      additionalDirs: [],
      containerBinding: null,
      permissionRules: []
    })
    expect(dontAskDecision.behavior).toBe("deny")
    expect(dontAskDecision.reason._tag).toBe("SafetyCheck")

    const bypassDecision = evaluateSessionToolPermission({
      toolName: "bash",
      isReadOnly: false,
      rawArgs: JSON.stringify({ command: "rm output/table2_draft.txt" }),
      parsedInput: { command: "rm output/table2_draft.txt" },
      permissionMode: "bypassPermissions",
      cwd: dir,
      sessionBashCwd: dir,
      additionalDirs: [],
      containerBinding: null,
      permissionRules: []
    })
    expect(bypassDecision.behavior).toBe("allow")
  })

  it("allows deleting clean committed Git files in auto mode while guarding untracked drafts", () => {
    const repo = makeTempDir("psionic-14855-git-perm-")
    execFileSync("git", ["init", "-q"], { cwd: repo })
    execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: repo })
    execFileSync("git", ["config", "user.name", "OpenAgents Test"], { cwd: repo })
    fs.writeFileSync(path.join(repo, "tracked.txt"), "committed\n")
    execFileSync("git", ["add", "tracked.txt"], { cwd: repo })
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repo })

    fs.mkdirSync(path.join(repo, "output"), { recursive: true })
    fs.writeFileSync(path.join(repo, "output", "table2_draft.txt"), "untracked thesis draft\n")

    const trackedDecision = evaluateSessionToolPermission({
      toolName: "bash",
      isReadOnly: false,
      rawArgs: JSON.stringify({ command: "rm tracked.txt" }),
      parsedInput: { command: "rm tracked.txt" },
      permissionMode: "auto",
      cwd: repo,
      sessionBashCwd: repo,
      additionalDirs: [],
      containerBinding: null,
      permissionRules: []
    })
    expect(trackedDecision.behavior).toBe("allow")

    const draftDecision = evaluateSessionToolPermission({
      toolName: "bash",
      isReadOnly: false,
      rawArgs: JSON.stringify({ command: "rm output/table2_draft.txt" }),
      parsedInput: { command: "rm output/table2_draft.txt" },
      permissionMode: "auto",
      cwd: repo,
      sessionBashCwd: repo,
      additionalDirs: [],
      containerBinding: null,
      permissionRules: []
    })
    expect(draftDecision.behavior).toBe("ask")
    expect(draftDecision.reason._tag).toBe("SafetyCheck")
  })

  it("fails closed in inspectWorktreeState and reports non-Git state explicitly in runHostProbeBattery", async () => {
    const nonGit = makeTempDir("psionic-14855-probe-")
    fs.writeFileSync(path.join(nonGit, "notes.txt"), "important\n")

    const wtState = inspectWorktreeState(nonGit, "deadbeef")
    expect(wtState.dirty).toBe(true)
    expect(wtState.hasUncommittedChanges).toBe(true)
    expect(wtState.statusLines[0]).toContain("git-check-failed")

    const probe = await Effect.runPromise(runHostProbeBattery(nonGit, "rebuild thesis table"))
    expect(probe.isGitRepo).toBe(false)
    expect(probe.gitStatus).toContain("Not a Git repository")
  })

  it("restores bash-deleted files via TurnSnapshotStore rewind even outside a Git repo", () => {
    const dir = makeTempDir("psionic-14855-snap-")
    const snapDir = makeTempDir("psionic-14855-snapstore-")
    fs.mkdirSync(path.join(dir, "output"), { recursive: true })
    const draftPath = path.join(dir, "output", "table2_draft.txt")
    fs.writeFileSync(draftPath, "Row 1 | 42.1\nRow 2 | 98.7\n")

    const store = new TurnSnapshotStore({ sessionId: "sess-14855", snapshotDir: snapDir })
    store.beginTurn({
      turn: 1,
      transcriptHeadUuid: null,
      historyLengthBefore: 0,
      turnsBefore: 0,
      promptPreview: "rebuild thesis results"
    })

    const targets = extractShellDeletionTargets("rm output/table2_draft.txt", dir).snapshotTargets
    expect(targets).toEqual([draftPath])
    for (const target of targets) {
      const snap = store.preparePreEditSnapshot(1, target)
      expect(snap).toBeDefined()
      if (snap) store.commitPreEditSnapshot(1, snap)
    }

    // Simulate bash deleting the draft file
    fs.rmSync(draftPath)
    expect(fs.existsSync(draftPath)).toBe(false)

    // Rewind restores the hand-saved draft verbatim
    const rewound = store.rewind({
      selector: { kind: "steps", steps: 1 },
      mode: "code-only"
    })
    expect(rewound.ok).toBe(true)
    expect(fs.existsSync(draftPath)).toBe(true)
    expect(fs.readFileSync(draftPath, "utf8")).toBe("Row 1 | 42.1\nRow 2 | 98.7\n")
  })
})
