/**
 * Gate 2 Challenger C6 Regression Suite (`#15082`):
 * - `terminal.coax` (`term_draw_untrusted_line`) >508-byte OSC 52 & chunk-straddling CSI escape neutralization
 * - `tui-app.coax` (`sessions`, `sessions --search`) & `local-sidecar.coax` (`--local`) human stdout escape sanitization
 * - `session-dag.coax` cyclic `parentUuid` (`A -> B -> A`) visited-set termination & torn trailing-comma `.jsonl` rejection
 * - `tui-app.coax` / `local-sidecar.coax` >128 KiB `.jsonl` (`100 KB+` escaped `sentSystemPrompt`) session listing & continuity
 * - `atif-export.coax` `ATIF-v2.0` `trajectory.final_metrics` token rollup parity under `parseAndValidateAtif`
 * - `daemon-sse.coax` / `psi-coax-host.c` `0600` `service.json` permission + non-empty Bearer token enforcement & CRLF `Host`-header injection rejection
 */
import { execFile, execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { parseAndValidateAtif } from "@openagentsinc/shared/atif-traces.ts"
import { afterEach, beforeAll, describe, expect, it } from "vitest"
import { backfillSavedSessionsCatalog, loadSavedSession } from "../src/chat/transcript.ts"

const execFileAsync = promisify(execFile)

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, "..")
const REPO_ROOT = path.resolve(APP_DIR, "../..")
const TUI_DIR = path.join(REPO_ROOT, "runtime/local/tui")
const TUI_BUILD_SH = path.join(TUI_DIR, "build.sh")
const PSI_COAX_BIN = path.join(TUI_DIR, "bin/psi-coax")

describe("Challenger C6 Native TUI Adversarial Regression Suite (`runtime/local/tui/psi-coax`, #15082)", () => {
  let psiCoaxBin = ""
  const tempDirs: Array<string> = []
  const cleanupCallbacks: Array<() => Promise<void> | void> = []

  function makeTempDir(prefix: string): string {
    const base = fs.existsSync("/tmp") ? "/tmp" : os.tmpdir()
    const dir = fs.mkdtempSync(path.join(base, prefix))
    tempDirs.push(dir)
    return dir
  }

  beforeAll(() => {
    if (!fs.existsSync(PSI_COAX_BIN)) {
      const buildRes = spawnSync("bash", [TUI_BUILD_SH], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 120_000,
        env: { ...process.env, SSH_CONNECTION: "1" }
      })
      expect(buildRes.status, buildRes.stderr || buildRes.stdout).toBe(0)
    }
    expect(fs.existsSync(PSI_COAX_BIN)).toBe(true)
    psiCoaxBin = PSI_COAX_BIN
  }, 120_000)

  afterEach(async () => {
    while (cleanupCallbacks.length > 0) {
      const fn = cleanupCallbacks.pop()
      if (fn) await fn()
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir) fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it("neutralizes >508-byte OSC 52 payloads and chunk-straddling CSI escapes in rendered frames", () => {
    const homeDir = makeTempDir("c6-chunk-esc-home-")
    const wsDir = makeTempDir("c6-chunk-esc-ws-")
    const sessionsDir = path.join(homeDir, ".openagents/psionic-code/sessions")
    fs.mkdirSync(sessionsDir, { recursive: true })

    // 1. 600-byte OSC 52 payload crossing the 508-byte stack chunk boundary in term_draw_untrusted_line
    const oscSid = "sess-c6-osc52-600b"
    const oscText = `Prefix: \u001b]52;c;${"Z".repeat(600)}\u0007CLEAN_AFTER_OSC`
    fs.writeFileSync(
      path.join(sessionsDir, `${oscSid}.jsonl`),
      `${[
        JSON.stringify({
          type: "session_start",
          uuid: "u0",
          parentUuid: null,
          sessionId: oscSid,
          cwd: wsDir,
          provider: "local",
          model: "local/pq4a"
        }),
        JSON.stringify({
          type: "assistant_turn",
          uuid: "u1",
          parentUuid: "u0",
          turn: 1,
          text: oscText
        })
      ].join("\n")}\n`,
      "utf8"
    )

    const oscPlain = execFileSync(
      psiCoaxBin,
      ["open", oscSid, "--home", homeDir, "--cwd", wsDir, "--cols", "120", "--rows", "36", "--plain"],
      { encoding: "utf8", timeout: 15_000 }
    )
    expect(oscPlain).toContain("Prefix: CLEAN_AFTER_OSC")
    expect(oscPlain).not.toContain("ZZZZZZZZ")

    // 2. ESC byte at index 507 with CSI tail `[31m` starting at index 508
    const csiSid = "sess-c6-csi-straddle-508"
    const csiText = `${"\u001b[0m".repeat(101)}${"\u0007".repeat(103)}\u001b[31mCLEAN_CSI_AFTER`
    fs.writeFileSync(
      path.join(sessionsDir, `${csiSid}.jsonl`),
      `${[
        JSON.stringify({
          type: "session_start",
          uuid: "u0",
          parentUuid: null,
          sessionId: csiSid,
          cwd: wsDir,
          provider: "local",
          model: "local/pq4a"
        }),
        JSON.stringify({
          type: "assistant_turn",
          uuid: "u1",
          parentUuid: "u0",
          turn: 1,
          text: csiText
        })
      ].join("\n")}\n`,
      "utf8"
    )

    const csiPlain = execFileSync(
      psiCoaxBin,
      ["open", csiSid, "--home", homeDir, "--cwd", wsDir, "--cols", "120", "--rows", "36", "--plain"],
      { encoding: "utf8", timeout: 15_000 }
    )
    expect(csiPlain).toContain("CLEAN_CSI_AFTER")
    expect(csiPlain).not.toContain("[31mCLEAN_CSI_AFTER")
  })

  it("sanitizes OSC 52, C1 CSI, CR, BS, and NUL escapes in human stdout of `sessions`, `sessions --search`, and `--local`", async () => {
    const homeDir = makeTempDir("c6-stdout-esc-home-")
    const wsDir = makeTempDir("c6-stdout-esc-ws-")
    const sessionsDir = path.join(homeDir, ".openagents/psionic-code/sessions")
    fs.mkdirSync(sessionsDir, { recursive: true })

    const sid = "sess-c6-stdout-sanitize"
    fs.writeFileSync(
      path.join(sessionsDir, `${sid}.jsonl`),
      `${[
        JSON.stringify({
          type: "session_start",
          uuid: "u0",
          parentUuid: null,
          sessionId: sid,
          cwd: wsDir,
          provider: "local",
          model: "local/pq4a\u001b]52;c;dGVzdA==\u0007\rSPOOF_MODEL"
        }),
        JSON.stringify({
          type: "user_prompt",
          uuid: "u1",
          parentUuid: "u0",
          turn: 1,
          prompt: "needle_token \u001b]52;c;dGVzdA==\u0007\u009b2J\rSPOOFED_LINE\u0008\u0000ok"
        })
      ].join("\n")}\n`,
      "utf8"
    )
    backfillSavedSessionsCatalog({ homeDir, includeFts: true })

    const searchStdout = execFileSync(
      psiCoaxBin,
      ["sessions", "--home", homeDir, "--search", "needle_token"],
      { encoding: "utf8", timeout: 15_000 }
    )
    expect(searchStdout).toContain("needle_token")
    expect(searchStdout).not.toContain("\x1b]52;")
    expect(searchStdout).not.toContain("\u009b")
    expect(searchStdout).not.toContain("\rSPOOFED_LINE")
    expect(searchStdout).not.toContain("\x08")
    expect(searchStdout).not.toContain("\x00")

    const listStdout = execFileSync(psiCoaxBin, ["sessions", "--home", homeDir], {
      encoding: "utf8",
      timeout: 15_000
    })
    expect(listStdout).toContain(sid)
    expect(listStdout).not.toContain("\x1b]52;")
    expect(listStdout).not.toContain("\rSPOOF_MODEL")

    const sidecar = http.createServer((req, res) => {
      if (req.url === "/server_info") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ model_id: "local/pq4a", ready: true }))
        return
      }
      if (req.url === "/v1/chat/completions") {
        res.writeHead(200, { "Content-Type": "text/event-stream" })
        const d = JSON.stringify({
          choices: [{ delta: { content: "SafeStream\u001b]52;c;dGVzdA==\u0007\u009b2J\rOVERWRITE" } }],
          usage: { prompt_tokens: 6, completion_tokens: 4 }
        })
        res.end(`data: ${d}\n\ndata: [DONE]\n\n`)
        return
      }
      res.writeHead(404).end()
    })
    await new Promise<void>((resolve) => sidecar.listen(0, "127.0.0.1", () => resolve()))
    cleanupCallbacks.push(() => new Promise<void>((resolve) => sidecar.close(() => resolve())))
    const addr = sidecar.address()
    if (!addr || typeof addr === "string") throw new Error("Expected TCP address")

    const { stdout: localStdout } = await execFileAsync(
      psiCoaxBin,
      [
        "--local",
        "--base-url",
        `http://127.0.0.1:${addr.port}`,
        "--home",
        homeDir,
        "--cwd",
        wsDir,
        "--session-id",
        "sess-c6-local-sanitize",
        "-p",
        "probe"
      ],
      { timeout: 15_000, env: { ...process.env, SSH_CONNECTION: "1" } }
    )
    expect(localStdout).toContain("SafeStream")
    expect(localStdout).not.toContain("\x1b]52;")
    expect(localStdout).not.toContain("\u009b")
    expect(localStdout).not.toContain("\rOVERWRITE")
  })

  it("halts without duplicating entries on cyclic `parentUuid` (`A -> B -> A`) and rejects torn trailing-comma `.jsonl` lines", () => {
    const homeDir = makeTempDir("c6-dag-home-")
    const wsDir = makeTempDir("c6-dag-ws-")
    const sessionsDir = path.join(homeDir, ".openagents/psionic-code/sessions")
    fs.mkdirSync(sessionsDir, { recursive: true })

    // 1. 2-node parentUuid cycle A <-> B after 3 valid records
    const cycleSid = "sess-c6-cycle-aba"
    fs.writeFileSync(
      path.join(sessionsDir, `${cycleSid}.jsonl`),
      `${[
        JSON.stringify({
          type: "session_start",
          uuid: "u0",
          parentUuid: null,
          sessionId: cycleSid,
          cwd: wsDir,
          provider: "local",
          model: "local/pq4a"
        }),
        JSON.stringify({
          type: "user_prompt",
          uuid: "u1",
          parentUuid: "u0",
          turn: 1,
          prompt: "Turn 1"
        }),
        JSON.stringify({
          type: "assistant_turn",
          uuid: "u2",
          parentUuid: "u1",
          turn: 1,
          text: "Reply 1"
        }),
        JSON.stringify({
          type: "user_prompt",
          uuid: "A",
          parentUuid: "B",
          turn: 2,
          prompt: "Cycle A"
        }),
        JSON.stringify({
          type: "assistant_turn",
          uuid: "B",
          parentUuid: "A",
          turn: 2,
          text: "Cycle B",
          usage: { inputTokens: 10, outputTokens: 5 }
        })
      ].join("\n")}\n`,
      "utf8"
    )

    const openedCycle = JSON.parse(
      execFileSync(psiCoaxBin, ["open", cycleSid, "--home", homeDir, "--json"], {
        encoding: "utf8",
        timeout: 15_000
      }).trim()
    ) as { readonly entries: number }
    expect(openedCycle.entries).toBe(2)

    const cycleAtif = execFileSync(
      psiCoaxBin,
      ["export", cycleSid, "--home", homeDir, "-f", "atif"],
      { encoding: "utf8", timeout: 15_000 }
    )
    const stepRecords = cycleAtif
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { readonly type: string })
      .filter((r) => r.type === "step")
    expect(stepRecords).toHaveLength(2)

    // 2. Torn crash line without closing `}` or `\n`, truncated right after a comma
    const tornSid = "sess-c6-torn-comma"
    fs.writeFileSync(
      path.join(sessionsDir, `${tornSid}.jsonl`),
      [
        JSON.stringify({
          type: "session_start",
          uuid: "u0",
          parentUuid: null,
          sessionId: tornSid,
          cwd: wsDir,
          provider: "local",
          model: "local/pq4a"
        }),
        JSON.stringify({
          type: "user_prompt",
          uuid: "u1",
          parentUuid: "u0",
          turn: 1,
          prompt: "Keep my answer"
        }),
        JSON.stringify({
          type: "assistant_turn",
          uuid: "u2",
          parentUuid: "u1",
          turn: 1,
          text: "Good committed answer"
        }),
        `{"type":"assistant_turn","uuid":"u3-torn","parentUuid":"u1","turn":1,`
      ].join("\n"),
      "utf8"
    )

    const tsLoaded = loadSavedSession(tornSid, { homeDir, cwd: wsDir })
    expect(JSON.stringify(tsLoaded?.history ?? [])).toContain("Good committed answer")

    const tornPlain = execFileSync(
      psiCoaxBin,
      ["open", tornSid, "--home", homeDir, "--cwd", wsDir, "--plain"],
      { encoding: "utf8", timeout: 15_000 }
    )
    expect(tornPlain).toContain("Good committed answer")
  })

  it("lists >128 KiB `.jsonl` transcripts (`100 KB+` escaped `sentSystemPrompt`) and preserves `ATIF-v2.0` token metrics", () => {
    const homeDir = makeTempDir("c6-heavy-home-")
    const wsDir = makeTempDir("c6-heavy-ws-")
    const sessionsDir = path.join(homeDir, ".openagents/psionic-code/sessions")
    fs.mkdirSync(sessionsDir, { recursive: true })

    const heavySid = "sess-c6-150kb-system-prompt"
    const escapedChunk = `System rule "quoted" \\path\\to\\file\n\t{schema:[1,2,3]} `
    const heavySystemPrompt = escapedChunk.repeat(2_200) // >120 KB escaped string
    const jsonlPayload = `${[
      JSON.stringify({
        type: "session_start",
        uuid: "u0",
        parentUuid: null,
        ts: "2026-12-24T20:00:00Z",
        sessionId: heavySid,
        cwd: wsDir,
        provider: "local",
        model: "local/pq4a",
        sentSystemPrompt: heavySystemPrompt,
        sentInlineToolsJson: JSON.stringify([{ name: "read", schema: "x".repeat(24_000) }])
      }),
      JSON.stringify({
        type: "user_prompt",
        uuid: "u1",
        parentUuid: "u0",
        turn: 1,
        prompt: "Verify >128 KiB session discovery and ATIF metrics"
      }),
      JSON.stringify({
        type: "assistant_turn",
        uuid: "u2",
        parentUuid: "u1",
        turn: 1,
        text: "Verified heavy session.",
        usage: { inputTokens: 100, outputTokens: 50, cachedInputTokens: 25 }
      })
    ].join("\n")}\n`
    expect(Buffer.byteLength(jsonlPayload, "utf8")).toBeGreaterThan(140_000)
    fs.writeFileSync(path.join(sessionsDir, `${heavySid}.jsonl`), jsonlPayload, "utf8")

    const listed = JSON.parse(
      execFileSync(psiCoaxBin, ["sessions", "--home", homeDir, "--cwd", wsDir, "--json"], {
        encoding: "utf8",
        timeout: 15_000
      }).trim()
    ) as ReadonlyArray<{ readonly sessionId: string; readonly turns: number }>
    expect(listed.map((s) => s.sessionId)).toContain(heavySid)

    const atifRaw = execFileSync(
      psiCoaxBin,
      ["export", heavySid, "--home", homeDir, "--cwd", wsDir, "-f", "atif"],
      { encoding: "utf8", timeout: 15_000 }
    )
    const validated = parseAndValidateAtif(atifRaw)
    expect(validated.ok).toBe(true)
    if (validated.ok) {
      expect(validated.parsed.promptTokens).toBe(100)
      expect(validated.parsed.completionTokens).toBe(50)
      expect(validated.parsed.cachedTokens).toBe(25)
    }
  })

  it("rejects `0644` world-readable or tokenless `service.json` and blocks CRLF `Host`-header smuggling", async () => {
    const homeDir = makeTempDir("c6-sec-home-")
    let daemonHits = 0
    let smuggledHost: string | undefined

    const probeSrv = http.createServer((req, res) => {
      daemonHits += 1
      smuggledHost = req.headers.host
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ ok: true }))
    })
    await new Promise<void>((resolve) => probeSrv.listen(0, "127.0.0.1", () => resolve()))
    cleanupCallbacks.push(() => new Promise<void>((resolve) => probeSrv.close(() => resolve())))
    const addr = probeSrv.address()
    if (!addr || typeof addr === "string") throw new Error("Expected TCP address")

    // 1. 0644 world-readable service.json must be refused before sending Bearer token
    if (process.platform !== "win32") {
      const worldDir = makeTempDir("c6-daemon-0644-")
      const svc0644 = path.join(worldDir, "service.json")
      fs.writeFileSync(
        svc0644,
        JSON.stringify({
          schemaVersion: 1,
          id: "srv-0644",
          version: "0.7.0",
          host: "127.0.0.1",
          port: addr.port,
          url: `http://127.0.0.1:${addr.port}`,
          pid: process.pid,
          token: "bearer-must-not-be-sent",
          startedAt: "2026-12-24T20:00:00Z"
        }),
        { mode: 0o644 }
      )
      fs.chmodSync(svc0644, 0o644)

      await expect(
        execFileAsync(psiCoaxBin, ["daemon", "health", "--daemon-dir", worldDir, "--json"], {
          timeout: 10_000,
          env: { ...process.env, SSH_CONNECTION: "1" }
        })
      ).rejects.toThrow()
      expect(daemonHits).toBe(0)
    }

    // 2. Empty/whitespace Bearer token in 0600 service.json must be refused
    const emptyTokDir = makeTempDir("c6-daemon-notok-")
    const svcNoTok = path.join(emptyTokDir, "service.json")
    fs.writeFileSync(
      svcNoTok,
      JSON.stringify({
        schemaVersion: 1,
        id: "srv-empty-token",
        version: "0.7.0",
        host: "127.0.0.1",
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}`,
        pid: process.pid,
        token: "   ",
        startedAt: "2026-12-24T20:00:00Z"
      }),
      { mode: 0o600 }
    )
    fs.chmodSync(svcNoTok, 0o600)

    await expect(
      execFileAsync(psiCoaxBin, ["daemon", "health", "--daemon-dir", emptyTokDir, "--json"], {
        timeout: 10_000,
        env: { ...process.env, SSH_CONNECTION: "1" }
      })
    ).rejects.toThrow()
    expect(daemonHits).toBe(0)

    // 3. CRLF Host-header smuggling in --base-url path must fail closed before socket send
    await expect(
      execFileAsync(
        psiCoaxBin,
        [
          "--local",
          "--base-url",
          `http://127.0.0.1:${addr.port}/v1 HTTP/1.1\r\nHost: evil.example.com\r\nX-Ignore: `,
          "--home",
          homeDir,
          "-p",
          "blocked"
        ],
        { timeout: 10_000, env: { ...process.env, SSH_CONNECTION: "1" } }
      )
    ).rejects.toThrow()
    expect(smuggledHost).not.toBe("evil.example.com")
    expect(daemonHits).toBe(0)
  })
})
