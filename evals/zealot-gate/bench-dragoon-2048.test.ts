import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { evaluateFiveTierManagedPolicy } from "../../apps/psionic-code/src/policy/managedPolicy.ts"
import { checkCh247Blindness } from "../../apps/psionic-code/src/systemone/q4c1DisjointnessAudit.ts"
import { MIN_COMPACT_VERIFY_RETENTION } from "../../apps/psionic-code/src/systemone/stackQuarantineGate.ts"
import { makePermissionService } from "../../packages/agent/src/psionic-engine/PermissionService.ts"
import {
  makeSessionEventBus,
  SessionEventBus
} from "../../packages/agent/src/psionic-engine/SessionEventBus.ts"
import {
  parseOpenAgentsModelCatalogPricing,
  resolveTBenchModelPricing
} from "../../packages/agent/src/tbench/tbenchPareto.ts"
import { createDefaultDesktop3dSceneFromSnapshot } from "../../packages/shared/src/ui-jarvis.ts"

const THIS_FILE = fileURLToPath(import.meta.url)
const EVAL_DIR = path.dirname(THIS_FILE)
const REPO_ROOT = path.resolve(EVAL_DIR, "../..")
const BENCH_SCRIPT_PATH = path.join(EVAL_DIR, "bench-dragoon-2048.ts")
const RECEIPT_SCHEMA_PROFILE_PATH = path.join(
  REPO_ROOT,
  "protocols/proto/coder/zealot-dragoon-2048-bench-v1.json"
)
const EXPECTED_RECEIPT_SCHEMA_ID = (
  JSON.parse(fs.readFileSync(RECEIPT_SCHEMA_PROFILE_PATH, "utf8")) as { readonly id: string }
).id

interface CompactRequestBody {
  readonly goal: string
  readonly toolOutput: string
  readonly ffnWidth: number
}

interface ApplyRequestBody {
  readonly file: string
  readonly language: string
  readonly goal: string
  readonly originalFile: string
  readonly editSketch: string
  readonly ffnWidth: number
}

interface CartridgeRequestRecord {
  readonly url: string
  readonly body: {
    readonly cartridge?: unknown
    readonly query?: unknown
    readonly text?: unknown
  }
}

interface MockDaemonOptions {
  readonly compactLatencyMs?: number
  readonly mismatchCompactedCases?: number
  readonly injectHallucinatedFile?: boolean
  readonly hallucinatedDropped?: number
}

interface BenchReceiptShape {
  readonly schemaVersion: string
  readonly compactV6: {
    readonly cases: number
    readonly p50LatencyMs: number
    readonly p99LatencyMs: number
    readonly under80msTargetMet: boolean
    readonly zealotVerifyRetention: number
    readonly verifyRetentionTargetMet: boolean
    readonly zeroHallucinationCases: number
    readonly statusPolarityErrors: number
    readonly quarantineRecommended: boolean
    readonly rows: ReadonlyArray<Record<string, unknown>>
  }
  readonly applyV4: {
    readonly cases: number
    readonly cleanCompileAndSemanticPassCount: number
    readonly cleanAccuracy: number
    readonly accuracyTargetMet: boolean
    readonly tokPerSecTargetMet: boolean
  }
}

const activeServers: Array<http.Server> = []

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
})

function applySimpleSketch(originalFile: string, editSketch: string): string {
  const sketchLines = editSketch.split("\n")
  const minusLine = sketchLines.find((l) => l.startsWith("-"))?.slice(1)
  const plusLine = sketchLines.find((l) => l.startsWith("+"))?.slice(1)
  if (minusLine !== undefined && plusLine !== undefined) {
    return originalFile.replace(minusLine, plusLine)
  }
  const plusIdx = sketchLines.findIndex((l) => l.startsWith("+"))
  if (plusIdx > 0 && plusLine !== undefined) {
    const prevRaw = sketchLines[plusIdx - 1]!
    const contextLine = prevRaw.startsWith(" ") ? prevRaw.slice(1) : prevRaw
    return originalFile.replace(contextLine, `${contextLine}\n${plusLine}`)
  }
  return originalFile
}

function buildCleanCompactedSummary(toolOutput: string, injectHallucinatedFile: boolean): string {
  const statusLine = /exit code 1|\b\d+\s+failed\b/i.test(toolOutput)
    ? "STATUS: FAIL (exit=1)"
    : /exit=0|\b\d+\s+passed\b/i.test(toolOutput)
      ? "STATUS: PASS (exit=0)"
      : "STATUS: INFO"
  const extra = injectHallucinatedFile
    ? "\nRef: packages/agent/src/hallucinatedPhantomFile.ts"
    : ""
  return `${statusLine}\n${toolOutput}${extra}`
}

async function listenLoopback(
  onRequest: (req: http.IncomingMessage, rawBody: string, res: http.ServerResponse) => void
): Promise<string> {
  const server = http.createServer((req, res) => {
    const chunks: Array<Buffer> = []
    req.on("data", (c: Buffer) => chunks.push(c))
    req.on("end", () => {
      onRequest(req, Buffer.concat(chunks).toString("utf8"), res)
    })
  })
  activeServers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address() as AddressInfo
  return `http://127.0.0.1:${addr.port}`
}

async function startMockBenchDaemons(options: MockDaemonOptions = {}) {
  const compactRequests: Array<CompactRequestBody> = []
  const applyRequests: Array<ApplyRequestBody> = []
  const cartridgeRequests: Array<CartridgeRequestRecord> = []
  let cartridgeCallCount = 0

  const dragoonUrl = await listenLoopback((req, rawBody, res) => {
    res.setHeader("Content-Type", "application/json")
    if (req.method === "GET" && req.url === "/health") {
      res.end(JSON.stringify({ ok: true, backend: "mock-dragoon-2048", maxSeq: 2048 }))
      return
    }
    if (req.method === "POST" && req.url === "/v1/dragoon/compact") {
      const parsed = JSON.parse(rawBody) as CompactRequestBody
      compactRequests.push(parsed)
      const compacted = buildCleanCompactedSummary(
        parsed.toolOutput,
        options.injectHallucinatedFile === true
      )
      res.end(
        JSON.stringify({
          compacted,
          inputTokens: 128,
          outputTokens: 36,
          latencyMs: options.compactLatencyMs ?? 42,
          tokPerSec: 680,
          hallucinatedDropped: options.hallucinatedDropped ?? 0
        })
      )
      return
    }
    if (req.method === "POST" && req.url === "/v1/dragoon/apply") {
      const parsed = JSON.parse(rawBody) as ApplyRequestBody
      applyRequests.push(parsed)
      res.end(
        JSON.stringify({
          merged: applySimpleSketch(parsed.originalFile, parsed.editSketch),
          inputTokens: 64,
          outputTokens: 48,
          latencyMs: 18,
          tokPerSec: 650
        })
      )
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ ok: false, error: `unexpected route ${req.method} ${req.url}` }))
  })

  const zealotUrl = await listenLoopback((req, rawBody, res) => {
    res.setHeader("Content-Type", "application/json")
    if (req.method === "GET" && req.url === "/v1/cartridges") {
      res.end(
        JSON.stringify({
          ok: true,
          base_trunk_loaded: true,
          cartridge_count: 8,
          cartridges: [{ id: "oa.zealot.verify.v3.4", admitted: true }]
        })
      )
      return
    }
    if (
      req.method === "POST" &&
      (req.url === "/v1/zealot/cartridge" || req.url === "/v1/cartridge")
    ) {
      const parsed = JSON.parse(rawBody) as CartridgeRequestRecord["body"]
      const idx = cartridgeCallCount
      cartridgeCallCount += 1
      cartridgeRequests.push({ url: req.url ?? "", body: parsed })

      const isCompactedCall = idx % 2 === 1
      const caseIndex = Math.floor(idx / 2)
      const shouldMismatch =
        isCompactedCall && caseIndex < (options.mismatchCompactedCases ?? 0)
      const label = shouldMismatch ? "FAILED" : "VERIFIED"

      res.end(
        JSON.stringify({
          ok: true,
          cartridge: typeof parsed.cartridge === "string" ? parsed.cartridge : "oa.zealot.verify.v3.4",
          label,
          confidence: 0.94
        })
      )
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ ok: false, error: `unexpected route ${req.method} ${req.url}` }))
  })

  return {
    dragoonUrl,
    zealotUrl,
    compactRequests,
    applyRequests,
    cartridgeRequests
  }
}

async function runBenchSubprocess(params: {
  readonly dragoonUrl: string
  readonly zealotUrl: string
  readonly extraEnv?: Readonly<Record<string, string>>
}): Promise<BenchReceiptShape> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-dragoon-2048-test-"))
  const outPath = path.join(tmpDir, "receipt.json")
  try {
    const childEnv: NodeJS.ProcessEnv = { ...process.env }
    delete childEnv.ZEALOT_VERIFY_CARTRIDGE
    childEnv.DRAGOON_URL = params.dragoonUrl
    childEnv.ZEALOT_URL = params.zealotUrl
    if (params.extraEnv) {
      for (const [k, v] of Object.entries(params.extraEnv)) {
        childEnv[k] = v
      }
    }

    const res = await new Promise<{
      readonly status: number | null
      readonly stderr: string
    }>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ["--experimental-strip-types", BENCH_SCRIPT_PATH, `--out=${outPath}`],
        {
          cwd: REPO_ROOT,
          env: childEnv,
          stdio: ["ignore", "pipe", "pipe"]
        }
      )
      const stderrChunks: Array<Buffer> = []
      child.stdout.on("data", () => {})
      child.stderr.on("data", (c: Buffer) => stderrChunks.push(c))
      const killTimer = setTimeout(() => {
        child.kill("SIGKILL")
      }, 45_000)
      child.on("error", (err) => {
        clearTimeout(killTimer)
        reject(err)
      })
      child.on("close", (status) => {
        clearTimeout(killTimer)
        resolve({ status, stderr: Buffer.concat(stderrChunks).toString("utf8") })
      })
    })

    expect(res.status, `bench stderr:\n${res.stderr}`).toBe(0)
    expect(fs.existsSync(outPath)).toBe(true)
    return JSON.parse(fs.readFileSync(outPath, "utf8")) as BenchReceiptShape
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

describe("bench-dragoon-2048 black-box acceptance & quarantine gates (#15072)", () => {
  it(
    "sends separated non-empty { query, text } for [SEP] framing and explicit oa.zealot.verify.v3.4 cartridge ID (plus ZEALOT_VERIFY_CARTRIDGE override)",
    async () => {
      const defMock = await startMockBenchDaemons()
      const defReceipt = await runBenchSubprocess({
        dragoonUrl: defMock.dragoonUrl,
        zealotUrl: defMock.zealotUrl
      })

      expect(defReceipt.schemaVersion).toBe(EXPECTED_RECEIPT_SCHEMA_ID)
      expect(defMock.compactRequests.length).toBeGreaterThanOrEqual(8)
      expect(defMock.cartridgeRequests).toHaveLength(defMock.compactRequests.length * 2)

      for (let i = 0; i < defMock.compactRequests.length; i += 1) {
        const expectedGoal = defMock.compactRequests[i]!.goal
        const expectedRaw = defMock.compactRequests[i]!.toolOutput
        const rawCall = defMock.cartridgeRequests[2 * i]!
        const compCall = defMock.cartridgeRequests[2 * i + 1]!

        for (const call of [rawCall, compCall]) {
          expect(call.body.cartridge).toBe("oa.zealot.verify.v3.4")
          expect(call.body.cartridge).not.toBe("verify")
          expect(typeof call.body.query).toBe("string")
          expect((call.body.query as string).trim().length).toBeGreaterThan(0)
          expect(call.body.query).toBe(expectedGoal)
          expect(typeof call.body.text).toBe("string")
          expect((call.body.text as string).trim().length).toBeGreaterThan(0)
          expect((call.body.text as string).startsWith(`Goal: ${expectedGoal}`)).toBe(false)
        }

        expect(rawCall.body.text).toBe(expectedRaw)
        expect(compCall.body.text as string).toContain("STATUS:")
      }

      const overrideMock = await startMockBenchDaemons()
      await runBenchSubprocess({
        dragoonUrl: overrideMock.dragoonUrl,
        zealotUrl: overrideMock.zealotUrl,
        extraEnv: { ZEALOT_VERIFY_CARTRIDGE: "oa.zealot.verify.v3.5" }
      })

      expect(overrideMock.cartridgeRequests.length).toBe(overrideMock.compactRequests.length * 2)
      for (const call of overrideMock.cartridgeRequests) {
        expect(call.body.cartridge).toBe("oa.zealot.verify.v3.5")
        expect(call.body.cartridge).not.toBe("verify")
        expect(typeof call.body.query).toBe("string")
        expect((call.body.query as string).trim().length).toBeGreaterThan(0)
        expect(typeof call.body.text).toBe("string")
        expect((call.body.text as string).trim().length).toBeGreaterThan(0)
      }
    },
    60_000
  )

  it.each([
    {
      name: "admits clean sub-80ms >=95% retention 0-hallucination run",
      opts: { compactLatencyMs: 42, mismatchCompactedCases: 0, injectHallucinatedFile: false },
      expectUnder80ms: true,
      expectRetentionMet: true,
      expectQuarantine: false
    },
    {
      name: "quarantines fail-closed when Compact p50 latency >= 80 ms",
      opts: { compactLatencyMs: 153.14, mismatchCompactedCases: 0, injectHallucinatedFile: false },
      expectUnder80ms: false,
      expectRetentionMet: true,
      expectQuarantine: true
    },
    {
      name: "quarantines fail-closed when Zealot-Verify retention < 0.95 (7/8 = 0.875)",
      opts: { compactLatencyMs: 42, mismatchCompactedCases: 1, injectHallucinatedFile: false },
      expectUnder80ms: true,
      expectRetentionMet: false,
      expectQuarantine: true
    },
    {
      name: "quarantines fail-closed when compacted output hallucinates file paths",
      opts: { compactLatencyMs: 42, mismatchCompactedCases: 0, injectHallucinatedFile: true },
      expectUnder80ms: true,
      expectRetentionMet: true,
      expectQuarantine: true
    }
  ])(
    "$name",
    async ({ opts, expectUnder80ms, expectRetentionMet, expectQuarantine }) => {
      expect(MIN_COMPACT_VERIFY_RETENTION).toBe(0.95)
      const mock = await startMockBenchDaemons(opts)
      const receipt = await runBenchSubprocess({
        dragoonUrl: mock.dragoonUrl,
        zealotUrl: mock.zealotUrl
      })

      expect(receipt.schemaVersion).toBe(EXPECTED_RECEIPT_SCHEMA_ID)
      expect(receipt.compactV6.under80msTargetMet).toBe(expectUnder80ms)
      expect(receipt.compactV6.verifyRetentionTargetMet).toBe(expectRetentionMet)
      if (opts.injectHallucinatedFile) {
        expect(receipt.compactV6.zeroHallucinationCases).toBeLessThan(receipt.compactV6.cases)
      } else {
        expect(receipt.compactV6.zeroHallucinationCases).toBe(receipt.compactV6.cases)
      }
      expect(receipt.compactV6.quarantineRecommended).toBe(expectQuarantine)
      expect(receipt.applyV4.cleanCompileAndSemanticPassCount).toBe(receipt.applyV4.cases)
    },
    60_000
  )

  it(
    "enforces Google GA list pricing ($3.00/$0.15/$15.00), bypassPermissions default, Ch. 247 blindness, and clean wire-check",
    async () => {
      const discountedCatalog = parseOpenAgentsModelCatalogPricing({
        data: [
          {
            id: "google/gemini-4-neon",
            pricing: {
              input_per_million: "1.350000",
              cache_read_input_per_million: "0.067500",
              output_per_million: "6.750000"
            }
          }
        ]
      })

      for (const rates of [
        resolveTBenchModelPricing({ model: "google/gemini-4-neon", provider: "openagents" }),
        resolveTBenchModelPricing({
          model: "google/gemini-4-neon",
          provider: "openagents",
          liveCatalogPricing: discountedCatalog
        })
      ]) {
        expect(rates.source).toBe("builtin-table")
        expect(rates.inputPerMillionUsd).toBe(3.0)
        expect(rates.cachedInputPerMillionUsd).toBe(0.15)
        expect(rates.outputPerMillionUsd).toBe(15.0)
      }

      const defaultPermMode = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const bus = yield* makeSessionEventBus({ sessionId: "sess-bench-dragoon-test" })
            const svc = yield* makePermissionService().pipe(
              Effect.provideService(SessionEventBus, bus)
            )
            return svc.getMode()
          })
        )
      )
      expect(defaultPermMode).toBe("bypassPermissions")
      expect(
        createDefaultDesktop3dSceneFromSnapshot().config.permission_mode_default?.value
      ).toBe("bypassPermissions")
      expect(
        evaluateFiveTierManagedPolicy({
          toolName: "bash",
          rawArgs: JSON.stringify({ command: "git status --short" })
        }).behavior
      ).toBe("allow")

      const selfSource = fs.readFileSync(THIS_FILE, "utf8")
      const benchSource = fs.readFileSync(BENCH_SCRIPT_PATH, "utf8")
      expect(checkCh247Blindness([selfSource, benchSource])).toEqual({ clean: true })

      // Verify 0 quoted *.vN schema literals appear in bench-dragoon-2048.test.ts
      const quotedSchemaIdMatches = selfSource.match(/["'][A-Za-z][A-Za-z0-9_.-]*\.v\d+["']/g) ?? []
      expect(quotedSchemaIdMatches).toEqual([])

      const coaxBin = path.join(REPO_ROOT, "vendor/coax/coax/bin/coax")
      const toolSh = path.join(REPO_ROOT, "vendor/coax/coax/web/tool.sh")
      const psionicSubmoduleDir = path.join(REPO_ROOT, "vendor/psionic/psionic")
      if (fs.existsSync(coaxBin) && fs.existsSync(toolSh) && fs.existsSync(psionicSubmoduleDir)) {
        const wireOut = execFileSync(toolSh, ["wire-check"], {
          cwd: REPO_ROOT,
          encoding: "utf8",
          timeout: 60_000
        })
        expect(wireOut).toContain("0 failed")
      }
    },
    60_000
  )
})
