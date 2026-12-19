/**
 * Tear Model-Based Test (`@anomaly/tear/mbt`) for Desktop `AuthModeCoordinator`.
 *
 * Drives the real `createAuthModeCoordinator` through randomized sequences of
 * sign-in, Local <-> Cloud mode toggles, recovery verification, and explicit
 * logout, proving the core invariant:
 *
 *   A verified signed-in user toggling between Local and Cloud ANY number of
 *   times MUST ALWAYS restore `signed_in` and NEVER emit `signed_out`.
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { createAuthModeCoordinator } from "./authModeCoordinator.ts"
import type { DesktopAuthSession } from "./auth.ts"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import { DEFAULT_DESKTOP_PREFS, type DesktopPrefs } from "./storage.ts"
import type { DesktopWindowBus } from "./windows/windowBus.ts"

export type AuthCoordAction =
  | { readonly op: "sign_in" }
  | { readonly op: "enter_local_only" }
  | { readonly op: "exit_local_only" }
  | { readonly op: "verify_recovery" }
  | { readonly op: "logout" }

export interface AuthCoordReply {
  readonly op: AuthCoordAction["op"]
  readonly emittedAuthStates: ReadonlyArray<string>
  readonly finalAuthState: "signed_in" | "local_only" | "signed_out"
}

export interface AuthCoordSnapshot {
  readonly authVerified: boolean
  readonly localOnlyMode: boolean
  readonly hasSession: boolean
  readonly lastAuthState: string | null
  readonly billingTeamClearedOnSignOut: boolean
  readonly signedOutWhileVerified: boolean
}

interface AuthRefState {
  verified: boolean
  localOnly: boolean
  hasKeychainSession: boolean
  lastRoundStep: number
  roundOps: string[]
}

const makeSession = (): DesktopAuthSession => ({
  origin: "https://openagents.com",
  accountId: "acct_jordan",
  email: "jordan@arenahall.io",
  label: "Jordan",
  workosUserId: "user_jordan",
  accessToken: "oa_at_valid",
  refreshToken: "oa_rt_valid",
  expiresAtMs: 1_800_000_000_000
})

function createHarness(injectDropSessionBug: boolean) {
  let prefs: DesktopPrefs = { ...DEFAULT_DESKTOP_PREFS }
  let currentSession: DesktopAuthSession | null = null
  let billingTeamId: string | null = null
  let lastAuthState: string | null = null
  let signedOutWhileVerified = false
  const events: Array<Record<string, unknown>> = []

  const windowBus: DesktopWindowBus = {
    primaryWindow: () => null,
    sendToAllRenderers: () => {},
    sendToFocusedRenderer: () => {},
    pushEventToWeb: (ev) => {
      events.push(ev)
      if (ev["kind"] === "auth" && typeof ev["state"] === "string") {
        if (ev["state"] === "signed_out" && rt.authVerified && currentSession !== null) {
          signedOutWhileVerified = true
        }
        lastAuthState = ev["state"]
      }
    },
    pushIdeEventToWeb: () => {},
    pushRpcReplyToWeb: () => {},
    pushSubmitAckToWeb: () => {},
    focusWebInput: () => {},
    pushCwdStateToWeb: () => {},
    refreshGitStatusAndPush: async () => ({
      isGitRepo: false,
      cwd: process.cwd(),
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
    activeCwd: process.cwd(),
    recentCwds: [],
    logger: {
      info: () => {},
      warn: () => {},
      error: () => {},
      debug: () => {}
    },
    store: {
      savePrefs: (patch: Partial<DesktopPrefs>) => {
        prefs = { ...prefs, ...patch }
        rt.prefs = prefs
        return prefs
      }
    },
    engine: {
      setModel: () => {},
      setAccessToken: () => {},
      setBillingTeamId: (teamId: string | null) => {
        billingTeamId = teamId
      },
      start: async () => ({}),
      hydrateJobsForConversation: async () => {},
      interrupt: async () => false,
      interruptAll: async () => 0,
      prewarm: async () => ({ warmed: false, elapsedMs: 0 })
    },
    psionic: {
      resolvePaths: () => ({ installed: false })
    },
    authManager: {
      get currentSession() {
        return currentSession
      },
      hasSession: () => currentSession !== null,
      refreshIfNeeded: async () => currentSession,
      verifySession: async () => currentSession,
      verifyOrRefreshSessionWithStatus: async () => {
        const snapshot = currentSession
        await Promise.resolve()
        return {
          session: snapshot,
          offline: false
        }
      },
      ensureValidSession: async () => currentSession,
      clearSession: () => {
        currentSession = null
      },
      logout: async () => {
        currentSession = null
      },
      onSessionChange: () => () => {}
    },
    localModels: {
      handlePrefsChanged: () => {},
      ensureProbed: async () => null,
      probeAndPrewarmIfConfigured: async () => {}
    },
    ergoLocal: {
      resolvePaths: () => ({ installed: false }),
      getServerSnapshot: () => ({ state: "idle" })
    },
    qwen4Local: {
      resolvePaths: () => ({ installed: false }),
      getServerSnapshot: () => ({ state: "idle" })
    },
    replyPreviewByConv: new Map<string, string>(),
    qwen4TelemetryHub: null
  } as unknown as DesktopRuntime

  const coordinator = createAuthModeCoordinator({
    ensureRuntime: () => rt,
    getRuntime: () => rt,
    windowBus
  })

  return {
    rt,
    coordinator,
    events,
    injectDropSessionBug,
    setSession: (s: DesktopAuthSession | null) => {
      currentSession = s
    },
    getBillingTeamId: () => billingTeamId,
    setBillingTeamId: (id: string | null) => {
      billingTeamId = id
    },
    getLastAuthState: () => lastAuthState,
    getSignedOutWhileVerified: () => signedOutWhileVerified
  }
}

const authCoordinatorHost = host<
  ReturnType<typeof createHarness>,
  AuthCoordAction,
  AuthCoordReply,
  AuthCoordSnapshot
>({
  open: async (ctx) => createHarness(ctx.bug === "drop-session-on-exit-local"),
  act: async (h, action) => {
    const startIdx = h.events.length
    if (action.op === "sign_in") {
      const s = makeSession()
      h.setSession(s)
      h.setBillingTeamId("team_arena")
      h.coordinator.activateVerifiedSession(s)
    } else if (action.op === "enter_local_only") {
      h.coordinator.enterLocalOnlyMode()
    } else if (action.op === "exit_local_only") {
      if (h.injectDropSessionBug) {
        h.rt.localOnlyMode = false
        h.coordinator.pushAuthStateToWeb(null)
      } else {
        h.coordinator.exitLocalOnlyMode()
      }
      await Promise.resolve()
    } else if (action.op === "verify_recovery") {
      await h.coordinator.verifyAuthStateAsync({ background: true })
    } else if (action.op === "logout") {
      await h.coordinator.performLogout()
    }

    const newAuthEvents = h.events
      .slice(startIdx)
      .filter((e) => e["kind"] === "auth")
      .map((e) => String(e["state"]))

    const finalAuthState: AuthCoordReply["finalAuthState"] = h.rt.localOnlyMode
      ? "local_only"
      : h.rt.authVerified
        ? "signed_in"
        : "signed_out"

    return {
      op: action.op,
      emittedAuthStates: newAuthEvents,
      finalAuthState
    }
  },
  observe: (h) => ({
    authVerified: h.rt.authVerified,
    localOnlyMode: h.rt.localOnlyMode,
    hasSession: h.rt.authManager.currentSession !== null,
    lastAuthState: h.getLastAuthState(),
    billingTeamClearedOnSignOut: h.rt.authVerified || h.getBillingTeamId() === null,
    signedOutWhileVerified: h.getSignedOutWhileVerified()
  }),
  close: () => {}
})

export default test<AuthCoordAction, AuthRefState, { coord: typeof authCoordinatorHost }>({
  id: "desktop-auth-mode-coordinator",
  description: "AuthModeCoordinator Local <-> Cloud toggles, recovery verification, and concurrent rounds",
  bug: "drop-session-on-exit-local",
  maxSteps: 16,
  concurrency: 2,
  hosts: { coord: authCoordinatorHost },

  state: () => ({
    verified: false,
    localOnly: false,
    hasKeychainSession: false,
    lastRoundStep: -1,
    roundOps: []
  }),

  choices(w): Choice<AuthCoordAction>[] {
    if (!w.state.verified) {
      return [
        choice<AuthCoordAction>({ op: "sign_in" }, 4),
        choice<AuthCoordAction>({ op: "verify_recovery" }, 3),
        choice<AuthCoordAction>({ op: "enter_local_only" }, 2)
      ]
    }
    return [
      choice<AuthCoordAction>({ op: "enter_local_only" }, 4),
      choice<AuthCoordAction>({ op: "exit_local_only" }, 4),
      choice<AuthCoordAction>({ op: "verify_recovery" }, 3),
      choice<AuthCoordAction>({ op: "logout" }, 2)
    ]
  },

  act(w, action) {
    if (w.state.lastRoundStep !== w.step) {
      w.state.lastRoundStep = w.step
      w.state.roundOps = []
    }
    w.state.roundOps.push(action.op)
    w.hosts.coord.send(action)
  },

  reply(w, sent, rawReply) {
    const reply = rawReply as AuthCoordReply
    const concurrent = w.state.roundOps.length > 1
    const hasLogoutInRound = w.state.roundOps.includes("logout")
    const hasSignInInRound = w.state.roundOps.includes("sign_in")

    if (sent.action.op === "sign_in") {
      if (!concurrent) {
        expect(reply.finalAuthState, "sign-in-state").toEqual("signed_in")
      }
      w.state.verified = true
      w.state.localOnly = false
      w.state.hasKeychainSession = true
      return
    }
    if (sent.action.op === "enter_local_only") {
      if (!concurrent) {
        expect(reply.finalAuthState, "enter-local-only-state").toEqual("local_only")
      }
      w.state.localOnly = true
      return
    }
    if (sent.action.op === "exit_local_only") {
      if (w.state.verified && w.state.hasKeychainSession && !hasLogoutInRound) {
        assert(
          !reply.emittedAuthStates.includes("signed_out"),
          "no-signed-out-on-exit-local",
          `REGRESSION: exit_local_only emitted signed_out for verified user (${reply.emittedAuthStates.join(",")})`
        )
        if (!concurrent) {
          expect(reply.finalAuthState, "restore-signed-in-on-exit-local").toEqual("signed_in")
        }
      }
      w.state.localOnly = false
      return
    }
    if (sent.action.op === "verify_recovery") {
      if (w.state.verified && w.state.hasKeychainSession && !hasLogoutInRound) {
        assert(
          !reply.emittedAuthStates.includes("signed_out"),
          "no-signed-out-on-verify-recovery",
          `verify_recovery emitted signed_out for verified user (${reply.emittedAuthStates.join(",")})`
        )
      }
      if (!hasSignInInRound) {
        w.state.localOnly = reply.finalAuthState === "local_only"
      }
      return
    }
    if (sent.action.op === "logout") {
      if (!concurrent) {
        expect(reply.finalAuthState, "logout-falls-back-local").toEqual("local_only")
      }
      w.state.verified = false
      w.state.localOnly = true
      w.state.hasKeychainSession = false
    }
  },

  check(w) {
    const snap = w.snapshots.coord
    const ops = w.state.roundOps

    assert(
      !snap.signedOutWhileVerified,
      "never-emit-signed-out-while-verified",
      "AuthModeCoordinator emitted signed_out while a verified keychain session was active"
    )
    assert(
      !snap.authVerified || snap.hasSession,
      "verified-implies-session",
      "authVerified=true must always have a keychain session"
    )
    // Stale verify_recovery racing with sign_in MUST NEVER clobber authVerified!
    if (ops.includes("sign_in") && !ops.includes("logout")) {
      assert(
        snap.authVerified && snap.hasSession,
        "stale-verify-never-clobbers-sign-in",
        `sign_in raced with [${ops.join(", ")}] and lost authVerified=${snap.authVerified}`
      )
    }
    if (ops.length <= 1) {
      assert(
        snap.localOnlyMode === w.state.localOnly,
        "local-only-mode-consistent",
        `expected localOnlyMode=${w.state.localOnly}, got ${snap.localOnlyMode}`
      )
      assert(
        snap.authVerified === w.state.verified,
        "auth-verified-consistent",
        `expected authVerified=${w.state.verified}, got ${snap.authVerified}`
      )
    }
    assert(
      snap.billingTeamClearedOnSignOut,
      "billing-team-cleared-on-sign-out",
      "billingTeamId must be cleared when signed out"
    )
  }
})
