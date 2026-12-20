/**
 * Regression test for #14941: daemon-backed `makeChatSessionDriver` sessions must
 * persist `.jsonl` transcripts under `<homeDir>/.openagents/psionic-code/sessions/`,
 * populate non-null `transcriptHeadUuid` on turn snapshots, project into
 * `.session-catalog.sqlite` so `listSavedSessions` / `/resume` discover them,
 * avoid duplicating active sessions in `listSessions({ includeCatalog: true })`,
 * and respect `persistSession: false` / custom `sessionFactory` isolation.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { makePsionicClient } from "@openagentsinc/agent/client/index.ts"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  listSavedSessions,
  loadSavedSession,
  resolveSessionsDir
} from "../src/chat/transcript.ts"
import {
  PsionicDaemonServer,
  resolveTuiServerConnection
} from "../src/server/index.ts"

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const mockEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

function makeSseResponse(text: string): Response {
  const payload =
    `data: ${JSON.stringify({
      choices: [{ delta: { content: text }, finish_reason: "stop" }],
      usage: { prompt_tokens: 24, completion_tokens: 12 }
    })}\n\n` + `data: [DONE]\n\n`
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Daemon transcript persistence (#14941)", () => {
  it("writes JSONL transcripts, populates transcriptHeadUuid, indexes .session-catalog.sqlite, and supports resume across daemon restarts", async () => {
    const tmpRoot = makeTempDir("oa-daemon-transcript-")
    const tmpHome = path.join(tmpRoot, "home")
    const daemonDir = path.join(tmpRoot, "daemon")
    const wsDir = path.join(tmpRoot, "ws")
    fs.mkdirSync(tmpHome, { recursive: true })
    fs.mkdirSync(wsDir, { recursive: true })

    let turnReply = "First reply from daemon session."
    const daemon = new PsionicDaemonServer({
      daemonDir,
      homeDir: tmpHome,
      defaultCwd: wsDir,
      port: 0,
      defaultEndpoint: mockEndpoint,
      defaultSessionOptions: {
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      },
      fetchImpl: async () => makeSseResponse(turnReply)
    })

    let createdSessionId = ""
    try {
      const state = await daemon.start()
      const client = makePsionicClient({
        baseUrl: state.url,
        token: state.token,
        directory: wsDir
      })

      const created = await Effect.runPromise(client.createSession({ cwd: wsDir }))
      createdSessionId = created.id

      const promptRes = await Effect.runPromise(
        client.prompt(createdSessionId, {
          prompt: "Remember the canary phrase alpha-42",
          wait: true
        })
      )
      expect(promptRes.accepted).toBe(true)

      const snapshot = await Effect.runPromise(client.getSnapshot(createdSessionId))
      expect(snapshot.turnSnapshots.length).toBeGreaterThanOrEqual(1)
      const turn1Snap = snapshot.turnSnapshots[0] as {
        readonly transcriptHeadUuid?: string | null
        readonly userPromptUuid?: string
      }
      expect(typeof turn1Snap.transcriptHeadUuid).toBe("string")
      expect(turn1Snap.transcriptHeadUuid).not.toBeNull()
      expect(turn1Snap.transcriptHeadUuid!.length).toBeGreaterThan(0)
      expect(typeof turn1Snap.userPromptUuid).toBe("string")

      // Active session should not be duplicated when includeCatalog=true
      const listedActiveWithCatalog = await Effect.runPromise(
        client.listSessions({ directory: wsDir, includeCatalog: true })
      )
      const matchingActive = listedActiveWithCatalog.filter((s) => s.id === createdSessionId)
      expect(matchingActive).toHaveLength(1)

      await Effect.runPromise(client.removeSession(createdSessionId))
    } finally {
      await daemon.stop()
    }

    const sessionsDir = resolveSessionsDir(tmpHome)
    expect(fs.existsSync(sessionsDir)).toBe(true)

    const jsonlFiles = fs
      .readdirSync(sessionsDir)
      .filter((f) => f.endsWith(".jsonl") && !f.endsWith(".atif.jsonl") && !f.endsWith(".atif-e.jsonl"))
    expect(jsonlFiles).toContain(`${createdSessionId}.jsonl`)

    const transcriptPath = path.join(sessionsDir, `${createdSessionId}.jsonl`)
    const records = fs
      .readFileSync(transcriptPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>)

    const startRec = records.find((r) => r["type"] === "session_start")
    const userRec = records.find((r) => r["type"] === "user_prompt")
    const assistantRec = records.find((r) => r["type"] === "assistant_turn")

    expect(startRec).toBeDefined()
    expect(startRec?.["sessionId"]).toBe(createdSessionId)
    expect(startRec?.["cwd"]).toBe(path.resolve(wsDir))
    expect(userRec).toBeDefined()
    expect(userRec?.["prompt"]).toBe("Remember the canary phrase alpha-42")
    expect(assistantRec).toBeDefined()
    expect(assistantRec?.["text"]).toBe("First reply from daemon session.")
    expect(typeof userRec?.["uuid"]).toBe("string")
    expect(userRec?.["parentUuid"]).toBe(startRec?.["uuid"])
    expect(assistantRec?.["parentUuid"]).toBe(userRec?.["uuid"])

    // Catalog discovery via listSavedSessions and loadSavedSession (/resume)
    expect(fs.existsSync(path.join(sessionsDir, ".session-catalog.sqlite"))).toBe(true)
    const saved = listSavedSessions({ cwd: wsDir, homeDir: tmpHome })
    expect(saved.length).toBeGreaterThanOrEqual(1)
    const match = saved.find((s) => String(s.sessionId) === createdSessionId)
    expect(match).toBeDefined()
    expect(match?.turns).toBe(1)
    expect(match?.firstPrompt).toBe("Remember the canary phrase alpha-42")
    expect(match?.filePath).toBe(transcriptPath)

    const loaded = loadSavedSession(createdSessionId, { cwd: wsDir, homeDir: tmpHome })
    expect(loaded).toBeDefined()
    expect(loaded?.restoredTurns).toHaveLength(1)
    expect(loaded?.restoredTurns[0]?.prompt).toBe("Remember the canary phrase alpha-42")
    expect(loaded?.restoredTurns[0]?.reply).toBe("First reply from daemon session.")

    // Restart daemon and verify includeCatalog + resumeSessionID continue the same transcript
    turnReply = "Second reply after resume."
    const daemon2 = new PsionicDaemonServer({
      daemonDir: path.join(tmpRoot, "daemon2"),
      homeDir: tmpHome,
      defaultCwd: wsDir,
      port: 0,
      defaultEndpoint: mockEndpoint,
      defaultSessionOptions: {
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      },
      fetchImpl: async () => makeSseResponse(turnReply)
    })

    try {
      const state2 = await daemon2.start()
      const client2 = makePsionicClient({
        baseUrl: state2.url,
        token: state2.token,
        directory: wsDir
      })

      const catalogList = await Effect.runPromise(
        client2.listSessions({ directory: wsDir, includeCatalog: true })
      )
      expect(catalogList.some((s) => s.id === createdSessionId)).toBe(true)

      const resumed = await Effect.runPromise(
        client2.createSession({
          cwd: wsDir,
          resumeSessionID: createdSessionId
        })
      )
      await Effect.runPromise(
        client2.prompt(resumed.id, {
          prompt: "Follow up question",
          wait: true
        })
      )
      await Effect.runPromise(client2.removeSession(resumed.id))
    } finally {
      await daemon2.stop()
    }

    const reloaded = loadSavedSession(createdSessionId, { cwd: wsDir, homeDir: tmpHome })
    expect(reloaded?.restoredTurns).toHaveLength(2)
    expect(reloaded?.restoredTurns[1]?.prompt).toBe("Follow up question")
    expect(reloaded?.restoredTurns[1]?.reply).toBe("Second reply after resume.")
  })

  it("respects persistSession: false and does not interfere with custom sessionFactory", async () => {
    const tmpRoot = makeTempDir("oa-daemon-transcript-optout-")
    const tmpHome = path.join(tmpRoot, "home")
    const wsDir = path.join(tmpRoot, "ws")
    fs.mkdirSync(tmpHome, { recursive: true })
    fs.mkdirSync(wsDir, { recursive: true })

    // 1. persistSession: false writes nothing under tmpHome sessionsDir
    const noPersistBridge = await resolveTuiServerConnection({
      standalone: true,
      homeDir: tmpHome,
      persistSession: false,
      directory: wsDir,
      defaultEndpoint: mockEndpoint,
      defaultSessionOptions: {
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      },
      fetchImpl: async () => makeSseResponse("Ephemeral reply")
    })
    try {
      const s = await noPersistBridge.ensureSession({ cwd: wsDir })
      await Effect.runPromise(
        noPersistBridge.client.prompt(s.id, { prompt: "Do not persist this", wait: true })
      )
    } finally {
      await noPersistBridge.close()
    }

    const sessionsDir = resolveSessionsDir(tmpHome)
    const listTranscriptFiles = (): ReadonlyArray<string> =>
      fs.existsSync(sessionsDir)
        ? fs.readdirSync(sessionsDir).filter((f) => f.endsWith(".jsonl"))
        : []
    expect(listTranscriptFiles()).toEqual([])
    expect(fs.existsSync(path.join(sessionsDir, ".session-catalog.sqlite"))).toBe(false)
    expect(listSavedSessions({ cwd: wsDir, homeDir: tmpHome })).toEqual([])

    // 2. Custom sessionFactory retains full ownership and writes nothing unless it creates its own transcript
    let factoryCalled = false
    const customBridge = await resolveTuiServerConnection({
      standalone: true,
      homeDir: tmpHome,
      directory: wsDir,
      fetchImpl: async () => makeSseResponse("Factory reply"),
      sessionFactory: ({ cwd }) => {
        factoryCalled = true
        return new ChatSession(
          mockEndpoint,
          undefined,
          [],
          "local",
          undefined,
          [],
          cwd,
          undefined,
          {
            homeDir: tmpHome,
            decisionSettings: { enabled: false },
            loadSettingsPermissions: false,
            headless: true
          }
        )
      }
    })
    try {
      const s = await customBridge.ensureSession({ cwd: wsDir })
      await Effect.runPromise(
        customBridge.client.prompt(s.id, { prompt: "Factory prompt", wait: true })
      )
    } finally {
      await customBridge.close()
    }

    expect(factoryCalled).toBe(true)
    expect(listTranscriptFiles()).toEqual([])
    expect(fs.existsSync(path.join(sessionsDir, ".session-catalog.sqlite"))).toBe(false)
    expect(listSavedSessions({ cwd: wsDir, homeDir: tmpHome })).toEqual([])
  })
})
