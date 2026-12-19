/**
 * Vitest DST suite (`vitest.tear.config.ts`, `tearVitestPlugin({ failOnLeakedTimers: true })`)
 * for Desktop `AuthModeCoordinator` focus-reverify cooldown under Tear's virtual clock (#14844).
 */
import { dst } from "@anomaly/tear/vitest"
import { describe, expect, it } from "vitest"
import type { DesktopAuthSession } from "./auth.ts"
import {
  createAuthModeCoordinator,
  DEFAULT_FOCUS_REVERIFY_INTERVAL_MS
} from "./authModeCoordinator.ts"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import { DEFAULT_DESKTOP_PREFS, type DesktopPrefs } from "./storage.ts"
import type { DesktopWindowBus } from "./windows/windowBus.ts"

const SESSION: DesktopAuthSession = {
  origin: "https://openagents.com",
  accountId: "acct_dst",
  email: "dst@openagents.com",
  label: "DST",
  workosUserId: "user_dst",
  accessToken: "oa_at_dst",
  refreshToken: "oa_rt_dst",
  expiresAtMs: 1_900_000_000_000
}

describe("Desktop AuthModeCoordinator focus cooldown timers under Tear DST", () => {
  it("throttles focus re-verification within 5m and triggers immediately once virtual clock passes cooldown", async () => {
    let verifyCalls = 0
    let prefs: DesktopPrefs = { ...DEFAULT_DESKTOP_PREFS }

    const windowBus: DesktopWindowBus = {
      primaryWindow: () => null,
      sendToAllRenderers: () => {},
      sendToFocusedRenderer: () => {},
      pushEventToWeb: () => {},
      pushIdeEventToWeb: () => {},
      pushRpcReplyToWeb: () => {},
      pushSubmitAckToWeb: () => {},
      focusWebInput: () => {},
      pushCwdStateToWeb: () => {},
      refreshGitStatusAndPush: async () => ({
        isGitRepo: false,
        cwd: "/tmp/dst",
        branch: "",
        totalAdditions: 0,
        totalDeletions: 0,
        files: []
      }),
      attachWindowListeners: () => {}
    }

    const rt = {
      prefs,
      localOnlyMode: false,
      authVerified: false,
      authCheckInFlight: false,
      logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
      store: {
        savePrefs: (patch: Partial<DesktopPrefs>) => {
          prefs = { ...prefs, ...patch }
          rt.prefs = prefs
          return prefs
        }
      },
      engine: {
        isTurnActive: () => false,
        setModel: () => {},
        setAccessToken: () => {},
        setBillingTeamId: () => {},
        start: async () => ({}),
        hydrateJobsForConversation: async () => {},
        interruptAll: async () => 0
      },
      authManager: {
        currentSession: SESSION,
        hasSession: () => true,
        verifyOrRefreshSessionWithStatus: async () => {
          verifyCalls += 1
          return { session: SESSION, offline: false }
        },
        logout: async () => {},
        onSessionChange: () => () => {}
      },
      localModels: {
        handlePrefsChanged: () => {},
        ensureProbed: async () => null,
        probeAndPrewarmIfConfigured: async () => {}
      },
      ergoLocal: { resolvePaths: () => ({ installed: false }) },
      qwen4Local: {
        resolvePaths: () => ({ installed: false }),
        getServerSnapshot: () => ({ state: "idle" })
      },
      replyPreviewByConv: new Map<string, string>()
    } as unknown as DesktopRuntime

    const coordinator = createAuthModeCoordinator({
      ensureRuntime: () => rt,
      getRuntime: () => rt,
      windowBus
    })

    coordinator.activateVerifiedSession(SESSION)

    // Immediately after activation: focus trigger must be throttled
    await coordinator.verifyAuthStateOnRecovery("focus")
    expect(verifyCalls).toBe(0)

    // Advance virtual clock past DEFAULT_FOCUS_REVERIFY_INTERVAL_MS (5 minutes) instantaneously
    await dst.advanceMs(DEFAULT_FOCUS_REVERIFY_INTERVAL_MS + 1_000)

    await coordinator.verifyAuthStateOnRecovery("focus")
    expect(verifyCalls).toBe(1)
    expect(dst.pendingTimerCount()).toBe(0)
  })
})
