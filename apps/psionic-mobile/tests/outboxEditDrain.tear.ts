/**
 * Tear Effect 4 Stateful & Concurrent Model-Based Test (`@anomaly/tear/mbt` +
 * `EffectHostScheduler`, `concurrency: 2`) for `PromptOutboxQueue` edit-vs-drain
 * concurrency (`#15067`) and offline atomic New Thread deterministic worktreeName
 * retry idempotency (`#15063`).
 *
 * Harness-only planted bug (`--plant-bug`): `double-send-on-edit-race` (strictly
 * inside this test harness, never in shipped code) omits `pullForEdit` when
 * editing a queued prompt, allowing both the original and edited copy to send.
 */
import type { MobilePickedAttachment } from "@openagentsinc/shared/mobile-bridge.ts"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import * as Effect from "effect/Effect"
import {
  PromptOutboxQueue,
  type OutboxPromptItem
} from "../src/outboxAndBatcher.ts"

const BUG_ID = "double-send-on-edit-race"
const HOST_ID = "host_local"
const SESSION_ID = "ses_work_1"
const NEW_THREAD_ID = "ses_offline_new_1"
const DETERMINISTIC_WT = "wt-mobile-feature-a1b2"
const BASE_BRANCH = "main"

export type OutboxModelAction =
  | { readonly op: "enqueueRegular"; readonly seq: number; readonly withAttachment: boolean }
  | { readonly op: "enqueueOfflineNewThread"; readonly retry: boolean }
  | { readonly op: "drain"; readonly networkOnline: boolean }
  | { readonly op: "editFirst"; readonly suffix: string }
  | { readonly op: "steerFirst" }
  | { readonly op: "removeFirst" }
  | { readonly op: "reverseOrder" }

export interface OutboxModelReply {
  readonly op: OutboxModelAction["op"]
  readonly queueSize: number
}

export interface OutboxModelSnapshot {
  readonly queueSize: number
  readonly deliveredCount: number
  readonly doubleDeliveredIds: ReadonlyArray<string>
  readonly droppedAttachmentsCount: number
  readonly mismatchedWorktreeNames: number
  readonly steeredAfterDeliverCount: number
  readonly deliveredWhileEditedCount: number
}

interface OutboxModelState {
  step: number
}

function makeAttachment(id: string): MobilePickedAttachment {
  return {
    id,
    fileName: `${id}.png`,
    mediaType: "image/png",
    byteLength: 128,
    base64Data: "iVBORw0KGgo="
  }
}

class OutboxEditDrainHarness {
  readonly sched: EffectHostScheduler
  private readonly plantBug: boolean
  private readonly queue: PromptOutboxQueue
  private networkOnline = false
  private nowMs = 1_700_000_000_000
  private readonly deliveredById = new Map<string, number>()
  private readonly deliveredWorktrees = new Set<string>()
  private readonly steeredIds = new Set<string>()
  private readonly editedRemovedIds = new Set<string>()
  private readonly expectedAttachmentsById = new Map<string, number>()
  private droppedAttachmentsCount = 0
  private steeredAfterDeliverCount = 0
  private deliveredWhileEditedCount = 0
  private nextEditCounter = 0

  constructor(seed: bigint, plantBug: boolean) {
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 4
    })
    this.plantBug = plantBug
    this.queue = new PromptOutboxQueue(
      async (item: OutboxPromptItem): Promise<boolean> => {
        if (!this.networkOnline) return false
        if (this.queue.isCancelled(item.clientMessageId)) return false
        if (item.isNewSession) {
          if (item.worktreeName) {
            this.deliveredWorktrees.add(item.worktreeName)
          }
        }
        const expectedAttach = this.expectedAttachmentsById.get(item.clientMessageId) ?? 0
        if (item.attachments.length < expectedAttach) {
          this.droppedAttachmentsCount += 1
        }
        return true
      },
      undefined,
      (delivered: OutboxPromptItem) => {
        const count = (this.deliveredById.get(delivered.clientMessageId) ?? 0) + 1
        this.deliveredById.set(delivered.clientMessageId, count)
        if (this.steeredIds.has(delivered.clientMessageId)) {
          this.steeredAfterDeliverCount += 1
        }
        if (this.editedRemovedIds.has(delivered.clientMessageId)) {
          this.deliveredWhileEditedCount += 1
        }
      }
    )
  }

  init(): Promise<this> {
    return Promise.resolve(this)
  }

  dispose(): void {
    this.queue.dispose()
  }

  observe(): OutboxModelSnapshot {
    const doubleDeliveredIds: Array<string> = []
    for (const [id, count] of this.deliveredById.entries()) {
      if (count > 1) doubleDeliveredIds.push(id)
    }
    let mismatchedWorktreeNames = 0
    for (const wt of this.deliveredWorktrees) {
      if (wt !== DETERMINISTIC_WT) mismatchedWorktreeNames += 1
    }
    return {
      queueSize: this.queue.size(),
      deliveredCount: this.deliveredById.size,
      doubleDeliveredIds,
      droppedAttachmentsCount: this.droppedAttachmentsCount,
      mismatchedWorktreeNames,
      steeredAfterDeliverCount: this.steeredAfterDeliverCount,
      deliveredWhileEditedCount: this.deliveredWhileEditedCount
    }
  }

  act(action: OutboxModelAction): Promise<OutboxModelReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `outbox:${action.op}`,
        Effect.promise(async () => {
        self.nowMs += 250
        switch (action.op) {
          case "enqueueRegular": {
            const id = `msg_reg_${action.seq}`
            const attachments = action.withAttachment ? [makeAttachment(`att_${action.seq}`)] : []
            if (!self.expectedAttachmentsById.has(id)) {
              self.expectedAttachmentsById.set(id, attachments.length)
            }
            self.queue.enqueue({
              clientMessageId: id,
              hostId: HOST_ID,
              sessionId: SESSION_ID,
              prompt: `Prompt ${action.seq}`,
              attachments,
              permissionMode: "acceptEdits",
              reasoningEffort: "medium",
              nowMs: self.nowMs
            })
            break
          }
          case "enqueueOfflineNewThread": {
            const id = "msg_offline_new_thread"
            const attachments = [makeAttachment("att_new_thread")]
            if (!self.expectedAttachmentsById.has(id)) {
              self.expectedAttachmentsById.set(id, attachments.length)
            }
            self.queue.enqueue({
              clientMessageId: id,
              hostId: HOST_ID,
              sessionId: NEW_THREAD_ID,
              prompt: action.retry ? "Create feature branch" : "Create feature branch",
              attachments,
              isNewSession: true,
              sessionTitle: "Feature branch",
              useWorktree: true,
              baseBranch: BASE_BRANCH,
              worktreeName: DETERMINISTIC_WT,
              permissionMode: "ask",
              reasoningEffort: "high",
              nowMs: self.nowMs
            })
            break
          }
          case "drain": {
            self.networkOnline = action.networkOnline
            await self.queue.flushNow(self.nowMs)
            break
          }
          case "editFirst": {
            const list = self.queue.listForSession(HOST_ID, SESSION_ID)
            const first = list[0]
            if (!first) break
            if (self.plantBug) {
              // Planted harness bug: forgets to pull/cancel original item before re-enqueuing edited copy.
              const editedId = first.clientMessageId
              self.editedRemovedIds.add(editedId)
              self.networkOnline = true
              await self.queue.flushNow(self.nowMs)
              self.queue.enqueue({
                clientMessageId: `${editedId}_edited_${++self.nextEditCounter}`,
                hostId: first.hostId,
                sessionId: first.sessionId,
                prompt: `${first.prompt} ${action.suffix}`,
                attachments: [],
                nowMs: self.nowMs
              })
              self.droppedAttachmentsCount += first.attachments.length
              break
            }
            const pulled = self.queue.pullForEdit(first.clientMessageId)
            if (!pulled) break
            self.editedRemovedIds.add(pulled.clientMessageId)
            const editedId = `${pulled.clientMessageId}_e${++self.nextEditCounter}`
            self.expectedAttachmentsById.set(editedId, pulled.attachments.length)
            self.queue.enqueue({
              clientMessageId: editedId,
              hostId: pulled.hostId,
              sessionId: pulled.sessionId,
              prompt: `${pulled.prompt} ${action.suffix}`,
              attachments: pulled.attachments,
              ...(pulled.worktreeName !== undefined ? { worktreeName: pulled.worktreeName } : {}),
              ...(pulled.baseBranch !== undefined ? { baseBranch: pulled.baseBranch } : {}),
              ...(pulled.useWorktree !== undefined ? { useWorktree: pulled.useWorktree } : {}),
              ...(pulled.permissionMode !== undefined ? { permissionMode: pulled.permissionMode } : {}),
              ...(pulled.reasoningEffort !== undefined ? { reasoningEffort: pulled.reasoningEffort } : {}),
              nowMs: self.nowMs
            })
            break
          }
          case "steerFirst": {
            const list = self.queue.listForSession(HOST_ID, SESSION_ID)
            const first = list[0]
            if (!first) break
            if (self.queue.markSteered(first.clientMessageId)) {
              self.steeredIds.add(first.clientMessageId)
            }
            break
          }
          case "removeFirst": {
            const list = self.queue.listForSession(HOST_ID, SESSION_ID)
            const first = list[0]
            if (!first) break
            self.queue.remove(first.clientMessageId)
            break
          }
          case "reverseOrder": {
            const list = self.queue.listForSession(HOST_ID, SESSION_ID)
            if (list.length >= 2) {
              self.queue.reorder([...list].reverse().map((item) => item.clientMessageId))
            }
            break
          }
        }
        return {
          op: action.op,
          queueSize: self.queue.size()
        }
      })
      )
    )
  }
}

const outboxHost = host<OutboxEditDrainHarness, OutboxModelAction, OutboxModelReply, OutboxModelSnapshot>({
  open: (ctx) => new OutboxEditDrainHarness(ctx.seed, ctx.bug === BUG_ID).init(),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  close: (app) => {
    app.dispose()
  },
  scheduler: (app) => app.sched
})

export default test<OutboxModelAction, OutboxModelState, { outbox: typeof outboxHost }>({
  id: "psionic-mobile-outbox-edit-drain",
  description:
    "PromptOutboxQueue edit-vs-drain concurrency (no double-send, attachments preserved) and offline New Thread deterministic worktreeName retry",
  bug: BUG_ID,
  maxSteps: 16,
  concurrency: 2,
  hosts: { outbox: outboxHost },

  state: () => ({ step: 0 }),

  choices(): Choice<OutboxModelAction>[] {
    return [
      choice({ op: "enqueueRegular", seq: 1, withAttachment: true }, 3),
      choice({ op: "enqueueRegular", seq: 2, withAttachment: false }, 2),
      choice({ op: "enqueueOfflineNewThread", retry: false }, 2),
      choice({ op: "enqueueOfflineNewThread", retry: true }, 2),
      choice({ op: "drain", networkOnline: false }, 2),
      choice({ op: "drain", networkOnline: true }, 4),
      choice({ op: "editFirst", suffix: "(edited)" }, 4),
      choice({ op: "steerFirst" }, 2),
      choice({ op: "removeFirst" }, 2),
      choice({ op: "reverseOrder" }, 2)
    ]
  },

  act(w, action) {
    w.state.step += 1
    w.hosts.outbox.send(action)
  },

  check(w) {
    const snap = w.snapshots.outbox
    expect(snap.doubleDeliveredIds, "no-double-delivered-client-message-ids").toEqual([])
    expect(snap.droppedAttachmentsCount, "zero-dropped-attachments-on-edit-or-drain").toEqual(0)
    expect(snap.mismatchedWorktreeNames, "deterministic-worktree-name-on-retry").toEqual(0)
    assert(
      snap.deliveredWhileEditedCount === 0,
      "pulled-for-edit-item-never-delivered",
      `delivered ${snap.deliveredWhileEditedCount} item(s) after pullForEdit`
    )
    assert(
      snap.steeredAfterDeliverCount === 0,
      "steered-item-never-double-delivered-by-drain",
      `delivered ${snap.steeredAfterDeliverCount} item(s) after markSteered`
    )
  }
})
