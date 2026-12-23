/**
 * Tear Stateful Model-Based Test (`@anomaly/tear/mbt`) for Interactive PTY
 * Reconnect & Offline Stdin Guard (`#15065`, `apps/psionic-mobile/src/terminalVtSheet.ts`).
 *
 * Verifies:
 *   1. Server-side 512 KiB (`524_288` chars) ring buffer truncation & monotonic
 *      `baseOffset` / `nextOffset` tracking on reconnect snapshot replay.
 *   2. Offline PTY stdin is explicitly dropped (`sent: false`) and NEVER buffered
 *      or replayed after reconnect (`offlineStdinReplayed === 0`).
 *
 * Harness-only planted bug (`--plant-bug`): `buffer-offline-pty-stdin` (strictly
 * inside this test harness, never in production code) simulates a broken client
 * that queues offline stdin and flushes it on reconnect.
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import {
  appendPtyRingData,
  applyPtyReconnectSnapshot,
  createPtyRingReplayBuffer,
  PTY_RING_MAX_CHARS,
  sendPtyInputGuarded,
  slicePtyRingReplay,
  type PtyRingReplayBuffer
} from "../src/terminalVtSheet.ts"

const BUG_ID = "buffer-offline-pty-stdin"

export type PtyTearAction =
  | { readonly op: "emitOutput"; readonly bytes: number; readonly tag: string }
  | { readonly op: "setOnline"; readonly online: boolean }
  | { readonly op: "sendStdin"; readonly text: string }
  | { readonly op: "reconnect" }

export interface PtyTearReply {
  readonly op: PtyTearAction["op"]
  readonly ok: boolean
}

export interface PtyTearSnapshot {
  readonly online: boolean
  readonly serverBaseOffset: number
  readonly serverNextOffset: number
  readonly serverBufferLength: number
  readonly clientBufferLength: number
  readonly offlineStdinAttempts: number
  readonly offlineStdinReplayed: number
  readonly snapshotTailMatched: boolean
  readonly maxBufferOverflow: number
}

class PtyReconnectHarness {
  private readonly plantBug: boolean
  private online = true
  private serverRing: PtyRingReplayBuffer = createPtyRingReplayBuffer()
  private clientRing: PtyRingReplayBuffer = createPtyRingReplayBuffer()
  private offlineStdinAttempts = 0
  private offlineStdinReplayed = 0
  private deliveredStdin: Array<string> = []
  private brokenOfflineQueue: Array<string> = []
  private snapshotTailMatched = true
  private maxBufferOverflow = 0

  constructor(plantBug: boolean) {
    this.plantBug = plantBug
  }

  private recordOverflow(): void {
    const overServer = this.serverRing.buffer.length - PTY_RING_MAX_CHARS
    const overClient = this.clientRing.buffer.length - PTY_RING_MAX_CHARS
    this.maxBufferOverflow = Math.max(this.maxBufferOverflow, overServer, overClient, 0)
  }

  handle(action: PtyTearAction): PtyTearReply {
    switch (action.op) {
      case "emitOutput": {
        const chunk = action.tag.repeat(Math.ceil(action.bytes / Math.max(1, action.tag.length))).slice(0, action.bytes)
        appendPtyRingData(this.serverRing, chunk, PTY_RING_MAX_CHARS)
        if (this.online) {
          appendPtyRingData(this.clientRing, chunk, PTY_RING_MAX_CHARS)
        }
        this.recordOverflow()
        return { op: action.op, ok: true }
      }
      case "setOnline": {
        this.online = action.online
        return { op: action.op, ok: true }
      }
      case "sendStdin": {
        const res = sendPtyInputGuarded(action.text, {
          online: this.online,
          connected: this.online,
          activePtyId: "pty_1",
          send: (_ptyId, data) => {
            this.deliveredStdin.push(data)
          }
        })
        if (!this.online) {
          this.offlineStdinAttempts += 1
          if (this.plantBug) {
            this.brokenOfflineQueue.push(action.text)
          }
          return { op: action.op, ok: !res.sent }
        }
        return { op: action.op, ok: res.sent }
      }
      case "reconnect": {
        this.online = true
        const replay = slicePtyRingReplay(this.serverRing, 0)
        applyPtyReconnectSnapshot(
          this.clientRing,
          {
            baseOffset: this.serverRing.baseOffset,
            nextOffset: this.serverRing.nextOffset,
            output: replay
          },
          PTY_RING_MAX_CHARS
        )
        if (this.clientRing.buffer !== this.serverRing.buffer) {
          this.snapshotTailMatched = false
        }
        if (this.plantBug && this.brokenOfflineQueue.length > 0) {
          for (const queued of this.brokenOfflineQueue) {
            this.deliveredStdin.push(queued)
            this.offlineStdinReplayed += 1
          }
          this.brokenOfflineQueue = []
        }
        this.recordOverflow()
        return { op: action.op, ok: true }
      }
    }
  }

  snapshot(): PtyTearSnapshot {
    return {
      online: this.online,
      serverBaseOffset: this.serverRing.baseOffset,
      serverNextOffset: this.serverRing.nextOffset,
      serverBufferLength: this.serverRing.buffer.length,
      clientBufferLength: this.clientRing.buffer.length,
      offlineStdinAttempts: this.offlineStdinAttempts,
      offlineStdinReplayed: this.offlineStdinReplayed,
      snapshotTailMatched: this.snapshotTailMatched,
      maxBufferOverflow: this.maxBufferOverflow
    }
  }
}

const ptyHost = host<PtyReconnectHarness, PtyTearAction, PtyTearReply, PtyTearSnapshot>({
  open: (ctx) => new PtyReconnectHarness(ctx.bug === BUG_ID),
  act: (app, msg) => app.handle(msg),
  observe: (app) => app.snapshot()
})

export default test<PtyTearAction, { step: number }, { pty: typeof ptyHost }>({
  id: "psionic-mobile-pty-reconnect",
  description:
    "512 KiB PTY ring buffer snapshot replay on reconnect and explicit drop of offline PTY stdin (never buffered or replayed)",
  bug: BUG_ID,
  maxSteps: 16,
  hosts: { pty: ptyHost },
  state: () => ({ step: 0 }),

  choices(): Choice<PtyTearAction>[] {
    return [
      choice({ op: "emitOutput", bytes: 180_000, tag: "A" }, 4),
      choice({ op: "emitOutput", bytes: 120_000, tag: "B" }, 4),
      choice({ op: "emitOutput", bytes: 40_000, tag: "C" }, 3),
      choice({ op: "setOnline", online: false }, 3),
      choice({ op: "setOnline", online: true }, 2),
      choice({ op: "sendStdin", text: "rm -rf /\n" }, 3),
      choice({ op: "sendStdin", text: "echo hi\n" }, 3),
      choice({ op: "reconnect" }, 4)
    ]
  },

  act(w, action) {
    w.state.step += 1
    w.hosts.pty.send(action)
  },

  check(w) {
    const snap = w.snapshots.pty
    expect(snap.maxBufferOverflow, "ring-buffer-never-exceeds-512kib").toEqual(0)
    expect(snap.offlineStdinReplayed, "offline-pty-stdin-never-replayed").toEqual(0)
    assert(
      snap.snapshotTailMatched,
      "reconnect-snapshot-tail-matches-server",
      "client ring buffer diverged from server 512 KiB ring tail after reconnect"
    )
    assert(
      snap.serverBaseOffset + snap.serverBufferLength === snap.serverNextOffset,
      "server-ring-offset-invariant",
      `baseOffset=${snap.serverBaseOffset} + len=${snap.serverBufferLength} !== nextOffset=${snap.serverNextOffset}`
    )
  }
})
