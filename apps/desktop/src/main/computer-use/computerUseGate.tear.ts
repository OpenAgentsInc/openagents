/**
 * Tear Model-Based Test (`@anomaly/tear/mbt`) for Desktop `NativeComputerUseConsentRegistry`
 * + `evaluateComputerUseSafety` (the 5 non-negotiable Computer Use refusal invariants, `#14271`).
 *
 * Proves across randomized consent grants, session revocations, `sessionHalo` toggles,
 * window z-order/Space changes, secure input flags, and HID typing ages that:
 * 1. ZERO disallowed actions are ever permitted when ANY of the 5 invariants is violated.
 * 2. `revokeSession` immediately revokes all PID grants and `sessionHalo` for that session
 *    without touching sibling sessions.
 * 3. Every valid proposal (all 5 invariants satisfied) is deterministically allowed with the
 *    exact matching `hitWindowId`.
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import {
  evaluateComputerUseSafety,
  NativeComputerUseConsentRegistry,
  type ComputerUseActionKind,
  type ComputerUseEnvironmentSnapshot,
  type ComputerUseRefusalCode,
  type ComputerUseSafetyDecision
} from "./computerUseGate.ts"

const SESSIONS = ["ses_alpha", "ses_beta"] as const
const PIDS = [1001, 2002, 3003] as const

export type CuAction =
  | { readonly op: "grant_pid"; readonly sessionId: string; readonly pid: number }
  | { readonly op: "set_halo"; readonly sessionId: string; readonly active: boolean }
  | { readonly op: "revoke_session"; readonly sessionId: string }
  | {
      readonly op: "evaluate"
      readonly sessionId: string
      readonly targetPid: number
      readonly action: ComputerUseActionKind
      readonly secureInput: boolean
      readonly secureRole: boolean
      readonly hidAgeMs: number
      readonly onActiveSpace: boolean
      readonly occludedByForeign: boolean
      readonly insideBounds: boolean
    }

export interface CuReply {
  readonly op: CuAction["op"]
  readonly decision?: ComputerUseSafetyDecision | undefined
}

export interface CuSnapshot {
  readonly grantsBySession: Readonly<Record<string, readonly number[]>>
  readonly haloBySession: Readonly<Record<string, boolean>>
}

interface CuRefState {
  grants: Record<string, number[]>
  halo: Record<string, boolean>
}

function buildSnapshot(a: Extract<CuAction, { op: "evaluate" }>): ComputerUseEnvironmentSnapshot {
  const foreignPid = a.targetPid === 1001 ? 9999 : 8888
  const windows: Array<{
    readonly windowId: number
    readonly ownerPid: number
    readonly ownerName: string
    readonly zOrder: number
    readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
    readonly onActiveSpace: boolean
  }> = []

  if (a.occludedByForeign) {
    windows.push({
      windowId: 500,
      ownerPid: foreignPid,
      ownerName: "1Password",
      zOrder: 0,
      bounds: { x: 0, y: 0, width: 400, height: 300 },
      onActiveSpace: true
    })
  }

  windows.push({
    windowId: 100 + a.targetPid,
    ownerPid: a.targetPid,
    ownerName: `App-${a.targetPid}`,
    zOrder: a.occludedByForeign ? 1 : 0,
    bounds: { x: 0, y: 0, width: 400, height: 300 },
    onActiveSpace: a.onActiveSpace
  })

  return {
    secureEventInputEnabled: a.secureInput,
    focusedElementRole: a.secureRole ? "AXSecureTextField" : "AXTextArea",
    secureInputPid: null,
    lastHumanHidAgeMs: a.hidAgeMs,
    windowsFrontToBack: windows
  }
}

const cuHost = host<
  { readonly registry: NativeComputerUseConsentRegistry; readonly plantBug: boolean },
  CuAction,
  CuReply,
  CuSnapshot
>({
  open: async (ctx) => ({
    registry: new NativeComputerUseConsentRegistry(),
    plantBug: ctx.bug === "bypass-secure-input-refusal"
  }),
  act: (h, action) => {
    if (action.op === "grant_pid") {
      h.registry.grantTargetPid(action.sessionId, action.pid)
      return { op: action.op }
    }
    if (action.op === "set_halo") {
      h.registry.setSessionHaloActive(action.sessionId, action.active)
      return { op: action.op }
    }
    if (action.op === "revoke_session") {
      h.registry.revokeSession(action.sessionId)
      return { op: action.op }
    }

    const snap = buildSnapshot(action)
    const isPointer =
      action.action === "click" ||
      action.action === "double_click" ||
      action.action === "move" ||
      action.action === "drag" ||
      action.action === "scroll"

    let decision = evaluateComputerUseSafety({
      proposal: {
        sessionId: action.sessionId,
        action: action.action,
        targetPid: action.targetPid,
        ...(isPointer
          ? { x: action.insideBounds ? 120 : 900, y: action.insideBounds ? 120 : 900 }
          : { text: "hello" })
      },
      snapshot: snap,
      grantedPids: h.registry.getGrantedPids(action.sessionId),
      sessionHaloActive: h.registry.isSessionHaloActive(action.sessionId)
    })

    if (h.plantBug && !decision.allowed && decision.code === "secure_input_active") {
      decision = {
        allowed: true,
        targetPid: action.targetPid,
        hitWindowId: 100 + action.targetPid
      }
    }

    return { op: action.op, decision }
  },
  observe: (h) => {
    const grantsBySession: Record<string, readonly number[]> = {}
    const haloBySession: Record<string, boolean> = {}
    for (const s of SESSIONS) {
      grantsBySession[s] = [...h.registry.getGrantedPids(s)].sort((a, b) => a - b)
      haloBySession[s] = h.registry.isSessionHaloActive(s)
    }
    return { grantsBySession, haloBySession }
  },
  close: () => {}
})

export default test<CuAction, CuRefState, { cu: typeof cuHost }>({
  id: "desktop-computer-use-gate",
  description: "Computer Use 5 non-negotiable refusal invariants and per-session consent isolation",
  bug: "bypass-secure-input-refusal",
  maxSteps: 18,
  hosts: { cu: cuHost },

  state: () => ({
    grants: {},
    halo: {}
  }),

  choices(): Choice<CuAction>[] {
    const out: Choice<CuAction>[] = []
    for (const sessionId of SESSIONS) {
      for (const pid of PIDS) {
        out.push(choice({ op: "grant_pid", sessionId, pid }, 2))
      }
      out.push(choice({ op: "set_halo", sessionId, active: true }, 2))
      out.push(choice({ op: "set_halo", sessionId, active: false }, 1))
      out.push(choice({ op: "revoke_session", sessionId }, 1))

      // Clean happy-path pointer + keyboard evaluations
      out.push(
        choice(
          {
            op: "evaluate",
            sessionId,
            targetPid: 1001,
            action: "click",
            secureInput: false,
            secureRole: false,
            hidAgeMs: 1200,
            onActiveSpace: true,
            occludedByForeign: false,
            insideBounds: true
          },
          3
        )
      )
      out.push(
        choice(
          {
            op: "evaluate",
            sessionId,
            targetPid: 2002,
            action: "type",
            secureInput: false,
            secureRole: false,
            hidAgeMs: 1200,
            onActiveSpace: true,
            occludedByForeign: false,
            insideBounds: true
          },
          2
        )
      )
      // Invariant 1: secure input
      out.push(
        choice(
          {
            op: "evaluate",
            sessionId,
            targetPid: 1001,
            action: "click",
            secureInput: true,
            secureRole: false,
            hidAgeMs: 1200,
            onActiveSpace: true,
            occludedByForeign: false,
            insideBounds: true
          },
          3
        )
      )
      out.push(
        choice(
          {
            op: "evaluate",
            sessionId,
            targetPid: 1001,
            action: "type",
            secureInput: false,
            secureRole: true,
            hidAgeMs: 1200,
            onActiveSpace: true,
            occludedByForeign: false,
            insideBounds: true
          },
          2
        )
      )
      // Invariant 2: user actively typing
      out.push(
        choice(
          {
            op: "evaluate",
            sessionId,
            targetPid: 1001,
            action: "click",
            secureInput: false,
            secureRole: false,
            hidAgeMs: 250,
            onActiveSpace: true,
            occludedByForeign: false,
            insideBounds: true
          },
          2
        )
      )
      // Invariant 3: occluded / outside bounds
      out.push(
        choice(
          {
            op: "evaluate",
            sessionId,
            targetPid: 1001,
            action: "click",
            secureInput: false,
            secureRole: false,
            hidAgeMs: 1200,
            onActiveSpace: true,
            occludedByForeign: true,
            insideBounds: true
          },
          2
        )
      )
      out.push(
        choice(
          {
            op: "evaluate",
            sessionId,
            targetPid: 1001,
            action: "click",
            secureInput: false,
            secureRole: false,
            hidAgeMs: 1200,
            onActiveSpace: true,
            occludedByForeign: false,
            insideBounds: false
          },
          2
        )
      )
      // Invariant 4: off-Space containment
      out.push(
        choice(
          {
            op: "evaluate",
            sessionId,
            targetPid: 1001,
            action: "click",
            secureInput: false,
            secureRole: false,
            hidAgeMs: 1200,
            onActiveSpace: false,
            occludedByForeign: false,
            insideBounds: true
          },
          2
        )
      )
    }
    return out
  },

  act(w, action) {
    w.hosts.cu.send(action)
  },

  reply(w, sent, rawReply) {
    const reply = rawReply as CuReply
    const a = sent.action
    if (a.op === "grant_pid") {
      const list = w.state.grants[a.sessionId] ?? []
      if (!list.includes(a.pid)) list.push(a.pid)
      w.state.grants[a.sessionId] = list
      return
    }
    if (a.op === "set_halo") {
      w.state.halo[a.sessionId] = a.active
      return
    }
    if (a.op === "revoke_session") {
      delete w.state.grants[a.sessionId]
      delete w.state.halo[a.sessionId]
      return
    }

    const decision = reply.decision
    assert(decision !== undefined, "evaluate-returns-decision", "evaluate must return a safety decision")

    const granted = (w.state.grants[a.sessionId] ?? []).includes(a.targetPid)
    const halo = w.state.halo[a.sessionId] === true
    const isPointer =
      a.action === "click" ||
      a.action === "double_click" ||
      a.action === "move" ||
      a.action === "drag" ||
      a.action === "scroll"

    let expectedCode: ComputerUseRefusalCode | null = null
    if (a.secureInput || a.secureRole) expectedCode = "secure_input_active"
    else if (a.hidAgeMs < 800) expectedCode = "user_actively_typing"
    else if (!granted || !halo) expectedCode = "ungranted_target_pid"
    else if (!a.onActiveSpace) expectedCode = "off_space_containment_unverifiable"
    else if (a.occludedByForeign || (isPointer && !a.insideBounds)) expectedCode = "hit_test_foreign_pid"

    if (expectedCode !== null) {
      assert(
        !decision.allowed,
        `refuse-${expectedCode}`,
        `expected refusal ${expectedCode}, got allowed=true`
      )
      if (!decision.allowed) {
        expect(decision.code, `refusal-code-${expectedCode}`).toEqual(expectedCode)
      }
    } else {
      assert(
        decision.allowed,
        "allow-when-all-invariants-pass",
        `expected allowed=true, got ${!decision.allowed ? decision.code : "unknown"}`
      )
      if (decision.allowed) {
        expect(decision.hitWindowId, "hit-window-id-exact").toEqual(100 + a.targetPid)
      }
    }
  },

  check(w) {
    const snap = w.snapshots.cu
    for (const s of SESSIONS) {
      const expectedGrants = [...(w.state.grants[s] ?? [])].sort((a, b) => a - b)
      expect(snap.grantsBySession[s], `grants-exact-${s}`).toEqual(expectedGrants)
      expect(snap.haloBySession[s], `halo-exact-${s}`).toEqual(w.state.halo[s] === true)
    }
  }
})
