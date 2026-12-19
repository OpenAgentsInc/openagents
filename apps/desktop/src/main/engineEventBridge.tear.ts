/**
 * Tear Model-Based Test (`@anomaly/tear/mbt`) for Desktop `engineEventBridge`:
 * `createDesktopEngineEventHandler` + `createPsionicDaemonServerEventHandler`.
 *
 * Proves:
 * 1. `pendingApprovalIds` and `pendingQuestions` match the exact open permission/question/daemon
 *    approval set across interleaved turns, replies, resolutions, and daemon `session.log` events.
 * 2. `replyPreviewByConv` stays bounded to `<= 240` chars, resets on `turn_started`, and clears on `ended`.
 * 3. `ended` clears `pendingApprovalIds` and `pendingQuestions` whenever `!engine.isTurnActive()`,
 *    and triggers `authCoordinator.verifyAuthStateAsync` on `auth_lost` / `ended(auth_required)`
 *    strictly when `!localOnlyMode`.
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import type {
  OpenAgentsEngine,
  OpenAgentsEngineEvent,
  PsionicServerEvent
} from "@openagentsinc/agent"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import {
  createDesktopEngineEventHandler,
  createPsionicDaemonServerEventHandler
} from "./engineEventBridge.ts"
import { DEFAULT_DESKTOP_PREFS } from "./storage.ts"
import type { DesktopWindowBus } from "./windows/windowBus.ts"

export type BridgeAction =
  | { readonly op: "turn_started"; readonly conv: string }
  | { readonly op: "reply"; readonly conv: string; readonly chunk: string }
  | { readonly op: "permission_asked"; readonly id: string }
  | { readonly op: "permission_replied"; readonly id: string }
  | { readonly op: "question_asked"; readonly id: string }
  | { readonly op: "question_resolved"; readonly id: string }
  | { readonly op: "daemon_approval_requested"; readonly id: string }
  | { readonly op: "daemon_approval_settled"; readonly id: string }
  | { readonly op: "toggle_local_only"; readonly localOnly: boolean }
  | { readonly op: "auth_lost" }
  | { readonly op: "ended"; readonly conv: string; readonly ending: "finished" | "auth_required"; readonly otherTurnActive: boolean }

export interface BridgeReply {
  readonly op: BridgeAction["op"]
  readonly pendingApprovalCount: number
  readonly authVerifyCalls: number
}

export interface BridgeSnapshot {
  readonly pendingApprovalIds: readonly string[]
  readonly pendingQuestionIds: readonly string[]
  readonly previews: Readonly<Record<string, string>>
  readonly localOnlyMode: boolean
  readonly authVerifyCalls: number
  readonly ideEventCount: number
  readonly webEventCount: number
}

interface BridgeRefState {
  pendingApprovals: string[]
  pendingQuestions: string[]
  previews: Record<string, string>
  localOnlyMode: boolean
  authVerifyCalls: number
}

const CONVS = ["conv_a", "conv_b"] as const
const PERM_IDS = ["perm_1", "perm_2"] as const
const QUESTION_IDS = ["q_1", "q_2"] as const
const DAEMON_IDS = ["d_1", "d_2"] as const
const CHUNKS = ["hello ", "x".repeat(120), "world!"] as const

function createBridgeHarness(plantLeakBug: boolean) {
  let turnActive = false
  let authVerifyCalls = 0
  const webEvents: Array<Record<string, unknown>> = []
  const ideEvents: Array<Record<string, unknown>> = []

  const windowBus: DesktopWindowBus = {
    primaryWindow: () => null,
    sendToAllRenderers: () => {},
    sendToFocusedRenderer: () => {},
    pushEventToWeb: (ev) => webEvents.push(ev),
    pushIdeEventToWeb: (ev) => ideEvents.push(ev),
    pushRpcReplyToWeb: () => {},
    pushSubmitAckToWeb: () => {},
    focusWebInput: () => {},
    pushCwdStateToWeb: () => {},
    refreshGitStatusAndPush: async () => ({
      isGitRepo: false,
      cwd: "/tmp/oa-bridge",
      branch: "",
      totalAdditions: 0,
      totalDeletions: 0,
      files: []
    }),
    attachWindowListeners: () => {}
  }

  const rt = {
    prefs: { ...DEFAULT_DESKTOP_PREFS, notificationsEnabled: false },
    localOnlyMode: false,
    pendingApprovalIds: new Set<string>(),
    pendingQuestions: new Map<string, unknown>(),
    replyPreviewByConv: new Map<string, string>(),
    qwen4TelemetryHub: null,
    authCoordinator: {
      verifyAuthStateAsync: async () => {
        authVerifyCalls += 1
      }
    }
  } as unknown as DesktopRuntime

  const engine = {
    isTurnActive: () => turnActive,
    getDiagnostics: () => ({ ok: true })
  } as unknown as OpenAgentsEngine

  const logger = {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {}
  } as unknown as Parameters<typeof createDesktopEngineEventHandler>[0]["logger"]

  const handleEngineEvent = createDesktopEngineEventHandler({
    logger,
    windowBus,
    getRuntime: () => rt,
    getEngine: () => engine
  })

  const handleDaemonEvent = createPsionicDaemonServerEventHandler({
    logger,
    windowBus,
    getRuntime: () => rt
  })

  return {
    rt,
    plantLeakBug,
    setTurnActive: (v: boolean) => {
      turnActive = v
    },
    getAuthVerifyCalls: () => authVerifyCalls,
    getWebEventCount: () => webEvents.length,
    getIdeEventCount: () => ideEvents.length,
    handleEngineEvent,
    handleDaemonEvent
  }
}

const bridgeHost = host<
  ReturnType<typeof createBridgeHarness>,
  BridgeAction,
  BridgeReply,
  BridgeSnapshot
>({
  open: async (ctx) => createBridgeHarness(ctx.bug === "leak-pending-approval-on-ended"),
  act: async (h, action) => {
    switch (action.op) {
      case "turn_started":
        h.handleEngineEvent({
          kind: "turn_started",
          conversationId: action.conv
        } as OpenAgentsEngineEvent)
        break
      case "reply":
        h.handleEngineEvent({
          kind: "reply",
          conversationId: action.conv,
          text: action.chunk
        } as OpenAgentsEngineEvent)
        break
      case "permission_asked":
        h.handleEngineEvent({
          kind: "permission_asked",
          id: action.id,
          action: "write",
          resources: ["file.ts"],
          message: `Write ${action.id}`
        } as unknown as OpenAgentsEngineEvent)
        break
      case "permission_replied":
        h.handleEngineEvent({
          kind: "permission_replied",
          id: action.id,
          reply: "once"
        } as unknown as OpenAgentsEngineEvent)
        break
      case "question_asked":
        h.handleEngineEvent({
          kind: "question_asked",
          id: action.id,
          title: `Question ${action.id}`
        } as unknown as OpenAgentsEngineEvent)
        break
      case "question_resolved":
        h.handleEngineEvent({
          kind: "question_resolved",
          id: action.id,
          status: "replied"
        } as unknown as OpenAgentsEngineEvent)
        break
      case "daemon_approval_requested":
        h.handleDaemonEvent({
          type: "session.log",
          data: { type: "approval_requested", approvalID: action.id }
        } as unknown as PsionicServerEvent)
        break
      case "daemon_approval_settled":
        h.handleDaemonEvent({
          type: "session.log",
          data: { type: "approval_settled", approvalID: action.id }
        } as unknown as PsionicServerEvent)
        break
      case "toggle_local_only":
        h.rt.localOnlyMode = action.localOnly
        break
      case "auth_lost":
        h.handleEngineEvent({
          kind: "auth_lost",
          status: 401,
          reason: "token_expired"
        } as unknown as OpenAgentsEngineEvent)
        await Promise.resolve()
        break
      case "ended": {
        const savedApprovals = h.plantLeakBug ? [...h.rt.pendingApprovalIds] : []
        h.setTurnActive(action.otherTurnActive)
        h.handleEngineEvent({
          kind: "ended",
          conversationId: action.conv,
          ending: action.ending
        } as unknown as OpenAgentsEngineEvent)
        if (h.plantLeakBug && !action.otherTurnActive) {
          for (const id of savedApprovals) h.rt.pendingApprovalIds.add(id)
        }
        await Promise.resolve()
        break
      }
    }

    return {
      op: action.op,
      pendingApprovalCount: h.rt.pendingApprovalIds.size,
      authVerifyCalls: h.getAuthVerifyCalls()
    }
  },
  observe: (h) => ({
    pendingApprovalIds: [...h.rt.pendingApprovalIds].sort(),
    pendingQuestionIds: [...(h.rt.pendingQuestions?.keys() ?? [])].sort(),
    previews: Object.fromEntries(h.rt.replyPreviewByConv.entries()),
    localOnlyMode: h.rt.localOnlyMode,
    authVerifyCalls: h.getAuthVerifyCalls(),
    ideEventCount: h.getIdeEventCount(),
    webEventCount: h.getWebEventCount()
  }),
  close: () => {}
})

export default test<BridgeAction, BridgeRefState, { bridge: typeof bridgeHost }>({
  id: "desktop-engine-event-bridge",
  description: "Desktop engineEventBridge pending approval/question lifecycle, preview truncation, and auth recovery",
  bug: "leak-pending-approval-on-ended",
  maxSteps: 18,
  hosts: { bridge: bridgeHost },

  state: () => ({
    pendingApprovals: [],
    pendingQuestions: [],
    previews: {},
    localOnlyMode: false,
    authVerifyCalls: 0
  }),

  choices(w): Choice<BridgeAction>[] {
    const out: Choice<BridgeAction>[] = []
    for (const conv of CONVS) {
      out.push(choice({ op: "turn_started", conv }, 2))
      for (const chunk of CHUNKS) {
        out.push(choice({ op: "reply", conv, chunk }, 1))
      }
      out.push(choice({ op: "ended", conv, ending: "finished", otherTurnActive: false }, 3))
      out.push(choice({ op: "ended", conv, ending: "auth_required", otherTurnActive: true }, 1))
    }
    for (const id of PERM_IDS) {
      out.push(choice({ op: "permission_asked", id }, 3))
      if (w.state.pendingApprovals.includes(id)) {
        out.push(choice({ op: "permission_replied", id }, 2))
      }
    }
    for (const id of QUESTION_IDS) {
      out.push(choice({ op: "question_asked", id }, 2))
      if (w.state.pendingQuestions.includes(id)) {
        out.push(choice({ op: "question_resolved", id }, 2))
      }
    }
    for (const id of DAEMON_IDS) {
      out.push(choice({ op: "daemon_approval_requested", id }, 2))
      if (w.state.pendingApprovals.includes(id)) {
        out.push(choice({ op: "daemon_approval_settled", id }, 2))
      }
    }
    out.push(choice({ op: "toggle_local_only", localOnly: !w.state.localOnlyMode }, 1))
    out.push(choice({ op: "auth_lost" }, 2))
    return out
  },

  act(w, action) {
    w.hosts.bridge.send(action)
  },

  reply(w, sent, rawReply) {
    const reply = rawReply as BridgeReply
    const a = sent.action
    const addUnique = (arr: string[], id: string) => {
      if (!arr.includes(id)) arr.push(id)
    }
    const removeItem = (arr: string[], id: string) => {
      const idx = arr.indexOf(id)
      if (idx >= 0) arr.splice(idx, 1)
    }
    switch (a.op) {
      case "turn_started":
        delete w.state.previews[a.conv]
        break
      case "reply": {
        const next = ((w.state.previews[a.conv] ?? "") + a.chunk).slice(0, 240)
        w.state.previews[a.conv] = next
        break
      }
      case "permission_asked":
        addUnique(w.state.pendingApprovals, a.id)
        break
      case "permission_replied":
        removeItem(w.state.pendingApprovals, a.id)
        break
      case "question_asked":
        addUnique(w.state.pendingApprovals, a.id)
        addUnique(w.state.pendingQuestions, a.id)
        break
      case "question_resolved":
        removeItem(w.state.pendingApprovals, a.id)
        removeItem(w.state.pendingQuestions, a.id)
        break
      case "daemon_approval_requested":
        addUnique(w.state.pendingApprovals, a.id)
        break
      case "daemon_approval_settled":
        removeItem(w.state.pendingApprovals, a.id)
        break
      case "toggle_local_only":
        w.state.localOnlyMode = a.localOnly
        break
      case "auth_lost":
        if (!w.state.localOnlyMode) {
          w.state.authVerifyCalls += 1
        }
        expect(reply.authVerifyCalls, "auth-lost-verify-count").toEqual(w.state.authVerifyCalls)
        break
      case "ended":
        delete w.state.previews[a.conv]
        if (!a.otherTurnActive) {
          w.state.pendingApprovals = []
          w.state.pendingQuestions = []
        }
        if (a.ending === "auth_required" && !w.state.localOnlyMode) {
          w.state.authVerifyCalls += 1
        }
        expect(reply.pendingApprovalCount, "ended-pending-approval-count").toEqual(
          w.state.pendingApprovals.length
        )
        break
    }
  },

  check(w) {
    const snap = w.snapshots.bridge
    const expectedApprovals = [...w.state.pendingApprovals].sort()
    const expectedQuestions = [...w.state.pendingQuestions].sort()

    expect(snap.pendingApprovalIds, "pending-approval-ids-exact").toEqual(expectedApprovals)
    expect(snap.pendingQuestionIds, "pending-question-ids-exact").toEqual(expectedQuestions)
    expect(snap.authVerifyCalls, "auth-verify-calls-exact").toEqual(w.state.authVerifyCalls)

    for (const [conv, text] of Object.entries(snap.previews)) {
      assert(text.length <= 240, "preview-bounded-240", `preview for ${conv} exceeded 240 chars`)
      expect(text, `preview-exact-${conv}`).toEqual(w.state.previews[conv] ?? "")
    }
    expect(Object.keys(snap.previews).length, "preview-map-size").toEqual(
      Object.keys(w.state.previews).length
    )
  }
})
