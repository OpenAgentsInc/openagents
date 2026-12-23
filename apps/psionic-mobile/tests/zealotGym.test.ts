import { Effect } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { PsionicMobileApp } from "../src/App.ts"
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
        const play = yield* HtmlPlay.make(PsionicMobileApp, {})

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
        const play = yield* HtmlPlay.make(PsionicMobileApp, {})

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
})
