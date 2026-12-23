/**
 * Tear Stateful Model-Based Test (`@anomaly/tear/mbt`) for Inbox `ShiftGuard`
 * spatial stability, `Needs input` high-signal exception, and timed snooze
 * auto-wake (#15062, `apps/psionic-mobile/src/inboxShelves.ts`).
 *
 * Harness-only planted bug (`--plant-bug`): `allow-reorder-while-locked`
 * (strictly inside this test harness, never in shipped production code)
 * bypasses ShiftGuard locking so streaming SSE updates jump rows under the
 * user's finger while touch/scroll or cooldown is active.
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import {
  SHIFT_GUARD_COOLDOWN_MS,
  ShiftGuard,
  applySnoozeAutoWake,
  applyTriageAction,
  partitionInboxShelves,
  rowStableKey,
  undoLastTriage,
  type InboxRowTelemetry
} from "../src/inboxShelves.ts"

const BUG_ID = "allow-reorder-while-locked"

const BASE_TIME_MS = 1_766_000_000_000
const SESSION_IDS = ["s1", "s2", "s3", "s4"] as const

export type ShiftGuardAction =
  | { readonly op: "beginTouch" }
  | { readonly op: "endTouch" }
  | { readonly op: "advanceTime"; readonly deltaMs: 400 | 800 | 1600 | 60_000 }
  | { readonly op: "sseReorder"; readonly reverse: boolean }
  | { readonly op: "needsInputArrives"; readonly sessionId: (typeof SESSION_IDS)[number] }
  | { readonly op: "snoozeRow"; readonly sessionId: (typeof SESSION_IDS)[number] }
  | { readonly op: "undoTriage" }

export interface ShiftGuardReply {
  readonly op: ShiftGuardAction["op"]
  readonly lockedBefore: boolean
  readonly lockedAfter: boolean
  readonly orderBefore: ReadonlyArray<string>
  readonly orderAfter: ReadonlyArray<string>
  readonly needsInputIndex: number
  readonly snoozedAfterTick: ReadonlyArray<string>
  readonly wokeOnNeedsInput: boolean
  readonly pendingBeforeFlush: boolean
}

export interface ShiftGuardSnapshot {
  readonly nowMs: number
  readonly locked: boolean
  readonly displayedOrder: ReadonlyArray<string>
  readonly hasPendingReorder: boolean
  readonly needsInputIds: ReadonlyArray<string>
  readonly snoozedIds: ReadonlyArray<string>
  readonly undoAvailable: boolean
}

interface ShiftGuardHarness {
  readonly buggy: boolean
  readonly guard: ShiftGuard
  nowMs: number
  rows: Array<InboxRowTelemetry>
  displayedOrder: Array<string>
  undoState: ReturnType<typeof applyTriageAction>["undoState"]
  apply(action: ShiftGuardAction): ShiftGuardReply
  snapshot(): ShiftGuardSnapshot
}

function makeInitialRows(): Array<InboxRowTelemetry> {
  return SESSION_IDS.map((id, i) => ({
    hostId: "h1",
    hostName: "Mac",
    sessionId: id,
    title: `Thread ${i + 1}`,
    status: "running" as const,
    model: "google/gemini-4-neon",
    cwd: "/repo",
    updatedAt: "2026-12-23T12:00:00Z",
    turns: 1 + i,
    latestSeq: 10 + i,
    pendingApprovals: [],
    triageState: "active" as const
  }))
}

function openHarness(buggy: boolean): ShiftGuardHarness {
  const guard = new ShiftGuard(SHIFT_GUARD_COOLDOWN_MS)
  const initial = makeInitialRows()
  const harness: ShiftGuardHarness = {
    buggy,
    guard,
    nowMs: BASE_TIME_MS,
    rows: initial,
    displayedOrder: guard.orderRows(initial, BASE_TIME_MS).map(rowStableKey),
    undoState: null,
    apply(action) {
      const lockedBefore = guard.isLocked(harness.nowMs)
      const orderBefore = [...harness.displayedOrder]
      const pendingBeforeFlush = guard.hasPendingReorder()
      let needsInputIndex = -1
      let wokeOnNeedsInput = false

      if (action.op === "beginTouch") {
        guard.beginInteraction(harness.nowMs)
      } else if (action.op === "endTouch") {
        guard.endInteraction(harness.nowMs)
      } else if (action.op === "advanceTime") {
        harness.nowMs += action.deltaMs
        const wakeRes = applySnoozeAutoWake(harness.rows, harness.nowMs)
        harness.rows = [...wakeRes.rows]
        if (guard.flushIfReady(harness.nowMs)) {
          harness.displayedOrder = guard.orderRows(harness.rows, harness.nowMs).map(rowStableKey)
        }
      } else if (action.op === "sseReorder") {
        const nextRows = action.reverse ? [...harness.rows].reverse() : [...harness.rows]
        harness.rows = nextRows
        if (harness.buggy && lockedBefore) {
          // Harness-only planted bug: ignores ShiftGuard lock and jumps rows immediately.
          harness.displayedOrder = nextRows.map(rowStableKey)
        } else {
          harness.displayedOrder = guard.orderRows(nextRows, harness.nowMs).map(rowStableKey)
        }
      } else if (action.op === "needsInputArrives") {
        const wasSnoozed = harness.rows.some(
          (r) => r.sessionId === action.sessionId && r.triageState === "snoozed"
        )
        harness.rows = harness.rows.map((r) =>
          r.sessionId === action.sessionId
            ? {
                ...r,
                status: "waiting_approval" as const,
                pendingApprovals: [{ approvalId: `ap-${action.sessionId}`, summary: "Run test" }]
              }
            : r
        )
        const wakeRes = applySnoozeAutoWake(harness.rows, harness.nowMs)
        harness.rows = [...wakeRes.rows]
        wokeOnNeedsInput =
          wasSnoozed &&
          wakeRes.wokeKeys.includes(`h1:${action.sessionId}`)
        harness.displayedOrder = guard.orderRows(harness.rows, harness.nowMs).map(rowStableKey)
        needsInputIndex = harness.displayedOrder.indexOf(`h1:${action.sessionId}`)
      } else if (action.op === "snoozeRow") {
        const res = applyTriageAction(
          harness.rows,
          `h1:${action.sessionId}`,
          "snooze",
          harness.nowMs,
          30_000
        )
        harness.rows = [...res.rows]
        harness.undoState = res.undoState
        harness.displayedOrder = guard.orderRows(harness.rows, harness.nowMs).map(rowStableKey)
      } else if (action.op === "undoTriage") {
        harness.rows = [...undoLastTriage(harness.rows, harness.undoState)]
        harness.undoState = null
        harness.displayedOrder = guard.orderRows(harness.rows, harness.nowMs).map(rowStableKey)
      }

      const lockedAfter = guard.isLocked(harness.nowMs)
      const snoozedAfterTick = harness.rows
        .filter((r) => r.triageState === "snoozed")
        .map((r) => r.sessionId)

      return {
        op: action.op,
        lockedBefore,
        lockedAfter,
        orderBefore,
        orderAfter: [...harness.displayedOrder],
        needsInputIndex,
        snoozedAfterTick,
        wokeOnNeedsInput,
        pendingBeforeFlush
      }
    },
    snapshot() {
      const shelves = partitionInboxShelves(harness.rows, [], { nowMs: harness.nowMs })
      const needsInputShelf = shelves.find((s) => s.id === "needs_input")
      const snoozedShelf = shelves.find((s) => s.id === "snoozed")
      return {
        nowMs: harness.nowMs,
        locked: guard.isLocked(harness.nowMs),
        displayedOrder: [...harness.displayedOrder],
        hasPendingReorder: guard.hasPendingReorder(),
        needsInputIds: needsInputShelf ? needsInputShelf.rows.map((r) => r.sessionId) : [],
        snoozedIds: snoozedShelf ? snoozedShelf.rows.map((r) => r.sessionId) : [],
        undoAvailable: harness.undoState !== null
      }
    }
  }
  return harness
}

const shiftGuardHost = host<ShiftGuardHarness, ShiftGuardAction, ShiftGuardReply, ShiftGuardSnapshot>({
  open: (ctx) => openHarness(ctx.bug === BUG_ID),
  act: (h, a) => h.apply(a),
  observe: (h) => h.snapshot()
})

interface ModelState {
  sawUndo: boolean
}

export default test<ShiftGuardAction, ModelState, { guard: typeof shiftGuardHost }>({
  id: "inbox-shift-guard",
  bug: BUG_ID,
  maxSteps: 14,
  hosts: { guard: shiftGuardHost },
  state: () => ({ sawUndo: false }),
  choices(w): Choice<ShiftGuardAction>[] {
    const snap = w.snapshots.guard
    const actions: Choice<ShiftGuardAction>[] = [
      choice({ op: "beginTouch" }),
      choice({ op: "endTouch" }),
      choice({ op: "advanceTime", deltaMs: 400 }),
      choice({ op: "advanceTime", deltaMs: 800 }),
      choice({ op: "advanceTime", deltaMs: 1600 }),
      choice({ op: "advanceTime", deltaMs: 60_000 }),
      choice({ op: "sseReorder", reverse: true }),
      choice({ op: "needsInputArrives", sessionId: "s4" }),
      choice({ op: "snoozeRow", sessionId: "s2" })
    ]
    if (snap.undoAvailable) {
      actions.push(choice({ op: "undoTriage" }))
    }
    return actions
  },
  act(w, a) {
    w.hosts.guard.send(a)
  },
  reply(w, sent, rawReply) {
    const action = sent.action
    const reply = rawReply as ShiftGuardReply
    if (action.op === "sseReorder" && reply.lockedBefore) {
      assert(
        reply.orderBefore.length === reply.orderAfter.length &&
          reply.orderBefore.every((k, i) => k === reply.orderAfter[i]),
        "shift-guard-no-reorder-while-locked",
        `reordered while locked: ${reply.orderBefore.join(",")} -> ${reply.orderAfter.join(",")}`
      )
    }

    if (action.op === "needsInputArrives") {
      assert(
        reply.needsInputIndex === 0,
        "needs-input-surfaces-immediately",
        `expected index 0, got ${reply.needsInputIndex}`
      )
      assert(
        !reply.snoozedAfterTick.includes(action.sessionId),
        "needs-input-wakes-snoozed-row",
        `session ${action.sessionId} remained snoozed after Needs input`
      )
    }

    if (action.op === "advanceTime" && action.deltaMs === 60_000) {
      expect(reply.snoozedAfterTick.length, "snooze-timer-auto-wakes-all").toEqual(0)
    }

    if (action.op === "undoTriage") {
      w.state.sawUndo = true
    }
  },
  check(w) {
    const snap = w.snapshots.guard
    expect(snap.displayedOrder.length, "displayed-order-count-preserved").toEqual(SESSION_IDS.length)
  }
})
