// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Wave T3-N4 E2E tests #14419)
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Schema } from "effect"
import { afterEach, describe, expect, it } from "vitest"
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
