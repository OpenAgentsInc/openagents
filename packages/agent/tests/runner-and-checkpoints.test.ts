// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  checkGitBusyState,
  defaultIsProcessAlive,
  denyStaleToolApprovalsOnRecovery,
  DetachedAgentRunnerClient,
  GIT_BUSY_EXIT_REBASE_OR_MERGE,
  GIT_BUSY_EXIT_UNMERGED_INDEX,
  GIT_BUSY_EXIT_UNRELATED_ROOT,
  listGitCheckpoints,
  mergeAdoptedOutboxes,
  restoreGitCheckpoint,
   type RunnerOutboxEvent,
  saveGitCheckpoint,
  SessionEventOutbox
} from "../src/index.ts"

const tempDirs: Array<string> = []
const clientsToStop: Array<DetachedAgentRunnerClient> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function runGitSync(cwd: string, args: ReadonlyArray<string>): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com"
    }
  }).trim()
}

afterEach(async () => {
  for (const client of clientsToStop.splice(0)) {
    await client.stop({ scope: "quit" }).catch(() => undefined)
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

describe("DetachedAgentRunnerClient & SessionEventOutbox (#14342)", () => {
  it("survives QuitScope 'restart' while a turn streams, deduplicates messages, and preserves pending approvals", async () => {
    const stateRootDir = makeTempDir("oa-runner-state-")
    const received1: Array<RunnerOutboxEvent> = []

    const client1 = new DetachedAgentRunnerClient({
      version: "1.0.0",
      stateRootDir,
      autoAckEvents: false,
      onEvent: (ev) => received1.push(ev)
    })
    clientsToStop.push(client1)

    const desc1 = await client1.ensureConnected()
    expect(desc1.pid).toBeGreaterThan(1)
    expect(defaultIsProcessAlive(desc1.pid)).toBe(true)

    // Spawn a real streaming child process that emits lines before and after client1 detaches
    const spawnRes = await client1.spawnSession({
      sessionId: "ses-live-1",
      runtime: "antigravity-acp",
      command: process.execPath,
      args: [
        "-e",
        `
        console.log("chunk-before-restart");
        setTimeout(() => console.log("chunk-during-detached-window"), 180);
        setTimeout(() => process.exit(0), 650);
        `
      ],
      cwd: stateRootDir,
      messageId: "msg-initial-1"
    })
    expect(spawnRes.deduplicated).toBe(false)

    // Duplicate messageId must be rejected idempotently by HandledMessagesLedger
    const dupRes = await client1.spawnSession({
      sessionId: "ses-live-1",
      runtime: "antigravity-acp",
      command: process.execPath,
      args: ["-e", "console.log('should-not-run')"],
      cwd: stateRootDir,
      messageId: "msg-initial-1"
    })
    expect(dupRes.deduplicated).toBe(true)

    // Register an in-flight tool approval before restarting the Desktop UI client
    const pendingReq = await client1.registerPendingRequest({
      requestId: "req-approve-1",
      sessionId: "ses-live-1",
      kind: "toolApproval",
      payload: { toolName: "Bash", command: "pnpm test" }
    })
    expect(pendingReq.requestId).toBe("req-approve-1")

    // Simulate OpenAgents Desktop restarting for an update (`QuitScope: "restart"`)
    await client1.stop({ scope: "restart" })
    expect(defaultIsProcessAlive(desc1.pid)).toBe(true)

    // Wait during the detached window while the child emits `chunk-during-detached-window`
    await new Promise((r) => setTimeout(r, 260))

    // Relaunched app reconnects to the SAME live detached runner!
    const received2: Array<RunnerOutboxEvent> = []
    let notifyBothChunks: (() => void) | null = null
    const bothChunksSeen = new Promise<void>((resolve) => {
      notifyBothChunks = resolve
    })
    const client2 = new DetachedAgentRunnerClient({
      version: "1.0.0",
      stateRootDir,
      autoAckEvents: true,
      onEvent: (ev) => {
        received2.push(ev)
        const lines = received2
          .filter((e) => e.sessionId === "ses-live-1" && e.kind === "stdout_line")
          .map((e) => e.payload["line"])
        if (
          lines.includes("chunk-before-restart") &&
          lines.includes("chunk-during-detached-window")
        ) {
          notifyBothChunks?.()
        }
      }
    })
    clientsToStop.push(client2)

    const desc2 = await client2.ensureConnected()
    expect(desc2.pid).toBe(desc1.pid)
    expect(desc2.runnerId).toBe(desc1.runnerId)

    const liveStates = await client2.getSessionLiveStates()
    const liveSession = liveStates.find((s) => s.sessionId === "ses-live-1")
    expect(liveSession).toBeDefined()
    expect(liveSession?.acceptedMessageIds).toContain("msg-initial-1")
    expect(liveSession?.pendingRequestIds).toContain("req-approve-1")

    const resolved = await client2.resolvePendingRequest({
      requestId: "req-approve-1",
      decision: "allow_once"
    })
    expect(resolved.resolved).toBe(true)

    // Event-driven wait for child stdout replay across the restart (bounded by 10s deadline)
    await Promise.race([
      bothChunksSeen,
      new Promise<void>((r) => setTimeout(r, 10_000)) // arch-allow-timer: bounded fallback deadline for real detached runner subprocess stdout
    ])
    const stdoutLines = received2
      .filter((e) => e.sessionId === "ses-live-1" && e.kind === "stdout_line")
      .map((e) => e.payload["line"])
    expect(stdoutLines).toContain("chunk-before-restart")
    expect(stdoutLines).toContain("chunk-during-detached-window")
  }, 30_000)

  it("supersedes an older runner on version upgrade, drains its active turn, and merges its outbox", async () => {
    const stateRootDir = makeTempDir("oa-runner-supersede-")

    const clientV1 = new DetachedAgentRunnerClient({
      version: "1.0.0",
      stateRootDir,
      autoAckEvents: false
    })
    clientsToStop.push(clientV1)
    const descV1 = await clientV1.ensureConnected()

    await clientV1.spawnSession({
      sessionId: "ses-draining",
      runtime: "antigravity-acp",
      command: process.execPath,
      args: [
        "-e",
        `
        setTimeout(() => {
          console.log("emitted-while-superseded-and-draining");
          process.exit(0);
        }, 250);
        `
      ],
      cwd: stateRootDir
    })

    await clientV1.stop({ scope: "restart" })

    // Updated app boots with version 2.0.0 -> marks 1.0.0 runner supersededAt and starts new runner
    const clientV2 = new DetachedAgentRunnerClient({
      version: "2.0.0",
      stateRootDir,
      autoAckEvents: false
    })
    clientsToStop.push(clientV2)
    const descV2 = await clientV2.ensureConnected()
    expect(descV2.pid).not.toBe(descV1.pid)

    // Wait for superseded Runner V1 to finish its in-flight turn and exit automatically
    const deadline = Date.now() + 4_000
    while (defaultIsProcessAlive(descV1.pid) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100))
    }
    expect(defaultIsProcessAlive(descV1.pid)).toBe(false)

    // Runner V2 adopts and replays Runner V1's kept session events!
    const adoptedEvents = await clientV2.replayUnackedEvents("ses-draining")
    const lines = adoptedEvents
      .filter((e) => e.kind === "stdout_line")
      .map((e) => e.payload["line"])
    expect(lines).toContain("emitted-while-superseded-and-draining")
  }, 30_000)

  it("auto-denies stale tool approvals from dead runners and merges outboxes deterministically", () => {
    const outboxRoot = makeTempDir("oa-outbox-unit-")
    const crashedOutbox = new SessionEventOutbox({
      outboxRoot,
      runnerId: "runner-dead",
      pid: 999999,
      version: "1.0.0"
    })
    crashedOutbox.appendEvent({
      sessionId: "s1",
      kind: "assistant_delta",
      payload: { text: "hello" }
    })
    crashedOutbox.recordPendingRequest({
      requestId: "orphan-req-1",
      sessionId: "s1",
      kind: "toolApproval",
      payload: { tool: "Edit" },
      createdAtMs: Date.now()
    })

    const freshOutbox = new SessionEventOutbox({
      outboxRoot,
      runnerId: "runner-live",
      pid: process.pid,
      version: "1.0.1"
    })

    const denied = denyStaleToolApprovalsOnRecovery({
      outboxRoot,
      ownRunnerId: "runner-live",
      targetOutbox: freshOutbox,
      isPidAlive: (pid) => pid === process.pid
    })
    expect(denied).toBe(1)

    const merged = mergeAdoptedOutboxes({
      outboxRoot,
      ownRunnerId: "runner-live",
      targetOutbox: freshOutbox,
      isPidAlive: (pid) => pid === process.pid
    })
    expect(merged.length).toBe(1)

    const unacked = freshOutbox.getUnackedEvents("s1")
    expect(unacked.map((e) => e.kind)).toEqual(["stale_request_denied", "assistant_delta"])
  })

  it("hosts a live agy acp --stdio process across a QuitScope 'restart' reconnect when agy is installed", async () => {
    const agyCandidate = path.join(os.homedir(), ".local", "bin", "agy")
    if (!fs.existsSync(agyCandidate)) return

    const stateRootDir = makeTempDir("oa-runner-live-agy-")
    const clientA = new DetachedAgentRunnerClient({
      version: "1.0.0",
      stateRootDir,
      autoAckEvents: false
    })
    clientsToStop.push(clientA)
    const descA = await clientA.ensureConnected()

    const initRpc = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } },
        clientInfo: { name: "openagents-runner-test", version: "1.0.0" }
      }
    })

    const spawnAgy = await clientA.spawnSession({
      sessionId: "ses-real-agy",
      runtime: "antigravity-acp",
      command: agyCandidate,
      args: ["acp", "--stdio", "--process-per-session", "--disable-telemetry"],
      cwd: stateRootDir,
      env: {
        SSH_CONNECTION: "1",
        GIT_TERMINAL_PROMPT: "0",
        AGY_CLI_DISABLE_AUTO_UPDATE: "true"
      },
      initialStdin: `${initRpc}\n`
    })
    expect(spawnAgy.pid).toBeGreaterThan(1)

    await clientA.stop({ scope: "restart" })
    expect(defaultIsProcessAlive(descA.pid)).toBe(true)

    const clientB = new DetachedAgentRunnerClient({
      version: "1.0.0",
      stateRootDir,
      autoAckEvents: false
    })
    clientsToStop.push(clientB)
    await clientB.ensureConnected()

    // Poll up to 4s for agy acp's initialize JSON-RPC reply inside the detached runner's outbox
    let foundInitReply = false
    const deadline = Date.now() + 4_000
    while (Date.now() < deadline && !foundInitReply) {
      const events = await clientB.replayUnackedEvents("ses-real-agy")
      for (const ev of events) {
        if (ev.kind === "stdout_line" && typeof ev.payload["line"] === "string") {
          const line = ev.payload["line"]
          if (line.startsWith("{") && line.includes('"protocolVersion"')) {
            foundInitReply = true
            break
          }
        }
      }
      if (!foundInitReply) await new Promise((r) => setTimeout(r, 100))
    }
    expect(foundInitReply).toBe(true)
    await clientB.cancelSession("ses-real-agy")
  })
})

describe("Private-Ref Git Checkpointer (#14342)", () => {
  it("saves and restores tracked + untracked files without mutating HEAD or .git/index", async () => {
    const repoDir = makeTempDir("oa-checkpoint-repo-")
    runGitSync(repoDir, ["init"])
    fs.writeFileSync(path.join(repoDir, "tracked.txt"), "v1\n")
    runGitSync(repoDir, ["add", "tracked.txt"])
    runGitSync(repoDir, ["commit", "-m", "initial"])

    const headBefore = runGitSync(repoDir, ["rev-parse", "HEAD"])
    fs.writeFileSync(path.join(repoDir, "tracked.txt"), "v2-dirty\n")
    fs.writeFileSync(path.join(repoDir, "untracked.txt"), "brand-new\n")

    const indexPath = path.join(repoDir, ".git", "index")
    const indexShaBefore = createHash("sha256")
      .update(fs.readFileSync(indexPath))
      .digest("hex")

    const saved = await saveGitCheckpoint({
      cwd: repoDir,
      checkpointId: "turn-1",
      message: "Before risky refactor"
    })
    expect(saved.ok).toBe(true)
    expect(saved.code).toBe(0)
    expect(saved.refName).toBe("refs/openagents-checkpoints/turn-1")

    // Verify zero mutation to HEAD or .git/index
    expect(runGitSync(repoDir, ["rev-parse", "HEAD"])).toBe(headBefore)
    const indexShaAfterSave = createHash("sha256")
      .update(fs.readFileSync(indexPath))
      .digest("hex")
    expect(indexShaAfterSave).toBe(indexShaBefore)

    // Mutate working tree further + add extra file
    fs.writeFileSync(path.join(repoDir, "tracked.txt"), "v3-broken\n")
    fs.rmSync(path.join(repoDir, "untracked.txt"))
    fs.writeFileSync(path.join(repoDir, "extra-after-cp.txt"), "remove-me\n")

    const list = await listGitCheckpoints(repoDir)
    expect(list.some((c) => c.checkpointId === "turn-1")).toBe(true)

    const restored = await restoreGitCheckpoint({
      cwd: repoDir,
      checkpointId: "turn-1"
    })
    expect(restored.ok).toBe(true)
    expect(restored.code).toBe(0)
    expect(fs.readFileSync(path.join(repoDir, "tracked.txt"), "utf8")).toBe("v2-dirty\n")
    expect(fs.readFileSync(path.join(repoDir, "untracked.txt"), "utf8")).toBe("brand-new\n")
    expect(fs.existsSync(path.join(repoDir, "extra-after-cp.txt"))).toBe(false)
    expect(runGitSync(repoDir, ["rev-parse", "HEAD"])).toBe(headBefore)
    expect(
      createHash("sha256").update(fs.readFileSync(indexPath)).digest("hex")
    ).toBe(indexShaBefore)
  })

  it("refuses with 101 on rebase/merge busy, 102 on unmerged index, and 103 on unrelated root", async () => {
    const repoDir = makeTempDir("oa-checkpoint-busy-")
    runGitSync(repoDir, ["init", "-b", "main"])
    fs.writeFileSync(path.join(repoDir, "a.txt"), "base\n")
    runGitSync(repoDir, ["add", "a.txt"])
    runGitSync(repoDir, ["commit", "-m", "base"])

    // Simulate active rebase-merge marker -> 101
    const rebaseDir = path.join(repoDir, ".git", "rebase-merge")
    fs.mkdirSync(rebaseDir)
    const busy101 = await checkGitBusyState(repoDir)
    expect(busy101.busy).toBe(true)
    expect(busy101.code).toBe(GIT_BUSY_EXIT_REBASE_OR_MERGE)
    const save101 = await saveGitCheckpoint({ cwd: repoDir, checkpointId: "cp-101" })
    expect(save101.ok).toBe(false)
    expect(save101.code).toBe(GIT_BUSY_EXIT_REBASE_OR_MERGE)
    fs.rmSync(rebaseDir, { recursive: true, force: true })

    // Create a real merge conflict -> 101 (with MERGE_HEAD) and 102 (unmerged index without MERGE_HEAD)
    runGitSync(repoDir, ["checkout", "-b", "side"])
    fs.writeFileSync(path.join(repoDir, "a.txt"), "side\n")
    runGitSync(repoDir, ["commit", "-am", "side"])
    runGitSync(repoDir, ["checkout", "main"])
    fs.writeFileSync(path.join(repoDir, "a.txt"), "main\n")
    runGitSync(repoDir, ["commit", "-am", "main"])
    try {
      runGitSync(repoDir, ["merge", "side"])
    } catch {
      // expected conflict
    }
    const busyMerge = await checkGitBusyState(repoDir)
    expect(busyMerge.code).toBe(GIT_BUSY_EXIT_REBASE_OR_MERGE)

    // Remove MERGE_HEAD while keeping unmerged index stages -> 102
    fs.rmSync(path.join(repoDir, ".git", "MERGE_HEAD"), { force: true })
    const busy102 = await checkGitBusyState(repoDir)
    expect(busy102.busy).toBe(true)
    expect(busy102.code).toBe(GIT_BUSY_EXIT_UNMERGED_INDEX)
    runGitSync(repoDir, ["reset", "--hard", "HEAD"])

    // Save a valid checkpoint, then switch to an orphan root commit -> restore must refuse with 103
    const validCp = await saveGitCheckpoint({ cwd: repoDir, checkpointId: "cp-main" })
    expect(validCp.ok).toBe(true)
    runGitSync(repoDir, ["checkout", "--orphan", "unrelated-root"])
    fs.writeFileSync(path.join(repoDir, "orphan.txt"), "orphan\n")
    runGitSync(repoDir, ["add", "orphan.txt"])
    runGitSync(repoDir, ["commit", "-m", "orphan root"])

    const restore103 = await restoreGitCheckpoint({ cwd: repoDir, checkpointId: "cp-main" })
    expect(restore103.ok).toBe(false)
    expect(restore103.code).toBe(GIT_BUSY_EXIT_UNRELATED_ROOT)
  })
})
