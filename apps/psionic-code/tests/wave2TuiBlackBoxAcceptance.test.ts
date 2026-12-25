/**
 * Black-box acceptance suite for Wave 2 `M9` (`#15082`): Zero-Alloc Coax Native TUI Thin Client
 * (`vendor/coax/coax/lib/ui_core/{backend/terminal,core/term_sanitize}.coax` + `runtime/local/tui/psi-coax`)
 * per `SPEC.md` §2.7 & §3.2.
 */
import { execFile, execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { parseAndValidateAtif } from "@openagentsinc/shared/atif-traces.ts"
import { afterEach, describe, expect, it } from "vitest"
import {
  backfillSavedSessionsCatalog,
  listSavedSessions,
  loadSavedSession,
  searchSavedSessions
} from "../src/chat/transcript.ts"
import { runExportCli } from "../src/modes/exportCli.ts"

const execFileAsync = promisify(execFile)

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, "..")
const REPO_ROOT = path.resolve(APP_DIR, "../..")
const COAX_BIN = path.join(REPO_ROOT, "vendor/coax/coax/bin/coax")

const TUI_DIR = path.join(REPO_ROOT, "runtime/local/tui")
const TUI_BUILD_SH = path.join(TUI_DIR, "build.sh")
const PSI_COAX_BIN = path.join(TUI_DIR, "bin/psi-coax")
const PSI_COAX_MAIN_COAX = path.join(TUI_DIR, "psi-coax.coax")
const TERM_SANITIZE_COAX = path.join(REPO_ROOT, "vendor/coax/coax/lib/ui_core/core/term_sanitize.coax")
const TERMINAL_BACKEND_COAX = path.join(REPO_ROOT, "vendor/coax/coax/lib/ui_core/backend/terminal.coax")

const MAX_BINARY_BYTES = 4 * 1024 * 1024 // < 4,194,304 B
const MAX_OPEN_MEDIAN_NS = 10_000_000 // < 10 ms
const MAX_RSS_BYTES = 8 * 1024 * 1024 // < 8 MiB

/**
 * Independent reference oracle for `#authority has_term_hazard` (`SPEC.md` §2.7.3):
 * flags ESC (`0x1b`), C1 CSI/OSC (`0x80..0x9f` raw or `U+0080..U+009F` UTF-8 `0xc2 0x80..0x9f`),
 * BEL (`0x07`), BS (`0x08`), CR (`0x0d`), and NUL (`0x00`).
 */
const hasReferenceTermHazard = (bytes: Uint8Array): boolean => {
  let i = 0
  while (i < bytes.length) {
    const b = bytes[i] ?? 0
    if (b === 0x00 || b === 0x07 || b === 0x08 || b === 0x0d || b === 0x1b) {
      return true
    }
    if (b < 0x80) {
      i += 1
      continue
    }
    // Raw standalone 0x80..0x9f C1 byte (invalid as a UTF-8 lead byte)
    if (b >= 0x80 && b <= 0x9f) {
      return true
    }
    // UTF-8 encoded C1 controls U+0080..U+009F: 0xC2 followed by 0x80..0x9F
    const b1 = bytes[i + 1] ?? 0
    if (b === 0xc2 && b1 >= 0x80 && b1 <= 0x9f) {
      return true
    }
    // Advance valid multi-byte UTF-8 sequence so valid runes like `—` (E2 80 94) are not misclassified
    if (b >= 0xc2 && b <= 0xdf && (b1 & 0xc0) === 0x80) {
      i += 2
      continue
    }
    const b2 = bytes[i + 2] ?? 0
    if (b >= 0xe0 && b <= 0xef && (b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80) {
      i += 3
      continue
    }
    const b3 = bytes[i + 3] ?? 0
    if (b >= 0xf0 && b <= 0xf4 && (b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80 && (b3 & 0xc0) === 0x80) {
      i += 4
      continue
    }
    i += 1
  }
  return false
}

const SUITE_BOOT_MS = Date.now()

const maxTuiSourceMtimeMs = (): number => {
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

const ensurePsiCoaxBuilt = (): string => {
  expect(fs.existsSync(TUI_BUILD_SH), `Missing ${TUI_BUILD_SH}`).toBe(true)
  const buildHeader = fs
    .readFileSync(TUI_BUILD_SH, "utf8")
    .split("\n")
    .slice(0, 60)
    .join("\n")
  expect(buildHeader).toContain("Firm reason: 5")

  const needsBuild = () => {
    if (!fs.existsSync(PSI_COAX_BIN)) return true
    const binMtime = fs.statSync(PSI_COAX_BIN).mtimeMs
    return binMtime < SUITE_BOOT_MS - 2_000 || maxTuiSourceMtimeMs() > binMtime
  }

  if (needsBuild()) {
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
  return PSI_COAX_BIN
}

describe("Wave 2 Black-Box Acceptance: Zero-Alloc Coax Native TUI Thin Client (M9 #15082)", () => {
  const tempDirs: Array<string> = []
  const cleanups: Array<() => Promise<void> | void> = []

  const makeTempDir = (prefix: string): string => {
    const base = fs.existsSync("/tmp") ? "/tmp" : os.tmpdir()
    const dir = fs.mkdtempSync(path.join(base, prefix))
    tempDirs.push(dir)
    return dir
  }

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      if (fn !== undefined) await fn()
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  describe("1. Binary size (< 4 MB), libSystem-only dylib, < 10 ms 500-turn open, < 8 MiB RSS & 0 warm-frame allocs", () => {
    it.skipIf(!process.env["EPIC_FINAL_GATE"] && !fs.existsSync(TUI_BUILD_SH) && !fs.existsSync(PSI_COAX_BIN))(
      "enforces stripped binary < 4,194,304 B, otool -L == libSystem.B.dylib only, < 10 ms 500-turn open, < 8 MiB RSS, and warmFrameAllocDelta == 0",
      () => {
        const bin = ensurePsiCoaxBuilt()
        if (fs.existsSync(TUI_BUILD_SH)) {
          const buildTop = fs
            .readFileSync(TUI_BUILD_SH, "utf8")
            .split("\n")
            .slice(0, 60)
            .join("\n")
          expect(buildTop).toContain("Firm reason: 5")
        }

        const stat = fs.statSync(bin)
        expect(stat.size).toBeGreaterThan(16_384)
        expect(stat.size).toBeLessThan(MAX_BINARY_BYTES)

        if (process.platform === "darwin") {
          const otoolOut = execFileSync("otool", ["-L", bin], { encoding: "utf8", timeout: 10_000 })
          const linked = otoolOut
            .split("\n")
            .slice(1)
            .map((line) => line.trim())
            .filter((line) => line.length > 0)
          expect(linked).toHaveLength(1)
          expect(linked[0]).toContain("/usr/lib/libSystem.B.dylib")
        }

        // Measure real OS process footprint + bench JSON output across 25 iterations of a 500-turn 120x36 session
        const cmdArgs = ["bench", "--turns", "500", "--iters", "25", "--json"]
        let benchStdout = ""
        let osFootprintBytes: number | undefined

        if (process.platform === "darwin" && fs.existsSync("/usr/bin/time")) {
          const timed = spawnSync("/usr/bin/time", ["-l", bin, ...cmdArgs], {
            cwd: REPO_ROOT,
            encoding: "utf8",
            timeout: 30_000,
            env: { ...process.env, SSH_CONNECTION: "1" }
          })
          expect(timed.status, timed.stderr || timed.stdout).toBe(0)
          benchStdout = timed.stdout.trim()
          const peakMatch = timed.stderr.match(/(\d+)\s+peak memory footprint/)
          const rssMatch = timed.stderr.match(/(\d+)\s+maximum resident set size/)
          const parsedPeak = peakMatch?.[1] !== undefined ? Number(peakMatch[1]) : undefined
          const parsedRss = rssMatch?.[1] !== undefined ? Number(rssMatch[1]) : undefined
          osFootprintBytes = parsedPeak ?? parsedRss
        } else {
          benchStdout = execFileSync(bin, cmdArgs, {
            cwd: REPO_ROOT,
            encoding: "utf8",
            timeout: 30_000,
            env: { ...process.env, SSH_CONNECTION: "1" }
          }).trim()
        }

        const jsonLine =
          benchStdout
            .split("\n")
            .map((l) => l.trim())
            .reverse()
            .find((l) => l.startsWith("{") && l.endsWith("}")) ?? benchStdout

        const bench = JSON.parse(jsonLine) as {
          readonly turns?: number
          readonly warmFrameAllocDelta?: number
          readonly sessionOpenMedianNs?: number
          readonly openMedianNs?: number
          readonly maxRssBytes?: number
          readonly rssBytes?: number
        }

        expect(bench.turns).toBe(500)
        expect(bench.warmFrameAllocDelta).toBe(0)
        const medianNs = bench.sessionOpenMedianNs ?? bench.openMedianNs ?? Number.POSITIVE_INFINITY
        expect(medianNs).toBeLessThan(MAX_OPEN_MEDIAN_NS)

        const reportedRss = bench.maxRssBytes ?? bench.rssBytes ?? osFootprintBytes
        expect(reportedRss).toBeDefined()
        if (reportedRss !== undefined) {
          expect(reportedRss).toBeLessThan(MAX_RSS_BYTES)
        }

        // Also run Coax #test suites on terminal.coax & psi-coax.coax (including 6/6 BFS Model proof)
        for (const coaxTarget of [TERMINAL_BACKEND_COAX, PSI_COAX_MAIN_COAX]) {
          if (fs.existsSync(coaxTarget)) {
            const res = spawnSync(COAX_BIN, ["test", coaxTarget], {
              cwd: REPO_ROOT,
              encoding: "utf8",
              timeout: 60_000,
              env: { ...process.env, SSH_CONNECTION: "1" }
            })
            expect(res.status, `${coaxTarget}: ${res.stderr || res.stdout}`).toBe(0)
          }
        }
      }
    )
  })

  describe("2. #authority term_sanitize.coax (has_term_hazard) escape & clipboard-injection defense", () => {
    it("flags OSC 52, CSI, C1 (0x80..0x9F), BEL, BS, CR, and NUL while allowing clean text in reference oracle", () => {
      const enc = new TextEncoder()
      expect(hasReferenceTermHazard(enc.encode("pnpm test:packages\tPASS — 0 failed\n"))).toBe(false)
      expect(hasReferenceTermHazard(enc.encode("\x1b]52;c;cGF3bmVk\x07"))).toBe(true) // OSC 52 clipboard exfil
      expect(hasReferenceTermHazard(enc.encode("\x1b[2J\x1b]2;spoof\x07"))).toBe(true) // CSI + OSC title
      expect(hasReferenceTermHazard(new Uint8Array([0x9b, 0x33, 0x31, 0x6d]))).toBe(true) // raw C1 CSI
      expect(hasReferenceTermHazard(new Uint8Array([0x9d, 0x35, 0x32, 0x3b]))).toBe(true) // raw C1 OSC
      expect(hasReferenceTermHazard(new Uint8Array([0x80]))).toBe(true) // C1 lower bound
      expect(hasReferenceTermHazard(new Uint8Array([0x9f]))).toBe(true) // C1 upper bound
      expect(hasReferenceTermHazard(new Uint8Array([0xc2, 0x9d]))).toBe(true) // UTF-8 C1 OSC
      expect(hasReferenceTermHazard(new Uint8Array([0x07]))).toBe(true) // BEL
      expect(hasReferenceTermHazard(new Uint8Array([0x08]))).toBe(true) // BS
      expect(hasReferenceTermHazard(new Uint8Array([0x0d]))).toBe(true) // CR
      expect(hasReferenceTermHazard(new Uint8Array([0x00]))).toBe(true) // NUL
    })

    it.skipIf(!process.env["EPIC_FINAL_GATE"] && !fs.existsSync(TERM_SANITIZE_COAX))(
      "verifies #authority term_sanitize.coax has_term_hazard on OSC 52, CSI/C1, BEL/BS/CR/NUL and psi-coax frame sanitization",
      () => {
        expect(fs.existsSync(TERM_SANITIZE_COAX)).toBe(true)
        const sanitizeSrc = fs.readFileSync(TERM_SANITIZE_COAX, "utf8")
        expect(sanitizeSrc).toContain("#authority;")
        expect(sanitizeSrc).toContain("has_term_hazard")

        const unitRes = spawnSync(COAX_BIN, ["test", TERM_SANITIZE_COAX], {
          cwd: REPO_ROOT,
          encoding: "utf8",
          timeout: 45_000,
          env: { ...process.env, SSH_CONNECTION: "1" }
        })
        expect(unitRes.status, unitRes.stderr || unitRes.stdout).toBe(0)

        // Direct black-box Coax harness invoking `has_term_hazard` on each hazard class
        const probeDir = makeTempDir("psi-coax-term-sanitize-bb-")
        const probeCoax = path.join(probeDir, "probe.coax")
        fs.writeFileSync(
          probeCoax,
          [
            '#load "@coax/ui_core/core/term_sanitize.coax";',
            '#test "black-box has_term_hazard catches OSC 52, C1 0x80..0x9F, BEL, BS, CR, and NUL" {',
            '  clean := [6]u8.[0x68, 0x65, 0x6c, 0x6c, 0x6f, 0x0a];',
            '  osc52 := [8]u8.[0x1b, 0x5d, 0x35, 0x32, 0x3b, 0x63, 0x3b, 0x07];',
            '  c1_lo := [1]u8.[0x80];',
            '  c1_csi := [2]u8.[0x9b, 0x41];',
            '  c1_hi := [1]u8.[0x9f];',
            '  bel := [1]u8.[0x07];',
            '  bs := [1]u8.[0x08];',
            '  cr := [1]u8.[0x0d];',
            '  nul := [1]u8.[0x00];',
            '  #assert !has_term_hazard(clean);',
            '  #assert has_term_hazard(osc52);',
            '  #assert has_term_hazard(c1_lo);',
            '  #assert has_term_hazard(c1_csi);',
            '  #assert has_term_hazard(c1_hi);',
            '  #assert has_term_hazard(bel);',
            '  #assert has_term_hazard(bs);',
            '  #assert has_term_hazard(cr);',
            '  #assert has_term_hazard(nul);',
            '}',
            ""
          ].join("\n")
        )
        const probeRes = spawnSync(
          COAX_BIN,
          ["test", probeCoax, "--pkg", `coax=${path.join(REPO_ROOT, "vendor/coax/coax/lib")}`],
          {
            cwd: REPO_ROOT,
            encoding: "utf8",
            timeout: 30_000,
            env: { ...process.env, SSH_CONNECTION: "1" }
          }
        )
        expect(probeRes.status, probeRes.stderr || probeRes.stdout).toBe(0)

        // End-to-end rendered frame check via psi-coax when built
        if (fs.existsSync(TUI_BUILD_SH) || fs.existsSync(PSI_COAX_BIN)) {
          const bin = ensurePsiCoaxBuilt()
          const homeDir = makeTempDir("psi-coax-esc-home-")
          const wsDir = makeTempDir("psi-coax-esc-ws-")
          const sessionsDir = path.join(homeDir, ".openagents/psionic-code/sessions")
          fs.mkdirSync(sessionsDir, { recursive: true })
          const sid = "sess-osc52-hazard"
          const jsonl = [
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
              prompt: "Inspect untrusted stdout"
            }),
            JSON.stringify({
              type: "assistant_turn",
              uuid: "u2",
              parentUuid: "u1",
              turn: 1,
              text: "Output: \u001b]52;c;cGF3bmVk\u0007 and \rspoof\u0008"
            })
          ].join("\n")
          fs.writeFileSync(path.join(sessionsDir, `${sid}.jsonl`), `${jsonl}\n`, "utf8")

          const ansiOut = execFileSync(
            bin,
            ["open", sid, "--home", homeDir, "--cwd", wsDir, "--cols", "120", "--rows", "36", "--ansi"],
            { encoding: "utf8", timeout: 15_000 }
          )
          expect(ansiOut).not.toContain("\x1b]52;")

          const plainOut = execFileSync(
            bin,
            ["open", sid, "--home", homeDir, "--cwd", wsDir, "--cols", "120", "--rows", "36", "--plain"],
            { encoding: "utf8", timeout: 15_000 }
          )
          expect(plainOut).not.toContain("■")
          expect(plainOut).not.toContain("\x1b]52;")
        }
      }
    )
  })

  describe("3. Bidirectional .jsonl rewound DAG + WAL .session-catalog.sqlite (FTS5/INSTR) + ATIF-v2.0 parity", () => {
    it.skipIf(!process.env["EPIC_FINAL_GATE"] && !fs.existsSync(TUI_BUILD_SH) && !fs.existsSync(PSI_COAX_BIN))(
      "round-trips rewound uuid/parentUuid .jsonl DAGs, WAL FTS5 + punctuation INSTR ('c++', 'tui/transcriptController.ts'), and ATIF-v2.0",
      async () => {
        const bin = ensurePsiCoaxBuilt()
        const homeDir = makeTempDir("psi-coax-cat-home-")
        const wsDir = makeTempDir("psi-coax-cat-ws-")
        const sessionsDir = path.join(homeDir, ".openagents/psionic-code/sessions")
        fs.mkdirSync(sessionsDir, { recursive: true })

        // Direction A: TypeScript `psi` writes rewound .jsonl DAG + WAL `.session-catalog.sqlite` -> `psi-coax` reads, searches, opens & exports ATIF-v2.0
        const tsSessionId = "sess-coax-wal-dag-01"
        const tsJsonlPath = path.join(sessionsDir, `${tsSessionId}.jsonl`)
        const largeSystemPrompt = "System prompt padding ".repeat(256)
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
            uuid: "u0-prefix",
            parentUuid: "u0",
            ts: "2026-12-24T20:00:00.500Z",
            sentSystemPrompt: largeSystemPrompt,
            sentInlineToolsJson: JSON.stringify([{ name: "read" }, { name: "bash" }])
          },
          {
            type: "user_prompt",
            uuid: "u1",
            parentUuid: "u0-prefix",
            ts: "2026-12-24T20:00:01.000Z",
            turn: 1,
            prompt: "Audit c++ SIMD alignment in apps/psionic-code/src/tui/transcriptController.ts"
          },
          {
            type: "assistant_turn",
            uuid: "u2-rewound-abandoned",
            parentUuid: "u1",
            ts: "2026-12-24T20:00:02.000Z",
            turn: 1,
            text: "Abandoned rewind branch that must be skipped",
            usage: { inputTokens: 64, outputTokens: 16 }
          },
          {
            type: "assistant_turn",
            uuid: "u3-active-tip",
            parentUuid: "u1",
            ts: "2026-12-24T20:00:04.000Z",
            turn: 1,
            text: "Verified Fenwick VList height index and zero-copy slice.",
            reasoning: "Resolved active parentUuid lineage.",
            usage: { inputTokens: 120, outputTokens: 45, cachedInputTokens: 64 }
          }
        ]
        fs.writeFileSync(tsJsonlPath, `${records.map((r) => JSON.stringify(r)).join("\n")}\n`, "utf8")

        const backfilled = backfillSavedSessionsCatalog({ homeDir, includeFts: true })
        expect(backfilled.indexed).toBeGreaterThanOrEqual(1)
        expect(fs.existsSync(path.join(sessionsDir, ".session-catalog.sqlite"))).toBe(true)

        const listed = JSON.parse(
          execFileSync(bin, ["sessions", "--home", homeDir, "--cwd", wsDir, "--json"], {
            encoding: "utf8",
            timeout: 15_000
          }).trim()
        ) as ReadonlyArray<{ readonly sessionId: string; readonly turns: number }>
        expect(listed.map((s) => s.sessionId)).toContain(tsSessionId)

        // Punctuation-safe search (`"c++"` and `"tui/transcriptController.ts"`) via WAL SQLite FTS5 + INSTR fallback
        for (const query of ["c++", "tui/transcriptController.ts"]) {
          const hits = JSON.parse(
            execFileSync(
              bin,
              ["sessions", "--home", homeDir, "--cwd", wsDir, "--search", query, "--json"],
              { encoding: "utf8", timeout: 15_000 }
            ).trim()
          ) as ReadonlyArray<{ readonly sessionId: string }>
          expect(hits.map((h) => h.sessionId)).toContain(tsSessionId)
        }

        // Active rewind lineage resolution (`u3-active-tip` kept, `u2-rewound-abandoned` excluded)
        const opened = JSON.parse(
          execFileSync(bin, ["open", tsSessionId, "--home", homeDir, "--cwd", wsDir, "--json"], {
            encoding: "utf8",
            timeout: 15_000
          }).trim()
        ) as { readonly sessionId: string; readonly entries: number; readonly turns: number }
        expect(opened.sessionId).toBe(tsSessionId)
        expect(opened.turns).toBe(1)
        expect(opened.entries).toBe(3)

        const plainRendered = execFileSync(
          bin,
          ["open", tsSessionId, "--home", homeDir, "--cwd", wsDir, "--plain"],
          { encoding: "utf8", timeout: 15_000 }
        )
        expect(plainRendered).toContain("Verified Fenwick VList height index")
        expect(plainRendered).not.toContain("Abandoned rewind branch")

        // Harbor ATIF-v2.0 export validated by `@openagentsinc/shared` `parseAndValidateAtif`
        const atifOutPath = path.join(homeDir, "coax-export.atif.jsonl")
        execFileSync(
          bin,
          ["export", tsSessionId, "--home", homeDir, "--cwd", wsDir, "-f", "atif", "-o", atifOutPath],
          { encoding: "utf8", timeout: 15_000 }
        )
        const validatedAtif = parseAndValidateAtif(fs.readFileSync(atifOutPath, "utf8"), {
          skipSecretScan: true
        })
        expect(validatedAtif.ok).toBe(true)
        if (validatedAtif.ok) {
          expect(validatedAtif.parsed.schemaVersion).toBe("ATIF-v2.0")
          expect(validatedAtif.parsed.externalSessionId).toBe(tsSessionId)
          expect(validatedAtif.parsed.stepCount).toBe(3)
        }

        // Direction B: `psi-coax --local` fails closed on non-loopback URLs and writes `.jsonl` + WAL catalog readable by TypeScript `psi`
        expect(() =>
          execFileSync(
            bin,
            ["--local", "--base-url", "https://openagents.com/api/v1", "-p", "blocked", "--home", homeDir],
            { stdio: "pipe", timeout: 10_000 }
          )
        ).toThrow()

        const sidecar = http.createServer((req, res) => {
          if (req.url === "/server_info") {
            res.writeHead(200, { "Content-Type": "application/json" })
            res.end(JSON.stringify({ service: "psionic-qwen4-serve", model_id: "local/pq4a", ready: true }))
            return
          }
          if (req.url === "/v1/models") {
            res.writeHead(200, { "Content-Type": "application/json" })
            res.end(JSON.stringify({ data: [{ id: "local/pq4a" }] }))
            return
          }
          if (req.method === "POST" && req.url === "/v1/chat/completions") {
            const chunks: Array<Buffer> = []
            req.on("data", (chunk: Buffer) => chunks.push(chunk))
            req.on("end", () => {
              const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
                readonly messages?: ReadonlyArray<{ readonly content?: string }>
              }
              const promptText = body.messages?.[0]?.content ?? ""
              res.writeHead(200, { "Content-Type": "text/event-stream" })
              const d = JSON.stringify({
                choices: [{ delta: { content: `Coax local reply: ${promptText}` } }],
                usage: { prompt_tokens: 14, completion_tokens: 8 }
              })
              res.write(`data: ${d}\n\ndata: [DONE]\n\n`)
              res.end()
            })
            return
          }
          res.writeHead(404).end()
        })

        await new Promise<void>((resolve) => {
          sidecar.listen(0, "127.0.0.1", () => resolve())
        })
        cleanups.push(
          () =>
            new Promise<void>((resolve) => {
              sidecar.close(() => resolve())
            })
        )
        const addr = sidecar.address()
        if (!addr || typeof addr === "string") {
          throw new Error("Expected TCP loopback address")
        }
        const baseUrl = `http://127.0.0.1:${addr.port}`
        const coaxSessionId = "sess-coax-local-bidir"

        const { stdout: localStdout } = await execFileAsync(
          bin,
          [
            "--local",
            "--base-url",
            baseUrl,
            "--home",
            homeDir,
            "--cwd",
            wsDir,
            "--session-id",
            coaxSessionId,
            "-p",
            "Check c++ catalog sync in tui/transcriptController.ts",
            "--json"
          ],
          { timeout: 15_000 }
        )
        const localTurn = JSON.parse(localStdout.trim()) as {
          readonly sessionId: string
          readonly reply: string
          readonly costUsd: number
        }
        expect(localTurn.sessionId).toBe(coaxSessionId)
        expect(localTurn.reply).toContain("Check c++ catalog sync")
        expect(localTurn.costUsd).toBe(0)

        const tsListed = listSavedSessions({ homeDir, cwd: wsDir })
        expect(tsListed.map((s) => s.sessionId)).toContain(coaxSessionId)

        const tsLoaded = loadSavedSession(coaxSessionId, { homeDir, cwd: wsDir })
        expect(tsLoaded).toBeDefined()
        if (tsLoaded !== undefined) {
          expect(tsLoaded.summary.turns).toBe(1)
        }

        const tsCppHits = searchSavedSessions("c++", { homeDir, cwd: wsDir })
        expect(tsCppHits.map((h) => h.session.sessionId)).toContain(coaxSessionId)

        const tsAtifOut = path.join(homeDir, "ts-from-coax.atif.jsonl")
        const exportCode = await runExportCli({
          selector: coaxSessionId,
          homeDir,
          cwd: wsDir,
          outputPath: tsAtifOut,
          force: true
        })
        expect(exportCode).toBe(0)
        expect(
          parseAndValidateAtif(fs.readFileSync(tsAtifOut, "utf8"), { skipSecretScan: true }).ok
        ).toBe(true)
      }
    )
  })
})
