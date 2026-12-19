// Firm reason: 6 (Tear PBT suite for Desktop IPC message router totality and auth-gating #14842).
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect, vi } from "vitest"

vi.mock("electron", () => ({
  app: { getVersion: () => "1.0.0", isPackaged: false, getPath: () => "/tmp" },
  protocol: { isProtocolHandled: () => false, handle: () => {} },
  Notification: { isSupported: () => false }
}))
vi.mock("electron-updater", () => ({
  default: { autoUpdater: { on: () => {}, checkForUpdates: async () => null, quitAndInstall: () => {} } }
}))
import type { DesktopRuntime } from "../desktopRuntime.ts"
import { DEFAULT_DESKTOP_PREFS, type DesktopPrefs } from "../storage.ts"
import {
  handleDesktopMessageWithContext,
  type DesktopMessageContext
} from "./desktopMessageRouter.ts"

function createStubContext(opts?: {
  readonly authVerified?: boolean
  readonly localOnlyMode?: boolean
  readonly selectedModel?: string
}) {
  let prefs: DesktopPrefs = {
    ...DEFAULT_DESKTOP_PREFS,
    selectedModel: opts?.selectedModel ?? "google/gemini-4-neon"
  }
  const events: Array<Record<string, unknown>> = []
  const ideEvents: Array<Record<string, unknown>> = []
  const rpcReplies: Array<{ readonly id: string; readonly result: Record<string, unknown> }> = []
  const acks: Array<{ readonly id: string; readonly accepted: boolean }> = []
  let promptsSent = 0
  let steersSent = 0

  const rt = {
    prefs,
    authVerified: opts?.authVerified ?? false,
    localOnlyMode: opts?.localOnlyMode ?? false,
    activeCwd: "/tmp/oa-pbt-cwd",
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
      setConversation: () => {},
      setModel: () => {},
      setBillingTeamId: () => {},
      setAccessToken: () => {},
      getActiveConversationId: () => "",
      start: async () => ({}),
      prewarmInferenceConnection: async () => {},
      hydrateSubagentsForConversation: async () => [],
      hydrateJobsForConversation: async () => [],
      getSubagentDetail: async () => null,
      stopSubagent: async () => ({ ok: true }),
      sendSubagentMessage: async () => ({ ok: true }),
      getJobDetail: async () => null,
      stopJob: async () => ({ ok: true }),
      interrupt: async () => false,
      steer: async () => {
        steersSent += 1
      },
      sendPrompt: async () => {
        promptsSent += 1
      }
    },
    authManager: {
      currentSession: opts?.authVerified ? { accessToken: "tok" } : null,
      isAuthenticated: opts?.authVerified ?? false,
      startMagicAuth: async () => ({ ok: true }),
      verifyMagicAuth: async () => ({ ack: { ok: false }, session: null }),
      startOAuth: async () => ({ ack: { ok: false }, session: null }),
      getSyncToken: async () => ({ ok: true }),
      getCreditsStatus: async () => ({ ok: true }),
      startGitHubConnect: async () => ({ ok: true }),
      cloudApiRequest: async () => ({ ok: true })
    },
    localModels: {
      handlePrefsChanged: () => {},
      probeAndPrewarmIfConfigured: async () => {},
      handleInvoke: async () => ({ ok: true })
    },
    qwen4Local: {
      isVisionReady: () => false
    },
    cwdSwitcher: {
      requestSwitch: async () => {}
    },
    replyPreviewByConv: new Map<string, string>(),
    qwen4TelemetryHub: null
  } as unknown as DesktopRuntime

  const ctx: DesktopMessageContext = {
    ensureRuntime: () => rt,
    primaryWindow: () => null,
    pushEventToWeb: (ev) => events.push(ev),
    pushIdeEventToWeb: (ev) => ideEvents.push(ev),
    pushRpcReplyToWeb: (id, result) => rpcReplies.push({ id, result }),
    pushSubmitAckToWeb: (id, accepted) => acks.push({ id, accepted }),
    pushAuthLocalOnlyToWeb: () => events.push({ kind: "auth", state: "local_only" }),
    pushAuthStateToWeb: (session) =>
      events.push({ kind: "auth", state: session ? "signed_in" : "signed_out" }),
    pushCwdStateToWeb: () => events.push({ kind: "cwd" }),
    verifyAuthStateAsync: async () => {},
    pickWorkingDirectory: async () => {},
    performLogout: async () => {}
  }

  return {
    ctx,
    rt,
    events,
    ideEvents,
    rpcReplies,
    acks,
    getPromptsSent: () => promptsSent,
    getSteersSent: () => steersSent
  }
}

describe("Desktop IPC message router (Tear PBT)", () => {
  propTest(
    "handleDesktopMessageWithContext never throws on arbitrary malformed/unknown IPC payloads",
    property(
      gen.oneOf(
        gen.constant(null),
        gen.constant(undefined),
        gen.bool(),
        gen.int({ min: -1000, max: 1000 }),
        gen.string({ minLength: 0, maxLength: 64 }),
        gen.array(gen.string({ minLength: 0, maxLength: 12 }), { minLength: 0, maxLength: 5 }),
        gen.record({
          method: gen.oneOf(
            gen.constant("drag"),
            gen.constant("unknownMethod"),
            gen.constant("getCwd"),
            gen.constant("setModel"),
            gen.constant("submit"),
            gen.constant("steer"),
            gen.string({ minLength: 0, maxLength: 20 })
          ),
          id: gen.oneOf(gen.constant(""), gen.string({ minLength: 1, maxLength: 16 })),
          text: gen.oneOf(gen.constant(undefined), gen.string({ minLength: 0, maxLength: 40 })),
          model: gen.oneOf(gen.constant(undefined), gen.string({ minLength: 0, maxLength: 24 }))
        })
      ),
      (payload) => {
        const h = createStubContext({ authVerified: false, localOnlyMode: false })
        expect(() => handleDesktopMessageWithContext(h.ctx, payload)).not.toThrow()
      }
    )
  )

  propTest(
    "unauthenticated cloud submit and steer are ALWAYS rejected with accepted=false and zero prompts sent",
    property(
      gen.oneOf(gen.constant("submit"), gen.constant("steer")),
      gen.string({ minLength: 1, maxLength: 16 }),
      gen.string({ minLength: 1, maxLength: 80 }),
      gen.bool(),
      (method, id, text, localOnlyMode) => {
        const h = createStubContext({
          authVerified: false,
          localOnlyMode,
          selectedModel: "google/gemini-4-neon"
        })
        handleDesktopMessageWithContext(h.ctx, { method, id, text })
        expect(h.getPromptsSent()).toBe(0)
        expect(h.getSteersSent()).toBe(0)
        expect(h.acks).toEqual([{ id, accepted: false }])
      }
    )
  )

  propTest(
    "setModel always correlates RPC reply ID and persists trimmed model or local fallback",
    property(
      gen.string({ minLength: 1, maxLength: 20 }),
      gen.string({ minLength: 0, maxLength: 48 }),
      (id, model) => {
        const h = createStubContext({ authVerified: true })
        handleDesktopMessageWithContext(h.ctx, { method: "setModel", id, model })
        expect(h.rpcReplies.length).toBe(1)
        expect(h.rpcReplies[0]!.id).toBe(id)
        expect(h.rpcReplies[0]!.result["ok"]).toBe(true)
        const selected = String(h.rpcReplies[0]!.result["selectedModel"] ?? "")
        expect(selected.length).toBeGreaterThan(0)
        if (model.trim().length > 0) {
          expect(selected).toBe(model.trim())
        }
        expect(h.rt.prefs.selectedModel).toBe(selected)
      }
    )
  )

  propTest(
    "authenticated cloud API / credits / sync-token RPCs reject when !authVerified",
    property(
      gen.oneOf(
        gen.constant("authSyncToken"),
        gen.constant("creditsStatus"),
        gen.constant("connectGitHub"),
        gen.constant("cloudApi")
      ),
      gen.string({ minLength: 1, maxLength: 16 }),
      (method, id) => {
        const h = createStubContext({ authVerified: false })
        handleDesktopMessageWithContext(h.ctx, { method, id, path: "/v1/me" })
        expect(h.rpcReplies.length).toBe(1)
        expect(h.rpcReplies[0]!.id).toBe(id)
        expect(h.rpcReplies[0]!.result["ok"]).toBe(false)
      }
    )
  )
})
