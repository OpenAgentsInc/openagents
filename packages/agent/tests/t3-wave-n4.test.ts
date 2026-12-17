// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Wave T3-N4 E2E tests #14419)
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Schema } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  CP_RESTORE_ALLOW,
  CP_RESTORE_DENY_ACTIVE_TURN,
  CP_RESTORE_DENY_GIT_BUSY,
  CP_RESTORE_DENY_PROVIDER_NO_ROLLBACK,
  CP_RESTORE_DENY_SESSION_MISMATCH,
  CP_RESTORE_DENY_SHARED_CHECKOUT,
  SessionCheckpointLane
} from "../src/checkpoints/checkpointLane.ts"
import { listGitCheckpoints, saveGitCheckpoint } from "../src/checkpoints/gitCheckpointer.ts"
import {
  adoptHandoffSession,
  CP_HANDOFF_ADMIT_FENCED,
  CP_HANDOFF_ADMIT_FULL,
  CP_HANDOFF_DENY_BRANCH_CHECKED_OUT,
  CP_HANDOFF_DENY_DIRTY_TARGET,
  CP_HANDOFF_DENY_LFS_POINTER,
  createWorkspaceHandoffPackage,
  importWorkspaceHandoffPackage,
  isHandoffSessionFenced,
  sanitizeImportedHandoffMessages,
  WorkspaceHandoffEnvelopeV1Schema
} from "../src/checkpoints/handoffGit.ts"
import {
  createInitialSymbolicStateLedger,
  rewindSymbolicLedgerToSeq,
  type QSymbolicStateLedger
} from "../src/q/symbolicLedger.ts"

const tempDirs: Array<string> = []

const makeTempDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const git = (cwd: string, args: ReadonlyArray<string>): string =>
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "Test User",
      GIT_AUTHOR_EMAIL: "test@openagents.com",
      GIT_COMMITTER_NAME: "Test User",
      GIT_COMMITTER_EMAIL: "test@openagents.com"
    }
  })

const initTestRepo = (prefix = "oa-t3-n4-repo-"): string => {
  const dir = makeTempDir(prefix)
  git(dir, ["init", "-b", "main"])
  git(dir, ["config", "user.name", "Test User"])
  git(dir, ["config", "user.email", "test@openagents.com"])
  git(dir, ["config", "core.hooksPath", "/dev/null"])
  fs.mkdirSync(path.join(dir, "src"), { recursive: true })
  fs.writeFileSync(path.join(dir, "src/app.ts"), "export const version = 0;\n")
  fs.writeFileSync(path.join(dir, "to-delete.ts"), "export const doomed = true;\n")
  git(dir, ["add", "."])
  git(dir, ["commit", "-m", "initial commit"])
  return dir
}

const makeUniqueSessionId = (prefix: string): string =>
  `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 12)}`

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Wave T3-N4 (#14419): Symbolic Ledger Rewind, SessionCheckpointLane & HandoffGit Bundle", { timeout: 30_000 }, () => {
  it("rewinds QSymbolicStateLedger facts, dead ends, and locked/retired subgoals cleanly", () => {
    const base = createInitialSymbolicStateLedger("Ship Wave T3-N4", [
      "0 surviving mutants",
      "wire-check passes"
    ])
    const populated: QSymbolicStateLedger = {
      ...base,
      compactionImmuneConstraints: [
        { scopePath: "runtime/agent/checkpoint-policy.coax", rule: "#authority required" }
      ],
      confirmedInvariants: [
        { id: "inv-1", fact: "gitCheckpointer uses GIT_INDEX_FILE", witnessSeq: 2 },
        { id: "inv-2", fact: "Turn 5 wrote experimental file", witnessSeq: 5 }
      ],
      activeHypotheses: [
        { id: "hyp-1", claim: "read-tree preserves working tree", distinguishingProbe: "git status" }
      ],
      falsifiedDeadEnds: [
        { approachSignature: "stash-push", counterexampleSummary: "mutates user stash", witnessSeq: 2 },
        { approachSignature: "reset-hard", counterexampleSummary: "clobbers HEAD", witnessSeq: 6 }
      ],
      subgoals: [
        {
          id: "sg-1",
          title: "Write #authority policy",
          verifyCommand: "coax mutate",
          status: "verified_locked",
          lockedAtSeq: 2
        },
        {
          id: "sg-2",
          title: "Turn 5 experimental refactor",
          verifyCommand: "pnpm test",
          status: "verified_locked",
          lockedAtSeq: 5
        },
        {
          id: "sg-3",
          title: "Delegated subagent subgoal",
          verifyCommand: "pnpm check",
          status: "in_progress"
        }
      ]
    }

    const rewound = rewindSymbolicLedgerToSeq(populated, 3, new Set(["sg-3"]))

    expect(rewound.goalContract).toEqual(populated.goalContract)
    expect(rewound.compactionImmuneConstraints).toEqual(populated.compactionImmuneConstraints)
    expect(rewound.confirmedInvariants).toEqual([
      { id: "inv-1", fact: "gitCheckpointer uses GIT_INDEX_FILE", witnessSeq: 2 }
    ])
    expect(rewound.falsifiedDeadEnds).toEqual([
      { approachSignature: "stash-push", counterexampleSummary: "mutates user stash", witnessSeq: 2 }
    ])
    expect(rewound.subgoals).toEqual([
      {
        id: "sg-1",
        title: "Write #authority policy",
        verifyCommand: "coax mutate",
        status: "verified_locked",
        lockedAtSeq: 2
      },
      {
        id: "sg-2",
        title: "Turn 5 experimental refactor",
        verifyCommand: "pnpm test",
        status: "pending"
      },
      {
        id: "sg-3",
        title: "Delegated subagent subgoal",
        verifyCommand: "pnpm check",
        status: "pending"
      }
    ])
    expect("lockedAtSeq" in rewound.subgoals[1]!).toBe(false)
  })

  it("settles turns immediately while capturing turn-end and stopped-turn checkpoints on FIFO lane (#49138)", async () => {
    const repo = initTestRepo()
    const fifoSessionId = makeUniqueSessionId("sess_fifo")
    const lane = new SessionCheckpointLane({ sessionId: fifoSessionId })

    lane.markTurnStarted("turn-1")
    expect(lane.isTurnActivelyMutating()).toBe(true)

    fs.writeFileSync(path.join(repo, "src/app.ts"), "export const version = 1;\n")
    const h1 = lane.enqueueTurnEndCheckpoint({
      turnId: "turn-1",
      seq: 1,
      cwd: repo,
      stopped: false
    })
    // Provider turn settles synchronously BEFORE git I/O finishes (`01_architecture.md`)
    expect(h1.turnSettledImmediately).toBe(true)
    expect(lane.isTurnActivelyMutating()).toBe(false)
    expect(h1.record.turnStatus).toBe("completed")

    // Explicit Stop (`#49138`) keeps its own partial working-tree diff
    lane.markTurnStarted("turn-2")
    fs.writeFileSync(path.join(repo, "src/partial-stopped.ts"), "export const partial = true;\n")
    const h2 = lane.enqueueTurnEndCheckpoint({
      turnId: "turn-2",
      seq: 2,
      cwd: repo,
      stopped: true
    })
    expect(h2.record.turnStatus).toBe("stopped")

    const barrier = await lane.awaitPendingCheckpoints()
    expect(barrier.settled).toBe(true)
    expect(barrier.timedOutCount).toBe(0)
    expect(h1.record.checkpointStatus).toBe("captured")
    expect(h2.record.checkpointStatus).toBe("captured")

    const refs = await listGitCheckpoints(repo)
    const ids = refs.map((r) => r.checkpointId)
    expect(ids).toContain(`${fifoSessionId}-seq-1`)
    expect(ids).toContain(`${fifoSessionId}-seq-2`)
  })

  it("unblocks queued follow-ups when checkpoint capture times out instead of wedging session (#48912)", async () => {
    const repo = initTestRepo()
    let releaseWedgedCapture!: () => void
    const wedgedPromise = new Promise<void>((resolve) => {
      releaseWedgedCapture = resolve
    })

    let callIndex = 0
    const lane = new SessionCheckpointLane({
      sessionId: makeUniqueSessionId("sess_timeout"),
      defaultBarrierTimeoutMs: 40,
      saveCheckpointImpl: async (opts) => {
        callIndex += 1
        if (callIndex === 1) {
          await wedgedPromise
        }
        return await saveGitCheckpoint(opts)
      }
    })

    const stalled = lane.enqueueTurnEndCheckpoint({
      turnId: "turn-wedged",
      seq: 1,
      cwd: repo
    })

    let followUpRan = false
    const followUpResult = await lane.runBehindCheckpointBarrier(async () => {
      followUpRan = true
      return "unblocked"
    }, 40)

    expect(followUpRan).toBe(true)
    expect(followUpResult).toBe("unblocked")
    expect(stalled.record.checkpointStatus).toBe("timed_out")

    // Subsequent turns on the detached lane still capture normally
    fs.writeFileSync(path.join(repo, "src/app.ts"), "export const afterTimeout = true;\n")
    const h2 = lane.enqueueTurnEndCheckpoint({
      turnId: "turn-recovered",
      seq: 2,
      cwd: repo
    })
    const rec2 = await h2.capturePromise
    expect(rec2.checkpointStatus).toBe("captured")

    releaseWedgedCapture()
  })

  it("enforces #authority cp_auth_can_restore preflight BEFORE touching files (shared checkout, busy git, active turn, no rollback)", async () => {
    const repo = initTestRepo()
    const lane = new SessionCheckpointLane({ sessionId: makeUniqueSessionId("sess_guard") })

    const h1 = lane.enqueueTurnEndCheckpoint({ turnId: "t1", seq: 1, cwd: repo })
    await h1.capturePromise

    // Mutate working tree after seq 1; every denied restore MUST leave this file completely intact!
    const markerPath = path.join(repo, "src/must-survive-denied-restore.ts")
    fs.writeFileSync(markerPath, "export const untouched = true;\n")

    // 1. Shared checkout peer active -> CP_RESTORE_DENY_SHARED_CHECKOUT
    lane.registerPeerCheckout({ peerId: "side-chat-2", cwd: path.join(repo, "src") })
    const sharedDeny = await lane.rewindEditFromHere({ targetSeq: 1, cwd: repo })
    expect(sharedDeny.ok).toBe(false)
    expect(sharedDeny.verdict).toBe(CP_RESTORE_DENY_SHARED_CHECKOUT)
    expect(fs.existsSync(markerPath)).toBe(true)
    lane.unregisterPeerCheckout("side-chat-2")

    // 2. Active turn mutating -> CP_RESTORE_DENY_ACTIVE_TURN
    lane.markTurnStarted("turn-live")
    const activeDeny = await lane.rewindEditFromHere({ targetSeq: 1, cwd: repo })
    expect(activeDeny.ok).toBe(false)
    expect(activeDeny.verdict).toBe(CP_RESTORE_DENY_ACTIVE_TURN)
    expect(fs.existsSync(markerPath)).toBe(true)
    lane.markTurnSettled("turn-live")

    // 3. Provider cannot roll back -> CP_RESTORE_DENY_PROVIDER_NO_ROLLBACK
    const noRollbackDeny = await lane.rewindEditFromHere({
      targetSeq: 1,
      cwd: repo,
      providerSupportsRollback: false
    })
    expect(noRollbackDeny.ok).toBe(false)
    expect(noRollbackDeny.verdict).toBe(CP_RESTORE_DENY_PROVIDER_NO_ROLLBACK)
    expect(fs.existsSync(markerPath)).toBe(true)

    // 4. Foreign session checkpoint ID -> CP_RESTORE_DENY_SESSION_MISMATCH
    const foreignDeny = await lane.rewindEditFromHere({
      targetSeq: 1,
      cwd: repo,
      checkpointId: "other_session-seq-1"
    })
    expect(foreignDeny.ok).toBe(false)
    expect(foreignDeny.verdict).toBe(CP_RESTORE_DENY_SESSION_MISMATCH)
    expect(fs.existsSync(markerPath)).toBe(true)

    // 5. Git busy state (MERGE_HEAD present) -> CP_RESTORE_DENY_GIT_BUSY
    const gitDir = git(repo, ["rev-parse", "--absolute-git-dir"]).trim()
    const headSha = git(repo, ["rev-parse", "HEAD"]).trim()
    const mergeHeadFile = path.join(gitDir, "MERGE_HEAD")
    fs.writeFileSync(mergeHeadFile, `${headSha}\n`)
    const busyDeny = await lane.rewindEditFromHere({ targetSeq: 1, cwd: repo })
    expect(busyDeny.ok).toBe(false)
    expect(busyDeny.verdict).toBe(CP_RESTORE_DENY_GIT_BUSY)
    expect(fs.existsSync(markerPath)).toBe(true)
    fs.rmSync(mergeHeadFile, { force: true })
  })

  it("coordinates Edit from here: stops post-targetSeq subagents, withdraws Interactions, rewinds ledger, and restores files (#49964, #46957)", async () => {
    const repo = initTestRepo()
    const lane = new SessionCheckpointLane({ sessionId: makeUniqueSessionId("sess_rewind_e2e") })

    // Seq 1: baseline edit + subagent 1 + interaction 1
    fs.writeFileSync(path.join(repo, "src/app.ts"), "export const version = 1;\n")
    await lane.enqueueTurnEndCheckpoint({ turnId: "t1", seq: 1, cwd: repo }).capturePromise

    let stopEarlyCalled = false
    lane.registerSubagentTask({
      id: "sub_seq_1",
      spawnedAtSeq: 1,
      status: "completed",
      stop: () => {
        stopEarlyCalled = true
      }
    })
    let withdrawEarlyCalled = false
    lane.registerInteraction({
      id: "ixn_seq_1",
      createdAtSeq: 1,
      status: "resolved",
      withdraw: () => {
        withdrawEarlyCalled = true
      }
    })

    // Seq 2: discarded turn edits + active child subagent + open Interaction + ledger facts
    fs.writeFileSync(path.join(repo, "src/app.ts"), "export const version = 999;\n")
    fs.writeFileSync(path.join(repo, "src/discarded-file.ts"), "export const temp = true;\n")
    await lane.enqueueTurnEndCheckpoint({ turnId: "t2", seq: 2, cwd: repo }).capturePromise

    let stopLateSubagentCalled = false
    lane.registerSubagentTask({
      id: "sub_seq_2",
      spawnedAtSeq: 2,
      subgoalId: "sg-subagent",
      status: "running",
      stop: async () => {
        stopLateSubagentCalled = true
      }
    })

    let withdrawnOutcome: string | null = null
    lane.registerInteraction({
      id: "ixn_seq_2",
      createdAtSeq: 2,
      status: "open",
      withdraw: async ({ outcome }) => {
        withdrawnOutcome = outcome
      }
    })

    const ledger: QSymbolicStateLedger = {
      ...createInitialSymbolicStateLedger("Implement rewind"),
      confirmedInvariants: [
        { id: "inv-keep", fact: "Seq 1 baseline works", witnessSeq: 1 },
        { id: "inv-drop", fact: "Seq 2 wrote version 999", witnessSeq: 2 }
      ],
      falsifiedDeadEnds: [
        { approachSignature: "dead-2", counterexampleSummary: "failed in seq 2", witnessSeq: 2 }
      ],
      subgoals: [
        {
          id: "sg-keep",
          title: "Baseline",
          verifyCommand: "test 1",
          status: "verified_locked",
          lockedAtSeq: 1
        },
        {
          id: "sg-subagent",
          title: "Subagent work",
          verifyCommand: "test 2",
          status: "in_progress"
        }
      ]
    }

    const rewindRes = await lane.rewindEditFromHere({
      targetSeq: 1,
      cwd: repo,
      ledger
    })

    expect(rewindRes.ok).toBe(true)
    expect(rewindRes.verdict).toBe(CP_RESTORE_ALLOW)
    expect(stopEarlyCalled).toBe(false)
    expect(withdrawEarlyCalled).toBe(false)
    expect(stopLateSubagentCalled).toBe(true)
    expect(withdrawnOutcome).toBe("withdrawn")
    expect(rewindRes.retiredSubagentIds).toEqual(["sub_seq_2"])
    expect(rewindRes.withdrawnInteractionIds).toEqual(["ixn_seq_2"])
    expect(lane.getSubagentTask("sub_seq_2")?.status).toBe("retired")
    expect(lane.getInteraction("ixn_seq_2")?.status).toBe("withdrawn")

    // Working tree matches Seq 1
    expect(fs.readFileSync(path.join(repo, "src/app.ts"), "utf8")).toBe(
      "export const version = 1;\n"
    )
    expect(fs.existsSync(path.join(repo, "src/discarded-file.ts"))).toBe(false)

    // Symbolic ledger rewound
    expect(rewindRes.rewoundLedger?.confirmedInvariants.map((i) => i.id)).toEqual(["inv-keep"])
    expect(rewindRes.rewoundLedger?.falsifiedDeadEnds).toEqual([])
    expect(rewindRes.rewoundLedger?.subgoals.find((g) => g.id === "sg-subagent")?.status).toBe(
      "pending"
    )
  })

  it("round-trips unpushed commits + staged index + untracked working tree across Machine A -> Machine B byte-for-byte (#49968, #50135, #49970)", async () => {
    const bareOrigin = makeTempDir("oa-handoff-origin-")
    git(bareOrigin, ["init", "--bare", "-b", "main"])

    const seed = initTestRepo("oa-handoff-seed-")
    git(seed, ["remote", "add", "origin", bareOrigin])
    git(seed, ["push", "-u", "origin", "main"])

    const machineA = makeTempDir("oa-machine-a-")
    const machineB = makeTempDir("oa-machine-b-")
    git(machineA, ["clone", bareOrigin, "."])
    git(machineA, ["config", "user.name", "Machine A"])
    git(machineA, ["config", "user.email", "a@openagents.com"])
    git(machineB, ["clone", bareOrigin, "."])
    git(machineB, ["config", "user.name", "Machine B"])
    git(machineB, ["config", "user.email", "b@openagents.com"])

    // On Machine A:
    // 1. Create an unpushed commit on a feature branch
    git(machineA, ["checkout", "-b", "feat/portable-handoff"])
    fs.writeFileSync(path.join(machineA, "src/committed.ts"), "export const committed = 42;\n")
    git(machineA, ["add", "src/committed.ts"])
    git(machineA, ["commit", "-m", "unpushed feature commit"])

    // 2. Stage index changes (`#50135`), including a file edited AGAIN after staging!
    fs.writeFileSync(path.join(machineA, "src/staged-new.ts"), "export const stagedOnly = 1;\n")
    fs.writeFileSync(path.join(machineA, "src/app.ts"), "export const version = 2; // staged\n")
    git(machineA, ["add", "src/staged-new.ts", "src/app.ts"])

    // 3. Unstaged working-tree modifications, unstaged deletion, and untracked file
    fs.writeFileSync(
      path.join(machineA, "src/app.ts"),
      "export const version = 3; // unstaged on top of staged\n"
    )
    fs.rmSync(path.join(machineA, "to-delete.ts"))
    fs.writeFileSync(path.join(machineA, "notes-untracked.md"), "# Untracked Handoff Notes\n")

    const expectedTip = git(machineA, ["rev-parse", "HEAD"]).trim()
    const expectedCachedDiff = git(machineA, ["diff", "--cached"])
    const expectedWorktreeDiff = git(machineA, ["diff"])
    const expectedPorcelain = git(machineA, ["status", "--porcelain=v1", "-uall"])

    const bundleOutDir = makeTempDir("oa-bundle-out-")
    const packRes = await createWorkspaceHandoffPackage({
      cwd: machineA,
      outDir: bundleOutDir,
      handoffId: makeUniqueSessionId("handoff_roundtrip"),
      peerFullAccess: false,
      messages: [
        { role: "user", text: "/compact continue implementing feature", createdAtMs: 1000 },
        {
          role: "assistant",
          text: "Checked /Users/dev/project and avoided /swarm command",
          createdAtMs: 2000
        }
      ]
    })

    expect(packRes.ok).toBe(true)
    expect(packRes.verdict).toBe(CP_HANDOFF_ADMIT_FENCED)
    expect(packRes.bundlePath).toBeDefined()
    expect(packRes.envelope).toBeDefined()

    // Machine A's own index, HEAD,status, and refs were NOT mutated (`#49970`)
    expect(git(machineA, ["rev-parse", "HEAD"]).trim()).toBe(expectedTip)
    expect(git(machineA, ["diff", "--cached"])).toBe(expectedCachedDiff)
    expect(git(machineA, ["diff"])).toBe(expectedWorktreeDiff)
    expect(git(machineA, ["for-each-ref", "refs/openagents-handoff/"])).toBe("")

    // Envelope validates against WorkspaceHandoffEnvelopeV1Schema & slash-command sanitization (`#49005`)
    const env = packRes.envelope!
    expect(() => Schema.decodeUnknownSync(WorkspaceHandoffEnvelopeV1Schema)(env)).not.toThrow()
    expect(isHandoffSessionFenced(env)).toBe(true)
    expect(env.adoptedAtMs).toBeNull()
    expect(env.sanitizedMessages[0]?.text).toBe("`/compact` continue implementing feature")
    expect(env.sanitizedMessages[1]?.text).toBe(
      "Checked /Users/dev/project and avoided `/swarm` command"
    )

    // Import onto Machine B
    const importRes = await importWorkspaceHandoffPackage({
      cwd: machineB,
      bundlePath: packRes.bundlePath!,
      envelope: env,
      peerFullAccess: false
    })

    expect(importRes.ok).toBe(true)
    expect(importRes.verdict).toBe(CP_HANDOFF_ADMIT_FENCED)
    expect(importRes.branch).toBe("feat/portable-handoff")
    expect(importRes.tipSha).toBe(expectedTip)
    expect(isHandoffSessionFenced(importRes.envelope)).toBe(true)

    // Machine B matches Machine A BYTE-FOR-BYTE across HEAD, staged index, unstaged diff, and untracked files!
    expect(git(machineB, ["rev-parse", "--abbrev-ref", "HEAD"]).trim()).toBe(
      "feat/portable-handoff"
    )
    expect(git(machineB, ["rev-parse", "HEAD"]).trim()).toBe(expectedTip)
    expect(git(machineB, ["diff", "--cached"])).toBe(expectedCachedDiff)
    expect(git(machineB, ["diff"])).toBe(expectedWorktreeDiff)
    expect(git(machineB, ["status", "--porcelain=v1", "-uall"])).toBe(expectedPorcelain)
    expect(fs.readFileSync(path.join(machineB, "notes-untracked.md"), "utf8")).toBe(
      "# Untracked Handoff Notes\n"
    )
    expect(git(machineB, ["for-each-ref", "refs/openagents-handoff/"])).toBe("")

    // Adopting the fenced session flips `fenced` -> false and records `adoptedAtMs`
    const adopted = adoptHandoffSession(importRes.envelope, 1796600555000)
    expect(isHandoffSessionFenced(adopted)).toBe(false)
    expect(adopted.adoptedAtMs).toBe(1796600555000)
  })

  it("refuses dirty destination checkouts (#50112), conflicting linked worktree branches, < 1 KiB Git LFS pointers (#49963), and leaked secrets", async () => {
    const sourceRepo = initTestRepo("oa-safety-src-")
    const outDir = makeTempDir("oa-safety-out-")

    // 1. `< 1 KiB` Git LFS pointer is refused (`#49963`)
    const lfsPath = path.join(sourceRepo, "model.weights")
    fs.writeFileSync(
      lfsPath,
      "version https://git-lfs.github.com/spec/v1\noid sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\nsize 409600\n"
    )
    const lfsDenied = await createWorkspaceHandoffPackage({
      cwd: sourceRepo,
      outDir
    })
    expect(lfsDenied.ok).toBe(false)
    expect(lfsDenied.verdict).toBe(CP_HANDOFF_DENY_LFS_POINTER)
    fs.rmSync(lfsPath)

    // 2. A >= 1 KiB (2048 bytes) regular file starting with the LFS header string is NOT treated as an LFS pointer (`#49963`)
    const largeDocPath = path.join(sourceRepo, "lfs-spec-notes.txt")
    fs.writeFileSync(
      largeDocPath,
      `version https://git-lfs.github.com/spec/v1\n${"documentation line\n".repeat(120)}`
    )
    expect(fs.statSync(largeDocPath).size).toBeGreaterThanOrEqual(1024)

    // 3. Leaked provider secret in uncommitted diff is refused by default
    const secretFile = path.join(sourceRepo, ".env.local")
    fs.writeFileSync(secretFile, "OPENAI_API_KEY=sk-proj-supersecretkey1234567890abcdef\n")
    const secretDenied = await createWorkspaceHandoffPackage({
      cwd: sourceRepo,
      outDir
    })
    expect(secretDenied.ok).toBe(false)
    expect(secretDenied.detectedSecretCount).toBeGreaterThan(0)
    fs.rmSync(secretFile)

    // Clean pack (remote-less repository fallback -> full history bundle)
    const validPack = await createWorkspaceHandoffPackage({
      cwd: sourceRepo,
      outDir,
      peerFullAccess: true
    })
    expect(validPack.ok).toBe(true)
    expect(validPack.verdict).toBe(CP_HANDOFF_ADMIT_FULL)

    // 4. Dirty destination checkout is refused BEFORE modifying files (`#50112`)
    const dirtyDest = initTestRepo("oa-dirty-dest-")
    fs.writeFileSync(path.join(dirtyDest, "untracked-local.txt"), "keep my local work!\n")
    const dirtyRes = await importWorkspaceHandoffPackage({
      cwd: dirtyDest,
      bundlePath: validPack.bundlePath!,
      envelope: validPack.envelope!
    })
    expect(dirtyRes.ok).toBe(false)
    expect(dirtyRes.verdict).toBe(CP_HANDOFF_DENY_DIRTY_TARGET)
    expect(fs.readFileSync(path.join(dirtyDest, "untracked-local.txt"), "utf8")).toBe(
      "keep my local work!\n"
    )

    // 5. Branch checked out in another linked worktree is refused (`CP_HANDOFF_DENY_BRANCH_CHECKED_OUT`)
    const primaryRepo = initTestRepo("oa-wt-primary-")
    const linkedWt = path.join(makeTempDir("oa-wt-parent-"), "linked")
    git(primaryRepo, ["worktree", "add", "--detach", linkedWt, "HEAD"])
    // `primaryRepo` currently has `refs/heads/main` checked out, so importing a `main` bundle into `linkedWt` must refuse!
    const branchConflictRes = await importWorkspaceHandoffPackage({
      cwd: linkedWt,
      bundlePath: validPack.bundlePath!,
      envelope: validPack.envelope!
    })
    expect(branchConflictRes.ok).toBe(false)
    expect(branchConflictRes.verdict).toBe(CP_HANDOFF_DENY_BRANCH_CHECKED_OUT)
  })

  it("matches protocols/proto/coder/workspace-handoff-v1.json golden fixture and neutralizes slash commands (#49005)", () => {
    const schemaFile = path.resolve(
      __dirname,
      "../../../protocols/proto/coder/workspace-handoff-v1.json"
    )
    const parsed = JSON.parse(fs.readFileSync(schemaFile, "utf8")) as {
      readonly golden: unknown
    }
    const decoded = Schema.decodeUnknownSync(WorkspaceHandoffEnvelopeV1Schema)(parsed.golden)
    expect(decoded.schema).toBe("openagents.workspace.handoff.v1")
    expect(decoded.version).toBe(1)

    const sanitized = sanitizeImportedHandoffMessages([
      { role: "user", text: "  /goal run overnight benchmark", createdAtMs: 10 },
      { role: "user", text: "/Users/alice/work/openagents/README.md", createdAtMs: 20 }
    ])
    expect(sanitized[0]?.text).toBe("  `/goal` run overnight benchmark")
    expect(sanitized[1]?.text).toBe("/Users/alice/work/openagents/README.md")
  })
})
