/**
 * Tear `effectHost` client process simulating Electron main (`createAuthModeCoordinator` +
 * real `PsionicClient` over HTTP/SSE) talking to `desktopPsionicServerHost`.
 */
import { effect, effectHost } from "@anomaly/tear/host/effect"
import { PsionicClient } from "@openagentsinc/agent/client/index.ts"
import type { SessionLogEntry } from "@openagentsinc/agent/protocol/index.ts"
import { Config, Context, Effect, Layer, Ref, Stream } from "effect"
import { HttpClient } from "effect/http"
import type { DesktopAuthSession } from "../auth.ts"
import { createAuthModeCoordinator } from "../authModeCoordinator.ts"
import type { DesktopRuntime } from "../desktopRuntime.ts"
import { DEFAULT_DESKTOP_PREFS, type DesktopPrefs } from "../storage.ts"
import type { DesktopWindowBus } from "../windows/windowBus.ts"
import {
  DESKTOP_HANDOFF_SESSION_ID,
  DESKTOP_HANDOFF_TOKEN
} from "./desktopPsionicServerHost.ts"

export type DesktopMainAction =
  | { readonly kind: "signInAndEnsureSession" }
  | { readonly kind: "switchToLocal" }
  | { readonly kind: "switchToCloud" }
  | { readonly kind: "submitTurn"; readonly prompt: string; readonly wait: boolean }
  | { readonly kind: "settleApproval"; readonly approvalID: string; readonly decision: "allow" | "deny" }
  | { readonly kind: "reconnectAndSync" }
  | { readonly kind: "logout" }

export interface DesktopMainReply {
  readonly kind: DesktopMainAction["kind"]
  readonly ok: boolean
  readonly httpStatus?: number | undefined
  readonly authState: "signed_in" | "local_only" | "signed_out"
  readonly highestSeq: number
}

export interface DesktopMainSnapshot {
  readonly authVerified: boolean
  readonly localOnlyMode: boolean
  readonly hasSession: boolean
  readonly emittedSignedOutAfterSignIn: boolean
  readonly highestSeq: number
  readonly seqs: readonly number[]
  readonly settle200ByApproval: Readonly<Record<string, number>>
  readonly settle409ByApproval: Readonly<Record<string, number>>
}

const makeVerifiedSession = (): DesktopAuthSession => ({
  origin: "https://openagents.com",
  accountId: "acct_desktop_handoff",
  email: "handoff@openagents.com",
  label: "Handoff",
  workosUserId: "user_handoff",
  accessToken: "oa_at_handoff",
  refreshToken: "oa_rt_handoff",
  expiresAtMs: 1_800_000_000_000
})

class DesktopMainDriver extends Context.Service<
  DesktopMainDriver,
  {
    readonly act: (action: DesktopMainAction) => Effect.Effect<DesktopMainReply>
    readonly snapshot: Effect.Effect<DesktopMainSnapshot>
  }
>()("tear/DesktopMainDriver") {
  static readonly layer = Layer.effect(
    DesktopMainDriver,
    Effect.gen(function* () {
      const serverUrl = yield* Config.String("SERVER_URL")
      const plantedBug = yield* Config.String("PLANTED_BUG").pipe(Config.withDefault(""))
      const envBug = yield* Config.String("TEAR_PLANT_BUG").pipe(Config.withDefault(""))
      const bugActive = plantedBug === "drop-auth-on-handoff" || envBug === "1"
      const httpClient = yield* HttpClient.HttpClient

      const psionic = PsionicClient.make({
        baseUrl: serverUrl,
        token: DESKTOP_HANDOFF_TOKEN,
        directory: "/workspace/desktop-handoff",
        strictLoopback: false,
        httpClient
      })

      let prefs: DesktopPrefs = { ...DEFAULT_DESKTOP_PREFS }
      let currentSession: DesktopAuthSession | null = null
      let emittedSignedOutAfterSignIn = false
      let everSignedInWithoutLogout = false

      const windowBus: DesktopWindowBus = {
        primaryWindow: () => null,
        sendToAllRenderers: () => {},
        sendToFocusedRenderer: () => {},
        pushEventToWeb: (ev) => {
          if (ev["kind"] === "auth" && ev["state"] === "signed_out" && everSignedInWithoutLogout) {
            emittedSignedOutAfterSignIn = true
          }
        },
        pushIdeEventToWeb: () => {},
        pushRpcReplyToWeb: () => {},
        pushSubmitAckToWeb: () => {},
        focusWebInput: () => {},
        pushCwdStateToWeb: () => {},
        refreshGitStatusAndPush: async () => ({
          isGitRepo: false,
          cwd: "/workspace/desktop-handoff",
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
        activeCwd: "/workspace/desktop-handoff",
        recentCwds: [],
        logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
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
          setBillingTeamId: () => {},
          start: async () => ({}),
          hydrateJobsForConversation: async () => {},
          interrupt: async () => false,
          interruptAll: async () => 0,
          prewarm: async () => ({ warmed: false, elapsedMs: 0 })
        },
        psionic: { resolvePaths: () => ({ installed: false }) },
        authManager: {
          get currentSession() {
            return currentSession
          },
          hasSession: () => currentSession !== null,
          refreshIfNeeded: async () => currentSession,
          verifySession: async () => currentSession,
          verifyOrRefreshSessionWithStatus: async () => ({
            session: currentSession,
            offline: false
          }),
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

      const logStateRef = yield* Ref.make<{
        readonly highestSeq: number
        readonly entries: readonly SessionLogEntry[]
        readonly settle200ByApproval: Readonly<Record<string, number>>
        readonly settle409ByApproval: Readonly<Record<string, number>>
      }>({
        highestSeq: 0,
        entries: [],
        settle200ByApproval: {},
        settle409ByApproval: {}
      })

      const currentAuthState = (): DesktopMainReply["authState"] =>
        rt.localOnlyMode ? "local_only" : rt.authVerified ? "signed_in" : "signed_out"

      const pullLog = Effect.gen(function* () {
        const cur = yield* Ref.get(logStateRef)
        const collected = yield* psionic
          .followSessionLog(DESKTOP_HANDOFF_SESSION_ID, {
            afterSeq: cur.highestSeq,
            follow: false
          })
          .pipe(
            Stream.runCollect,
            Effect.map((entries) => [...entries]),
            Effect.catch(() => Effect.succeed<SessionLogEntry[]>([]))
          )
        if (collected.length === 0) return cur.highestSeq
        const nextHighest = collected[collected.length - 1]!.seq
        yield* Ref.update(logStateRef, (s) => ({
          ...s,
          highestSeq: Math.max(s.highestSeq, nextHighest),
          entries: [...s.entries, ...collected]
        }))
        return nextHighest
      })

      return DesktopMainDriver.of({
        act: (action) =>
          Effect.gen(function* () {
            switch (action.kind) {
              case "signInAndEnsureSession": {
                const s = makeVerifiedSession()
                currentSession = s
                everSignedInWithoutLogout = true
                coordinator.activateVerifiedSession(s)
                const ok = yield* psionic
                  .createSession({
                    sessionID: DESKTOP_HANDOFF_SESSION_ID,
                    model: "local/pq4a"
                  })
                  .pipe(
                    Effect.as(true),
                    Effect.catch(() => Effect.succeed(true))
                  )
                const highestSeq = yield* pullLog
                return {
                  kind: action.kind,
                  ok,
                  authState: currentAuthState(),
                  highestSeq
                }
              }

              case "switchToLocal": {
                coordinator.enterLocalOnlyMode()
                const cur = yield* Ref.get(logStateRef)
                return {
                  kind: action.kind,
                  ok: true,
                  authState: currentAuthState(),
                  highestSeq: cur.highestSeq
                }
              }

              case "switchToCloud": {
                if (bugActive && everSignedInWithoutLogout) {
                  rt.localOnlyMode = false
                  coordinator.pushAuthStateToWeb(null)
                } else {
                  coordinator.exitLocalOnlyMode()
                }
                const highestSeq = yield* pullLog
                return {
                  kind: action.kind,
                  ok: true,
                  authState: currentAuthState(),
                  highestSeq
                }
              }

              case "submitTurn": {
                const ok = yield* psionic
                  .prompt(DESKTOP_HANDOFF_SESSION_ID, {
                    prompt: action.prompt,
                    wait: action.wait
                  })
                  .pipe(
                    Effect.as(true),
                    Effect.catch(() => Effect.succeed(false))
                  )
                const highestSeq = yield* pullLog
                return {
                  kind: action.kind,
                  ok,
                  authState: currentAuthState(),
                  highestSeq
                }
              }

              case "settleApproval": {
                const status = yield* psionic
                  .settleApproval(DESKTOP_HANDOFF_SESSION_ID, action.approvalID, {
                    decision: action.decision
                  })
                  .pipe(
                    Effect.as<200 | 409 | 404>(200),
                    Effect.catch((err) => {
                      const tag =
                        typeof err === "object" && err !== null && "_tag" in err
                          ? String((err as { _tag?: unknown })._tag)
                          : ""
                      return Effect.succeed<200 | 409 | 404>(
                        tag === "ApprovalAlreadySettledError" ? 409 : 404
                      )
                    })
                  )
                yield* Ref.update(logStateRef, (s) => ({
                  ...s,
                  settle200ByApproval:
                    status === 200
                      ? {
                          ...s.settle200ByApproval,
                          [action.approvalID]: (s.settle200ByApproval[action.approvalID] ?? 0) + 1
                        }
                      : s.settle200ByApproval,
                  settle409ByApproval:
                    status === 409
                      ? {
                          ...s.settle409ByApproval,
                          [action.approvalID]: (s.settle409ByApproval[action.approvalID] ?? 0) + 1
                        }
                      : s.settle409ByApproval
                }))
                const highestSeq = yield* pullLog
                return {
                  kind: action.kind,
                  ok: status === 200,
                  httpStatus: status,
                  authState: currentAuthState(),
                  highestSeq
                }
              }

              case "reconnectAndSync": {
                const highestSeq = yield* pullLog
                return {
                  kind: action.kind,
                  ok: true,
                  authState: currentAuthState(),
                  highestSeq
                }
              }

              case "logout": {
                everSignedInWithoutLogout = false
                yield* Effect.promise(() => coordinator.performLogout())
                const cur = yield* Ref.get(logStateRef)
                return {
                  kind: action.kind,
                  ok: true,
                  authState: currentAuthState(),
                  highestSeq: cur.highestSeq
                }
              }
            }
          }),

        snapshot: Ref.get(logStateRef).pipe(
          Effect.map((s) => ({
            authVerified: rt.authVerified,
            localOnlyMode: rt.localOnlyMode,
            hasSession: currentSession !== null,
            emittedSignedOutAfterSignIn,
            highestSeq: s.highestSeq,
            seqs: s.entries.map((e) => e.seq),
            settle200ByApproval: s.settle200ByApproval,
            settle409ByApproval: s.settle409ByApproval
          }))
        )
      })
    })
  )
}

export const desktopMainHost = effectHost({
  runtime: effect({ patchBuiltins: true }),
  layer: (tear) =>
    DesktopMainDriver.layer.pipe(
      Layer.provide(tear.httpClient),
      Layer.provideMerge(tear.runtime)
    ),
  env: ({ urls, bug }) => ({
    SERVER_URL: urls["server"] ?? "",
    PLANTED_BUG: bug ?? "",
    TEAR_PLANT_BUG: process.env["TEAR_PLANT_BUG"] ?? ""
  }),
  act: (action: DesktopMainAction) => DesktopMainDriver.use((d) => d.act(action)),
  observe: () => DesktopMainDriver.use((d) => d.snapshot)
})

if (import.meta.main) {
  await desktopMainHost.serve()
}
