/**
 * Tear Model-Based Test (`@anomaly/tear/mbt`) for `@openagentsinc/voice` `GeminiLiveVoiceSession`.
 *
 * Drives the real `GeminiLiveVoiceSession` over a deterministic in-memory `VoiceWebSocketLike`
 * transport across connect/setup, text turns, server audio chunks, tool calls, tool-call
 * cancellation, barge-in interrupts, and disconnect/reconnect cycles.
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import {
  GeminiLiveVoiceSession,
  type VoiceWebSocketLike
} from "../src/client.ts"
import type { AudioInputAdapter, AudioOutputAdapter } from "../src/audio.ts"

export type VoiceClientAction =
  | { readonly op: "connect" }
  | { readonly op: "sendText"; readonly text: string }
  | { readonly op: "serverAudio"; readonly seq: number }
  | { readonly op: "serverToolCall"; readonly id: string; readonly cancelImmediate: boolean }
  | { readonly op: "serverInterrupt" }
  | { readonly op: "serverTurnComplete" }
  | { readonly op: "disconnect" }

export interface VoiceClientReply {
  readonly op: VoiceClientAction["op"]
  readonly ok: boolean
  readonly status: string
}

export interface VoiceClientSnapshot {
  readonly status: string
  readonly openSockets: number
  readonly maxOpenSockets: number
  readonly playbackInterruptedCount: number
  readonly audioChunksPlayed: number
  readonly toolResponsesSent: number
  readonly transcriptCount: number
}

interface VoiceClientRef {
  seq: number
}

class FakeVoiceSocket implements VoiceWebSocketLike {
  readyState = 0
  readonly sent: string[] = []
  private readonly listeners = new Map<string, Set<(ev: unknown) => void>>()
  private readonly onCloseHook: () => void

  constructor(onCloseHook: () => void) {
    this.onCloseHook = onCloseHook
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(listener)
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  emit(type: string, event: unknown): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(event)
    }
  }

  openNow(): void {
    this.readyState = 1
    this.emit("open", {})
  }

  send(data: string): void {
    this.sent.push(data)
    try {
      const parsed = JSON.parse(data) as Record<string, unknown>
      if (parsed["setup"] !== undefined) {
        queueMicrotask(() => {
          if (this.readyState === 1) {
            this.emit("message", { data: JSON.stringify({ setupComplete: {} }) })
          }
        })
      }
    } catch {
      // ignore non-json
    }
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onCloseHook()
    this.emit("close", { code, reason })
  }
}

class VoiceClientHarness {
  private readonly skipDisconnectClose: boolean
  private session!: GeminiLiveVoiceSession
  private activeSocket: FakeVoiceSocket | null = null
  private openSockets = 0
  private maxOpenSockets = 0
  private playbackInterruptedCount = 0
  private audioChunksPlayed = 0
  private toolResponsesSent = 0
  private clockMs = 1_700_000_000_000

  constructor(skipDisconnectClose: boolean) {
    this.skipDisconnectClose = skipDisconnectClose
  }

  open(): void {
    const noopInput: AudioInputAdapter = {
      start: async () => {},
      setMuted: () => {},
      stop: async () => {}
    }
    const trackingOutput: AudioOutputAdapter = {
      enqueuePcm16Base64: () => {
        this.audioChunksPlayed += 1
      },
      flush: () => {
        this.playbackInterruptedCount += 1
      },
      close: async () => {}
    }

    this.session = new GeminiLiveVoiceSession({
      enableMic: false,
      audioInput: noopInput,
      audioOutput: trackingOutput,
      nowMs: () => {
        this.clockMs += 10
        return this.clockMs
      },
      createWebSocket: () => {
        this.openSockets += 1
        if (this.openSockets > this.maxOpenSockets) {
          this.maxOpenSockets = this.openSockets
        }
        const sock = new FakeVoiceSocket(() => {
          if (!this.skipDisconnectClose) {
            this.openSockets = Math.max(0, this.openSockets - 1)
          }
          if (this.activeSocket === sock) {
            this.activeSocket = null
          }
        })
        this.activeSocket = sock
        queueMicrotask(() => sock.openNow())
        return sock
      },
      onToolCall: async (call, signal) => {
        await Promise.resolve()
        if (signal.aborted) {
          return { id: call.id, name: call.name, response: { cancelled: true } }
        }
        return { id: call.id, name: call.name, response: { ok: true, id: call.id } }
      }
    })
  }

  async act(action: VoiceClientAction): Promise<VoiceClientReply> {
    switch (action.op) {
      case "connect": {
        await this.session.connect({ authToken: "auth_tokens/tear_ephemeral" })
        return { op: "connect", ok: true, status: this.session.getSnapshot().status }
      }
      case "sendText": {
        const ok = this.session.sendText(action.text)
        return { op: "sendText", ok, status: this.session.getSnapshot().status }
      }
      case "serverAudio": {
        if (this.activeSocket && this.activeSocket.readyState === 1) {
          this.activeSocket.emit("message", {
            data: JSON.stringify({
              serverContent: {
                modelTurn: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: "audio/pcm;rate=24000",
                        data: "AAAA"
                      }
                    }
                  ]
                }
              }
            })
          })
        }
        await Promise.resolve()
        return { op: "serverAudio", ok: true, status: this.session.getSnapshot().status }
      }
      case "serverToolCall": {
        if (this.activeSocket && this.activeSocket.readyState === 1) {
          const beforeCount = this.activeSocket.sent.length
          this.activeSocket.emit("message", {
            data: JSON.stringify({
              toolCall: {
                functionCalls: [{ id: action.id, name: "ping", args: {} }]
              }
            })
          })
          if (action.cancelImmediate) {
            this.activeSocket.emit("message", {
              data: JSON.stringify({
                toolCallCancellation: { ids: [action.id] }
              })
            })
          }
          await Promise.resolve()
          await Promise.resolve()
          for (const raw of this.activeSocket.sent.slice(beforeCount)) {
            if (raw.includes("toolResponse")) {
              this.toolResponsesSent += 1
            }
          }
        }
        return { op: "serverToolCall", ok: true, status: this.session.getSnapshot().status }
      }
      case "serverInterrupt": {
        if (this.activeSocket && this.activeSocket.readyState === 1) {
          this.activeSocket.emit("message", {
            data: JSON.stringify({ serverContent: { interrupted: true } })
          })
        }
        await Promise.resolve()
        return { op: "serverInterrupt", ok: true, status: this.session.getSnapshot().status }
      }
      case "serverTurnComplete": {
        if (this.activeSocket && this.activeSocket.readyState === 1) {
          this.activeSocket.emit("message", {
            data: JSON.stringify({ serverContent: { turnComplete: true } })
          })
        }
        await Promise.resolve()
        return { op: "serverTurnComplete", ok: true, status: this.session.getSnapshot().status }
      }
      case "disconnect": {
        await this.session.disconnect()
        return { op: "disconnect", ok: true, status: this.session.getSnapshot().status }
      }
    }
  }

  observe(): VoiceClientSnapshot {
    const snap = this.session.getSnapshot()
    return {
      status: snap.status,
      openSockets: this.openSockets,
      maxOpenSockets: this.maxOpenSockets,
      playbackInterruptedCount: this.playbackInterruptedCount,
      audioChunksPlayed: this.audioChunksPlayed,
      toolResponsesSent: this.toolResponsesSent,
      transcriptCount: snap.transcripts.length
    }
  }

  async close(): Promise<void> {
    await this.session.disconnect()
  }
}

const voiceClientHost = host<
  VoiceClientHarness,
  VoiceClientAction,
  VoiceClientReply,
  VoiceClientSnapshot
>({
  open: (ctx) => {
    const h = new VoiceClientHarness(ctx.bug === "leak-socket-on-disconnect")
    h.open()
    return h
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  close: (app) => app.close()
})

export default test<VoiceClientAction, VoiceClientRef, { client: typeof voiceClientHost }>({
  id: "voice-client-lifecycle",
  description:
    "GeminiLiveVoiceSession connect, text/audio turns, tool call/cancel, barge-in interrupt, and clean disconnect",
  bug: "leak-socket-on-disconnect",
  maxSteps: 14,
  hosts: { client: voiceClientHost },

  state: () => ({ seq: 1 }),

  choices(w): Choice<VoiceClientAction>[] {
    const seq = w.state.seq
    const snap = w.snapshots.client
    const connected = snap.status !== "idle" && snap.status !== "error"
    return [
      choice({ op: "connect" }, connected ? 1 : 5),
      choice({ op: "sendText", text: `hello ${seq}` }, connected ? 3 : 1),
      choice({ op: "serverAudio", seq }, connected ? 3 : 1),
      choice({ op: "serverToolCall", id: `tc_${seq}`, cancelImmediate: false }, connected ? 2 : 1),
      choice({ op: "serverToolCall", id: `tc_${seq}`, cancelImmediate: true }, connected ? 2 : 1),
      choice({ op: "serverInterrupt" }, connected ? 2 : 1),
      choice({ op: "serverTurnComplete" }, connected ? 2 : 1),
      choice({ op: "disconnect" }, connected ? 4 : 1)
    ]
  },

  act(w, action) {
    w.state.seq += 1
    w.hosts.client.send(action)
  },

  reply(_w, sent, rawReply) {
    const rep = rawReply as VoiceClientReply
    if (sent.action.op === "disconnect") {
      expect(rep.status, "disconnect-returns-to-idle").toEqual("idle")
    }
  },

  check(w) {
    const snap = w.snapshots.client
    assert(
      snap.maxOpenSockets <= 1,
      "single-active-websocket",
      `observed ${snap.maxOpenSockets} concurrent WebSockets`
    )
    if (snap.status === "idle") {
      expect(snap.openSockets, "idle-zero-open-sockets").toEqual(0)
    }
  }
})
