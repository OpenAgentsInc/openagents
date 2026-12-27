/**
 * Automated Cross-Runtime Interoperability & Loopback Protocol Suite (`#15051`):
 * - `apps/psionic-code-blood` (`psi-blood` native Blood v0.0.19 client) <-> `apps/psionic-code` (`psi`)
 * - Release binary budget (`<= 4 MB`, `0` external `.dylib`s, `< 10 ms` 500-turn open, `0` warm-frame allocs)
 * - Bidirectional WAL `catalog.sqlite` (`SessionCatalogService` <-> pure-Blood `pkg/bsqlite`),
 *   punctuation-safe search (`c++`, `tui/transcriptController.ts`), `history.jsonl`, and Harbor RFC 0004 `ATIF-v2.0`
 * - Direct `--local` Psionic sidecar SSE streaming (`$0.00` local, strict `127.0.0.1` loopback guard)
 * - Live `PsionicDaemonServer` (`0o600` `service.json`) multi-tool turn, `approval_required` (`approve` & `deny`),
 *   and mid-stream `steer` delivery with shared `.jsonl` + `catalog.sqlite` session continuity
 */
import { execFile, execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { parseAndValidateAtif } from "@openagentsinc/shared/atif-traces.ts"
import * as Effect from "effect/Effect"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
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
const BLOOD_APP_DIR = path.join(REPO_ROOT, "apps/psionic-code-blood")

function resolveBloodCompiler(): string | undefined {
  const candidates = [
    process.env.BLOOD_BIN,
    path.join(os.homedir(), ".blood/bin/blood"),
    "/opt/homebrew/bin/blood",
    "/usr/local/bin/blood"
  ].filter((p): p is string => Boolean(p && p.trim().length > 0))
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  try {
    const out = execFileSync("which", ["blood"], { encoding: "utf8" }).trim()
    if (out.length > 0 && fs.existsSync(out)) return out
  } catch {
    // Toolchain not installed on this runner
  }
  return undefined
}

const BLOOD_COMPILER = resolveBloodCompiler()
const describeIfBlood = BLOOD_COMPILER ? describe : describe.skip

function makeSseTextResponse(text: string): Response {
  const chunk = JSON.stringify({
    id: "chatcmpl_blood_interop",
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
    id: "chatcmpl_blood_tool",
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
    id: "chatcmpl_blood_tool",
    choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
    usage: { prompt_tokens: 28, completion_tokens: 14, total_tokens: 42 }
  })
  return new Response(`data: ${c1}\n\ndata: ${c2}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" }
  })
}

function computeBloodPkgsCacheKey(env: NodeJS.ProcessEnv): string {
  const lockRaw = fs.readFileSync(path.join(BLOOD_APP_DIR, "package.lock"), "utf8")
  let versionRaw = BLOOD_COMPILER!
  try {
    versionRaw = execFileSync(BLOOD_COMPILER!, ["--version"], {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000
    }).trim()
  } catch {
    // Fall back to compiler path in cache key
  }
  return crypto
    .createHash("sha256")
    .update(versionRaw)
    .update("\0")
    .update(lockRaw)
    .digest("hex")
    .slice(0, 16)
}

function stageBloodSources(stagedDir: string): void {
  fs.mkdirSync(stagedDir, { recursive: true })
  for (const entry of fs.readdirSync(BLOOD_APP_DIR)) {
    if (entry === "package.blood" || entry === "package.lock" || entry.endsWith(".blood")) {
      fs.copyFileSync(path.join(BLOOD_APP_DIR, entry), path.join(stagedDir, entry))
    }
  }
}

function runBloodBuild(cwd: string, psiBloodBin: string, env: NodeJS.ProcessEnv): void {
  execFileSync(
    BLOOD_COMPILER!,
    [
      "build",
      "psionic_code_blood.main",
      "--release",
      "--opt=z",
      "--lto=full",
      "--strip-blame",
      "-o",
      psiBloodBin
    ],
    { cwd, env, stdio: "pipe", timeout: 120_000 }
  )
}

function buildPsiBloodBinary(buildDir: string, psiBloodBin: string, env: NodeJS.ProcessEnv): void {
  if (fs.existsSync(path.join(BLOOD_APP_DIR, ".blood/pkgs"))) {
    try {
      runBloodBuild(BLOOD_APP_DIR, psiBloodBin, env)
      return
    } catch (err) {
      const stderr = String((err as { readonly stderr?: Buffer | string }).stderr ?? err)
      if (!/provenance receipt|run blood pkg fetch/i.test(stderr)) {
        throw err
      }
      // Existing repo .blood/pkgs lacks provenance receipts for the installed Blood compiler;
      // fall through to a self-contained temp build workspace without mutating the checkout.
    }
  }

  const stagedDir = path.join(buildDir, "app")
  stageBloodSources(stagedDir)

  const baseTmp = fs.existsSync("/tmp") ? "/tmp" : os.tmpdir()
  const cachePkgsDir = path.join(baseTmp, `psi-blood-pkgs-${computeBloodPkgsCacheKey(env)}`)
  if (fs.existsSync(cachePkgsDir)) {
    const stagedPkgsDir = path.join(stagedDir, ".blood/pkgs")
    fs.mkdirSync(path.dirname(stagedPkgsDir), { recursive: true })
    fs.cpSync(cachePkgsDir, stagedPkgsDir, { recursive: true })
    try {
      runBloodBuild(stagedDir, psiBloodBin, env)
      return
    } catch {
      fs.rmSync(stagedPkgsDir, { recursive: true, force: true })
      fs.rmSync(cachePkgsDir, { recursive: true, force: true })
    }
  }

  execFileSync(BLOOD_COMPILER!, ["pkg", "fetch"], {
    cwd: stagedDir,
    env,
    stdio: "pipe",
    timeout: 90_000
  })
  const fetchedPkgsDir = path.join(stagedDir, ".blood/pkgs")
  if (fs.existsSync(fetchedPkgsDir) && !fs.existsSync(cachePkgsDir)) {
    const tmpCache = `${cachePkgsDir}.${process.pid}`
    try {
      fs.cpSync(fetchedPkgsDir, tmpCache, { recursive: true })
      fs.renameSync(tmpCache, cachePkgsDir)
    } catch {
      fs.rmSync(tmpCache, { recursive: true, force: true })
    }
  }
  runBloodBuild(stagedDir, psiBloodBin, env)
}

describeIfBlood("Blood Native Client Interoperability (`apps/psionic-code-blood`, #15051)", () => {
  let buildDir = ""
  let psiBloodBin = ""
  const tempDirs: Array<string> = []
  const cleanupCallbacks: Array<() => Promise<void> | void> = []

  function makeTempDir(prefix: string): string {
    const base = fs.existsSync("/tmp") ? "/tmp" : os.tmpdir()
    const dir = fs.mkdtempSync(path.join(base, prefix))
    tempDirs.push(dir)
    return dir
  }

  beforeAll(() => {
    if (process.env.PSI_BLOOD_PREBUILT && fs.existsSync(process.env.PSI_BLOOD_PREBUILT)) {
      psiBloodBin = process.env.PSI_BLOOD_PREBUILT
      return
    }
    const base = fs.existsSync("/tmp") ? "/tmp" : os.tmpdir()
    buildDir = fs.mkdtempSync(path.join(base, "psi-blood-vitest-"))
    psiBloodBin = path.join(buildDir, "psi-blood")
    const env = {
      ...process.env,
      PATH: `${path.dirname(BLOOD_COMPILER!)}:${process.env.PATH ?? ""}`
    }
    buildPsiBloodBinary(buildDir, psiBloodBin, env)
    if (process.platform === "darwin") {
      execFileSync("strip", [psiBloodBin], { stdio: "pipe" })
      execFileSync("codesign", ["-s", "-", "-f", psiBloodBin], { stdio: "pipe" })
    }
  }, 180_000)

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

  afterAll(() => {
    if (buildDir && fs.existsSync(buildDir)) {
      fs.rmSync(buildDir, { recursive: true, force: true })
    }
  })

  async function runBlood(args: ReadonlyArray<string>): Promise<string> {
    const { stdout } = await execFileAsync(psiBloodBin, [...args], { timeout: 15_000 })
    return stdout.trim()
  }

  it("meets binary size (<= 4 MB), zero external dylib, < 10 ms 500-turn open, and zero warm-frame alloc budgets", () => {
    const stat = fs.statSync(psiBloodBin)
    expect(stat.size).toBeGreaterThan(200_000)
    expect(stat.size).toBeLessThanOrEqual(4 * 1024 * 1024)

    if (process.platform === "darwin") {
      const otoolOut = execFileSync("otool", ["-L", psiBloodBin], { encoding: "utf8" })
      const linked = otoolOut
        .split("\n")
        .slice(1)
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
      expect(linked).toHaveLength(1)
      expect(linked[0]).toContain("/usr/lib/libSystem.B.dylib")
    }

    const benchRaw = execFileSync(psiBloodBin, ["bench", "--turns", "500", "--iters", "15", "--json"], {
      encoding: "utf8",
      timeout: 15_000
    })
    const bench = JSON.parse(benchRaw.trim()) as {
      readonly turns: number
      readonly warmFrameAllocDelta: number
      readonly sessionOpenMedianNs: number
    }
    expect(bench.turns).toBe(500)
    expect(bench.warmFrameAllocDelta).toBe(0)
    expect(bench.sessionOpenMedianNs).toBeLessThan(10_000_000)
  })

  it("interoperates bidirectionally on WAL catalog.sqlite, .jsonl DAG transcripts, punctuation search, and ATIF-v2.0", () => {
    const homeDir = makeTempDir("psi-blood-cat-home-")
    const wsDir = makeTempDir("psi-blood-cat-ws-")
    const sessionsDir = path.join(homeDir, ".openagents/psionic-code/sessions")
    fs.mkdirSync(sessionsDir, { recursive: true })

    // 1. Write a multi-branch (rewind DAG) Psionic Code v0.6.0 `.jsonl` session and index it with TypeScript `SessionCatalogService` (WAL).
    const tsSessionId = "sess-ts-wal-01"
    const tsJsonlPath = path.join(sessionsDir, `${tsSessionId}.jsonl`)
    const records = [
      {
        type: "session_start",
        uuid: "u0",
        parentUuid: null,
        ts: "2026-12-22T20:00:00.000Z",
        sessionId: tsSessionId,
        cwd: wsDir,
        provider: "local",
        model: "local/muse-glimmer-1.5"
      },
      {
        type: "user_prompt",
        uuid: "u1",
        parentUuid: "u0",
        ts: "2026-12-22T20:00:01.000Z",
        turn: 1,
        prompt: "Audit c++ SIMD alignment in apps/psionic-code/src/tui/transcriptController.ts"
      },
      {
        type: "assistant_turn",
        uuid: "u2-abandoned",
        parentUuid: "u1",
        ts: "2026-12-22T20:00:02.000Z",
        turn: 1,
        text: "Abandoned rewind draft",
        usage: { inputTokens: 80, outputTokens: 20 }
      },
      {
        type: "assistant_turn",
        uuid: "u3-active",
        parentUuid: "u1",
        ts: "2026-12-22T20:00:04.000Z",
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

    // 2. `psi-blood sessions` reads the WAL `catalog.sqlite` written by TypeScript `SessionCatalogService` via pure-Blood `pkg/bsqlite`!
    const listedRaw = execFileSync(
      psiBloodBin,
      ["sessions", "--home", homeDir, "--cwd", wsDir, "--json"],
      { encoding: "utf8" }
    )
    const listed = JSON.parse(listedRaw.trim()) as ReadonlyArray<{
      readonly sessionId: string
      readonly model: string
      readonly turns: number
    }>
    expect(listed).toHaveLength(1)
    expect(listed[0]?.sessionId).toBe(tsSessionId)
    expect(listed[0]?.model).toBe("local/muse-glimmer-1.5")
    expect(listed[0]?.turns).toBe(1)

    // 3. Punctuation-heavy queries (`c++`, `tui/transcriptController.ts`) succeed via `psi-blood sessions --search`!
    const cppHits = JSON.parse(
      execFileSync(
        psiBloodBin,
        ["sessions", "--home", homeDir, "--cwd", wsDir, "--search", "c++", "--json"],
        { encoding: "utf8" }
      ).trim()
    ) as ReadonlyArray<{ readonly sessionId: string }>
    expect(cppHits.map((h) => h.sessionId)).toContain(tsSessionId)

    const pathHits = JSON.parse(
      execFileSync(
        psiBloodBin,
        ["sessions", "--home", homeDir, "--search", "tui/transcriptController.ts", "--json"],
        { encoding: "utf8" }
      ).trim()
    ) as ReadonlyArray<{ readonly sessionId: string }>
    expect(pathHits.map((h) => h.sessionId)).toContain(tsSessionId)

    // 4. `psi-blood open` resolves the active `parentUuid` branch (`u3-active`, skipping `u2-abandoned`) and `psi-blood export -f atif` passes `parseAndValidateAtif`!
    const opened = JSON.parse(
      execFileSync(psiBloodBin, ["open", tsSessionId, "--home", homeDir, "--cwd", wsDir, "--json"], {
        encoding: "utf8"
      }).trim()
    ) as { readonly sessionId: string; readonly entries: number; readonly turns: number }
    expect(opened.sessionId).toBe(tsSessionId)
    expect(opened.entries).toBe(3)
    expect(opened.turns).toBe(1)

    const atifOutPath = path.join(homeDir, "blood-export.atif.jsonl")
    execFileSync(
      psiBloodBin,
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
    const homeDir = makeTempDir("psi-blood-local-home-")
    const wsDir = makeTempDir("psi-blood-local-ws-")

    // Non-loopback URLs must fail closed before opening any socket.
    expect(() =>
      execFileSync(
        psiBloodBin,
        ["--local", "--base-url", "https://openagents.com/api/v1", "-p", "blocked", "--home", homeDir],
        { stdio: "pipe" }
      )
    ).toThrow()
    expect(() =>
      execFileSync(
        psiBloodBin,
        ["--local", "--base-url", "http://192.168.1.44:8096", "-p", "blocked", "--home", homeDir],
        { stdio: "pipe" }
      )
    ).toThrow()

    // Spin up a local loopback `psionic-glimmer-serve` SSE sidecar on 127.0.0.1:0.
    let seenRequests = 0
    const localSidecar = http.createServer((req, res) => {
      seenRequests += 1
      if (req.url === "/server_info") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(
          JSON.stringify({
            service: "psionic-glimmer-serve",
            model_id: "local/muse-glimmer-1.5",
            ready: true
          })
        )
        return
      }
      if (req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ data: [{ id: "local/muse-glimmer-1.5" }] }))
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

    // Turn 1 & Turn 2 on the same `--session-id` via `psi-blood --local`
    const turn1 = JSON.parse(
      await runBlood([
        "--local",
        "--base-url",
        baseUrl,
        "--home",
        homeDir,
        "--cwd",
        wsDir,
        "--session-id",
        "sess-blood-local-e2e",
        "-p",
        "Summarize local slab allocator",
        "--json"
      ])
    ) as {
      readonly sessionId: string
      readonly model: string
      readonly reply: string
      readonly costUsd: number
    }
    expect(turn1.sessionId).toBe("sess-blood-local-e2e")
    expect(turn1.model).toBe("local/muse-glimmer-1.5")
    expect(turn1.reply).toContain("Local sidecar answered: Summarize local slab allocator")
    expect(turn1.costUsd).toBe(0)

    const turn2 = JSON.parse(
      await runBlood([
        "--local",
        "--base-url",
        baseUrl,
        "--home",
        homeDir,
        "--cwd",
        wsDir,
        "--session-id",
        "sess-blood-local-e2e",
        "-p",
        "Follow up on Fenwick tree",
        "--json"
      ])
    ) as { readonly reply: string }
    expect(turn2.reply).toContain("Follow up on Fenwick tree")
    expect(seenRequests).toBeGreaterThanOrEqual(4)

    // Verify TypeScript `psi` (`loadSavedSession`, `listSavedSessions`, `searchSavedSessions`, and `runExportCli`) reads the `psi-blood` session + `catalog.sqlite` cleanly!
    const tsListed = listSavedSessions({ homeDir, cwd: wsDir })
    expect(tsListed.map((s) => s.sessionId)).toContain("sess-blood-local-e2e")

    const tsLoaded = loadSavedSession("sess-blood-local-e2e", { homeDir, cwd: wsDir })
    expect(tsLoaded).toBeDefined()
    expect(tsLoaded!.summary.turns).toBe(2)
    expect(tsLoaded!.history.length).toBe(4)

    const tsSearchHits = searchSavedSessions("Fenwick", { homeDir, cwd: wsDir })
    expect(tsSearchHits.map((h) => h.session.sessionId)).toContain("sess-blood-local-e2e")

    const tsAtifOut = path.join(homeDir, "ts-from-blood.atif.jsonl")
    const exportCode = await runExportCli({
      selector: "sess-blood-local-e2e",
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
    const homeDir = makeTempDir("psi-blood-daemon-home-")
    const daemonDir = makeTempDir("psi-blood-daemon-dir-")
    const wsDir = makeTempDir("psi-blood-daemon-ws-")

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

    const mockLlmFetch: typeof fetch = async (input, init) => {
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

      // Multi-tool turn: Tool 1 (read-only `inspect_build_manifest`) -> Tool 2 (approval-gated `apply_release_artifact`) -> Final synthesis incorporating mid-turn steer!
      if (toolResults.length === 0) {
        return makeSseToolCallResponse("call_read_1", "inspect_build_manifest", {
          target: "package.blood"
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
      fetchImpl: mockLlmFetch,
      defaultEndpoint: {
        provider: "local",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:18099/v1",
        model: "local/muse-glimmer-1.5"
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

    // 1. `psi-blood daemon health`
    const health = JSON.parse(
      await runBlood(["daemon", "health", "--daemon-dir", daemonDir, "--json"])
    ) as { readonly ok: boolean; readonly url: string }
    expect(health.ok).toBe(true)
    expect(health.url).toBe(state.url)

    // 2. `psi-blood daemon create --permission-mode ask`
    const created = JSON.parse(
      await runBlood([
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

    // 3. Dispatch multi-tool prompt -> follow SSE until `approval_required` -> queue mid-stream `steer` -> `approve` -> follow SSE to `turn_complete`!
    const sentPrompt = JSON.parse(
      await runBlood([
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

    const waitApprovalOut = await runBlood([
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

    // Queue mid-turn `steer` BEFORE settling approval so the active turn absorbs it!
    const steerOut = JSON.parse(
      await runBlood([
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

    // Approve tool call via `psi-blood daemon approve`
    const approveOut = JSON.parse(
      await runBlood([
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

    const followCompleteOut = await runBlood([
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

    // 4. Exercise `psi-blood daemon deny` on Turn 2!
    const denyPromptSent = JSON.parse(
      await runBlood([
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

    const waitDenyOut = await runBlood([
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
      await runBlood([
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

    const afterDenyOut = await runBlood([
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
    // Denied tool call must NOT have executed!
    expect(deployRuns).toBe(1)
    expect(purgeRuns).toBe(0)

    // 5. Verify resulting `~/.openagents/psionic-code/sessions/<id>.jsonl` + `catalog.sqlite` opens cleanly in BOTH `psi` AND `psi-blood`!
    const tsLoaded = loadSavedSession("latest", { homeDir, cwd: wsDir })
    expect(tsLoaded).toBeDefined()
    expect(tsLoaded!.summary.turns).toBeGreaterThanOrEqual(2)

    const bloodListed = JSON.parse(
      execFileSync(psiBloodBin, ["sessions", "--home", homeDir, "--cwd", wsDir, "--json"], {
        encoding: "utf8"
      }).trim()
    ) as ReadonlyArray<{ readonly sessionId: string; readonly turns: number }>
    expect(bloodListed.length).toBeGreaterThanOrEqual(1)

    const bloodOpened = JSON.parse(
      execFileSync(psiBloodBin, ["open", "latest", "--home", homeDir, "--cwd", wsDir, "--json"], {
        encoding: "utf8"
      }).trim()
    ) as { readonly sessionId: string; readonly turns: number; readonly entries: number }
    expect(bloodOpened.sessionId).toBe(tsLoaded!.summary.sessionId)
    expect(bloodOpened.turns).toBeGreaterThanOrEqual(2)
    expect(bloodOpened.entries).toBeGreaterThanOrEqual(4)
  }, 45_000)
})
