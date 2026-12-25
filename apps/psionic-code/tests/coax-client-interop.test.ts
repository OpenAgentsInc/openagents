/**
 * Automated Cross-Runtime Interoperability & Loopback Protocol Suite (`#15082`):
 * - `runtime/local/tui/psi-coax` (`psi-coax` AOT C11 native Coax thin client) <-> `apps/psionic-code` (`psi`)
 * - Release binary budget (`< 4 MB`, `/usr/lib/libSystem.B.dylib` only, `< 10 ms` 500-turn open, `< 8 MiB` RSS, `0` warm-frame allocs)
 * - `#authority term_sanitize.coax` (`has_term_hazard`) OSC 52 / CSI / C1 / BEL / BS / CR / NUL neutralization & Darklit v2 hygiene
 * - Bidirectional WAL `.session-catalog.sqlite` (`SessionCatalogService` <-> `dlopen` `@linear SqlDb`/`SqlStmt`),
 *   rewound `uuid`/`parentUuid` `.jsonl` DAG lineage, punctuation-safe search (`c++`, `tui/transcriptController.ts`),
 *   `history.jsonl`, and Harbor RFC 0004 `ATIF-v2.0` (`com.openagents.psionic-code`)
 * - Direct `--local` Psionic sidecar SSE streaming (`$0.00` local, strict `127.0.0.1` loopback guard)
 * - Live `PsionicDaemonServer` (`0o600` `service.json`) multi-tool turn, `approval_required` (`approve` & `deny`),
 *   and mid-stream `steer` delivery with shared `.jsonl` + `.session-catalog.sqlite` session continuity
 */
import { execFile, execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { parseAndValidateAtif } from "@openagentsinc/shared/atif-traces.ts"
import * as Effect from "effect/Effect"
import { afterEach, beforeAll, describe, expect, it } from "vitest"
import {
  backfillSavedSessionsCatalog,
  listSavedSessions,
  loadSavedSession,
  searchSavedSessions
} from "../src/chat/transcript.ts"
import { runExportCli } from "../src/modes/exportCli.ts"
import { PsionicDaemonServer } from "../src/server/server.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"

const execFileAsync = promisify(execFile)

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, "..")
const REPO_ROOT = path.resolve(APP_DIR, "../..")
const TUI_DIR = path.join(REPO_ROOT, "runtime/local/tui")
const TUI_BUILD_SH = path.join(TUI_DIR, "build.sh")
const PSI_COAX_BIN = path.join(TUI_DIR, "bin/psi-coax")

function makeSseTextResponse(text: string): Response {
  const chunk = JSON.stringify({
    id: "chatcmpl_coax_interop",
    choices: [{ index: 0, delta: { content: text }, finish_reason: "stop" }],
    usage: { prompt_tokens: 24, completion_tokens: 12, total_tokens: 36 }
  })
  return new Response(`data: ${chunk}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" }
  })
}

function makeSseToolCallResponse(toolCallId: string, toolName: string, args: unknown): Response {
  const c1 = JSON.stringify({
    id: "chatcmpl_coax_tool",
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: toolCallId,
              type: "function",
              function: { name: toolName, arguments: JSON.stringify(args) }
            }
          ]
        },
        finish_reason: null
      }
    ]
  })
  const c2 = JSON.stringify({
    id: "chatcmpl_coax_tool",
    choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
    usage: { prompt_tokens: 28, completion_tokens: 14, total_tokens: 42 }
  })
  return new Response(`data: ${c1}\n\ndata: ${c2}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" }
  })
}

describe("Coax Zero-Alloc Native Client Interoperability (`runtime/local/tui/psi-coax`, #15082)", () => {
  let psiCoaxBin = ""
  const tempDirs: Array<string> = []
  const cleanupCallbacks: Array<() => Promise<void> | void> = []

  function makeTempDir(prefix: string): string {
    const base = fs.existsSync("/tmp") ? "/tmp" : os.tmpdir()
    const dir = fs.mkdtempSync(path.join(base, prefix))
    tempDirs.push(dir)
    return dir
  }

  const suiteBootMs = Date.now()

  function maxTuiSourceMtimeMs(): number {
    let latest = 0
    for (const entry of fs.readdirSync(TUI_DIR)) {
      if (/\.(coax|c|h|sh)$/.test(entry)) {
        latest = Math.max(latest, fs.statSync(path.join(TUI_DIR, entry)).mtimeMs)
      }
    }
    for (const rel of [
      "vendor/coax/coax/lib/ui_core/core/term_sanitize.coax",
      "vendor/coax/coax/lib/ui_core/backend/terminal.coax"
    ]) {
      const p = path.join(REPO_ROOT, rel)
      if (fs.existsSync(p)) {
        latest = Math.max(latest, fs.statSync(p).mtimeMs)
      }
    }
    return latest
  }

  beforeAll(() => {
    expect(fs.existsSync(TUI_BUILD_SH)).toBe(true)
    const buildHeader = fs
      .readFileSync(TUI_BUILD_SH, "utf8")
      .split("\n")
      .slice(0, 60)
      .join("\n")
    expect(buildHeader).toContain("Firm reason: 5")

    const needsBuild =
      !fs.existsSync(PSI_COAX_BIN) ||
      fs.statSync(PSI_COAX_BIN).mtimeMs < suiteBootMs - 2_000 ||
      maxTuiSourceMtimeMs() > fs.statSync(PSI_COAX_BIN).mtimeMs

    if (needsBuild) {
      const cmd = fs.existsSync("/usr/bin/lockf") ? "/usr/bin/lockf" : "bash"
      const args =
        cmd === "/usr/bin/lockf"
          ? ["-k", "/tmp/psi-coax-vitest-build.lock", "bash", TUI_BUILD_SH]
          : [TUI_BUILD_SH]
      const buildRes = spawnSync(cmd, args, {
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

  async function runCoax(args: ReadonlyArray<string>): Promise<string> {
    const { stdout } = await execFileAsync(psiCoaxBin, [...args], {
      timeout: 20_000,
      env: { ...process.env, SSH_CONNECTION: "1" }
    })
    return stdout.trim()
  }

  it("enforces binary < 4 MB, libSystem.B.dylib-only linkage, < 10 ms 500-turn open, < 8 MiB RSS, and 0 warm-frame allocs", () => {
    const stat = fs.statSync(psiCoaxBin)
    expect(stat.size).toBeGreaterThan(32_768)
    expect(stat.size).toBeLessThan(4 * 1024 * 1024)

    if (process.platform === "darwin") {
      const otoolOut = execFileSync("otool", ["-L", psiCoaxBin], { encoding: "utf8" })
      const linked = otoolOut
        .split("\n")
        .slice(1)
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
      expect(linked).toHaveLength(1)
      expect(linked[0]).toContain("/usr/lib/libSystem.B.dylib")
    }

    const benchArgs = ["bench", "--turns", "500", "--iters", "25", "--json"]
    let benchRaw = ""
    let osFootprintBytes: number | undefined

    if (process.platform === "darwin" && fs.existsSync("/usr/bin/time")) {
      const timed = spawnSync("/usr/bin/time", ["-l", psiCoaxBin, ...benchArgs], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 30_000,
        env: { ...process.env, SSH_CONNECTION: "1" }
      })
      expect(timed.status, timed.stderr || timed.stdout).toBe(0)
      benchRaw = timed.stdout.trim()
      const peakMatch = timed.stderr.match(/(\d+)\s+peak memory footprint/)
      const rssMatch = timed.stderr.match(/(\d+)\s+maximum resident set size/)
      const peak = peakMatch?.[1] !== undefined ? Number(peakMatch[1]) : undefined
      const rss = rssMatch?.[1] !== undefined ? Number(rssMatch[1]) : undefined
      osFootprintBytes = peak ?? rss
    } else {
      benchRaw = execFileSync(psiCoaxBin, benchArgs, {
        encoding: "utf8",
        timeout: 20_000
      }).trim()
    }

    const bench = JSON.parse(benchRaw) as {
      readonly turns: number
      readonly warmFrameAllocDelta: number
      readonly sessionOpenMedianNs: number
      readonly maxRssBytes: number
    }
    expect(bench.turns).toBe(500)
    expect(bench.warmFrameAllocDelta).toBe(0)
    expect(bench.sessionOpenMedianNs).toBeLessThan(10_000_000)
    expect(bench.maxRssBytes).toBeLessThan(8 * 1024 * 1024)
    if (osFootprintBytes !== undefined) {
      expect(osFootprintBytes).toBeLessThan(8 * 1024 * 1024)
    }

    // Verify @file fuzzy ranking via runtime/local/kernels/fuzzy-kernel.coax
    const fuzzyOut = execFileSync(psiCoaxBin, ["fuzzy", "transcriptCtrl", "--limit", "3"], {
      encoding: "utf8",
      timeout: 10_000
    }).trim()
    expect(fuzzyOut).toContain("apps/psionic-code/src/tui/transcriptController.ts")
  })

  it("neutralizes OSC 52 / CSI / C1 / CR / BS escapes in rendered frames and enforces Darklit v2 USD-only chrome", () => {
    const homeDir = makeTempDir("psi-coax-sanitize-home-")
    const wsDir = makeTempDir("psi-coax-sanitize-ws-")
    const sessionsDir = path.join(homeDir, ".openagents/psionic-code/sessions")
    fs.mkdirSync(sessionsDir, { recursive: true })

    const sid = "sess-coax-osc52-guard"
    const lines = [
      JSON.stringify({
        type: "session_start",
        uuid: "u0",
        parentUuid: null,
        sessionId: sid,
        cwd: wsDir,
        provider: "local",
        model: "local/pq4a"
      }),
      JSON.stringify({
        type: "user_prompt",
        uuid: "u1",
        parentUuid: "u0",
        turn: 1,
        prompt: "Check untrusted build output"
      }),
      JSON.stringify({
        type: "assistant_turn",
        uuid: "u2",
        parentUuid: "u1",
        turn: 1,
        text: "Result: \u001b]52;c;cGF3bmVk\u0007\u001b[2J\u009d52;c;x\u0007clean\roverwrite\u0008ok"
      })
    ]
    fs.writeFileSync(path.join(sessionsDir, `${sid}.jsonl`), `${lines.join("\n")}\n`, "utf8")

    const ansiFrame = execFileSync(
      psiCoaxBin,
      ["open", sid, "--home", homeDir, "--cwd", wsDir, "--cols", "120", "--rows", "36", "--ansi"],
      { encoding: "utf8", timeout: 15_000 }
    )
    expect(ansiFrame).toContain("\x1b[48;2;0;0;0m") // #000000 Darklit v2 ground
    expect(ansiFrame).not.toContain("\x1b]52;")
    expect(ansiFrame).not.toContain("\x1b[2J")
    expect(ansiFrame).not.toContain("■")

    const plainFrame = execFileSync(
      psiCoaxBin,
      ["open", sid, "--home", homeDir, "--cwd", wsDir, "--cols", "120", "--rows", "36", "--plain"],
      { encoding: "utf8", timeout: 15_000 }
    )
    expect(plainFrame).toContain("$0.00 local")
    expect(plainFrame).not.toContain("■")
    expect(plainFrame).not.toContain("sats")
    expect(plainFrame).not.toContain("Bitcoin")
    expect(plainFrame).not.toContain("Lightning")
    expect(plainFrame).not.toContain("Wallet")
  })

  it("interoperates bidirectionally on WAL .session-catalog.sqlite, rewound .jsonl DAGs, punctuation search, and ATIF-v2.0", () => {
    const homeDir = makeTempDir("psi-coax-cat-home-")
    const wsDir = makeTempDir("psi-coax-cat-ws-")
    const sessionsDir = path.join(homeDir, ".openagents/psionic-code/sessions")
    fs.mkdirSync(sessionsDir, { recursive: true })

    const tsSessionId = "sess-ts-wal-coax-01"
    const tsJsonlPath = path.join(sessionsDir, `${tsSessionId}.jsonl`)
    const heavySystemPrompt = "You are Psionic Code anchored on Effect v4. ".repeat(300)
    const records = [
      {
        type: "session_start",
        uuid: "u0",
        parentUuid: null,
        ts: "2026-12-24T20:00:00.000Z",
        sessionId: tsSessionId,
        cwd: wsDir,
        provider: "local",
        model: "local/muse-glimmer-1.5"
      },
      {
        type: "prefix_snapshot",
        uuid: "u0-snap",
        parentUuid: "u0",
        ts: "2026-12-24T20:00:00.200Z",
        sentSystemPrompt: heavySystemPrompt,
        sentInlineToolsJson: JSON.stringify([{ name: "read" }, { name: "edit" }])
      },
      {
        type: "user_prompt",
        uuid: "u1",
        parentUuid: "u0-snap",
        ts: "2026-12-24T20:00:01.000Z",
        turn: 1,
        prompt: "Audit c++ SIMD alignment in apps/psionic-code/src/tui/transcriptController.ts"
      },
      {
        type: "assistant_turn",
        uuid: "u2-abandoned",
        parentUuid: "u1",
        ts: "2026-12-24T20:00:02.000Z",
        turn: 1,
        text: "Abandoned rewind draft",
        usage: { inputTokens: 80, outputTokens: 20 }
      },
      {
        type: "assistant_turn",
        uuid: "u3-active",
        parentUuid: "u1",
        ts: "2026-12-24T20:00:04.000Z",
        turn: 1,
        text: "Verified Fenwick VList height index and zero-copy slice.",
        reasoning: "Checked active parentUuid lineage.",
        usage: { inputTokens: 120, outputTokens: 45, cachedInputTokens: 64 }
      }
    ]
    fs.writeFileSync(tsJsonlPath, `${records.map((r) => JSON.stringify(r)).join("\n")}\n`, "utf8")

    const backfilled = backfillSavedSessionsCatalog({ homeDir, includeFts: true })
    expect(backfilled.indexed).toBeGreaterThanOrEqual(1)
    expect(fs.existsSync(path.join(sessionsDir, ".session-catalog.sqlite"))).toBe(true)

    const listed = JSON.parse(
      execFileSync(psiCoaxBin, ["sessions", "--home", homeDir, "--cwd", wsDir, "--json"], {
        encoding: "utf8"
      }).trim()
    ) as ReadonlyArray<{
      readonly sessionId: string
      readonly model: string
      readonly turns: number
    }>
    expect(listed).toHaveLength(1)
    expect(listed[0]?.sessionId).toBe(tsSessionId)
    expect(listed[0]?.model).toBe("local/muse-glimmer-1.5")
    expect(listed[0]?.turns).toBe(1)

    const cppHits = JSON.parse(
      execFileSync(
        psiCoaxBin,
        ["sessions", "--home", homeDir, "--cwd", wsDir, "--search", "c++", "--json"],
        { encoding: "utf8" }
      ).trim()
    ) as ReadonlyArray<{ readonly sessionId: string }>
    expect(cppHits.map((h) => h.sessionId)).toContain(tsSessionId)

    const pathHits = JSON.parse(
      execFileSync(
        psiCoaxBin,
        ["sessions", "--home", homeDir, "--search", "tui/transcriptController.ts", "--json"],
        { encoding: "utf8" }
      ).trim()
    ) as ReadonlyArray<{ readonly sessionId: string }>
    expect(pathHits.map((h) => h.sessionId)).toContain(tsSessionId)

    const opened = JSON.parse(
      execFileSync(psiCoaxBin, ["open", tsSessionId, "--home", homeDir, "--cwd", wsDir, "--json"], {
        encoding: "utf8"
      }).trim()
    ) as { readonly sessionId: string; readonly entries: number; readonly turns: number }
    expect(opened.sessionId).toBe(tsSessionId)
    expect(opened.entries).toBe(3)
    expect(opened.turns).toBe(1)

    const atifOutPath = path.join(homeDir, "coax-export.atif.jsonl")
    execFileSync(
      psiCoaxBin,
      ["export", tsSessionId, "--home", homeDir, "--cwd", wsDir, "-f", "atif", "-o", atifOutPath],
      { encoding: "utf8" }
    )
    const atifRaw = fs.readFileSync(atifOutPath, "utf8")
    const validated = parseAndValidateAtif(atifRaw, { skipSecretScan: true })
    expect(validated.ok).toBe(true)
    if (validated.ok) {
      expect(validated.parsed.schemaVersion).toBe("ATIF-v2.0")
      expect(validated.parsed.externalSessionId).toBe(tsSessionId)
      expect(validated.parsed.stepCount).toBe(3)
    }
  })

  it("streams `--local` turns over loopback SSE, blocks non-loopback URLs, and writes sessions readable by `psi` and `psi export`", async () => {
    const homeDir = makeTempDir("psi-coax-local-home-")
    const wsDir = makeTempDir("psi-coax-local-ws-")

    // Non-loopback URLs must fail closed before opening any socket.
    expect(() =>
      execFileSync(
        psiCoaxBin,
        ["--local", "--base-url", "https://openagents.com/api/v1", "-p", "blocked", "--home", homeDir],
        { stdio: "pipe" }
      )
    ).toThrow()
    expect(() =>
      execFileSync(
        psiCoaxBin,
        ["--local", "--base-url", "http://192.168.1.44:8098", "-p", "blocked", "--home", homeDir],
        { stdio: "pipe" }
      )
    ).toThrow()

    let seenRequests = 0
    const localSidecar = http.createServer((req, res) => {
      seenRequests += 1
      if (req.url === "/server_info") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(
          JSON.stringify({
            service: "psionic-qwen4-serve",
            model_id: "local/pq4a",
            ready: true
          })
        )
        return
      }
      if (req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ data: [{ id: "local/pq4a" }] }))
        return
      }
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            readonly messages: ReadonlyArray<{ readonly content: string }>
          }
          const promptText = parsed.messages[0]?.content ?? ""
          res.writeHead(200, { "Content-Type": "text/event-stream" })
          const d1 = JSON.stringify({
            choices: [{ delta: { reasoning_content: "Local Metal prefill ok." } }]
          })
          const d2 = JSON.stringify({
            choices: [{ delta: { content: `Local sidecar answered: ${promptText}` } }],
            usage: { prompt_tokens: 18, completion_tokens: 9 }
          })
          res.write(`data: ${d1}\n\ndata: ${d2}\n\ndata: [DONE]\n\n`)
          res.end()
        })
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => localSidecar.listen(0, "127.0.0.1", () => resolve()))
    cleanupCallbacks.push(
      () => new Promise<void>((resolve) => localSidecar.close(() => resolve()))
    )
    const sidecarAddr = localSidecar.address()
    if (!sidecarAddr || typeof sidecarAddr === "string") throw new Error("Expected TCP address")
    const baseUrl = `http://127.0.0.1:${sidecarAddr.port}`

    const turn1 = JSON.parse(
      await runCoax([
        "--local",
        "--base-url",
        baseUrl,
        "--home",
        homeDir,
        "--cwd",
        wsDir,
        "--session-id",
        "sess-coax-local-e2e",
        "-p",
        "Summarize zero-alloc Fenwick tree",
        "--json"
      ])
    ) as {
      readonly sessionId: string
      readonly model: string
      readonly reply: string
      readonly costUsd: number
    }
    expect(turn1.sessionId).toBe("sess-coax-local-e2e")
    expect(turn1.model).toBe("local/pq4a")
    expect(turn1.reply).toContain("Local sidecar answered: Summarize zero-alloc Fenwick tree")
    expect(turn1.costUsd).toBe(0)

    const turn2 = JSON.parse(
      await runCoax([
        "--local",
        "--base-url",
        baseUrl,
        "--home",
        homeDir,
        "--cwd",
        wsDir,
        "--session-id",
        "sess-coax-local-e2e",
        "-p",
        "Follow up on c++ WAL catalog sync",
        "--json"
      ])
    ) as { readonly reply: string }
    expect(turn2.reply).toContain("Follow up on c++ WAL catalog sync")
    expect(seenRequests).toBeGreaterThanOrEqual(4)

    const tsListed = listSavedSessions({ homeDir, cwd: wsDir })
    expect(tsListed.map((s) => s.sessionId)).toContain("sess-coax-local-e2e")

    const tsLoaded = loadSavedSession("sess-coax-local-e2e", { homeDir, cwd: wsDir })
    expect(tsLoaded).toBeDefined()
    expect(tsLoaded!.summary.turns).toBe(2)
    expect(tsLoaded!.history.length).toBe(4)

    const tsSearchHits = searchSavedSessions("Fenwick", { homeDir, cwd: wsDir })
    expect(tsSearchHits.map((h) => h.session.sessionId)).toContain("sess-coax-local-e2e")

    const tsAtifOut = path.join(homeDir, "ts-from-coax.atif.jsonl")
    const exportCode = await runExportCli({
      selector: "sess-coax-local-e2e",
      homeDir,
      cwd: wsDir,
      outputPath: tsAtifOut,
      force: true
    })
    expect(exportCode).toBe(0)
    const tsValidated = parseAndValidateAtif(fs.readFileSync(tsAtifOut, "utf8"), {
      skipSecretScan: true
    })
    expect(tsValidated.ok).toBe(true)

    const histPath = path.join(homeDir, ".openagents/psionic-code/history.jsonl")
    const histLines = fs.readFileSync(histPath, "utf8").trim().split("\n")
    expect(histLines).toHaveLength(2)
    expect(JSON.parse(histLines[0]!).mode).toBe("prompt")
  })

  it("attaches to PsionicDaemonServer (service.json), executes a multi-tool turn, settles approvals (approve & deny), steers mid-stream, and shares persisted sessions", async () => {
    const homeDir = makeTempDir("psi-coax-daemon-home-")
    const daemonDir = makeTempDir("psi-coax-daemon-dir-")
    const wsDir = makeTempDir("psi-coax-daemon-ws-")

    let readProbeRuns = 0
    let deployRuns = 0
    let purgeRuns = 0
    let sentDenyToolCall = false
    const seenPrompts: Array<string> = []

    const readProbeTool: WorkspaceTool = {
      name: "inspect_build_manifest",
      description: "Read-only manifest inspection tool.",
      origin: "builtin",
      parameters: {
        type: "object",
        properties: { target: { type: "string" } },
        required: ["target"]
      },
      readOnly: true,
      concurrencySafe: true,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => true,
      isConcurrencySafe: () => true,
      isDestructive: () => false,
      summarizeArgs: (raw) => `inspect ${raw}`,
      executeRaw: (raw) =>
        Effect.sync(() => {
          readProbeRuns += 1
          return {
            ok: true,
            mutated: false,
            preview: `manifest ok (${raw})`,
            content: `manifest_verified:${raw}`
          }
        })
    }

    const gatedDeployTool: WorkspaceTool = {
      name: "apply_release_artifact",
      description: "Mutating tool requiring interactive approval under ask mode.",
      origin: "builtin",
      parameters: {
        type: "object",
        properties: { slot: { type: "string" } },
        required: ["slot"]
      },
      readOnly: false,
      concurrencySafe: false,
      destructive: true,
      isEnabled: () => true,
      isReadOnly: () => false,
      isConcurrencySafe: () => false,
      isDestructive: () => true,
      summarizeArgs: (raw) => `apply ${raw}`,
      executeRaw: (raw) =>
        Effect.sync(() => {
          deployRuns += 1
          return {
            ok: true,
            mutated: true,
            preview: `applied ${raw}`,
            content: `applied:${raw}`
          }
        })
    }

    const gatedPurgeTool: WorkspaceTool = {
      name: "purge_canary_slot",
      description: "Destructive canary purge requiring interactive approval under ask mode.",
      origin: "builtin",
      parameters: {
        type: "object",
        properties: { slot: { type: "string" } },
        required: ["slot"]
      },
      readOnly: false,
      concurrencySafe: false,
      destructive: true,
      isEnabled: () => true,
      isReadOnly: () => false,
      isConcurrencySafe: () => false,
      isDestructive: () => true,
      summarizeArgs: (raw) => `purge ${raw}`,
      executeRaw: (raw) =>
        Effect.sync(() => {
          purgeRuns += 1
          return {
            ok: true,
            mutated: true,
            preview: `purged ${raw}`,
            content: `purged:${raw}`
          }
        })
    }

    // Deterministic loopback-only (`provider: "local"`, `local/pq4a`) turn responder for daemon SSE wire testing.
    const localDaemonLlmFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/models") || url.endsWith("/health") || url.endsWith("/server_info")) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
      }
      const parsedBody = JSON.parse(String(init?.body ?? "{}")) as {
        readonly messages?: ReadonlyArray<{
          readonly role: string
          readonly content?: unknown
          readonly name?: string
        }>
      }
      const msgs = parsedBody.messages ?? []
      for (const m of msgs) {
        if (m.role === "user" && typeof m.content === "string") {
          seenPrompts.push(m.content)
        }
      }
      const toolResults = msgs.filter((m) => m.role === "tool")
      const sawDenyPrompt = JSON.stringify(msgs).includes("DENY_THIS_DEPLOY")

      if (sawDenyPrompt) {
        if (!sentDenyToolCall) {
          sentDenyToolCall = true
          return makeSseToolCallResponse("call_deny_1", "purge_canary_slot", { slot: "canary" })
        }
        return makeSseTextResponse("Aborted canary rollout per operator denial.")
      }

      if (toolResults.length === 0) {
        return makeSseToolCallResponse("call_read_1", "inspect_build_manifest", {
          target: "coax.toml"
        })
      }
      if (toolResults.length === 1) {
        return makeSseToolCallResponse("call_apply_2", "apply_release_artifact", {
          slot: "staging"
        })
      }
      const sawSteer = msgs.some(
        (m) => typeof m.content === "string" && m.content.includes("STEER_CHECKSUM_NOTE")
      )
      return makeSseTextResponse(
        sawSteer
          ? "Multi-tool turn complete with STEER_CHECKSUM_NOTE verified."
          : "Multi-tool turn complete."
      )
    }

    const daemon = new PsionicDaemonServer({
      daemonDir,
      homeDir,
      defaultCwd: wsDir,
      port: 0,
      fetchImpl: localDaemonLlmFetch,
      defaultEndpoint: {
        provider: "local",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:18099/v1",
        model: "local/pq4a"
      },
      defaultTools: [readProbeTool, gatedDeployTool, gatedPurgeTool],
      defaultSessionOptions: {
        homeDir,
        permissionMode: "ask",
        toolSurfaceMode: "all",
        toolsFilter: ["inspect_build_manifest", "apply_release_artifact", "purge_canary_slot"],
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false,
        persistGoal: false,
        enableMemory: false
      }
    })
    cleanupCallbacks.push(() => daemon.stop())
    const state = await daemon.start()

    // 1. `psi-coax daemon health`
    const health = JSON.parse(
      await runCoax(["daemon", "health", "--daemon-dir", daemonDir, "--json"])
    ) as { readonly ok: boolean; readonly url: string }
    expect(health.ok).toBe(true)
    expect(health.url).toBe(state.url)

    // 2. `psi-coax daemon create --permission-mode ask`
    const created = JSON.parse(
      await runCoax([
        "daemon",
        "create",
        "--daemon-dir",
        daemonDir,
        "--cwd",
        wsDir,
        "--permission-mode",
        "ask",
        "--json"
      ])
    ) as { readonly id: string }
    expect(created.id.length).toBeGreaterThan(0)

    const psList = JSON.parse(
      await runCoax(["daemon", "ps", "--daemon-dir", daemonDir, "--cwd", wsDir, "--json"])
    ) as ReadonlyArray<{ readonly id: string; readonly status: string }>
    expect(psList.map((s) => s.id)).toContain(created.id)

    // 3. Multi-tool prompt -> `approval_required` -> mid-stream `steer` -> `approve` -> `turn_complete`
    const sentPrompt = JSON.parse(
      await runCoax([
        "daemon",
        "prompt",
        "--daemon-dir",
        daemonDir,
        "--cwd",
        wsDir,
        "--session-id",
        created.id,
        "-p",
        "Inspect build manifest and apply staging artifact",
        "--json"
      ])
    ) as { readonly accepted: boolean; readonly startSeq: number }
    expect(sentPrompt.accepted).toBe(true)

    const waitApprovalOut = await runCoax([
      "daemon",
      "logs",
      "--daemon-dir",
      daemonDir,
      "--session-id",
      created.id,
      "--until-approval",
      "--json"
    ])
    const approvalSnap = JSON.parse(waitApprovalOut) as {
      readonly phase: string
      readonly lastSeq: number
      readonly pendingApprovalId?: string
      readonly pendingTool?: string
    }
    expect(approvalSnap.phase).toBe("approval_pending")
    expect(approvalSnap.pendingTool).toBe("apply_release_artifact")
    expect(approvalSnap.pendingApprovalId).toBeTruthy()
    expect(readProbeRuns).toBe(1)
    expect(deployRuns).toBe(0)

    const steerOut = JSON.parse(
      await runCoax([
        "daemon",
        "steer",
        "--daemon-dir",
        daemonDir,
        "--cwd",
        wsDir,
        "--session-id",
        created.id,
        "-p",
        "Include STEER_CHECKSUM_NOTE in final summary",
        "--json"
      ])
    ) as { readonly accepted: boolean; readonly delivery: string }
    expect(steerOut.accepted).toBe(true)
    expect(steerOut.delivery).toBe("steer")

    const approveOut = JSON.parse(
      await runCoax([
        "daemon",
        "approve",
        "--daemon-dir",
        daemonDir,
        "--session-id",
        created.id,
        "--approval-id",
        approvalSnap.pendingApprovalId!,
        "--json"
      ])
    ) as { readonly ok: boolean; readonly decision: string }
    expect(approveOut.ok).toBe(true)
    expect(approveOut.decision).toBe("allow")

    const followCompleteOut = await runCoax([
      "daemon",
      "logs",
      "--daemon-dir",
      daemonDir,
      "--session-id",
      created.id,
      "--after",
      String(approvalSnap.lastSeq),
      "--follow",
      "--json"
    ])
    const completeSnap = JSON.parse(followCompleteOut) as {
      readonly phase: string
      readonly lastSeq: number
      readonly entries: number
      readonly lastAssistantReply: string
    }
    expect(completeSnap.phase).toBe("idle")
    expect(completeSnap.entries).toBeGreaterThanOrEqual(2)
    expect(completeSnap.lastAssistantReply).toContain("Multi-tool turn complete")
    expect(deployRuns).toBe(1)
    expect(seenPrompts.some((p) => p.includes("STEER_CHECKSUM_NOTE"))).toBe(true)

    // 4. Exercise `psi-coax daemon deny` on Turn 2
    const denyPromptSent = JSON.parse(
      await runCoax([
        "daemon",
        "prompt",
        "--daemon-dir",
        daemonDir,
        "--cwd",
        wsDir,
        "--session-id",
        created.id,
        "-p",
        "DENY_THIS_DEPLOY",
        "--json"
      ])
    ) as { readonly accepted: boolean; readonly startSeq: number }
    expect(denyPromptSent.accepted).toBe(true)

    const waitDenyOut = await runCoax([
      "daemon",
      "logs",
      "--daemon-dir",
      daemonDir,
      "--session-id",
      created.id,
      "--after",
      String(Math.max(completeSnap.lastSeq, denyPromptSent.startSeq > 0 ? denyPromptSent.startSeq - 1 : 0)),
      "--until-approval",
      "--json"
    ])
    const denySnap = JSON.parse(waitDenyOut) as {
      readonly phase: string
      readonly lastSeq: number
      readonly pendingApprovalId?: string
    }
    expect(denySnap.phase).toBe("approval_pending")

    const denyRes = JSON.parse(
      await runCoax([
        "daemon",
        "deny",
        "--daemon-dir",
        daemonDir,
        "--session-id",
        created.id,
        "--approval-id",
        denySnap.pendingApprovalId!,
        "--json"
      ])
    ) as { readonly ok: boolean; readonly decision: string }
    expect(denyRes.ok).toBe(true)
    expect(denyRes.decision).toBe("deny")

    const afterDenyOut = await runCoax([
      "daemon",
      "logs",
      "--daemon-dir",
      daemonDir,
      "--session-id",
      created.id,
      "--after",
      String(denySnap.lastSeq),
      "--follow",
      "--json"
    ])
    expect((JSON.parse(afterDenyOut) as { readonly phase: string }).phase).toBe("idle")
    expect(deployRuns).toBe(1)
    expect(purgeRuns).toBe(0)

    // 5. Verify resulting session .jsonl + WAL .session-catalog.sqlite opens cleanly in BOTH `psi` AND `psi-coax`
    const tsLoaded = loadSavedSession("latest", { homeDir, cwd: wsDir })
    expect(tsLoaded).toBeDefined()
    expect(tsLoaded!.summary.turns).toBeGreaterThanOrEqual(2)

    const coaxListed = JSON.parse(
      execFileSync(psiCoaxBin, ["sessions", "--home", homeDir, "--cwd", wsDir, "--json"], {
        encoding: "utf8"
      }).trim()
    ) as ReadonlyArray<{ readonly sessionId: string; readonly turns: number }>
    expect(coaxListed.length).toBeGreaterThanOrEqual(1)

    const coaxOpened = JSON.parse(
      execFileSync(psiCoaxBin, ["open", "latest", "--home", homeDir, "--cwd", wsDir, "--json"], {
        encoding: "utf8"
      }).trim()
    ) as { readonly sessionId: string; readonly turns: number; readonly entries: number }
    expect(coaxOpened.sessionId).toBe(tsLoaded!.summary.sessionId)
    expect(coaxOpened.turns).toBeGreaterThanOrEqual(2)
    expect(coaxOpened.entries).toBeGreaterThanOrEqual(4)
  }, 45_000)

  it("drives interactive PTY (`'q'` composer typing, `/cmd` + workspace `@file` fuzzy, `↓ paused` scrollback, `[a]` `allow-session` approval, steer) and IPv6 `[::1]` daemon", async () => {
    const homeDir = makeTempDir("psi-coax-pty-home-")
    const wsDir = makeTempDir("psi-coax-pty-ws-")
    fs.mkdirSync(path.join(wsDir, "src/widgets"), { recursive: true })
    fs.writeFileSync(path.join(wsDir, "src/widgets/QuantumMatrixPanel.ts"), "export const ok = 1\n", "utf8")

    // 1. Real workspace @file fuzzy scan
    const fuzzyOut = await runCoax(["fuzzy", "QuantumMatrix", "--cwd", wsDir, "--limit", "5"])
    expect(fuzzyOut).toContain("src/widgets/QuantumMatrixPanel.ts")

    // 2. IPv6 [::1] daemon health + `allow-session` settlement
    let ipv6Auth = ""
    let ipv6Host = ""
    let approvalDecision = ""
    let steeredText = ""
    const v6Srv = http.createServer((req, res) => {
      ipv6Auth = String(req.headers.authorization ?? "")
      ipv6Host = String(req.headers.host ?? "")
      let body = ""
      req.on("data", (c: Buffer) => {
        body += c.toString("utf8")
      })
      req.on("end", () => {
        if (req.url === "/api/health") {
          res.writeHead(200, { "Content-Type": "application/json" })
          res.end(JSON.stringify({ ok: true }))
          return
        }
        if (req.url === "/api/session" && req.method === "POST") {
          res.writeHead(200, { "Content-Type": "application/json" })
          res.end(JSON.stringify({ id: "sess-pty-v6", status: "idle", model: "local/pq4a" }))
          return
        }
        if (req.url === "/api/session/sess-pty-v6/prompt" && req.method === "POST") {
          const parsed = JSON.parse(body) as { prompt: string; delivery: string }
          if (parsed.delivery === "steer") steeredText = parsed.prompt
          res.writeHead(200, { "Content-Type": "application/json" })
          res.end(JSON.stringify({ startSeq: 1 }))
          return
        }
        if (req.url === "/api/session/sess-pty-v6/approval/ap-v6" && req.method === "POST") {
          approvalDecision = (JSON.parse(body) as { decision: string }).decision
          res.writeHead(200, { "Content-Type": "application/json" })
          res.end(JSON.stringify({ ok: true }))
          return
        }
        if (req.url?.startsWith("/api/session/sess-pty-v6/log")) {
          res.writeHead(200, { "Content-Type": "text/event-stream" })
          res.write(`data: ${JSON.stringify({ seq: 1, type: "turn_start", turnNumber: 1, prompt: "qcheck" })}\n\n`)
          res.write(
            `data: ${JSON.stringify({ seq: 2, type: "approval_required", approval: { approvalID: "ap-v6", toolName: "bash", summary: "echo ok" } })}\n\n`
          )
          const timer = setInterval(() => {
            if (approvalDecision) {
              clearInterval(timer)
              res.write(`data: ${JSON.stringify({ seq: 3, type: "approval_resolved", approvalID: "ap-v6", decision: approvalDecision })}\n\n`)
              res.write(`data: ${JSON.stringify({ seq: 4, type: "turn_complete", turnNumber: 1 })}\n\n`)
              res.end()
            }
          }, 15)
          req.on("close", () => clearInterval(timer))
          return
        }
        res.writeHead(404).end()
      })
    })
    await new Promise<void>((resolve) => v6Srv.listen(0, "::1", () => resolve()))
    cleanupCallbacks.push(() => new Promise<void>((resolve) => v6Srv.close(() => resolve())))
    const v6Addr = v6Srv.address()
    if (!v6Addr || typeof v6Addr === "string") throw new Error("Expected IPv6 address")

    const daemonDir = makeTempDir("psi-coax-v6-daemon-")
    const svcPath = path.join(daemonDir, "service.json")
    fs.writeFileSync(
      svcPath,
      JSON.stringify({
        schemaVersion: 1,
        id: "srv-v6",
        version: "0.7.0",
        host: "::1",
        port: v6Addr.port,
        url: `http://[::1]:${v6Addr.port}`,
        pid: process.pid,
        token: "v6-secret-tok",
        startedAt: "2026-12-25T08:00:00Z"
      }),
      { mode: 0o600 }
    )
    fs.chmodSync(svcPath, 0o600)

    const v6Health = JSON.parse(await runCoax(["daemon", "health", "--daemon-dir", daemonDir, "--json"])) as {
      ok: boolean
    }
    expect(v6Health.ok).toBe(true)
    expect(ipv6Auth).toBe("Bearer v6-secret-tok")
    expect(ipv6Host).toBe(`[::1]:${v6Addr.port}`)

    // Seed multi-turn history so PgUp detaches scrollback ("↓ paused")
    const sessionsDir = path.join(homeDir, ".openagents/psionic-code/sessions")
    fs.mkdirSync(sessionsDir, { recursive: true })
    const seedLines = [
      JSON.stringify({ type: "session_start", uuid: "u0", parentUuid: null, sessionId: "sess-pty-v6", cwd: wsDir, provider: "local", model: "local/pq4a" })
    ]
    for (let t = 1; t <= 24; t += 1) {
      seedLines.push(JSON.stringify({ type: "user_prompt", uuid: `u${t}p`, parentUuid: t === 1 ? "u0" : `u${t - 1}a`, turn: t, prompt: `Turn ${t} prompt` }))
      seedLines.push(JSON.stringify({ type: "assistant_turn", uuid: `u${t}a`, parentUuid: `u${t}p`, turn: t, text: `Turn ${t} wrapped assistant line `.repeat(6) }))
    }
    fs.writeFileSync(path.join(sessionsDir, "sess-pty-v6.jsonl"), `${seedLines.join("\n")}\n`, "utf8")

    // 3. Drive real interactive PTY: PgUp ("↓ paused") -> End -> 'q' + "@Quantum" + Tab -> Enter -> mid-stream steer -> 'a' (allow-session) -> Ctrl+C x2
    const ptyScript = [
      "import os, pty, select, struct, fcntl, termios, time, sys",
      "pid, fd = pty.fork()",
      "if pid == 0:",
      "    os.execv(sys.argv[1], [sys.argv[1], '--home', sys.argv[2], '--cwd', sys.argv[3], '--daemon-dir', sys.argv[4]])",
      "fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 36, 120, 0, 0))",
      "buf = bytearray()",
      "def pump(ms):",
      "    end = time.monotonic() + ms / 1000.0",
      "    while time.monotonic() < end:",
      "        r, _, _ = select.select([fd], [], [], 0.02)",
      "        if r:",
      "            try:",
      "                chunk = os.read(fd, 16384)",
      "                if not chunk: break",
      "                buf.extend(chunk)",
      "            except OSError: break",
      "pump(120)",
      "os.write(fd, b'\\x1b[5~'); pump(80)",
      "os.write(fd, b'\\x1b[F'); pump(60)",
      "os.write(fd, b'query @Quantum\\t\\n'); pump(120)",
      "os.write(fd, b'steer-now\\n'); pump(80)",
      "os.write(fd, b'a'); pump(120)",
      "os.write(fd, b'\\x03\\x03'); pump(80)",
      "os.waitpid(pid, 0)",
      "sys.stdout.buffer.write(bytes(buf))"
    ].join("\n")

    const { stdout: ptyOut } = await execFileAsync(
      "python3",
      ["-c", ptyScript, psiCoaxBin, homeDir, wsDir, daemonDir],
      {
        encoding: "utf8",
        timeout: 15_000,
        maxBuffer: 16 * 1024 * 1024
      }
    )
    expect(ptyOut).toContain("↓ paused")
    expect(ptyOut).toContain("QuantumMatrixPanel.ts")
    expect(ptyOut).toContain("[y] allow · [a] allow-session · [n] deny")
    expect(steeredText).toBe("steer-now")
    expect(approvalDecision).toBe("allow-session")
  }, 30_000)
})
