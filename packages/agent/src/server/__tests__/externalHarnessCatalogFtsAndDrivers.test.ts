import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { DatabaseSync } from "node:sqlite"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import { describe, expect, it } from "vitest"
import { makeMemoryAcpTransportPair } from "@openagentsinc/effect-acp/transports"
import { makeAcpRpcConnection } from "@openagentsinc/effect-acp"
import {
  ExternalHarnessCatalog,
  SessionHost,
  makeAcpResumeDriver,
  makeEventFeed,
  makeEventFeedLayer,
  makeSessionHostLayer,
  ServerFetch,
  ServerProcess,
  type PsionicSessionDriver
} from "../index.ts"

function writeExecutableNodeScript(dir: string, name: string, jsBody: string): string {
  const scriptPath = path.join(dir, name)
  fs.writeFileSync(scriptPath, `#!/usr/bin/env node\n${jsBody}\n`, { mode: 0o755 })
  fs.chmodSync(scriptPath, 0o755)
  return scriptPath
}

describe("#15038 ExternalHarnessCatalog SQLite FTS5, fs.watch EventFeed & Native-Resume Drivers", () => {
  it("indexes JSONL byte-offsets and read-only SQLite stores incrementally into 0600 FTS5 (< 5 ms warm search)", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oa-15038-fts-"))
    let fakeNowMs = 1_770_000_000_000
    const catalog = new ExternalHarnessCatalog({
      homeDir: tmpHome,
      defaultCwd: tmpHome,
      nowMs: () => fakeNowMs
    })

    try {
      const claudeDir = path.join(tmpHome, ".claude", "projects", "repo-alpha")
      const codexDir = path.join(tmpHome, ".codex", "sessions", "2026", "12", "23")
      const opencodeDir = path.join(tmpHome, ".local", "share", "opencode")
      fs.mkdirSync(claudeDir, { recursive: true })
      fs.mkdirSync(codexDir, { recursive: true })
      fs.mkdirSync(opencodeDir, { recursive: true })

      // Populate 55 realistic JSONL sessions for warm FTS5 benchmark
      for (let i = 0; i < 55; i += 1) {
        const p = path.join(
          i % 2 === 0 ? claudeDir : codexDir,
          `bench-session-${String(i).padStart(3, "0")}.jsonl`
        )
        const keyword = i === 17 ? "quasar_hyperbolic_manifold_router" : `routine_worker_${i}`
        fs.writeFileSync(
          p,
          [
            JSON.stringify({
              type: "user",
              sessionId: `ext_ses_${i}`,
              cwd: tmpHome,
              timestamp: "2026-12-23T01:00:00Z",
              message: { role: "user", content: `Investigate ${keyword} latency in module ${i}` }
            }),
            JSON.stringify({
              type: "assistant",
              sessionId: `ext_ses_${i}`,
              cwd: tmpHome,
              timestamp: "2026-12-23T01:00:05Z",
              message: {
                role: "assistant",
                model: "ext-pro",
                content: [{ type: "text", text: `Completed audit for ${keyword}.` }]
              }
            })
          ].join("\n") + "\n"
        )
        const pastSec = (fakeNowMs - 60_000 - i * 1_000) / 1_000
        fs.utimesSync(p, pastSec, pastSec)
      }

      // Create an external WAL SQLite harness store (`opencode.sqlite`)
      const extSqlitePath = path.join(opencodeDir, "opencode.sqlite")
      const writerDb = new DatabaseSync(extSqlitePath)
      writerDb.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          directory TEXT NOT NULL,
          model TEXT NOT NULL,
          updated_at_ms INTEGER NOT NULL
        );
        CREATE TABLE messages (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          role TEXT NOT NULL,
          content TEXT NOT NULL
        );
      `)
      writerDb
        .prepare(`INSERT INTO sessions VALUES (?, ?, ?, ?, ?)`)
        .run("oc_sqlite_1", "SQLite Harness Migration", tmpHome, "opencode-fast", fakeNowMs - 30_000)
      writerDb
        .prepare(`INSERT INTO messages VALUES (?, ?, ?, ?)`)
        .run("m1", "oc_sqlite_1", "user", "Verify zenshin_sqlite_cursor_token indexing")
      writerDb
        .prepare(`INSERT INTO messages VALUES (?, ?, ?, ?)`)
        .run("m2", "oc_sqlite_1", "assistant", "Indexed read-only SQLite store cleanly.")

      const initialList = catalog.listSessions({ limit: 100 })
      expect(initialList.length).toBe(56)

      // Verify `harness-catalog.sqlite` exists with 0600 permissions on POSIX
      const catalogDbPath = catalog.getDatabasePath()
      expect(fs.existsSync(catalogDbPath)).toBe(true)
      if (process.platform !== "win32") {
        expect(fs.statSync(catalogDbPath).mode & 0o777).toBe(0o600)
      }

      // Benchmark warm FTS5 search (< 5 ms requirement)
      // Warmup 1 query, then measure 10 warm queries
      const warmCheck = catalog.listSessions({ query: "quasar_hyperbolic", limit: 10 })
      expect(warmCheck.length).toBe(1)
      expect(warmCheck[0]!.externalSessionId).toBe("ext_ses_17")
      expect(warmCheck[0]!.controlMode).toBe("handoff_ready")

      const samplesMs: Array<number> = []
      for (let r = 0; r < 10; r += 1) {
        const t0 = performance.now()
        const hits = catalog.listSessions({ query: "quasar_hyperbolic", limit: 20 })
        samplesMs.push(performance.now() - t0)
        expect(hits.length).toBe(1)
      }
      samplesMs.sort((a, b) => a - b)
      const medianMs = samplesMs[Math.floor(samplesMs.length / 2)]!
      expect(medianMs).toBeLessThan(5)

      // Verify read-only SQLite session is searchable via FTS5 + incremental rowid advance
      const sqliteHits = catalog.listSessions({ query: "zenshin_sqlite_cursor_token" })
      expect(sqliteHits.length).toBe(1)
      expect(sqliteHits[0]!.harness).toBe("opencode")
      expect(sqliteHits[0]!.externalSessionId).toBe("oc_sqlite_1")

      // Append a new row to the WAL-mode external SQLite DB without checkpointing
      fakeNowMs += 5_000
      writerDb
        .prepare(`INSERT INTO messages VALUES (?, ?, ?, ?)`)
        .run("m3", "oc_sqlite_1", "assistant", "Appended nebula_wal_delta_token in WAL!")
      writerDb.close()

      catalog.refresh("opencode")
      const walHits = catalog.listSessions({ query: "nebula_wal_delta_token" })
      expect(walHits.length).toBe(1)
      expect(walHits[0]!.messageCount).toBe(3)

      // Verify incremental byte-offset JSONL append on bench-session-017.jsonl
      const targetJsonl = path.join(codexDir, "bench-session-017.jsonl")
      const sizeBefore = fs.statSync(targetJsonl).size
      fs.appendFileSync(
        targetJsonl,
        JSON.stringify({
          type: "assistant",
          sessionId: "ext_ses_17",
          cwd: tmpHome,
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Appended incremental_tail_marker_99 live!" }]
          }
        }) + "\n"
      )
      fakeNowMs = Date.now()
      const deltas = catalog.refresh("codex")
      expect(deltas.some((d) => d.summary.externalSessionId === "ext_ses_17")).toBe(true)

      const appendedHit = catalog.listSessions({ query: "incremental_tail_marker_99" })
      expect(appendedHit.length).toBe(1)
      expect(appendedHit[0]!.controlMode).toBe("observed_active")

      // Confirm byte_offset advanced past sizeBefore in catalog_sources
      const inspectDb = new DatabaseSync(catalogDbPath, { open: true, readOnly: true })
      const cursorRow = inspectDb
        .prepare(`SELECT byte_offset, byte_size FROM catalog_sources WHERE file_path = ?`)
        .get(targetJsonl) as { byte_offset: number; byte_size: number } | undefined
      inspectDb.close()
      expect(cursorRow).toBeDefined()
      expect(cursorRow!.byte_offset).toBeGreaterThan(sizeBefore)
      expect(cursorRow!.byte_offset).toBe(cursorRow!.byte_size)
    } finally {
      catalog.close()
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("emits debounced fs.watch catalog.updated events onto EventFeed and blocks native_resume with 409 ActiveExternalWriterError while observed_active", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-15038-watch-"))
    const claudeDir = path.join(tmpDir, ".claude", "projects", "live-proj")
    const binDir = path.join(tmpDir, "bin")
    fs.mkdirSync(claudeDir, { recursive: true })
    fs.mkdirSync(binDir, { recursive: true })

    const fakeClaudeBin = writeExecutableNodeScript(
      binDir,
      "mock-claude",
      `process.stdin.on("data", () => {});`
    )

    const sessionFile = path.join(claudeDir, "active-terminal.jsonl")
    fs.writeFileSync(
      sessionFile,
      JSON.stringify({
        type: "user",
        sessionId: "cl_live_1",
        cwd: tmpDir,
        message: { role: "user", content: "Streaming in terminal right now" }
      }) + "\n"
    )

    const scope = Effect.runSync(Scope.make())
    try {
      const feed = await Effect.runPromise(makeEventFeed().pipe(Scope.provide(scope)))
      const catalog = new ExternalHarnessCatalog({
        roots: [{ harness: "claude-code", dir: path.join(tmpDir, ".claude", "projects") }],
        defaultCwd: tmpDir,
        dbPath: path.join(tmpDir, "harness-catalog.sqlite")
      })
      catalog.refresh()

      const observedEvents: Array<Record<string, unknown>> = []
      const origPublishSync = feed.publishSync.bind(feed)
      const spyFeed = {
        ...feed,
        publishSync: (input: Parameters<typeof feed.publishSync>[0], nowMs?: number) => {
          if (input.type === "catalog.updated") {
            observedEvents.push(input.data)
          }
          return origPublishSync(input, nowMs)
        }
      }

      catalog.startWatching(spyFeed, { debounceMs: 25 })
      await new Promise((r) => setTimeout(r, 60))

      // Append a live streaming assistant turn while fs.watch is active
      fs.appendFileSync(
        sessionFile,
        JSON.stringify({
          type: "assistant",
          sessionId: "cl_live_1",
          cwd: tmpDir,
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Live terminal token delta!" }]
          }
        }) + "\n"
      )

      const deadline = Date.now() + 2_500
      while (observedEvents.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 30))
      }
      catalog.stopWatching()

      expect(observedEvents.length).toBeGreaterThanOrEqual(1)
      expect(observedEvents[0]!["controlMode"]).toBe("observed_active")

      const srv = await Effect.runPromise(
        ServerProcess.start({
          hostname: "127.0.0.1",
          port: 0,
          token: "watch_tok",
          serviceFile: false,
          defaultDirectory: tmpDir,
          externalCatalog: catalog,
          externalCatalogWatch: false,
          driverCommandOverrides: {
            "claude-code": { command: fakeClaudeBin }
          }
        }).pipe(Scope.provide(scope))
      )

      const listed = catalog.listSessions()
      expect(listed.length).toBe(1)
      const catalogId = listed[0]!.catalogId
      expect(listed[0]!.controlMode).toBe("observed_active")

      // Explicit native_resume while observed_active MUST fail with 409 ActiveExternalWriterError
      const conflictRes = await fetch(
        `${srv.registration.url}/api/catalog/session/${encodeURIComponent(catalogId)}/continue`,
        {
          method: "POST",
          headers: {
            authorization: "Bearer watch_tok",
            "content-type": "application/json"
          },
          body: JSON.stringify({ mode: "native_resume" })
        }
      )
      expect(conflictRes.status).toBe(409)
      const conflictBody = (await conflictRes.json()) as { _tag: string; controlMode: string }
      expect(conflictBody._tag).toBe("ActiveExternalWriterError")
      expect(conflictBody.controlMode).toBe("observed_active")

      // Explicit psionic_fork while observed_active succeeds safely without touching the terminal writer
      const forkRes = await fetch(
        `${srv.registration.url}/api/catalog/session/${encodeURIComponent(catalogId)}/continue`,
        {
          method: "POST",
          headers: {
            authorization: "Bearer watch_tok",
            "content-type": "application/json"
          },
          body: JSON.stringify({ mode: "psionic_fork" })
        }
      )
      expect(forkRes.status).toBe(200)
      const forkBody = (await forkRes.json()) as { mode: string; driverKind: string }
      expect(forkBody.mode).toBe("psionic_fork")
      expect(forkBody.driverKind).toBe("psionic")

      // Age file mtime past 10s, verify PID lockfile still keeps it observed_active until removed
      const oldSec = (Date.now() - 30_000) / 1_000
      fs.utimesSync(sessionFile, oldSec, oldSec)
      const lockPath = `${sessionFile}.lock`
      fs.writeFileSync(lockPath, String(process.pid))
      catalog.refresh()
      expect(catalog.getSession(catalogId)?.controlMode).toBe("observed_active")

      fs.rmSync(lockPath, { force: true })
      expect(catalog.getSession(catalogId)?.controlMode).toBe("handoff_ready")
      catalog.close()
    } finally {
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("resumes idle external sessions in-place via ClaudeStreamJsonDriver, CodexAppServerDriver, and AcpResumeDriver with live approvals", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-15038-drivers-"))
    const binDir = path.join(tmpDir, "bin")
    const claudeDir = path.join(tmpDir, ".claude", "projects", "app")
    const codexDir = path.join(tmpDir, ".codex", "sessions", "2026", "12", "23")
    const geminiDir = path.join(tmpDir, ".gemini", "tmp", "proj")
    fs.mkdirSync(binDir, { recursive: true })
    fs.mkdirSync(claudeDir, { recursive: true })
    fs.mkdirSync(codexDir, { recursive: true })
    fs.mkdirSync(geminiDir, { recursive: true })

    // 1. Mock stream-json external CLI (`claude`) with `--resume` verification + stdio approval handshake
    const mockClaudePath = writeExecutableNodeScript(
      binDir,
      "mock-claude-stream",
      `
const readline = require("node:readline");
const args = process.argv.slice(2);
const resumeIdx = args.indexOf("--resume");
const resumedId = resumeIdx >= 0 ? args[resumeIdx + 1] : "missing";
const rl = readline.createInterface({ input: process.stdin });
let userPrompt = "";
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "user") {
    userPrompt = msg.message.content;
    process.stdout.write(JSON.stringify({
      type: "control_request",
      request_id: "req_perm_1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "git status" },
        decision_reason: "Inspect working tree"
      }
    }) + "\\n");
  } else if (msg.type === "control_response") {
    const behavior = msg.response.response.behavior;
    process.stdout.write(JSON.stringify({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        delta: { type: "text_delta", text: "Resumed " + resumedId + " (" + behavior + "): " + userPrompt }
      }
    }) + "\\n");
    process.stdout.write(JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: resumedId,
      result: "Resumed " + resumedId + " (" + behavior + "): " + userPrompt,
      usage: { input_tokens: 14, output_tokens: 9 }
    }) + "\\n");
    process.exit(0);
  }
});
`
    )

    // 2. Mock JSON-RPC `codex app-server` (`initialize`, `thread/resume`, `turn/start`, approval, `turn/completed`)
    const mockCodexPath = writeExecutableNodeScript(
      binDir,
      "mock-codex-rpc",
      `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
let resumedThread = "";
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { userAgent: "mock-codex" } }) + "\\n");
  } else if (msg.method === "thread/resume") {
    resumedThread = msg.params.threadId;
    process.stdout.write(JSON.stringify({ id: msg.id, result: { thread: { id: resumedThread } } }) + "\\n");
  } else if (msg.method === "turn/start") {
    const promptText = msg.params.input[0].text;
    process.stdout.write(JSON.stringify({ id: msg.id, result: { turn: { id: "t_1", status: "inProgress" } } }) + "\\n");
    process.stdout.write(JSON.stringify({
      id: "srv_appr_1",
      method: "item/commandExecution/requestApproval",
      params: { command: "pnpm test", reason: "Run unit tests" }
    }) + "\\n");
    rl.once("line", (apprLine) => {
      const apprReply = JSON.parse(apprLine);
      const dec = apprReply.result.decision;
      process.stdout.write(JSON.stringify({
        method: "item/agentMessage/delta",
        params: { delta: "Codex resumed " + resumedThread + " [" + dec + "] -> " + promptText }
      }) + "\\n");
      process.stdout.write(JSON.stringify({
        method: "turn/completed",
        params: { turn: { id: "t_1", status: "completed" } }
      }) + "\\n");
    });
  }
});
`
    )

    const idleMtimeSec = (Date.now() - 45_000) / 1_000

    const claudeFile = path.join(claudeDir, "cl_resume_target.jsonl")
    fs.writeFileSync(
      claudeFile,
      JSON.stringify({
        type: "user",
        sessionId: "cl_ext_77",
        cwd: tmpDir,
        message: { role: "user", content: "Initial desktop turn" }
      }) + "\n"
    )
    fs.utimesSync(claudeFile, idleMtimeSec, idleMtimeSec)

    const codexFile = path.join(codexDir, "cx_resume_target.jsonl")
    fs.writeFileSync(
      codexFile,
      JSON.stringify({
        type: "user",
        threadId: "cx_ext_88",
        cwd: tmpDir,
        message: { role: "user", content: "Initial codex turn" }
      }) + "\n"
    )
    fs.utimesSync(codexFile, idleMtimeSec, idleMtimeSec)

    const geminiFile = path.join(geminiDir, "acp_resume_target.jsonl")
    fs.writeFileSync(
      geminiFile,
      JSON.stringify({
        type: "user",
        sessionId: "acp_ext_99",
        cwd: tmpDir,
        message: { role: "user", content: "Initial ACP turn" }
      }) + "\n"
    )
    fs.utimesSync(geminiFile, idleMtimeSec, idleMtimeSec)

    const scope = Effect.runSync(Scope.make())
    try {
      // Set up an in-memory ACP agent responder for `AcpResumeDriver`
      const acpDriver = makeAcpResumeDriver({
        transportFactory: () =>
          Effect.gen(function* () {
            const pair = yield* makeMemoryAcpTransportPair()
            const serverRpc = yield* makeAcpRpcConnection(pair.server)
            let resumedSid = "acp_ext_99"
            yield* serverRpc.setFallbackRequestHandler((method, params) =>
              Effect.gen(function* () {
                const p = (params ?? {}) as Record<string, unknown>
                if (method === "initialize") {
                  return {
                    protocolVersion: 1,
                    agentInfo: { name: "mock-acp", version: "1.0.0" },
                    agentCapabilities: { loadSession: true }
                  }
                }
                if (method === "session/resume" || method === "session/load") {
                  resumedSid = String(p["sessionId"] ?? resumedSid)
                  return { configOptions: [] }
                }
                if (method === "session/prompt") {
                  const permRes = (yield* serverRpc.request("session/request_permission", {
                    sessionId: resumedSid,
                    toolCall: { toolCallId: "tc_acp_1", title: "WriteFile" },
                    options: [
                      { optionId: "allow_once", kind: "allow_once", name: "Allow" },
                      { optionId: "reject_once", kind: "reject_once", name: "Deny" }
                    ]
                  })) as { outcome?: { optionId?: string } }
                  const chosen = permRes.outcome?.optionId ?? "none"
                  const blocks = Array.isArray(p["prompt"])
                    ? (p["prompt"] as Array<{ text?: string }>)
                    : []
                  yield* serverRpc.notify("session/update", {
                    sessionId: resumedSid,
                    update: {
                      sessionUpdate: "agent_message_chunk",
                      content: {
                        type: "text",
                        text: `ACP resumed ${resumedSid} (${chosen}): ${blocks[0]?.text ?? ""}`
                      }
                    }
                  })
                  return { stopReason: "end_turn" }
                }
                return {}
              })
            )
            return pair.client
          })
      })

      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: "drv_tok",
          defaultDirectory: tmpDir,
          stateDbPath: path.join(tmpDir, "daemon-state.sqlite"),
          externalCatalogRoots: [
            { harness: "claude-code", dir: path.join(tmpDir, ".claude", "projects") },
            { harness: "codex", dir: path.join(tmpDir, ".codex", "sessions") },
            { harness: "gemini-cli", dir: path.join(tmpDir, ".gemini", "tmp") }
          ],
          externalCatalogDbPath: path.join(tmpDir, "harness-catalog.sqlite"),
          externalCatalogWatch: false,
          driverCommandOverrides: {
            "claude-code": { command: mockClaudePath },
            codex: { command: mockCodexPath },
            "gemini-cli": { command: mockClaudePath }
          },
          drivers: {
            acp: acpDriver
          }
        }).pipe(Scope.provide(scope))
      )

      const authHeaders = {
        authorization: "Bearer drv_tok",
        "content-type": "application/json"
      }

      const catRes = await built.handler(
        new Request("http://127.0.0.1/api/catalog/session", { headers: authHeaders })
      )
      const catJson = (await catRes.json()) as {
        sessions: ReadonlyArray<{ catalogId: string; harness: string; controlMode: string }>
      }
      expect(catJson.sessions.length).toBe(3)

      const runContinueAndApprove = async (
        harness: string,
        promptText: string
      ): Promise<{ mode: string; driverKind: string; assistantText: string }> => {
        const entry = catJson.sessions.find((s) => s.harness === harness)!
        expect(entry.controlMode).toBe("handoff_ready")

        // Omit `mode` to verify automatic default to `native_resume` when binary exists & idle!
        const contRes = await built.handler(
          new Request(
            `http://127.0.0.1/api/catalog/session/${encodeURIComponent(entry.catalogId)}/continue`,
            {
              method: "POST",
              headers: authHeaders,
              body: JSON.stringify({ prompt: promptText })
            }
          )
        )
        expect(contRes.status).toBe(200)
        const contBody = (await contRes.json()) as {
          mode: string
          driverKind: string
          session: { id: string }
        }
        expect(contBody.mode).toBe("native_resume")

        const sid = contBody.session.id
        // Wait for pending approval to surface on the SessionHost session
        let approvalId = ""
        const apprDeadline = Date.now() + 4_000
        while (!approvalId && Date.now() < apprDeadline) {
          const getRes = await built.handler(
            new Request(`http://127.0.0.1/api/session/${encodeURIComponent(sid)}`, {
              headers: authHeaders
            })
          )
          const snap = (await getRes.json()) as {
            pendingApprovals: ReadonlyArray<{ approvalID: string }>
          }
          if (snap.pendingApprovals.length > 0) {
            approvalId = snap.pendingApprovals[0]!.approvalID
            break
          }
          await new Promise((r) => setTimeout(r, 25))
        }
        expect(approvalId.length).toBeGreaterThan(0)

        // Settle approval from mobile
        const settleRes = await built.handler(
          new Request(
            `http://127.0.0.1/api/session/${encodeURIComponent(sid)}/approval/${encodeURIComponent(approvalId)}`,
            {
              method: "POST",
              headers: authHeaders,
              body: JSON.stringify({ decision: "allow", source: "mobile" })
            }
          )
        )
        expect(settleRes.status).toBe(200)

        // Wait for session to return to idle and collect streamed Delta text
        const idleDeadline = Date.now() + 4_000
        while (Date.now() < idleDeadline) {
          const getRes = await built.handler(
            new Request(`http://127.0.0.1/api/session/${encodeURIComponent(sid)}`, {
              headers: authHeaders
            })
          )
          const snap = (await getRes.json()) as { status: string }
          if (snap.status === "idle") break
          await new Promise((r) => setTimeout(r, 25))
        }

        const logRes = await built.handler(
          new Request(`http://127.0.0.1/api/session/${encodeURIComponent(sid)}/log?after=0`, {
            headers: authHeaders
          })
        )
        const logText = await logRes.text()
        const deltas: Array<string> = []
        for (const line of logText.split("\n")) {
          if (!line.startsWith("data: ")) continue
          const entryObj = JSON.parse(line.slice(6)) as {
            type?: string
            event?: { _tag?: string; text?: string }
          }
          if (entryObj.type === "turn_event" && entryObj.event?._tag === "Delta") {
            deltas.push(entryObj.event.text ?? "")
          }
        }
        return {
          mode: contBody.mode,
          driverKind: contBody.driverKind,
          assistantText: deltas.join("")
        }
      }

      const claudeOut = await runContinueAndApprove("claude-code", "Ship mobile approval")
      expect(claudeOut.driverKind).toBe("claude")
      expect(claudeOut.assistantText).toContain("Resumed cl_ext_77 (allow): Ship mobile approval")

      const codexOut = await runContinueAndApprove("codex", "Verify app-server turn")
      expect(codexOut.driverKind).toBe("codex")
      expect(codexOut.assistantText).toContain("Codex resumed cx_ext_88 [accept] -> Verify app-server turn")

      const acpOut = await runContinueAndApprove("gemini-cli", "Resume ACP session")
      expect(acpOut.driverKind).toBe("acp")
      expect(acpOut.assistantText).toContain("ACP resumed acp_ext_99 (allow_once): Resume ACP session")
    } finally {
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("isolates custom serviceFile daemons from implicit $HOME catalog scans, detects torn mid-line JSONL + SQLITE_BUSY as observed_active, and deduplicates concurrent native_resume", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-15038-races-"))
    const customServiceDir = path.join(tmpDir, "isolated-daemon")
    const claudeDir = path.join(tmpDir, ".claude", "projects", "demo")
    const opencodeDir = path.join(tmpDir, ".local", "share", "opencode")
    const binDir = path.join(tmpDir, "bin")
    fs.mkdirSync(customServiceDir, { recursive: true })
    fs.mkdirSync(claudeDir, { recursive: true })
    fs.mkdirSync(opencodeDir, { recursive: true })
    fs.mkdirSync(binDir, { recursive: true })

    // 1. Custom serviceFile without homeDir/externalCatalogRoots never scans real $HOME or writes harness-catalog.sqlite
    const scopeIso = Effect.runSync(Scope.make())
    try {
      const isoProc = await Effect.runPromise(
        ServerProcess.start({
          serviceFile: path.join(customServiceDir, "service.json"),
          port: 0,
          token: "iso_tok",
          defaultDirectory: customServiceDir
        }).pipe(Scope.provide(scopeIso))
      )
      const isoRes = await fetch(`${isoProc.registration.url}/api/catalog/session`, {
        headers: { authorization: "Bearer iso_tok" }
      })
      expect(isoRes.status).toBe(200)
      const isoBody = (await isoRes.json()) as { sessions: ReadonlyArray<unknown> }
      expect(isoBody.sessions).toEqual([])
      expect(fs.existsSync(path.join(customServiceDir, "harness-catalog.sqlite"))).toBe(false)
    } finally {
      await Effect.runPromise(Scope.close(scopeIso, { _tag: "Success", value: undefined } as never))
    }

    // 2. Torn mid-line JSONL write (< 10s old) + SQLITE_BUSY read-only probe + concurrent native_resume mutex
    const jsonlFile = path.join(claudeDir, "torn-race.jsonl")
    fs.writeFileSync(
      jsonlFile,
      JSON.stringify({
        type: "user",
        sessionId: "cl_race_1",
        cwd: tmpDir,
        message: { role: "user", content: "Audit torn JSONL and concurrent resume" }
      }) + "\n"
    )
    const oldSec = (Date.now() - 30_000) / 1_000
    fs.utimesSync(jsonlFile, oldSec, oldSec)

    const sqliteFile = path.join(opencodeDir, "opencode.db")
    const writerDb = new DatabaseSync(sqliteFile)
    writerDb.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, cwd TEXT, model TEXT, time_updated INTEGER);
      CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT);
    `)
    writerDb
      .prepare(`INSERT INTO sessions VALUES (?, ?, ?, ?, ?)`)
      .run("oc_busy_1", "SQLite Busy Session", tmpDir, "opencode", Date.now() - 30_000)
    writerDb
      .prepare(`INSERT INTO messages (session_id, role, content) VALUES (?, ?, ?)`)
      .run("oc_busy_1", "user", "Check SQLITE_BUSY guard")
    writerDb.close()
    fs.utimesSync(sqliteFile, oldSec, oldSec)

    let simulateSqliteBusy = false
    const customCatalog = new ExternalHarnessCatalog({
      roots: [
        { harness: "claude-code", dir: path.join(tmpDir, ".claude", "projects") },
        { harness: "opencode", dir: opencodeDir }
      ],
      defaultCwd: tmpDir,
      dbPath: false,
      openReadOnlySqlite: (filePath) => {
        if (simulateSqliteBusy && path.resolve(filePath) === path.resolve(sqliteFile)) {
          const busyErr = Object.assign(new Error("database is locked (SQLITE_BUSY)"), {
            code: "ERR_SQLITE_ERROR",
            errcode: 5
          })
          throw busyErr
        }
        return new DatabaseSync(filePath, { open: true, readOnly: true })
      }
    })

    const mockClaude = writeExecutableNodeScript(
      binDir,
      "mock-claude-race",
      `process.stdin.resume();`
    )

    let createSessionCount = 0
    const countingClaudeDriver: PsionicSessionDriver = {
      createSession: (ctx) =>
        Effect.sync(() => {
          createSessionCount += 1
          return {
            getTitle: () => ctx.request.title ?? "Resumed",
            getModel: () => ctx.request.model ?? "claude",
            getProvider: () => "claude-cli",
            getBaseUrl: () => "stdio://claude",
            getPermissionMode: () => "ask",
            getDriverKind: () => "claude",
            runTurn: () => Effect.succeed({ text: "ok" })
          }
        })
    }

    const scope = Effect.runSync(Scope.make())
    try {
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: "race_tok",
          defaultDirectory: tmpDir,
          externalCatalog: customCatalog,
          drivers: { claude: countingClaudeDriver, acp: countingClaudeDriver },
          driverCommandOverrides: {
            "claude-code": { command: mockClaude },
            opencode: { command: mockClaude }
          }
        }).pipe(Scope.provide(scope))
      )
      const authHeaders = {
        authorization: "Bearer race_tok",
        "content-type": "application/json"
      }

      const listed = customCatalog.listSessions()
      const claudeEntry = listed.find((s) => s.externalSessionId === "cl_race_1")!
      const sqliteEntry = listed.find((s) => s.externalSessionId === "oc_busy_1")!
      expect(claudeEntry.controlMode).toBe("handoff_ready")
      expect(sqliteEntry.controlMode).toBe("handoff_ready")

      // 2a. Append torn mid-line fragment WITHOUT trailing newline -> live stat.mtimeMs flips to observed_active (409)!
      fs.appendFileSync(jsonlFile, `{"type":"assistant","sessionId":"cl_race_1"`)
      expect(customCatalog.getSession(claudeEntry.catalogId)?.controlMode).toBe("observed_active")
      const tornCont = await built.handler(
        new Request(
          `http://127.0.0.1/api/catalog/session/${encodeURIComponent(claudeEntry.catalogId)}/continue`,
          {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ mode: "native_resume" })
          }
        )
      )
      expect(tornCont.status).toBe(409)
      const tornErr = (await tornCont.json()) as { _tag?: string }
      expect(tornErr._tag).toBe("ActiveExternalWriterError")

      // Finish line and age mtime back to idle
      fs.appendFileSync(jsonlFile, `,"message":{"role":"assistant","content":"done"}}\n`)
      fs.utimesSync(jsonlFile, oldSec, oldSec)
      expect(customCatalog.getSession(claudeEntry.catalogId)?.controlMode).toBe("handoff_ready")

      // 2b. SQLITE_BUSY during read-only SQLite probe -> observed_active -> 409 ActiveExternalWriterError!
      simulateSqliteBusy = true
      expect(customCatalog.getSession(sqliteEntry.catalogId)?.controlMode).toBe("observed_active")
      const busyCont = await built.handler(
        new Request(
          `http://127.0.0.1/api/catalog/session/${encodeURIComponent(sqliteEntry.catalogId)}/continue`,
          {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ mode: "native_resume" })
          }
        )
      )
      expect(busyCont.status).toBe(409)
      const busyErr = (await busyCont.json()) as { _tag?: string }
      expect(busyErr._tag).toBe("ActiveExternalWriterError")

      simulateSqliteBusy = false
      expect(customCatalog.getSession(sqliteEntry.catalogId)?.controlMode).toBe("handoff_ready")

      // 2c. 4 concurrent native_resume calls for the same externalSessionId spawn createSession ONCE!
      const concurrentResponses = await Promise.all(
        Array.from({ length: 4 }, () =>
          built.handler(
            new Request(
              `http://127.0.0.1/api/catalog/session/${encodeURIComponent(claudeEntry.catalogId)}/continue`,
              {
                method: "POST",
                headers: authHeaders,
                body: JSON.stringify({ mode: "native_resume" })
              }
            )
          )
        )
      )
      const bodies = await Promise.all(
        concurrentResponses.map(
          (r) =>
            r.json() as Promise<{
              ok: boolean
              mode: string
              session: { id: string }
            }>
        )
      )
      for (let i = 0; i < concurrentResponses.length; i += 1) {
        expect(concurrentResponses[i]!.status).toBe(200)
        expect(bodies[i]!.mode).toBe("native_resume")
      }
      const uniqueSessionIds = new Set(bodies.map((b) => b.session.id))
      expect(uniqueSessionIds.size).toBe(1)
      expect(createSessionCount).toBe(1)
    } finally {
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      customCatalog.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("serializes SessionHost.rewindSession with promptMutex so concurrent promptSession cannot interleave", async () => {
    const events: Array<string> = []
    let releaseRewind!: () => void
    const rewindGate = new Promise<void>((resolve) => {
      releaseRewind = resolve
    })

    const slowRewindDriver: PsionicSessionDriver = {
      createSession: () =>
        Effect.succeed({
          getTitle: () => "Rewind Mutex Thread",
          getModel: () => "mock",
          getProvider: () => "mock",
          getBaseUrl: () => "http://127.0.0.1",
          getPermissionMode: () => "ask",
          rewind: () =>
            Effect.tryPromise(async () => {
              events.push("rewind:start")
              await rewindGate
              events.push("rewind:end")
              return { ok: true, rewoundTurns: 1, message: "Rewound 1 turn" }
            }).pipe(Effect.orDie),
          runTurn: (ctx) =>
            Effect.sync(() => {
              events.push(`turn:${ctx.turnNumber}:${ctx.prompt}`)
              return { text: "done" }
            })
        })
    }

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const hostLayer = makeSessionHostLayer({
            stateDbPath: false,
            driver: slowRewindDriver
          }).pipe(Layer.provideMerge(makeEventFeedLayer()))
          const ctx = yield* Layer.build(hostLayer)
          const host = Context.get(ctx, SessionHost)
          const created = yield* host.createSession({ title: "Rewind Mutex" })
          yield* host.promptSession(created.id, { prompt: "turn-one", wait: true })
          expect(events).toEqual(["turn:1:turn-one"])

          const rewindFiber = yield* Effect.forkChild(
            host.rewindSession(created.id, { turns: 1 })
          )
          // Let rewind enter `rewindGate` while holding `promptMutex`
          yield* Effect.promise(() => new Promise((r) => setTimeout(r, 25)))
          expect(events).toEqual(["turn:1:turn-one", "rewind:start"])

          const promptFiber = yield* Effect.forkChild(
            host.promptSession(created.id, { prompt: "turn-after-rewind", wait: true })
          )
          yield* Effect.promise(() => new Promise((r) => setTimeout(r, 25)))
          // Concurrent prompt MUST wait on `promptMutex` until rewind finishes!
          expect(events).toEqual(["turn:1:turn-one", "rewind:start"])

          releaseRewind()
          const rewindRes = yield* Fiber.await(rewindFiber)
          const promptRes = yield* Fiber.await(promptFiber)
          expect(rewindRes._tag).toBe("Success")
          expect(promptRes._tag).toBe("Success")
          // Rewound from turn 1 -> 0, then concurrent prompt ran cleanly as turn 1!
          expect(events).toEqual([
            "turn:1:turn-one",
            "rewind:start",
            "rewind:end",
            "turn:1:turn-after-rewind"
          ])
        })
      )
    )
  })

  it("discovers newest Antigravity transcripts across >220 UUID dirs without unsorted truncation and prioritizes mtime-sorted subdirs for other harnesses", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-15038-agy-scan-"))
    const agyDir = path.join(tmpDir, ".gemini", "antigravity")
    const brainDir = path.join(agyDir, "brain")
    const claudeDir = path.join(tmpDir, ".claude", "projects")
    fs.mkdirSync(brainDir, { recursive: true })
    fs.mkdirSync(claudeDir, { recursive: true })

    const fakeNowMs = 1_770_000_000_000
    const writeAntigravityTranscript = (uuid: string, prompt: string, mtimeMs: number): string => {
      const logsDir = path.join(brainDir, uuid, ".system_generated", "logs")
      fs.mkdirSync(logsDir, { recursive: true })
      const transcriptPath = path.join(logsDir, "transcript.jsonl")
      fs.writeFileSync(
        transcriptPath,
        [
          JSON.stringify({
            step_index: 0,
            source: "USER_EXPLICIT",
            type: "USER_INPUT",
            status: "DONE",
            created_at: new Date(mtimeMs).toISOString(),
            content: `<USER_REQUEST>\n${prompt}\n</USER_REQUEST>`
          }),
          JSON.stringify({
            step_index: 1,
            source: "MODEL",
            type: "PLANNER_RESPONSE",
            status: "DONE",
            created_at: new Date(mtimeMs + 1000).toISOString(),
            model: "gemini-pro",
            content: `Handled ${uuid}`
          })
        ].join("\n") + "\n"
      )
      const sec = mtimeMs / 1_000
      fs.utimesSync(transcriptPath, sec, sec)
      return transcriptPath
    }

    const catalog = new ExternalHarnessCatalog({
      roots: [
        { harness: "antigravity", dir: brainDir, maxDepth: 4 },
        { harness: "claude-code", dir: claudeDir, maxDepth: 4 }
      ],
      defaultCwd: tmpDir,
      dbPath: false,
      nowMs: () => fakeNowMs
    })

    try {
      // Populate 220 older UUID directories starting with 0000-... (alphabetically first)
      for (let i = 0; i < 220; i += 1) {
        const uuid = `${String(i).padStart(4, "0")}-1111-4444-8888-aaaaaaaaaaaa`
        writeAntigravityTranscript(uuid, `Old archived task ${i}`, fakeNowMs - 3_600_000 - i * 1_000)
      }

      // Create the 2 newest transcripts with UUIDs starting with `z...` and `f...`
      const newestZ = "zzzz9999-e088-4c25-9e35-d42069d04c0f"
      const secondF = "ffff8888-4d4d-4e75-bc11-d6a94dd7761e"
      writeAntigravityTranscript(newestZ, "Live newest Z antigravity thread", fakeNowMs - 2_000)
      writeAntigravityTranscript(secondF, "Live second F antigravity thread", fakeNowMs - 4_000)

      // Also create 210 Claude project subdirs where the newest transcript sits in `z-newest-proj`
      for (let i = 0; i < 210; i += 1) {
        const proj = path.join(claudeDir, `a-old-proj-${String(i).padStart(3, "0")}`)
        fs.mkdirSync(proj, { recursive: true })
        const f = path.join(proj, `old-${i}.jsonl`)
        fs.writeFileSync(
          f,
          JSON.stringify({
            type: "user",
            sessionId: `cl_old_${i}`,
            cwd: tmpDir,
            message: { role: "user", content: `Old claude ${i}` }
          }) + "\n"
        )
        const sec = (fakeNowMs - 7_200_000 - i * 1_000) / 1_000
        fs.utimesSync(f, sec, sec)
        fs.utimesSync(proj, sec, sec)
      }
      const newestClaudeProj = path.join(claudeDir, "z-newest-proj")
      fs.mkdirSync(newestClaudeProj, { recursive: true })
      const newestClaudeFile = path.join(newestClaudeProj, "live.jsonl")
      fs.writeFileSync(
        newestClaudeFile,
        JSON.stringify({
          type: "user",
          sessionId: "cl_newest_z",
          cwd: tmpDir,
          message: { role: "user", content: "Newest claude in z-newest-proj" }
        }) + "\n"
      )
      const newestClaudeSec = (fakeNowMs - 3_000) / 1_000
      fs.utimesSync(newestClaudeFile, newestClaudeSec, newestClaudeSec)
      fs.utimesSync(newestClaudeProj, newestClaudeSec, newestClaudeSec)

      const agySessions = catalog.listSessions({ harness: "antigravity", limit: 10 })
      expect(agySessions.length).toBe(10)
      expect(agySessions[0]!.externalSessionId).toBe(newestZ)
      expect(agySessions[1]!.externalSessionId).toBe(secondF)
      expect(agySessions[0]!.controlMode).toBe("observed_active")

      const claudeSessions = catalog.listSessions({ harness: "claude-code", limit: 10 })
      expect(claudeSessions.length).toBe(10)
      expect(claudeSessions[0]!.externalSessionId).toBe("cl_newest_z")
    } finally {
      catalog.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("enriches Antigravity titles/workspaces and detects live observed_active state from conversation_summaries.db and presence locks fail-softly", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-15038-agy-live-"))
    const agyDir = path.join(tmpDir, ".gemini", "antigravity")
    const brainDir = path.join(agyDir, "brain")
    const presenceDir = path.join(agyDir, "presence")
    fs.mkdirSync(brainDir, { recursive: true })
    fs.mkdirSync(presenceDir, { recursive: true })

    const fakeNowMs = 1_770_000_000_000
    const oldMtimeMs = fakeNowMs - 180_000 // 3 minutes ago (> 10s active window)

    const writeAgy = (uuid: string, userText: string): string => {
      const logsDir = path.join(brainDir, uuid, ".system_generated", "logs")
      fs.mkdirSync(logsDir, { recursive: true })
      const p = path.join(logsDir, "transcript.jsonl")
      fs.writeFileSync(
        p,
        [
          JSON.stringify({
            step_index: 0,
            source: "USER_EXPLICIT",
            type: "USER_INPUT",
            status: "DONE",
            created_at: new Date(oldMtimeMs).toISOString(),
            content: `<USER_REQUEST>\n${userText}\n</USER_REQUEST>`
          }),
          JSON.stringify({
            step_index: 1,
            source: "MODEL",
            type: "PLANNER_RESPONSE",
            status: "DONE",
            created_at: new Date(oldMtimeMs + 1000).toISOString(),
            model: "gemini-helium-medium",
            content: "Working on it."
          })
        ].join("\n") + "\n"
      )
      const sec = oldMtimeMs / 1_000
      fs.utimesSync(p, sec, sec)
      return p
    }

    const runningUuid = "d83ced6a-e088-4c25-9e35-d42069d04c0f"
    const coordUuid = "d19c9ecc-4d4d-4e75-bc11-d6a94dd7761e"
    const idleStaleLockUuid = "6ce26b4d-842f-42f5-8058-b00f042c0a6f"
    const killedUuid = "8f9cb072-d715-4a52-95b6-7fac2b63615e"
    const presenceOnlyUuid = "f4bd6712-3950-4ad5-b1a8-362e11261e65"

    writeAgy(runningUuid, "Raw prompt for running inbox task")
    writeAgy(coordUuid, "Raw prompt for coordinator task")
    writeAgy(idleStaleLockUuid, "Raw prompt for idle conversation with stale lock")
    writeAgy(killedUuid, "Raw prompt for killed conversation")
    writeAgy(presenceOnlyUuid, "Transcript fallback title for presence lock test")

    // Stale 0-byte presence lock from hours ago should NOT falsely mark an idle conversation active
    const staleLockPath = path.join(presenceDir, `${idleStaleLockUuid}.lock`)
    fs.writeFileSync(staleLockPath, "")
    const staleSec = (fakeNowMs - 3_600_000) / 1_000
    fs.utimesSync(staleLockPath, staleSec, staleSec)

    // Live PID in presence lock should mark `presenceOnlyUuid` as observed_active even without a DB row
    const livePidLockPath = path.join(presenceDir, `${presenceOnlyUuid}.lock`)
    fs.writeFileSync(livePidLockPath, String(process.pid))

    // Create a read-only-inspected `conversation_summaries.db` matching Antigravity's schema
    const summariesDbPath = path.join(agyDir, "conversation_summaries.db")
    const summaryDb = new DatabaseSync(summariesDbPath)
    summaryDb.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT "",
        status TEXT NOT NULL DEFAULT "",
        not_fully_idle NUMERIC NOT NULL DEFAULT 0,
        killed NUMERIC NOT NULL DEFAULT 0,
        workspace_uris TEXT NOT NULL DEFAULT ""
      );
    `)
    const insertSummary = summaryDb.prepare(
      `INSERT INTO conversation_summaries (conversation_id, title, status, not_fully_idle, killed, workspace_uris)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    const workspaceA = path.join(tmpDir, "work-inbox")
    insertSummary.run(
      runningUuid,
      "Redesign Psionic Code Inbox",
      "CASCADE_RUN_STATUS_RUNNING",
      1,
      0,
      JSON.stringify([`file://${workspaceA}`])
    )
    insertSummary.run(
      coordUuid,
      "MOBILE ACTUALLY WORK",
      "CASCADE_RUN_STATUS_IDLE",
      1,
      0,
      JSON.stringify([`file://${tmpDir}`])
    )
    insertSummary.run(
      idleStaleLockUuid,
      "Psionic Code Mobile UX Wave",
      "CASCADE_RUN_STATUS_IDLE",
      0,
      0,
      JSON.stringify([`file://${tmpDir}`])
    )
    insertSummary.run(
      killedUuid,
      "",
      "CASCADE_RUN_STATUS_RUNNING",
      1,
      1,
      ""
    )
    summaryDb.close()

    let simulateSummariesLocked = false
    const catalog = new ExternalHarnessCatalog({
      roots: [{ harness: "antigravity", dir: brainDir, maxDepth: 4 }],
      defaultCwd: tmpDir,
      dbPath: false,
      nowMs: () => fakeNowMs,
      openReadOnlySqlite: (filePath) => {
        if (simulateSummariesLocked && path.resolve(filePath) === path.resolve(summariesDbPath)) {
          throw new Error("database is locked (SQLITE_BUSY)")
        }
        return new DatabaseSync(filePath, { open: true, readOnly: true })
      }
    })

    try {
      const sessions = catalog.listSessions({ harness: "antigravity", limit: 20 })
      const byId = new Map(sessions.map((s) => [s.externalSessionId, s]))

      expect(byId.get(runningUuid)?.title).toBe("Redesign Psionic Code Inbox")
      expect(byId.get(runningUuid)?.cwd).toBe(workspaceA)
      expect(byId.get(runningUuid)?.controlMode).toBe("observed_active")

      expect(byId.get(coordUuid)?.title).toBe("MOBILE ACTUALLY WORK")
      expect(byId.get(coordUuid)?.controlMode).toBe("observed_active")

      expect(byId.get(idleStaleLockUuid)?.title).toBe("Psionic Code Mobile UX Wave")
      expect(byId.get(idleStaleLockUuid)?.controlMode).toBe("handoff_ready")

      // Killed conversation is never active, and empty DB title falls back cleanly to transcript title
      expect(byId.get(killedUuid)?.controlMode).toBe("handoff_ready")
      expect(byId.get(killedUuid)?.title).toContain("Raw prompt for killed conversation")

      // Presence lock with alive PID marks observed_active; removing it transitions to handoff_ready
      expect(byId.get(presenceOnlyUuid)?.controlMode).toBe("observed_active")
      fs.rmSync(livePidLockPath, { force: true })
      expect(catalog.getSession(byId.get(presenceOnlyUuid)!.catalogId)?.controlMode).toBe(
        "handoff_ready"
      )

      // Freshly touched 0-byte presence lock within activeWindowMs marks observed_active
      fs.writeFileSync(livePidLockPath, "")
      const freshSec = (fakeNowMs - 1_000) / 1_000
      fs.utimesSync(livePidLockPath, freshSec, freshSec)
      expect(catalog.getSession(byId.get(presenceOnlyUuid)!.catalogId)?.controlMode).toBe(
        "observed_active"
      )

      // Enriched clean title is FTS5-searchable
      const ftsHits = catalog.listSessions({ harness: "antigravity", query: "Redesign Psionic Inbox" })
      expect(ftsHits.length).toBe(1)
      expect(ftsHits[0]!.externalSessionId).toBe(runningUuid)

      // Fail-soft when `conversation_summaries.db` throws SQLITE_BUSY -> zero crashes
      simulateSummariesLocked = true
      const lockedSessions = catalog.listSessions({ harness: "antigravity", limit: 20 })
      expect(lockedSessions.length).toBe(5)
    } finally {
      catalog.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("forwards multimodal images in Claude and Codex drivers, enriches ACP -32603 errors, and switches harnesses via configureSession", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-harness-vision-switch-"))
    const fakePngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

    const fakeClaude = writeExecutableNodeScript(
      tmpDir,
      "fake-claude-vision.cjs",
      `
const readline = require("node:readline");
const hasPsionicModel = process.argv.includes("psionic/zeratul");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === "user") {
    const content = msg.message && msg.message.content;
    const hasImg = Array.isArray(content) && content.some((b) => b.type === "image" && b.source && b.source.type === "base64" && b.source.media_type === "image/png");
    const textBlock = Array.isArray(content) ? content.find((b) => b.type === "text") : null;
    process.stdout.write(JSON.stringify({
      type: "result",
      result: "CLAUDE_IMG=" + hasImg + " LEAK=" + hasPsionicModel + " TXT=" + (textBlock ? textBlock.text : "")
    }) + "\\n");
    process.exit(0);
  }
});
`
    )

    const fakeCodex = writeExecutableNodeScript(
      tmpDir,
      "fake-codex-vision.cjs",
      `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { serverInfo: { name: "fake-codex" } } }) + "\\n");
  } else if (msg.method === "thread/start") {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { thread: { id: "thr_vis_1" } } }) + "\\n");
  } else if (msg.method === "turn/start") {
    const inputs = (msg.params && msg.params.input) || [];
    const hasImg = inputs.some((item) => item.type === "image" && typeof item.url === "string" && item.url.startsWith("data:image/png;base64,"));
    const leak = msg.params && msg.params.model === "psionic/zeratul";
    process.stdout.write(JSON.stringify({ id: msg.id, result: { turn: { id: "turn_vis_1" } } }) + "\\n");
    process.stdout.write(JSON.stringify({
      method: "item/agentMessage/delta",
      params: { delta: "CODEX_IMG=" + hasImg + " LEAK=" + leak }
    }) + "\\n");
    process.stdout.write(JSON.stringify({
      method: "turn/completed",
      params: { turn: { id: "turn_vis_1", status: "completed" } }
    }) + "\\n");
  }
});
`
    )

    try {
      const { makeClaudeStreamJsonDriver, makeCodexAppServerDriver } = await import("../drivers/index.ts")
      const scope = Effect.runSync(Scope.make())

      const claudeDriver = makeClaudeStreamJsonDriver()
      const codexDriver = makeCodexAppServerDriver()
      const allowApproval = () =>
        Effect.succeed({
          approvalID: "appr_test",
          decision: "allow" as const,
          source: "test",
          settledAt: new Date().toISOString()
        })

      // 1) Verify Claude multimodal image block + psionic/* model strip
      const claudeEvents: Array<string> = []
      await Effect.runPromise(
        Effect.gen(function* () {
          const inst = yield* claudeDriver.createSession({
            sessionID: "ses_claude_vis",
            cwd: tmpDir,
            request: { model: "psionic/zeratul", permissionMode: "bypassPermissions" },
            respawnCount: 0,
            engineContext: Context.empty() as never,
            driverKind: "claude",
            driverMeta: { command: fakeClaude }
          })
          const out = yield* inst.runTurn({
            sessionID: "ses_claude_vis",
            turnNumber: 1,
            prompt: "describe image",
            signal: new AbortController().signal,
            images: [{ mimeType: "image/png", dataBase64: fakePngBase64 }],
            emitTurnEvent: (ev: unknown) =>
              Effect.sync(() => {
                const e = ev as { _tag?: string; text?: string }
                if (e._tag === "Done" && typeof e.text === "string") claudeEvents.push(e.text)
              }),
            requestApproval: allowApproval
          })
          if (out?.text && claudeEvents.length === 0) claudeEvents.push(out.text)
        })
      )
      expect(claudeEvents[0]).toBe("CLAUDE_IMG=true LEAK=false TXT=describe image")

      // 2) Verify Codex image url input + psionic/* model strip
      const codexEvents: Array<string> = []
      await Effect.runPromise(
        Effect.gen(function* () {
          const inst = yield* codexDriver.createSession({
            sessionID: "ses_codex_vis",
            cwd: tmpDir,
            request: { model: "psionic/zeratul", permissionMode: "bypassPermissions" },
            respawnCount: 0,
            engineContext: Context.empty() as never,
            driverKind: "codex",
            driverMeta: { command: fakeCodex }
          })
          const out = yield* inst.runTurn({
            sessionID: "ses_codex_vis",
            turnNumber: 1,
            prompt: "describe image",
            signal: new AbortController().signal,
            images: [{ mimeType: "image/png", dataBase64: fakePngBase64 }],
            emitTurnEvent: (ev: unknown) =>
              Effect.sync(() => {
                const e = ev as { _tag?: string; text?: string }
                if (e._tag === "Done" && typeof e.text === "string") codexEvents.push(e.text)
              }),
            requestApproval: allowApproval
          })
          if (out?.text && codexEvents.length === 0) codexEvents.push(out.text)
          if (inst.dispose) yield* inst.dispose()
        })
      )
      expect(codexEvents[0]).toBe("CODEX_IMG=true LEAK=false")

      // 3) Verify ACP -32603 error enrichment with streamed assistant text
      const acpDriver = makeAcpResumeDriver({
        transportFactory: () =>
          Effect.gen(function* () {
            const pair = yield* makeMemoryAcpTransportPair()
            const serverRpc = yield* makeAcpRpcConnection(pair.server)
            yield* serverRpc.setFallbackRequestHandler((method) =>
              Effect.gen(function* () {
                if (method === "initialize") {
                  return {
                    protocolVersion: 1,
                    agentCapabilities: { loadSession: true },
                    agentInfo: { name: "fake-hermes", version: "1.0.0" }
                  }
                }
                if (method === "session/new") {
                  return { sessionId: "acp_err_1" }
                }
                if (method === "session/prompt") {
                  yield* serverRpc.notify("session/update", {
                    sessionId: "acp_err_1",
                    update: {
                      sessionUpdate: "agent_message_chunk",
                      content: {
                        type: "text",
                        text: "Codex token refresh failed: please re-authenticate."
                      }
                    }
                  })
                  return yield* Effect.fail({
                    _tag: "AcpProtocolError",
                    code: -32603,
                    method: "session/prompt",
                    message: "Internal error"
                  } as never)
                }
                return {}
              })
            )
            return pair.client
          })
      })
      const acpErr = await Effect.runPromise(
        Effect.gen(function* () {
          const inst = yield* acpDriver.createSession({
            sessionID: "ses_acp_err",
            cwd: tmpDir,
            request: { model: "psionic/zeratul", permissionMode: "bypassPermissions" },
            respawnCount: 0,
            engineContext: Context.empty() as never,
            driverKind: "acp",
            driverMeta: { sourceHarness: "hermes", command: "hermes", args: ["acp"] }
          })
          return yield* inst
            .runTurn({
              sessionID: "ses_acp_err",
              turnNumber: 1,
              prompt: "hello",
              signal: new AbortController().signal,
              emitTurnEvent: () => Effect.void,
              requestApproval: allowApproval
            })
            .pipe(Effect.flip)
        }).pipe(Scope.provide(scope))
      )
      expect(acpErr instanceof Error ? acpErr.message : String(acpErr)).toContain(
        "Codex token refresh failed: please re-authenticate."
      )

      // 4) Verify live in-chat harness switch via SessionHost.configureSession({ agentId })
      const fakePsionicDriver: PsionicSessionDriver = {
        createSession: () =>
          Effect.succeed({
            getModel: () => "psionic/zeratul",
            getProvider: () => "psionic-qwen4",
            getBaseUrl: () => "http://127.0.0.1:8093/v1",
            getPermissionMode: () => "bypassPermissions",
            runTurn: (ctx) =>
              ctx.emitTurnEvent({ _tag: "Done", text: "FROM_PSIONIC", totalTokens: 1 }).pipe(
                Effect.as({ text: "FROM_PSIONIC" })
              )
          })
      }
      const hostLayer = makeSessionHostLayer({
        defaultDirectory: tmpDir,
        stateDbPath: false,
        driver: fakePsionicDriver,
        drivers: { codex: codexDriver },
        driverCommandOverrides: { codex: { command: fakeCodex } }
      }).pipe(Layer.provide(makeEventFeedLayer()))

      const switchedSummary = await Effect.runPromise(
        Effect.gen(function* () {
          const host = yield* SessionHost
          const created = yield* host.createSession({
            title: "Switch Test",
            agentId: "psionic-code",
            model: "psionic/zeratul",
            cwd: tmpDir,
            permissionMode: "bypassPermissions"
          })
          expect(created.agentId).toBe("psionic-code")
          const toCodex = yield* host.configureSession(created.id, {
            agentId: "codex",
            model: "gpt-6-luna"
          })
          expect(toCodex.agentId).toBe("codex")
          expect(toCodex.model).toBe("gpt-6-luna")
          const backToPsionic = yield* host.configureSession(created.id, {
            agentId: "psionic-code",
            model: "psionic/zeratul"
          })
          return backToPsionic
        }).pipe(Effect.provide(hostLayer))
      )
      expect(switchedSummary.agentId).toBe("psionic-code")
      expect(switchedSummary.model).toBe("psionic/zeratul")

      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
