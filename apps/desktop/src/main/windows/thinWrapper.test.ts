// Firm reason: 6 (Unit tests for hybrid thin-wrapper security boundary, offline HTTP>=400 fallback, and macOS haptics cooldown).
import { isTrustedAppUrl } from "@openagentsinc/shared/electron-bridge.ts"
import { describe, expect, it, vi } from "vitest"
import { createDesktopHapticsController } from "../native/haptics.ts"
import { loadRendererWindow, OFFLINE_FALLBACK_URL } from "./scheme.ts"

describe("thin-wrapper security & offline fallback (#14278)", () => {
  it("gates trusted origins and excludes public/marketing/auth routes", () => {
    const prodOpts = { isPackaged: true, channel: "prod" }
    expect(isTrustedAppUrl("openagents://app/index.html", prodOpts)).toBe(true)
    expect(isTrustedAppUrl("https://openagents.com/app", prodOpts)).toBe(true)
    expect(isTrustedAppUrl("https://openagents.com/app/chat/123", prodOpts)).toBe(true)

    // Public/marketing/auth routes must NEVER receive the desktop bridge
    expect(isTrustedAppUrl("https://openagents.com/", prodOpts)).toBe(false)
    expect(isTrustedAppUrl("https://openagents.com/pricing", prodOpts)).toBe(false)
    expect(isTrustedAppUrl("https://openagents.com/docs/intro", prodOpts)).toBe(false)
    expect(isTrustedAppUrl("https://openagents.com/auth/callback", prodOpts)).toBe(false)
    expect(isTrustedAppUrl("https://openagents.com/api/session", prodOpts)).toBe(false)
    expect(isTrustedAppUrl("https://evil.example/app", prodOpts)).toBe(false)
    expect(isTrustedAppUrl("http://localhost:5173/app", prodOpts)).toBe(false)

    // Dev builds allow localhost dev server
    expect(
      isTrustedAppUrl("http://localhost:5173/app", {
        isPackaged: false,
        channel: "dev",
        devOrigin: "http://localhost:5173"
      })
    ).toBe(true)
  })

  it("enforces 50ms cooldown and darwin-only gating on macOS haptics", () => {
    let nowMs = 1000
    const received: Array<string> = []
    const macHaptics = createDesktopHapticsController({
      cooldownMs: 50,
      platform: "darwin",
      now: () => nowMs,
      addon: { performFeedback: (t) => received.push(t) }
    })

    expect(macHaptics.perform("alignment")).toBe(true)
    expect(macHaptics.perform("generic")).toBe(false) // within 50ms cooldown
    nowMs += 49
    expect(macHaptics.perform("levelChange")).toBe(false)
    nowMs += 1
    expect(macHaptics.perform("levelChange")).toBe(true)
    expect(macHaptics.perform("invalid-type")).toBe(false)
    expect(received).toEqual(["alignment", "levelChange"])

    const linuxHaptics = createDesktopHapticsController({
      cooldownMs: 50,
      platform: "linux",
      now: () => nowMs,
      addon: { performFeedback: (t) => received.push(t) }
    })
    expect(linuxHaptics.perform("generic")).toBe(false)
  })

  it("falls back to openagents://app/index.html on both did-fail-load and HTTP >= 400", () => {
    const prevLive = process.env["OA_DESKTOP_LIVE_WEB"]
    const prevSmoke = process.env["OA_SMOKE_EXIT"]
    const prevOffline = process.env["OA_DESKTOP_OFFLINE"]
    process.env["OA_DESKTOP_LIVE_WEB"] = "1"
    delete process.env["OA_SMOKE_EXIT"]
    delete process.env["OA_DESKTOP_OFFLINE"]

    try {
      const listeners = new Map<string, (...args: Array<unknown>) => void>()
      const loadedUrls: Array<string> = []
      const fakeWin = {
        isDestroyed: () => false,
        loadURL: vi.fn((u: string) => {
          loadedUrls.push(u)
          return Promise.resolve()
        }),
        webContents: {
          on: (event: string, fn: (...args: Array<unknown>) => void) => {
            listeners.set(event, fn)
          }
        }
      } as unknown as Electron.BrowserWindow

      loadRendererWindow(fakeWin)
      expect(loadedUrls).toEqual(["https://openagents.com/app"])

      // Simulate HTTP 404 from remote host -> immediate offline fallback
      const onDidNavigate = listeners.get("did-navigate")
      expect(onDidNavigate).toBeDefined()
      onDidNavigate?.({}, "https://openagents.com/app", 404)
      expect(loadedUrls).toEqual(["https://openagents.com/app", OFFLINE_FALLBACK_URL])
    } finally {
      if (prevLive === undefined) delete process.env["OA_DESKTOP_LIVE_WEB"]
      else process.env["OA_DESKTOP_LIVE_WEB"] = prevLive
      if (prevSmoke === undefined) delete process.env["OA_SMOKE_EXIT"]
      else process.env["OA_SMOKE_EXIT"] = prevSmoke
      if (prevOffline === undefined) delete process.env["OA_DESKTOP_OFFLINE"]
      else process.env["OA_DESKTOP_OFFLINE"] = prevOffline
    }
  })
})
