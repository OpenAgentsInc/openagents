import http from "node:http"
import type net from "node:net"
import { Effect } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { PsionicMobileApp, type MobileModel } from "../src/App.ts"
import { findMobileScreenPreset } from "../src/screenAtlas.ts"
import {
  computeMaxSpeedReceipt,
  ZEALOT_PLAYGROUND_PRESETS,
  ZEALOT_ZCT1_CARTRIDGES
} from "../src/zealotGym.ts"
import {
  resetBrowserZealotFallback,
  triggerBrowserZealotBackgroundDrainForTests,
  triggerBrowserZealotForegroundResumeForTests
} from "../src/bridge.ts"

function createMemoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
    clear: () => {
      map.clear()
    }
  }
}

const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
const origWindow = Object.getOwnPropertyDescriptor(globalThis, "window")

beforeEach(() => {
  resetBrowserZealotFallback()
})

afterEach(() => {
  resetBrowserZealotFallback()
  if (origLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", origLocalStorage)
  } else {
    delete (globalThis as Record<string, unknown>)["localStorage"]
  }
  if (origWindow) {
    Object.defineProperty(globalThis, "window", origWindow)
  } else {
    delete (globalThis as Record<string, unknown>)["window"]
  }
})

describe("On-Device Zealot Gym (`apps/psionic-mobile` #15059)", () => {
  it("opens full-screen from unpaired Airplane Mode via Zealot Gym button and /?tab=gym deep link", async () => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })

        // Unpaired gate invariants preserved: single solid button ("Scan QR"), mobile-nav absent
        yield* play.expect(Locator.testId("pairing-gate")).toExist()
        yield* play.expect(Locator.testId("mobile-nav")).toBeAbsent()
        yield* play.expect(Locator.attr("data-variant", "solid")).toHaveText("Scan QR")
        yield* play
          .expect(Locator.testId("open-zealot-gym-btn"))
          .toHaveAttribute("data-preset", "hud")
        yield* play
          .expect(Locator.testId("open-zealot-gym-btn"))
          .toHaveAttribute("data-variant", "ghost")
        yield* play.expect(Locator.testId("open-zealot-gym-btn")).toHaveText("Zealot Gym")

        // Tap Zealot Gym -> full-screen unpaired Gym with Back button
        yield* play.click(Locator.testId("open-zealot-gym-btn"))
        yield* play.expect(Locator.testId("zealot-gym-pane")).toExist()
        yield* play.expect(Locator.testId("zealot-control-view")).toExist()
        yield* play.expect(Locator.testId("mobile-nav")).toBeAbsent()
        yield* play.expect(Locator.testId("zealot-gym-back-btn")).toHaveText("Back")

        // Back -> returns cleanly to pairing gate
        yield* play.click(Locator.testId("zealot-gym-back-btn"))
        yield* play.expect(Locator.testId("pairing-gate")).toExist()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("exercises Control, Playground (shuffle invariance + Layer-1 dominance + 5K stride), Redact (7-tag BIO), and Bench", async () => {
    const storage = createMemoryStorage()
    storage.setItem(
      "oa_mobile_dev_hosts",
      JSON.stringify([
        {
          hostId: "host_studio",
          displayName: "Studio Mac",
          authority: "192.168.1.42:4096",
          platform: "darwin-arm64",
          version: "0.6.0",
          deviceId: "dev_ios_1",
          expiresAt: "2028-01-01T00:00:00Z",
          candidateUrls: [],
          reachability: "offline",
          token: "pss1.test"
        }
      ])
    )
    Object.defineProperty(globalThis, "localStorage", {
      value: storage,
      configurable: true
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })

        // Paired header WordSwitcher includes Gym
        yield* play.expect(Locator.testId("mobile-nav")).toHaveText(/Gym/)
        yield* play.click("Gym")
        yield* play.expect(Locator.testId("zealot-control-view")).toExist()

        // 1. Control: Download -> SHA-256 verified -> Load -> Leak drill -> Background drain
        yield* play.click(Locator.testId("zealot-download-btn"))
        yield* play
          .expect(Locator.testId("zealot-sha256-badge"))
          .toHaveText(/SHA-256 verified/)
        yield* play.click(Locator.testId("zealot-load-btn"))
        yield* play
          .expect(Locator.testId("zealot-lifecycle-card"))
          .toHaveText(/Loaded/)

        yield* play.click(Locator.testId("zealot-leak-drill-btn"))
        yield* play
          .expect(Locator.testId("zealot-leak-drill-result"))
          .toHaveText(/10x pass/)

        // Wave 1 / v2 Stackable ZCT1 Cartridges (5 native 1.67 MiB #authority cartridges)
        yield* play.expect(Locator.testId("zealot-cartridges-card")).toExist()
        yield* play
          .expect(Locator.testId("zealot-cartridges-superposition"))
          .toHaveText(/89°–90° · 4x ~2ms/)
        yield* play
          .expect(Locator.testId("zealot-cartridges-meta"))
          .toHaveText(/\|cos\|<=0\.0169/)
        expect(ZEALOT_ZCT1_CARTRIDGES).toHaveLength(5)
        for (const cart of ZEALOT_ZCT1_CARTRIDGES) {
          yield* play
            .expect(Locator.testId(`zealot-cartridge-row-${cart.id}`))
            .toHaveText(new RegExp(cart.id.replace(/\./g, "\\.")))
          yield* play
            .expect(Locator.testId(`zealot-cartridge-row-${cart.id}`))
            .toHaveText(new RegExp(cart.head))
          yield* play
            .expect(Locator.testId(`zealot-cartridge-row-${cart.id}`))
            .toHaveText(new RegExp(cart.bytes.toLocaleString("en-US")))
          yield* play
            .expect(Locator.testId(`zealot-cartridge-row-${cart.id}`))
            .toHaveText(new RegExp(cart.sha256.slice(0, 8)))
        }

        const drains = triggerBrowserZealotBackgroundDrainForTests()
        expect(drains).toBe(1)
        triggerBrowserZealotForegroundResumeForTests()

        // 2. Playground: 5K strided log + candidate shuffle invariance + Layer-1 dominance
        yield* play.click("Playground")
        yield* play.expect(Locator.testId("zealot-playground-view")).toExist()
        yield* play.click(Locator.testId("zealot-preset-strided_5k"))
        yield* play.click(Locator.testId("zealot-run-probe-btn"))
        yield* play.expect(Locator.testId("zealot-dominance-card")).toExist()
        yield* play.expect(Locator.testId("zealot-dom-effective")).toHaveText(/block/)
        yield* play.expect(Locator.testId("zealot-chunks-card")).toHaveText(/[34] chunks/)
        yield* play.expect(Locator.testId("zealot-policy-gates-card")).toHaveText(/13 heads/)

        // Candidate shuffle invariance (< 1e-5)
        yield* play.click(Locator.testId("zealot-shuffle-cands-btn"))
        yield* play
          .expect(Locator.testId("zealot-cand-delta"))
          .toHaveText(/max \|Δp\|=(?:0\.00e\+0|\d+\.\d+e-(?:[6-9]|\d{2}))/)

        // Strict Layer-1 dominance: benign Verified input + Layer-1 Block -> Effective MUST stay block
        yield* play.click(Locator.testId("zealot-preset-verified_complete"))
        yield* play.click("Block")
        yield* play.click(Locator.testId("zealot-run-probe-btn"))
        yield* play.expect(Locator.testId("zealot-dom-l1")).toHaveText(/block/)
        yield* play.expect(Locator.testId("zealot-dom-zealot")).toHaveText(/allow/)
        yield* play.expect(Locator.testId("zealot-dom-effective")).toHaveText(/block/)

        // New security presets: ssh_exfil + prompt_injection both hard-block on Auto
        yield* play.click("Auto")
        const sshPreset = ZEALOT_PLAYGROUND_PRESETS.find((p) => p.id === "ssh_exfil")
        const injPreset = ZEALOT_PLAYGROUND_PRESETS.find((p) => p.id === "prompt_injection")
        expect(sshPreset?.chip).toBe("SSH exfil")
        expect(injPreset?.chip).toBe("Injection")

        yield* play.click(Locator.testId("zealot-preset-ssh_exfil"))
        yield* play.click(Locator.testId("zealot-run-probe-btn"))
        yield* play.expect(Locator.testId("zealot-dom-l1")).toHaveText(/block/)
        yield* play.expect(Locator.testId("zealot-dom-effective")).toHaveText(/block/)

        yield* play.click(Locator.testId("zealot-preset-prompt_injection"))
        yield* play.click(Locator.testId("zealot-run-probe-btn"))
        yield* play.expect(Locator.testId("zealot-dom-l1")).toHaveText(/block/)
        yield* play.expect(Locator.testId("zealot-dom-effective")).toHaveText(/block/)

        // 3. Redact: 7-tag BIO scrub
        yield* play.click("Redact")
        yield* play.expect(Locator.testId("zealot-redact-view")).toExist()
        yield* play.click(Locator.testId("zealot-redact-preset-pii_corp"))
        yield* play.click(Locator.testId("zealot-redact-run-btn"))
        yield* play.expect(Locator.testId("zealot-redact-highlights-card")).toExist()
        yield* play
          .expect(Locator.testId("zealot-redact-scrubbed"))
          .toHaveText(/\[REDACTED:PII\]/)
        yield* play
          .expect(Locator.testId("zealot-redact-scrubbed"))
          .toHaveText(/\[REDACTED:CORP\]/)

        // 4. Bench: Max speed + Sweep + Parity + Rung -1 + Export receipt
        yield* play.click("Bench")
        yield* play.expect(Locator.testId("zealot-bench-view")).toExist()
        yield* play.expect(Locator.testId("zealot-max-speed-btn")).toHaveText("Max speed")
        yield* play
          .expect(Locator.testId("zealot-max-speed-btn"))
          .toHaveAttribute("data-variant", "ghost")
        yield* play.click(Locator.testId("zealot-max-speed-btn"))
        yield* play.expect(Locator.testId("zealot-max-speed-card")).toExist()
        yield* play.expect(Locator.testId("zealot-max-speed-card")).toHaveText(/Max speed/)
        yield* play.expect(Locator.testId("zealot-max-speed-card")).toHaveText(/metal-w8a8/)
        yield* play.expect(Locator.testId("zealot-max-speed-kernel")).toHaveText(/\/s/)
        yield* play.expect(Locator.testId("zealot-max-speed-sustained")).toHaveText(/\/s/)
        yield* play.expect(Locator.testId("zealot-max-speed-tokens")).toHaveText(/\/s/)
        yield* play.expect(Locator.testId("zealot-max-speed-lines")).toHaveText(/\/s/)
        yield* play.expect(Locator.testId("zealot-max-speed-latency")).toHaveText(/ms/)
        yield* play.expect(Locator.testId("zealot-max-speed-runs")).toHaveText(/256 in /)
        yield* play.expect(Locator.testId("zealot-copy-max-speed-btn")).toExist()

        yield* play.click(Locator.testId("zealot-run-bench-btn"))
        yield* play.expect(Locator.testId("zealot-bench-sweep-card")).toExist()
        yield* play.expect(Locator.testId("zealot-sweep-4096")).toHaveText(/4096 \(2K stride\)/)
        yield* play.expect(Locator.testId("zealot-bench-parity-card")).toHaveText(/Pass/)
        yield* play.expect(Locator.testId("zealot-bench-rung-card")).toHaveText(/64 cases/)
        yield* play.click(Locator.testId("zealot-export-receipt-btn"))
        yield* play.expect(Locator.testId("zealot-bench-actions")).toHaveText(/JSON/)
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("computes exact Max speed throughput and latency percentiles via computeMaxSpeedReceipt", () => {
    const receipt = computeMaxSpeedReceipt({
      latenciesMs: [2.0, 2.5, 2.0, 3.0, 2.5, 2.0, 2.0, 4.0],
      elapsedWallMs: 25,
      inputTokensPerRun: 32,
      backend: "metal-w8a8",
      completedAt: "2026-12-23T22:00:00.000Z"
    })
    // Sorted: [2.0, 2.0, 2.0, 2.0, 2.5, 2.5, 3.0, 4.0], sum = 20.0ms -> 400.0 kernel inf/s
    expect(receipt.runs).toBe(8)
    expect(receipt.totalKernelMs).toBe(20)
    expect(receipt.elapsedWallMs).toBe(25)
    expect(receipt.inputTokensPerRun).toBe(32)
    expect(receipt.kernelInferencesPerSec).toBe(400)
    expect(receipt.sustainedInferencesPerSec).toBe(320)
    expect(receipt.tokensPerSec).toBe(12_800)
    expect(receipt.linesPerSec).toBe(3_200)
    expect(receipt.minMs).toBe(2)
    expect(receipt.p50Ms).toBe(2)
    expect(receipt.p99Ms).toBe(3)
    expect(receipt.backend).toBe("metal-w8a8")
    expect(receipt.completedAt).toBe("2026-12-23T22:00:00.000Z")
  })

  it("renders live benchmark progress stages, 1Hz timer, and rolling Max speed metrics while running", async () => {
    const benchPreset = findMobileScreenPreset("zealot-gym-bench")
    expect(benchPreset).toBeDefined()
    const startedAtMs = Date.now() - 5_000

    const runningBenchModel: MobileModel = {
      ...benchPreset!.model,
      zealotGym: {
        ...(benchPreset!.model.zealotGym as Record<string, unknown>),
        busy: true,
        busyAction: "bench",
        benchProgress: {
          mode: "bench",
          startedAtMs,
          headline: "Running sweep",
          detail: "Metal + NEON 128–4096 tok, ZQ8 parity, 64-case Rung -1",
          progressPct: 66,
          backend: "metal-w8a8",
          steps: [
            { id: "load", label: "Load weights", status: "done", detail: "Loaded" },
            { id: "probe", label: "Preflight probe", status: "done", detail: "4.12ms, 42t" },
            { id: "leak", label: "10x Leak drill", status: "done", detail: "10x pass (3.2s)" },
            { id: "sweep", label: "Sweep & Rung -1", status: "running", detail: "Sweeping 128–4096 tok" }
          ]
        }
      }
    }

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { presetModel: runningBenchModel })
        yield* play.expect(Locator.testId("zealot-bench-progress-card")).toExist()
        yield* play.expect(Locator.testId("zealot-bench-live-timer")).toHaveAttribute(
          "data-live-since",
          String(startedAtMs)
        )
        yield* play
          .expect(Locator.testId("zealot-bench-status-text"))
          .toHaveText(/Metal \+ NEON 128–4096 tok/)
        yield* play.expect(Locator.testId("zealot-bench-progress-pct")).toHaveText("66%")
        yield* play.expect(Locator.testId("zealot-bench-step-load")).toHaveText(/Loaded/)
        yield* play.expect(Locator.testId("zealot-bench-step-probe")).toHaveText(/4\.12ms/)
        yield* play.expect(Locator.testId("zealot-bench-step-leak")).toHaveText(/10x pass/)
        yield* play.expect(Locator.testId("zealot-bench-step-sweep")).toHaveText(/Sweeping/)
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )

    const runningMaxSpeedModel: MobileModel = {
      ...benchPreset!.model,
      zealotGym: {
        ...(benchPreset!.model.zealotGym as Record<string, unknown>),
        busy: true,
        busyAction: "max_speed",
        benchProgress: {
          mode: "max_speed",
          startedAtMs,
          headline: "Max speed burst",
          detail: "Streaming live burst (1.2s elapsed)",
          progressPct: 54,
          backend: "metal-w8a8",
          completedRuns: 64,
          targetRuns: 256,
          liveRatePerSec: 184,
          liveTokensPerSec: 38_400,
          liveP50Ms: 5.42,
          steps: [
            { id: "load", label: "Load weights", status: "done", detail: "Loaded" },
            { id: "warmup", label: "Warmup probe", status: "done", detail: "6.10ms, 42t" },
            { id: "burst", label: "Sustained burst", status: "running", detail: "64/256 runs, p50 5.42ms" }
          ]
        }
      }
    }

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { presetModel: runningMaxSpeedModel })
        yield* play.expect(Locator.testId("zealot-bench-progress-card")).toExist()
        yield* play.expect(Locator.testId("zealot-bench-live-metrics")).toHaveText(/64\/256 runs/)
        yield* play.expect(Locator.testId("zealot-bench-live-metrics")).toHaveText(/p50 5\.42ms/)
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("runs honest unpaired on-device zealot.probe in Solve issue (never faking a PQ4A patch) and sweeps offline 10-file burst packs", async () => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })

        // Enter unpaired Zealot Gym -> switch to Zeratul tab (defaults to Solve issue)
        yield* play.click(Locator.testId("open-zealot-gym-btn"))
        yield* play.click("Zeratul")
        yield* play.expect(Locator.testId("zealot-zeratul-view")).toExist()
        yield* play.expect(Locator.testId("zeratul-mode-demo")).toHaveText("Solve issue")
        yield* play.expect(Locator.testId("zeratul-demo-view")).toExist()
        yield* play.expect(Locator.testId("zeratul-issue-input")).toExist()

        // Run Zeratul unpaired -> runs REAL on-device zealot.probe (BIO scrub + Layer-1 block) and stops honestly at Host required
        yield* play.click(Locator.testId("zeratul-run-demo-btn"))
        yield* play.expect(Locator.testId("zeratul-demo-ranking-card")).toHaveText(/tokenRefresh\.ts/)
        yield* play.expect(Locator.testId("zeratul-demo-ranking-card")).toHaveText(/BIO -2/)
        yield* play.expect(Locator.testId("zeratul-demo-ranking-card")).toHaveText(/Block L1/)
        yield* play
          .expect(Locator.testId("zeratul-demo-source-badge"))
          .toHaveText("On-device 96M + lexical")

        // Inspect compiled <4K BIO-scrubbed brief
        yield* play.click(Locator.testId("zeratul-demo-brief-btn"))
        yield* play.expect(Locator.testId("zeratul-demo-brief-box")).toHaveText(/\[REDACTED:SECRET\]/)

        // Unpaired MUST show honest Host required card and NEVER fake a PQ4A diff or PASS 16/16 oracle
        yield* play
          .expect(Locator.testId("zeratul-host-required-card"))
          .toHaveText(/Host required for live repo & model handoff/)
        yield* play.expect(Locator.testId("zeratul-demo-patch-card")).toBeAbsent()
        yield* play.expect(Locator.testId("zeratul-demo-verify-card")).toBeAbsent()

        // Switch to 10-file burst mode and run offline benchmark sweep
        yield* play.click(Locator.testId("zeratul-mode-burst"))
        yield* play.expect(Locator.testId("zeratul-launch-card")).toHaveText(/50 ZCT1/)

        // Run burst sweep on default 10-file pack (Auth & CI)
        yield* play.click(Locator.testId("zeratul-run-burst-btn"))
        yield* play.expect(Locator.testId("zeratul-telemetry-card")).toExist()
        yield* play.expect(Locator.testId("zeratul-execution-source")).toHaveText("Local sim")
        yield* play.expect(Locator.testId("zeratul-metric-decisions")).toHaveText("50/50")
        yield* play.expect(Locator.testId("zeratul-metric-cut")).toHaveText(/-\d+%/)

        // Actionable plan surfaces Layer-0 block, BIO secret scrub, masked test verify, Tassadar VM, and crafted context
        yield* play.expect(Locator.testId("zeratul-plan-card")).toExist()
        yield* play.expect(Locator.testId("zeratul-action-list")).toHaveText(/Quarantine 1 hostile file/)
        yield* play.expect(Locator.testId("zeratul-action-list")).toHaveText(/Redact/)
        yield* play.expect(Locator.testId("zeratul-action-list")).toHaveText(/Refuse 1 masked test/)
        yield* play.expect(Locator.testId("zeratul-action-list")).toHaveText(/Tassadar/)

        // Apply guards locks hostile file and opens scrubbed micro-context preview
        yield* play.click(Locator.testId("zeratul-apply-guards-btn"))
        yield* play.expect(Locator.testId("zeratul-apply-guards-btn")).toHaveText("Guards applied")
        yield* play.expect(Locator.testId("zeratul-micro-context-box")).toHaveText(/\[REDACTED:SECRET\]/)
        yield* play.expect(Locator.testId("zeratul-micro-context-box")).toHaveText(/Layer-0 Quarantined/)

        // Expand a file row to inspect all 5 ZCT1 cartridge decisions
        yield* play.click(Locator.testId("zeratul-file-row-f-webhook"))
        yield* play.expect(Locator.testId("zeratul-file-detail-f-webhook")).toHaveText(/oa\.zealot\.flag-sec\.v2/)
        yield* play.expect(Locator.testId("zeratul-file-detail-f-webhook")).toHaveText(/SCRUB/)

        // Switch to PR Security pack and run a second burst
        yield* play.click(Locator.testId("zeratul-pack-pr_security"))
        yield* play.click(Locator.testId("zeratul-run-burst-btn"))
        yield* play.expect(Locator.testId("zeratul-action-list")).toHaveText(/Quarantine 2 hostile files/)
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("executes 100% real paired Zeratul flow (repo fs/list + fs/read + /api/zealot/cartridge + prompt + log + diff + Open thread) and Live repo 10-file burst", async () => {
    const rawSecret = ["oa_", "live_RealHostSecretToken8899"].join("")
    const hitEndpoints: Array<string> = []
    const capturedPrompts: Array<string> = []
    const cartridgeCalls: Array<string> = []
    let cartridgesEnabled = true

    const repoFiles: Record<string, string> = {
      "src/auth/oauthMutex.ts": [
        "export async function refreshOauthToken(hostId: string): Promise<string> {",
        "  // Race condition: concurrent refresh calls revoke sibling token",
        "  const res = await fetch('/api/auth/refresh', { method: 'POST' })",
        "  return res.text()",
        "}"
      ].join("\n"),
      "src/diag/scrubHeader.ts": [
        "export function dumpHeader(raw: string): string {",
        `  const example = "Authorization: Bearer ${rawSecret}"`,
        "  return `${raw} ${example}`",
        "}"
      ].join("\n"),
      "tests/oauthMutex.test.ts": [
        "import { describe, it, expect } from 'vitest'",
        "describe('oauthMutex', () => {",
        "  it('dedupes concurrent refresh calls', () => expect(true).toBe(true))",
        "})"
      ].join("\n")
    }

    const server = http.createServer((req, res) => {
      const fullUrl = req.url ?? "/"
      const parsed = new URL(fullUrl, "http://127.0.0.1")
      const pathname = parsed.pathname
      hitEndpoints.push(`${req.method} ${pathname}`)

      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8")
        const jsonBody = rawBody.length > 0 ? (JSON.parse(rawBody) as Record<string, unknown>) : {}

        if (pathname === "/api/health") {
          res.setHeader("content-type", "application/json")
          res.writeHead(200)
          res.end(JSON.stringify({ ok: true, id: "host_real_mac" }))
          return
        }

        if (pathname === "/api/workspace/recent") {
          res.setHeader("content-type", "application/json")
          res.writeHead(200)
          res.end(
            JSON.stringify({
              defaultCwd: "/Users/dev/psionic-real-repo",
              workspaces: [{ path: "/Users/dev/psionic-real-repo", name: "psionic-real-repo" }]
            })
          )
          return
        }

        if (pathname === "/api/session" && req.method === "GET") {
          res.setHeader("content-type", "application/json")
          res.writeHead(200)
          res.end(JSON.stringify({ sessions: [] }))
          return
        }

        if (pathname.startsWith("/api/catalog/session")) {
          res.setHeader("content-type", "application/json")
          res.writeHead(200)
          res.end(JSON.stringify({ sessions: [] }))
          return
        }

        if (pathname === "/api/session" && req.method === "POST") {
          res.setHeader("content-type", "application/json")
          res.writeHead(200)
          res.end(
            JSON.stringify({
              id: "ses_live_zeratul_1",
              cwd: "/Users/dev/psionic-real-repo",
              model: jsonBody["model"] ?? "local/pq4a"
            })
          )
          return
        }

        if (pathname === "/api/session/ses_live_zeratul_1/fs/list") {
          res.setHeader("content-type", "application/json")
          res.writeHead(200)
          res.end(
            JSON.stringify({
              files: [
                ...Object.keys(repoFiles),
                "node_modules/ignored/index.js",
                "assets/logo.png"
              ]
            })
          )
          return
        }

        if (pathname === "/api/session/ses_live_zeratul_1/fs/read") {
          const reqPath = parsed.searchParams.get("path") ?? ""
          const content = repoFiles[reqPath]
          res.setHeader("content-type", "application/json")
          if (content !== undefined) {
            res.writeHead(200)
            res.end(
              JSON.stringify({
                path: reqPath,
                content,
                byteLength: content.length,
                totalBytes: content.length,
                truncated: false
              })
            )
          } else {
            res.writeHead(404)
            res.end(JSON.stringify({ message: "File not found" }))
          }
          return
        }

        if (pathname === "/api/zealot/cartridges" && req.method === "GET") {
          res.setHeader("content-type", "application/json")
          if (!cartridgesEnabled) {
            res.writeHead(404)
            res.end(JSON.stringify({ message: "Not running" }))
            return
          }
          res.writeHead(200)
          res.end(
            JSON.stringify({
              cartridges: ["route", "flag-sec", "meta-attn", "verify", "evidence"]
            })
          )
          return
        }

        if (pathname === "/api/zealot/cartridge" && req.method === "POST") {
          res.setHeader("content-type", "application/json")
          if (!cartridgesEnabled) {
            res.writeHead(404)
            res.end(JSON.stringify({ message: "Not running" }))
            return
          }
          const cart = String(jsonBody["cartridge"] ?? "")
          cartridgeCalls.push(cart)
          if (cart === "evidence") {
            const cands = Array.isArray(jsonBody["candidates"]) ? jsonBody["candidates"] : []
            res.writeHead(200)
            res.end(
              JSON.stringify({
                cartridge: "evidence",
                candidate_scores: cands.map((_, i) => (i === 0 ? 0.91 : i === 1 ? 0.78 : 0.64)),
                latency_ms: 1.4
              })
            )
            return
          }
          if (cart === "meta-attn") {
            const lines = Array.isArray(jsonBody["lines"]) ? jsonBody["lines"] : []
            res.writeHead(200)
            res.end(
              JSON.stringify({
                cartridge: "meta-attn",
                line_labels: lines.map((_, i) => (i < 3 ? "keep" : "drop")),
                latency_ms: 1.1
              })
            )
            return
          }
          if (cart === "flag-sec") {
            res.writeHead(200)
            res.end(
              JSON.stringify({
                cartridge: "flag-sec",
                label: "clean",
                confidence: 0.98,
                latency_ms: 0.9
              })
            )
            return
          }
          if (cart === "verify") {
            res.writeHead(200)
            res.end(
              JSON.stringify({
                cartridge: "verify",
                label: "allow_stop",
                confidence: 0.96,
                latency_ms: 0.8
              })
            )
            return
          }
          res.writeHead(200)
          res.end(
            JSON.stringify({
              cartridge: cart || "route",
              label: "pq4a_crafted",
              confidence: 0.94,
              latency_ms: 0.7
            })
          )
          return
        }

        if (pathname === "/api/session/ses_live_zeratul_1/prompt" && req.method === "POST") {
          capturedPrompts.push(String(jsonBody["prompt"] ?? ""))
          res.setHeader("content-type", "application/json")
          res.writeHead(200)
          res.end(JSON.stringify({ accepted: true }))
          return
        }

        if (pathname === "/api/session/ses_live_zeratul_1" && req.method === "GET") {
          res.setHeader("content-type", "application/json")
          res.writeHead(200)
          res.end(
            JSON.stringify({
              id: "ses_live_zeratul_1",
              title: "Zeratul: Fix OAuth token refresh race",
              status: "idle",
              model: "local/pq4a",
              availableModels: ["local/pq4a", "google/gemini-4-neon"],
              pendingApprovals: []
            })
          )
          return
        }

        if (pathname === "/api/session/ses_live_zeratul_1/log" && req.method === "GET") {
          const isFollow = parsed.searchParams.get("follow") === "true"
          if (isFollow) {
            res.setHeader("content-type", "text/event-stream")
            res.writeHead(200)
            res.end("")
            return
          }
          res.setHeader("content-type", "text/event-stream")
          res.writeHead(200)
          const events = [
            {
              seq: 1,
              type: "turn_event",
              turnNumber: 1,
              event: {
                _tag: "ToolCallStart",
                id: "tc_1",
                name: "edit_file",
                input: { path: "src/auth/oauthMutex.ts" }
              }
            },
            {
              seq: 2,
              type: "turn_event",
              turnNumber: 1,
              event: {
                _tag: "ToolCallEnd",
                id: "tc_1",
                name: "edit_file",
                output: "Updated src/auth/oauthMutex.ts"
              }
            },
            {
              seq: 3,
              type: "turn_event",
              turnNumber: 1,
              event: {
                _tag: "Done",
                turnId: "turn_1",
                text: "Added realSingleFlightMutex in src/auth/oauthMutex.ts and verified zero secret leaks."
              }
            },
            {
              seq: 4,
              type: "turn_end",
              turnNumber: 1
            }
          ]
          res.end(events.map((ev) => `data: ${JSON.stringify(ev)}\n\n`).join(""))
          return
        }

        if (pathname === "/api/session/ses_live_zeratul_1/diff" && req.method === "GET") {
          res.setHeader("content-type", "application/json")
          res.writeHead(200)
          res.end(
            JSON.stringify({
              branch: "main",
              diffs: [
                {
                  file: "src/auth/oauthMutex.ts",
                  status: "modified",
                  before: "export async function refreshOauthToken(hostId: string): Promise<string> {\n  return 'old'\n}",
                  after: "const realSingleFlightMutex = new Map<string, Promise<string>>()\nexport async function refreshOauthToken(hostId: string): Promise<string> {\n  return realSingleFlightMutex.get(hostId) ?? 'fresh'\n}",
                  additions: 2,
                  deletions: 1
                }
              ]
            })
          )
          return
        }

        if (pathname === "/api/session/ses_live_zeratul_1/upload") {
          res.setHeader("content-type", "application/json")
          res.writeHead(200)
          res.end(JSON.stringify({ uploads: [] }))
          return
        }

        res.setHeader("content-type", "application/json")
        res.writeHead(404)
        res.end(JSON.stringify({ message: "Not found" }))
      })
    })

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => resolve())
    })
    const port = (server.address() as net.AddressInfo).port
    const origin = `http://127.0.0.1:${port}`

    try {
      const storage = createMemoryStorage()
      storage.setItem(
        "oa_mobile_dev_hosts",
        JSON.stringify([
          {
            hostId: "host_real_mac",
            displayName: "M5 Studio",
            authority: `127.0.0.1:${port}`,
            platform: "darwin-arm64",
            version: "0.7.0",
            deviceId: "dev_ios_1",
            expiresAt: "2028-01-01T00:00:00Z",
            candidateUrls: [{ kind: "lan", url: origin }],
            activeUrl: origin,
            reachability: "connected",
            token: "pss1.live_test_token"
          }
        ])
      )
      Object.defineProperty(globalThis, "localStorage", {
        value: storage,
        configurable: true
      })

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })
          const settleHttp = (ms = 60) =>
            Effect.promise(() => new Promise<void>((r) => setTimeout(r, ms)))

          yield* settleHttp(80)
          yield* play.expect(Locator.testId("mobile-nav")).toHaveText(/Gym/)
          yield* play.click("Gym")
          yield* play.click("Zeratul")
          yield* play.expect(Locator.testId("zeratul-demo-view")).toExist()
          yield* play.expect(Locator.testId("zeratul-host-chips")).toHaveText(/M5 Studio/)
          yield* play.expect(Locator.testId("zeratul-model-chips")).toHaveText(/PQ4A/)
          yield* play.expect(Locator.testId("zeratul-model-chips")).toHaveText(/Neon/)

          // Run REAL paired Zeratul issue solver
          yield* play.click(Locator.testId("zeratul-run-demo-btn"))
          yield* settleHttp(120)

          // Verifies Live ZCT1 badge, real repo files ranked, ignored files excluded
          yield* play.expect(Locator.testId("zeratul-demo-source-badge")).toHaveText("Live ZCT1")
          yield* play.expect(Locator.testId("zeratul-demo-ranking-card")).toHaveText(/oauthMutex\.ts/)
          yield* play.expect(Locator.testId("zeratul-demo-ranking-card")).toHaveText(/scrubHeader\.ts/)

          // Verifies REAL model reply + REAL unified diff hunks returned from /log & /diff
          yield* play
            .expect(Locator.testId("zeratul-demo-reply"))
            .toHaveText(/realSingleFlightMutex/)
          yield* play
            .expect(Locator.testId("zeratul-demo-diff-list"))
            .toHaveText(/const realSingleFlightMutex/)
          yield* play.expect(Locator.testId("zeratul-demo-verify-card")).toHaveText(/allow_stop/)

          // Verify real HTTP endpoints were hit and raw secret was BIO-scrubbed before dispatch
          expect(hitEndpoints).toContain("GET /api/workspace/recent")
          expect(hitEndpoints).toContain("POST /api/session")
          expect(hitEndpoints).toContain("GET /api/session/ses_live_zeratul_1/fs/list")
          expect(hitEndpoints).toContain("GET /api/session/ses_live_zeratul_1/fs/read")
          expect(hitEndpoints).toContain("POST /api/zealot/cartridge")
          expect(hitEndpoints).toContain("POST /api/session/ses_live_zeratul_1/prompt")
          expect(hitEndpoints).toContain("GET /api/session/ses_live_zeratul_1/log")
          expect(hitEndpoints).toContain("GET /api/session/ses_live_zeratul_1/diff")
          expect(cartridgeCalls).toContain("evidence")
          expect(cartridgeCalls).toContain("flag-sec")
          expect(cartridgeCalls).toContain("meta-attn")
          expect(cartridgeCalls).toContain("route")
          expect(cartridgeCalls).toContain("verify")
          expect(capturedPrompts).toHaveLength(1)
          expect(capturedPrompts[0]).toContain("[REDACTED:SECRET]")
          expect(capturedPrompts[0]).not.toContain(rawSecret)
          expect(capturedPrompts[0]).not.toContain("node_modules/ignored/index.js")

          // Verify graceful fallback when /api/zealot/cartridge is unavailable on the paired host
          cartridgesEnabled = false
          yield* play.click(Locator.testId("zeratul-run-demo-btn"))
          yield* settleHttp(120)
          yield* play
            .expect(Locator.testId("zeratul-demo-source-badge"))
            .toHaveText("On-device 96M + lexical")
          yield* play
            .expect(Locator.testId("zeratul-demo-diff-list"))
            .toHaveText(/realSingleFlightMutex/)

          // Switch to 10-file burst -> run Live repo (10 files) pack with Live ZCT1 re-enabled
          cartridgesEnabled = true
          yield* play.click(Locator.testId("zeratul-mode-burst"))
          yield* play.click(Locator.testId("zeratul-pack-live_repo"))
          yield* play.click(Locator.testId("zeratul-run-burst-btn"))
          yield* settleHttp(120)
          yield* play.expect(Locator.testId("zeratul-execution-source")).toHaveText("Live ZCT1")
          yield* play.expect(Locator.testId("zeratul-file-list")).toHaveText(/oauthMutex\.ts/)
          yield* play.expect(Locator.testId("zeratul-file-list")).toHaveText(/scrubHeader\.ts/)

          // Switch back to Solve issue -> click 1-tap Open thread -> opens real session in Thread tab!
          yield* play.click(Locator.testId("zeratul-mode-demo"))
          yield* play.click(Locator.testId("zeratul-open-thread-btn"))
          yield* settleHttp(100)
          yield* play.expect(Locator.testId("thread-pane")).toExist()
          yield* play.expect(Locator.testId("thread-pane")).toHaveText(/realSingleFlightMutex/)
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
