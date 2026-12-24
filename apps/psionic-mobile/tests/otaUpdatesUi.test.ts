import { Effect } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it } from "vitest"
import { PsionicMobileApp } from "../src/App.ts"

const origWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
const origDocument = Object.getOwnPropertyDescriptor(globalThis, "document")

afterEach(() => {
  if (origWindow) {
    Object.defineProperty(globalThis, "window", origWindow)
  } else {
    delete (globalThis as Record<string, unknown>)["window"]
  }
  if (origDocument) {
    Object.defineProperty(globalThis, "document", origDocument)
  } else {
    delete (globalThis as Record<string, unknown>)["document"]
  }
})

describe("PsionicMobileApp PMU1 OTA updates wiring", () => {
  it("runs silent boot OTA check without error banner, surfaces update pill & Hosts Updates row, and applies staged update", async () => {
    const rpcMethods: Array<string> = []
    const applyPayloads: Array<Record<string, unknown>> = []
    let stagedGen = 0
    let activeGen = 2
    let failNextCheck = true
    const visibilityListeners = new Set<() => void>()

    const makeOtaStatus = () => ({
      schema: "oa.psionic.mobile.pmu1.v1",
      bootSlot: activeGen > 1 ? "active_ota" : "embedded",
      embeddedGeneration: 1,
      activeGeneration: activeGen,
      stagedGeneration: stagedGen,
      stagedStrikes: 0,
      quarantinedGenerations: [],
      runtimeFingerprint: "a".repeat(64)
    })

    const mockWindow: Record<string, unknown> = {
      innerWidth: 390,
      location: { hash: "", origin: "http://127.0.0.1:5184" },
      webkit: {
        messageHandlers: {
          psionicMobile: {
            postMessage(msg: { id: string; method: string; params?: Record<string, unknown> }) {
              rpcMethods.push(msg.method)
              const recv = mockWindow["__psionicMobileRecv"] as
                | ((payload: Record<string, unknown>) => void)
                | undefined
              const reply = (ok: boolean, result?: unknown, error?: string) => {
                queueMicrotask(() => {
                  recv?.(ok ? { id: msg.id, ok: true, result } : { id: msg.id, ok: false, error })
                })
              }
              switch (msg.method) {
                case "boot.getInitSnapshot":
                  reply(true, { ok: true, seq: 1, source: "embedded" })
                  break
                case "boot.markInteractive":
                case "device.haptic":
                  reply(true, { ok: true })
                  break
                case "hosts.list":
                  reply(true, {
                    hosts: [
                      {
                        hostId: "srv_ota_1",
                        displayName: "Studio Mac",
                        authority: "192.168.1.42:49100",
                        platform: "darwin",
                        version: "0.6.0",
                        deviceId: "dev_1",
                        expiresAt: "2027-01-01T00:00:00Z",
                        candidateUrls: [{ kind: "lan", url: "http://192.168.1.42:49100" }],
                        activeUrl: "http://192.168.1.42:49100",
                        activeRouteKind: "lan",
                        rttMs: 3,
                        reachability: "connected"
                      }
                    ]
                  })
                  break
                case "transport.request":
                  reply(true, { status: 200, body: JSON.stringify({ sessions: [] }) })
                  break
                case "share.drainPending":
                  reply(true, { shares: [] })
                  break
                case "auth.cloudVault":
                  reply(true, { ok: true, cloudVault: null })
                  break
                case "ota.getStatus":
                  reply(true, { ota: makeOtaStatus() })
                  break
                case "ota.checkAndStage":
                  if (failNextCheck) {
                    failNextCheck = false
                    reply(false, undefined, "Feed temporarily offline")
                  } else {
                    stagedGen = 4
                    reply(true, {
                      otaStage: {
                        updated: true,
                        stagedGeneration: 4,
                        downloadedBlobs: 2,
                        reusedCachedBlobs: 5,
                        downloadedBytes: 42_000,
                        status: makeOtaStatus()
                      }
                    })
                  }
                  break
                case "ota.applyStaged":
                  applyPayloads.push(msg.params ?? {})
                  activeGen = 4
                  stagedGen = 0
                  reply(true, {
                    otaApply: {
                      applied: true,
                      activeGeneration: 4,
                      status: makeOtaStatus()
                    }
                  })
                  break
                default:
                  reply(true, { ok: true })
              }
            }
          }
        }
      }
    }

    Object.defineProperty(globalThis, "window", {
      value: mockWindow,
      configurable: true
    })
    Object.defineProperty(globalThis, "document", {
      value: {
        visibilityState: "visible",
        getElementById: () => null,
        addEventListener: (ev: string, fn: () => void) => {
          if (ev === "visibilitychange") visibilityListeners.add(fn)
        },
        removeEventListener: (ev: string, fn: () => void) => {
          if (ev === "visibilitychange") visibilityListeners.delete(fn)
        }
      },
      configurable: true
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })
        yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 60)))

        // 1. Silent boot OTA check ran after boot.markInteractive and suppressed background errors
        expect(rpcMethods).toContain("boot.markInteractive")
        expect(rpcMethods).toContain("ota.getStatus")
        expect(rpcMethods).toContain("ota.checkAndStage")
        yield* play.expect(Locator.testId("error-banner")).toBeAbsent()
        yield* play.expect(Locator.testId("ota-update-pill")).toBeAbsent()

        // 2. Immediate visibilitychange (<60s) is throttled and does NOT trigger extra checkAndStage
        const checksBeforeVis = rpcMethods.filter((m) => m === "ota.checkAndStage").length
        for (const fn of visibilityListeners) fn()
        yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 30)))
        expect(rpcMethods.filter((m) => m === "ota.checkAndStage").length).toBe(checksBeforeVis)

        // 3. Navigate to Hosts -> Updates row shows Up to date · gen 2 + Check button
        yield* play.click("Hosts")
        yield* play.expect(Locator.testId("hosts-ota-row")).toHaveText(/Up to date · gen 2/)
        yield* play.expect(Locator.testId("hosts-ota-action-btn")).toHaveText("Check")

        // 4. Tap Check -> stages gen 4 -> top-chrome pill and Hosts Reload button appear!
        yield* play.click(Locator.testId("hosts-ota-action-btn"))
        yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 40)))

        yield* play.expect(Locator.testId("ota-update-pill")).toHaveText(/Update ready \(gen 4\)/)
        yield* play.expect(Locator.testId("hosts-ota-row")).toHaveText(/Update ready · gen 4/)
        yield* play.expect(Locator.testId("hosts-ota-action-btn")).toHaveText("Reload")

        // 5. Tap top-chrome update pill -> calls ota.applyStaged and updates to gen 4
        yield* play.click(Locator.testId("ota-update-pill"))
        yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 40)))

        expect(applyPayloads).toHaveLength(1)
        expect(applyPayloads[0]).toMatchObject({
          voiceActive: false,
          turnActive: false,
          approvalPending: false,
          hasUnsentDraft: false
        })
        yield* play.expect(Locator.testId("ota-update-pill")).toBeAbsent()
        yield* play.expect(Locator.testId("hosts-ota-row")).toHaveText(/Up to date · gen 4/)
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("auto-applies staged OTA silently with zero prompt when dev Auto 5s flag is enabled", async () => {
    const applyPayloads: Array<Record<string, unknown>> = []
    let stagedGen = 0
    let activeGen = 7

    const makeOtaStatus = () => ({
      schema: "oa.psionic.mobile.pmu1.v1",
      bootSlot: "active_ota",
      embeddedGeneration: 1,
      activeGeneration: activeGen,
      stagedGeneration: stagedGen,
      stagedStrikes: 0,
      quarantinedGenerations: [],
      runtimeFingerprint: "a".repeat(64)
    })

    const mockWindow: Record<string, unknown> = {
      innerWidth: 390,
      location: { hash: "", origin: "psionic://app" },
      __PSIONIC_MOBILE_INIT__: {
        schema: "oa.psionic.mobile.v1",
        os: "ios",
        appVersion: "0.7.0",
        buildNumber: "2",
        delivery: "ota",
        initialSeq: 1
      },
      webkit: {
        messageHandlers: {
          psionicMobile: {
            postMessage(msg: { id: string; method: string; params?: Record<string, unknown> }) {
              const recv = mockWindow["__psionicMobileRecv"] as
                | ((payload: Record<string, unknown>) => void)
                | undefined
              const reply = (ok: boolean, result?: unknown, error?: string) => {
                queueMicrotask(() => {
                  recv?.(ok ? { id: msg.id, ok: true, result } : { id: msg.id, ok: false, error })
                })
              }
              switch (msg.method) {
                case "boot.getInitSnapshot":
                  reply(true, { ok: true, seq: 1, source: "ota" })
                  break
                case "boot.markInteractive":
                case "device.haptic":
                  reply(true, { ok: true })
                  break
                case "hosts.list":
                  reply(true, { hosts: [] })
                  break
                case "share.drainPending":
                  reply(true, { shares: [] })
                  break
                case "auth.cloudVault":
                  reply(true, { ok: true, cloudVault: null })
                  break
                case "ota.getStatus":
                  reply(true, { ota: makeOtaStatus() })
                  break
                case "ota.checkAndStage":
                  stagedGen = 8
                  reply(true, {
                    otaStage: {
                      updated: true,
                      stagedGeneration: 8,
                      downloadedBlobs: 1,
                      reusedCachedBlobs: 9,
                      downloadedBytes: 12_000,
                      status: makeOtaStatus()
                    }
                  })
                  break
                case "ota.applyStaged":
                  applyPayloads.push(msg.params ?? {})
                  activeGen = 8
                  stagedGen = 0
                  reply(true, {
                    otaApply: {
                      applied: true,
                      activeGeneration: 8,
                      status: makeOtaStatus()
                    }
                  })
                  break
                default:
                  reply(true, { ok: true })
              }
            }
          }
        }
      }
    }

    Object.defineProperty(globalThis, "window", { value: mockWindow, configurable: true })
    Object.defineProperty(globalThis, "document", {
      value: {
        visibilityState: "visible",
        getElementById: () => null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined
      },
      configurable: true
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })
        yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 80)))
        // Auto-applied gen 8 with zero user interaction and no update prompt pill!
        expect(applyPayloads).toHaveLength(1)
        yield* play.expect(Locator.testId("ota-update-pill")).toBeAbsent()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })
})
