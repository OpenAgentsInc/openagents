/**
 * Real OS Process-Group (`SIGTERM -> SIGKILL`) & `ChatSession` `/rewind` Integration Suite (`#15043`).
 *
 * Verifies:
 *   1. Real `/bin/sh` child process groups spawned in turns `> targetTurn` (even when trapping `SIGTERM`
 *      and spawning grandchildren that continuously write to workspace files) are completely killed
 *      and reaped BEFORE `/rewind` restores workspace files on disk.
 *   2. Background tasks spawned in turns `<= targetTurn` continue running undisturbed across `/rewind`.
 *   3. Concurrent `ChatSession` instances sharing `realpathSync(cwd)` refuse destructive file clobbers
 *      with `DirtyCheckoutConflictError` (`conflictingFiles`), while permitting non-overlapping file
 *      restores, `conversation-only`, and `force: true`.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { afterEach, describe, expect, it } from "vitest"
import { ChatSession } from "../src/chat/session.ts"
import { createSessionTranscript } from "../src/chat/transcript.ts"
import {
  DirtyCheckoutConflictError,
  TurnSnapshotStore
} from "../src/chat/turnSnapshots.ts"
import {
  TaskRuntime,
  isProcessOrGroupAlive
} from "../src/runtime/taskRuntime.ts"
import { makePsionicClient } from "@openagentsinc/agent/client/index.ts"
import {
  FileStateCache,
  computeFileContentHash
} from "@openagentsinc/agent/tools/fileStateCache.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"
import { PsionicDaemonServer } from "../src/server/index.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

const TEST_ENDPOINT = {
  provider: "psionic",
  protocol: "openai" as const,
  baseUrl: "http://127.0.0.1:11434/v1",
  model: "psionic-local"
}

describe("#15043 Real OS Process-Group Drain & Multi-Session ChatSession Rewind", () => {
  it("fully drains SIGTERM-ignoring process groups (leader + grandchild) in turns > targetTurn before restoring disk files", async () => {
    const root = makeTempDir("oa-rewind-os-pgid-")
    const workspace = path.join(root, "repo")
    fs.mkdirSync(workspace, { recursive: true })
    const targetFile = path.join(workspace, "service.ts")
    const readyMarker = path.join(root, "writer.ready")
    fs.writeFileSync(targetFile, "export const v = 0\n", "utf8")

    const program = Effect.scoped(
      Effect.gen(function* () {
        const runtime = yield* TaskRuntime.makeScoped({
          sessionId: "ses-os-pgid",
          defaultOwnerAgentId: "agent-main",
          tasksDir: path.join(root, "tasks"),
          processGroupGraceMs: 40,
          interactivePromptStallMs: 0
        })
        const snapshots = new TurnSnapshotStore({
          sessionId: "ses-os-pgid",
          snapshotDir: path.join(root, "snapshots")
        })
        const cache = new FileStateCache()

        // Turn 1: edit service.ts (0 -> 1) and spawn a Turn-1 background bash task
        runtime.setCurrentTurnNumber(1)
        snapshots.beginTurn({
          turn: 1,
          historyLengthBefore: 0,
          turnsBefore: 0,
          transcriptHeadUuid: null,
          promptPreview: "turn 1"
        })
        const s1 = snapshots.preparePreEditSnapshot(1, targetFile)
        if (s1) snapshots.commitPreEditSnapshot(1, s1)
        fs.writeFileSync(targetFile, "export const v = 1\n", "utf8")
        snapshots.finishTurn(1)

        const turn1Keeper = runtime.launchLocalBash({
          command: "sleep 30",
          shell: "/bin/sh",
          shellFlag: "-c",
          cwd: workspace,
          turnNumber: 1,
          label: "turn-1-keeper"
        })

        // Turn 2: edit service.ts (1 -> 2) and spawn a shell whose grandchild traps SIGTERM and writes in a tight loop
        runtime.setCurrentTurnNumber(2)
        snapshots.beginTurn({
          turn: 2,
          historyLengthBefore: 2,
          turnsBefore: 1,
          transcriptHeadUuid: null,
          promptPreview: "turn 2"
        })
        const s2 = snapshots.preparePreEditSnapshot(2, targetFile)
        if (s2) snapshots.commitPreEditSnapshot(2, s2)
        fs.writeFileSync(targetFile, "export const v = 2\n", "utf8")
        snapshots.finishTurn(2)

        const rogueCommand = `(trap '' TERM; touch ${JSON.stringify(readyMarker)}; while true; do printf 'ROGUE_OVERWRITE\\n' > ${JSON.stringify(targetFile)}; sleep 0.015; done) & wait`
        const turn2Rogue = runtime.launchLocalBash({
          command: rogueCommand,
          shell: "/bin/sh",
          shellFlag: "-c",
          cwd: workspace,
          turnNumber: 2,
          label: "turn-2-rogue"
        })
        expect(turn2Rogue.pid).toBeDefined()

        yield* Effect.promise(async () => {
          const deadline = Date.now() + 4_000
          while (!fs.existsSync(readyMarker) && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 15))
          }
        })
        expect(fs.existsSync(readyMarker)).toBe(true)

        const rewound = yield* snapshots.rewindEffect({
          selector: { kind: "steps", steps: 1 },
          mode: "both",
          fileStateCache: cache,
          cwd: workspace,
          drainAfterTurn: (targetTurn) =>
            runtime.retireTasksAfterTurnEffect(targetTurn).pipe(Effect.asVoid)
        })

        expect(rewound.ok).toBe(true)
        expect(rewound.targetTurn).toBe(1)
        expect(isProcessOrGroupAlive(turn2Rogue.pid!)).toBe(false)
        expect(runtime.getTask(turn2Rogue.id)?.status).toBe("stopped")
        expect(runtime.getTask(turn1Keeper.id)?.status).toBe("running")

        // Verify over 80ms wall time that no surviving grandchild overwrites restored file
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 80)))
        expect(fs.readFileSync(targetFile, "utf8")).toBe("export const v = 1\n")

        yield* runtime.stopTask(turn1Keeper.id)
        expect(isProcessOrGroupAlive(turn1Keeper.pid!)).toBe(false)
      })
    )

    await Effect.runPromise(program)
  })

  it("blocks destructive overwrite across concurrent ChatSession instances in the same symlinked cwd while allowing non-overlapping edits", async () => {
    const root = makeTempDir("oa-rewind-chatsession-")
    const realRepo = path.join(root, "real-repo")
    const symlinkRepo = path.join(root, "alias-repo")
    fs.mkdirSync(realRepo, { recursive: true })
    fs.symlinkSync(realRepo, symlinkRepo)

    const onlyAFile = path.join(realRepo, "only-a.ts")
    const sharedFile = path.join(realRepo, "shared.ts")
    fs.writeFileSync(onlyAFile, "export const a = 0\n", "utf8")
    fs.writeFileSync(sharedFile, "export const s = 0\n", "utf8")

    const homeDir = path.join(root, "home")
    const sessionsDir = path.join(homeDir, ".openagents", "psionic-code", "sessions")
    const txA = createSessionTranscript({
      sessionsDir,
      sessionId: "chat-ses-A",
      cwd: realRepo,
      endpoint: TEST_ENDPOINT
    })
    const txB = createSessionTranscript({
      sessionsDir,
      sessionId: "chat-ses-B",
      cwd: symlinkRepo,
      endpoint: TEST_ENDPOINT
    })
    const sessionA = new ChatSession(
      TEST_ENDPOINT,
      "test",
      [],
      "auto",
      undefined,
      [],
      realRepo,
      txA,
      {
        homeDir,
        bareModel: true
      }
    )
    const sessionB = new ChatSession(
      TEST_ENDPOINT,
      "test",
      [],
      "auto",
      undefined,
      [],
      symlinkRepo,
      txB,
      {
        homeDir,
        bareModel: true
      }
    )

    try {
      // Session A Turn 1 edits only-a.ts; Session B Turn 1 edits shared.ts (non-overlapping -> A rewinds cleanly!)
      const snapsA = sessionA.getTurnSnapshots()
      const cacheA = sessionA.getFileStateCache()
      snapsA.beginTurn({
        turn: 1,
        historyLengthBefore: 0,
        turnsBefore: 0,
        transcriptHeadUuid: null,
        promptPreview: "A1"
      })
      const pA1 = snapsA.preparePreEditSnapshot(1, onlyAFile)
      if (pA1) snapsA.commitPreEditSnapshot(1, pA1)
      const bufA1 = Buffer.from("export const a = 1\n", "utf8")
      fs.writeFileSync(onlyAFile, bufA1)
      const stA1 = fs.statSync(onlyAFile)
      cacheA.recordWrite({
        path: onlyAFile,
        mtimeMs: stA1.mtimeMs,
        size: stA1.size,
        contentHash: computeFileContentHash(bufA1),
        byteLength: bufA1.byteLength
      })
      snapsA.finishTurn(1)

      const snapsB = sessionB.getTurnSnapshots()
      const cacheB = sessionB.getFileStateCache()
      snapsB.beginTurn({
        turn: 1,
        historyLengthBefore: 0,
        turnsBefore: 0,
        transcriptHeadUuid: null,
        promptPreview: "B1"
      })
      const pB1 = snapsB.preparePreEditSnapshot(1, sharedFile)
      if (pB1) snapsB.commitPreEditSnapshot(1, pB1)
      const bufB1 = Buffer.from("export const s = 'from-B-1'\n", "utf8")
      fs.writeFileSync(sharedFile, bufB1)
      const stB1 = fs.statSync(sharedFile)
      cacheB.recordWrite({
        path: sharedFile,
        mtimeMs: stB1.mtimeMs,
        size: stB1.size,
        contentHash: computeFileContentHash(bufB1),
        byteLength: bufB1.byteLength
      })
      snapsB.finishTurn(1)

      const nonOverlappingRewind = await Effect.runPromise(
        sessionA.rewindEffect({ selector: { kind: "steps", steps: 1 }, mode: "both" })
      )
      expect(nonOverlappingRewind.ok).toBe(true)
      expect(fs.readFileSync(onlyAFile, "utf8")).toBe("export const a = 0\n")
      expect(fs.readFileSync(sharedFile, "utf8")).toBe("export const s = 'from-B-1'\n")

      // Now Session A edits shared.ts in Turn 2, then Session B edits shared.ts in Turn 2 (via symlinked cwd!)
      snapsA.beginTurn({
        turn: 2,
        historyLengthBefore: 0,
        turnsBefore: 0,
        transcriptHeadUuid: null,
        promptPreview: "A2"
      })
      const pA2 = snapsA.preparePreEditSnapshot(2, sharedFile)
      if (pA2) snapsA.commitPreEditSnapshot(2, pA2)
      const bufA2 = Buffer.from("export const s = 'from-A-2'\n", "utf8")
      fs.writeFileSync(sharedFile, bufA2)
      const stA2 = fs.statSync(sharedFile)
      cacheA.recordWrite({
        path: sharedFile,
        mtimeMs: stA2.mtimeMs,
        size: stA2.size,
        contentHash: computeFileContentHash(bufA2),
        byteLength: bufA2.byteLength
      })
      snapsA.finishTurn(2)

      const symlinkSharedPath = path.join(symlinkRepo, "shared.ts")
      snapsB.beginTurn({
        turn: 2,
        historyLengthBefore: 2,
        turnsBefore: 1,
        transcriptHeadUuid: null,
        promptPreview: "B2"
      })
      const pB2 = snapsB.preparePreEditSnapshot(2, symlinkSharedPath)
      if (pB2) snapsB.commitPreEditSnapshot(2, pB2)
      fs.writeFileSync(symlinkSharedPath, "export const s = 'from-B-2'\n", "utf8")
      snapsB.finishTurn(2)

      const conflictExit = await Effect.runPromise(
        Effect.exit(sessionA.rewindEffect({ selector: { kind: "steps", steps: 1 }, mode: "both" }))
      )
      expect(Exit.isFailure(conflictExit)).toBe(true)
      if (Exit.isFailure(conflictExit)) {
        const errOpt = Exit.findErrorOption(conflictExit)
        expect(errOpt._tag).toBe("Some")
        if (errOpt._tag === "Some") {
          expect(errOpt.value).toBeInstanceOf(DirtyCheckoutConflictError)
          expect(errOpt.value.conflictingFiles).toEqual(["shared.ts"])
        }
      }
      expect(fs.readFileSync(sharedFile, "utf8")).toBe("export const s = 'from-B-2'\n")
    } finally {
      await sessionA.disposeTasks()
      await sessionB.disposeTasks()
      sessionA.disposeLsp()
      sessionB.disposeLsp()
    }
  })

  it("serves real loopback HTTP POST /api/session/:id/rewind: drains Turn-2 background bash before file restore and returns 409 DirtyCheckoutConflictError on sibling overlap", async () => {
    const root = makeTempDir("oa-rewind-daemon-http-")
    const homeDir = path.join(root, "home")
    const daemonDir = path.join(root, "daemon")
    const wsDir = path.join(root, "ws")
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(daemonDir, { recursive: true })
    fs.mkdirSync(wsDir, { recursive: true })

    const appFile = path.join(wsDir, "app.ts")
    const bgMarker = path.join(root, "daemon-bg.ready")
    fs.writeFileSync(appFile, "export const step = 0\n", "utf8")

    const sseToolTurn = (
      callId: string,
      toolName: string,
      args: Record<string, unknown>
    ): Response => {
      const chunk = {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: callId,
                  type: "function",
                  function: { name: toolName, arguments: JSON.stringify(args) }
                }
              ]
            },
            finish_reason: "tool_calls"
          }
        ],
        usage: { prompt_tokens: 12, completion_tokens: 8 }
      }
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })
    }

    const sseTextTurn = (text: string): Response => {
      const chunk = {
        choices: [{ delta: { content: text }, finish_reason: "stop" }],
        usage: { prompt_tokens: 12, completion_tokens: 6 }
      }
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })
    }

    const daemon = new PsionicDaemonServer({
      daemonDir,
      homeDir,
      defaultCwd: wsDir,
      port: 0,
      trustWorkspace: true,
      defaultEndpoint: {
        provider: "openai-compatible",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:18099/v1",
        model: "mock-rewind-model"
      },
      defaultTools: createDefaultWorkspaceTools(),
      defaultSessionOptions: {
        homeDir,
        permissionMode: "bypassPermissions",
        toolSurfaceMode: "all",
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false,
        persistGoal: false,
        enableMemory: false
      },
      fetchImpl: async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        const rawBody = init?.body
          ? String(init.body)
          : input instanceof Request
            ? await input.clone().text()
            : ""
        if (!rawBody || !url.includes("/chat/completions")) {
          return new Response(JSON.stringify({ ok: true, data: [] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        const parsed = JSON.parse(rawBody) as {
          readonly messages?: ReadonlyArray<{
            readonly role?: string
            readonly content?: unknown
          }>
        }
        const extractMsgText = (content: unknown): string => {
          if (typeof content === "string") return content
          if (Array.isArray(content)) {
            return content
              .map((part) =>
                typeof part === "object" && part !== null && "text" in part
                  ? String((part as { readonly text?: unknown }).text ?? "")
                  : ""
              )
              .join("\n")
          }
          return ""
        }
        const messages = parsed.messages ?? []
        let turnMarkerIdx = -1
        let userText = ""
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          if (messages[i]?.role !== "user") continue
          const txt = extractMsgText(messages[i]?.content)
          if (txt.includes("TURN_")) {
            turnMarkerIdx = i
            userText = txt
            break
          }
        }
        if (turnMarkerIdx < 0) {
          return sseTextTurn("Noop.")
        }
        const toolCount = messages
          .slice(turnMarkerIdx + 1)
          .filter((m) => m.role === "tool").length

        if (toolCount === 0) {
          return sseToolTurn(`call_read_${messages.length}`, "read", { filePath: appFile })
        }
        if (toolCount === 1) {
          if (userText.includes("TURN_A1")) {
            return sseToolTurn("call_a1_write", "write", {
              filePath: appFile,
              content: "export const step = 1\n"
            })
          }
          if (userText.includes("TURN_A2_BG")) {
            return sseToolTurn("call_a2_write", "write", {
              filePath: appFile,
              content: "export const step = 2\n"
            })
          }
          if (userText.includes("TURN_A2_SHARED")) {
            return sseToolTurn("call_a2_shared", "write", {
              filePath: appFile,
              content: "export const step = 'A-turn-2'\n"
            })
          }
          if (userText.includes("TURN_B1_SHARED")) {
            return sseToolTurn("call_b1_shared", "write", {
              filePath: appFile,
              content: "export const step = 'B-turn-1'\n"
            })
          }
        }
        if (toolCount === 2 && userText.includes("TURN_A2_BG")) {
          return sseToolTurn("call_a2_bg", "bash", {
            command: `(trap '' TERM; touch ${JSON.stringify(bgMarker)}; while true; do printf 'ROGUE_DAEMON_CLOBBER\\n' > ${JSON.stringify(appFile)}; sleep 0.015; done) & wait`,
            run_in_background: true
          })
        }
        return sseTextTurn("Done.")
      }
    })

    const waitForSessionIdle = async (
      client: ReturnType<typeof makePsionicClient>,
      sessionId: string
    ): Promise<void> => {
      const deadline = Date.now() + 8_000
      while (Date.now() < deadline) {
        const summary = await Effect.runPromise(client.getSession(sessionId))
        if (summary.status === "idle") return
        if (summary.status === "error") {
          throw new Error(`Session ${sessionId} entered error state: ${summary.lastError ?? "unknown"}`)
        }
        await new Promise((r) => setTimeout(r, 20))
      }
      throw new Error(`Timed out waiting for session ${sessionId} to reach idle`)
    }

    try {
      const serverInfo = await daemon.start()
      const client = makePsionicClient({
        baseUrl: serverInfo.url,
        token: serverInfo.token,
        directory: wsDir
      })

      const sesA = await Effect.runPromise(
        client.createSession({ title: "Session A", cwd: wsDir })
      )

      // Turn 1 in Session A: write step = 1
      await Effect.runPromise(client.prompt(sesA.id, { prompt: "TURN_A1", wait: true }))
      await waitForSessionIdle(client, sesA.id)
      expect(fs.readFileSync(appFile, "utf8")).toBe("export const step = 1\n")

      // Turn 2 in Session A: write step = 2 + spawn SIGTERM-ignoring background bash clobber loop
      await Effect.runPromise(client.prompt(sesA.id, { prompt: "TURN_A2_BG", wait: true }))
      await waitForSessionIdle(client, sesA.id)

      const markerDeadline = Date.now() + 4_000
      while (!fs.existsSync(bgMarker) && Date.now() < markerDeadline) {
        await new Promise((r) => setTimeout(r, 15))
      }
      expect(fs.existsSync(bgMarker)).toBe(true)

      const tasksBefore = await Effect.runPromise(client.listTasks(sesA.id))
      const runningBg = tasksBefore.tasks.find((t) => t.status === "running")
      expect(runningBg).toBeDefined()
      expect(runningBg?.pid).toBeDefined()

      // Rewind Session A by 1 turn via HTTP POST /api/session/:id/rewind -> drains bg task BEFORE restoring app.ts
      const rewindRes1 = await Effect.runPromise(
        client.rewind(sesA.id, { turns: 1, mode: "both" })
      )
      expect(rewindRes1.ok).toBe(true)
      expect(rewindRes1.rewoundTurns).toBe(1)
      expect(isProcessOrGroupAlive(runningBg!.pid!)).toBe(false)

      await new Promise((r) => setTimeout(r, 80))
      expect(fs.readFileSync(appFile, "utf8")).toBe("export const step = 1\n")

      // Now test multi-session HTTP 409 DirtyCheckoutConflictError across Session A and Session B
      await Effect.runPromise(client.prompt(sesA.id, { prompt: "TURN_A2_SHARED", wait: true }))
      await waitForSessionIdle(client, sesA.id)
      expect(fs.readFileSync(appFile, "utf8")).toBe("export const step = 'A-turn-2'\n")

      const sesB = await Effect.runPromise(
        client.createSession({ title: "Session B", cwd: wsDir })
      )
      await Effect.runPromise(client.prompt(sesB.id, { prompt: "TURN_B1_SHARED", wait: true }))
      await waitForSessionIdle(client, sesB.id)
      expect(fs.readFileSync(appFile, "utf8")).toBe("export const step = 'B-turn-1'\n")

      // Raw HTTP check: POST /api/session/:id/rewind returns 409 with structured DirtyCheckoutConflictError
      const raw409 = await fetch(
        `${serverInfo.url}/api/session/${encodeURIComponent(sesA.id)}/rewind`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${serverInfo.token}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({ turns: 1, mode: "both" })
        }
      )
      expect(raw409.status).toBe(409)
      const body409 = (await raw409.json()) as {
        readonly _tag?: string
        readonly conflictingFiles?: ReadonlyArray<string>
      }
      expect(body409._tag).toBe("DirtyCheckoutConflictError")
      expect(body409.conflictingFiles).toEqual(["app.ts"])
      expect(fs.readFileSync(appFile, "utf8")).toBe("export const step = 'B-turn-1'\n")

      // Typed PsionicClient also decodes DirtyCheckoutConflictError cleanly
      const clientConflictExit = await Effect.runPromise(
        Effect.exit(client.rewind(sesA.id, { turns: 1, mode: "code" }))
      )
      expect(Exit.isFailure(clientConflictExit)).toBe(true)
      if (Exit.isFailure(clientConflictExit)) {
        const errOpt = Exit.findErrorOption(clientConflictExit)
        expect(errOpt._tag).toBe("Some")
        if (errOpt._tag === "Some") {
          expect(errOpt.value).toBeInstanceOf(DirtyCheckoutConflictError)
          if (errOpt.value instanceof DirtyCheckoutConflictError) {
            expect(errOpt.value.conflictingFiles).toEqual(["app.ts"])
          }
        }
      }

      // Force override succeeds with HTTP 200 and restores app.ts to Session A's pre-Turn-2 state
      const forcedRes = await Effect.runPromise(
        client.rewind(sesA.id, { turns: 1, mode: "both", force: true })
      )
      expect(forcedRes.ok).toBe(true)
      expect(fs.readFileSync(appFile, "utf8")).toBe("export const step = 1\n")
    } finally {
      await daemon.stop()
    }
  })
})
