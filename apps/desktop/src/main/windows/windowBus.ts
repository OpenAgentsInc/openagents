// Firm reason: 6 (Electron main multi-window renderer broadcast bus, MessageChannelMain 16ms coalesced stream port with credit backpressure, sender-scoped RPC/ACK replies, and single-flight Git review status publisher #14325/#14948).
import * as electronNs from "electron"
import type { BrowserWindow } from "electron"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  DEFAULT_STREAM_COALESCE_MS,
  DEFAULT_STREAM_HIGH_WATER_MARK,
  DEFAULT_STREAM_LOW_WATER_MARK,
  OA_IPC,
  validateDesktopStreamControlMessage,
  type DesktopStreamFrame
} from "../../shared/ipc.ts"
import type { DesktopRuntime } from "../desktopRuntime.ts"
import { getGitReviewSnapshot, type GitReviewSnapshot } from "../ide/git.ts"
import { isSmokeExitEnabled } from "../smoke/smokeEnv.ts"
import { getEarlyWindow } from "./early.ts"
import type { DesktopWindowRegistry } from "./registry.ts"
import type { IpcMessageSenderLike } from "./scheme.ts"

export interface DesktopMessagePortLike {
  readonly postMessage: (message: unknown, transfer?: ReadonlyArray<unknown>) => void
  readonly on?: ((event: "message" | "close", listener: (arg: unknown) => void) => unknown) | undefined
  readonly removeAllListeners?: (() => unknown) | undefined
  readonly start?: (() => void) | undefined
  readonly close?: (() => void) | undefined
  readonly unref?: (() => void) | undefined
}

export interface DesktopMessageChannelPair {
  readonly port1: DesktopMessagePortLike
  readonly port2: DesktopMessagePortLike
}

export interface DesktopStreamPortStats {
  readonly streamId: string
  readonly ready: boolean
  readonly paused: boolean
  readonly sentFrames: number
  readonly ackedSeq: number
  readonly inFlight: number
  readonly queuedFrames: number
  readonly pauseCount: number
  readonly resumeCount: number
}

function unwrapPortMessage(raw: unknown): unknown {
  if (raw && typeof raw === "object" && "data" in raw && !("type" in raw)) {
    return (raw as { readonly data: unknown }).data
  }
  return raw
}

function extractCoalesceKeyAndMerge(
  kind: "event" | "ide_event",
  payload: Record<string, unknown>
): {
  readonly key: string
  readonly mergeInto: (
    prev: Record<string, unknown>,
    next: Record<string, unknown>
  ) => Record<string, unknown>
} | null {
  if (kind === "event") {
    const evKind = typeof payload["kind"] === "string" ? payload["kind"] : ""
    const conv = typeof payload["conversationId"] === "string" && payload["conversationId"]
      ? payload["conversationId"]
      : "__default__"
    if ((evKind === "reply" || evKind === "text_delta" || evKind === "delta") && typeof payload["text"] === "string") {
      return {
        key: `event:${evKind}:${conv}`,
        mergeInto: (prev, next) => ({
          ...prev,
          ...next,
          text: `${String(prev["text"] ?? "")}${String(next["text"] ?? "")}`
        })
      }
    }
    if (
      (evKind === "reasoning" || evKind === "reasoning_delta" || evKind === "thinking") &&
      (typeof payload["text"] === "string" || typeof payload["reasoning"] === "string")
    ) {
      const field = typeof payload["text"] === "string" ? "text" : "reasoning"
      return {
        key: `event:${evKind}:${conv}`,
        mergeInto: (prev, next) => ({
          ...prev,
          ...next,
          [field]: `${String(prev[field] ?? "")}${String(next[field] ?? "")}`
        })
      }
    }
  }
  if (kind === "ide_event" && payload["kind"] === "psionic_daemon_event") {
    const inner = payload["event"]
    if (inner && typeof inner === "object" && !Array.isArray(inner)) {
      const evRec = inner as Record<string, unknown>
      const dataRec =
        evRec["data"] && typeof evRec["data"] === "object" && !Array.isArray(evRec["data"])
          ? (evRec["data"] as Record<string, unknown>)
          : null
      const isPartDelta =
        (evRec["type"] === "message.part.delta" ||
          (evRec["type"] === "session.log" && dataRec?.["type"] === "message.part.delta")) &&
        dataRec &&
        typeof dataRec["delta"] === "string"
      if (isPartDelta && dataRec) {
        const partId = String(dataRec["partID"] ?? dataRec["partId"] ?? "default")
        const field = String(dataRec["field"] ?? "text")
        const sessionId = String(dataRec["sessionID"] ?? dataRec["sessionId"] ?? "default")
        return {
          key: `ide:daemon_delta:${sessionId}:${partId}:${field}`,
          mergeInto: (prev, next) => {
            const prevEv = prev["event"] as Record<string, unknown>
            const prevData = prevEv["data"] as Record<string, unknown>
            const nextEv = next["event"] as Record<string, unknown>
            const nextData = nextEv["data"] as Record<string, unknown>
            return {
              ...prev,
              event: {
                ...prevEv,
                ...nextEv,
                data: {
                  ...prevData,
                  ...nextData,
                  delta: `${String(prevData["delta"] ?? "")}${String(nextData["delta"] ?? "")}`
                }
              }
            }
          }
        }
      }
    }
  }
  return null
}

export class FrameDeltaCoalescer {
  private readonly coalesceMs: number
  private readonly onFlushFrame: (
    kind: "event" | "ide_event",
    payload: Record<string, unknown>,
    coalescedCount: number
  ) => void
  private readonly buffered = new Map<
    string,
    {
      readonly kind: "event" | "ide_event"
      payload: Record<string, unknown>
      count: number
    }
  >()
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(options: {
    readonly coalesceMs?: number | undefined
    readonly onFlushFrame: (
      kind: "event" | "ide_event",
      payload: Record<string, unknown>,
      coalescedCount: number
    ) => void
  }) {
    this.coalesceMs = Math.max(0, Math.trunc(options.coalesceMs ?? DEFAULT_STREAM_COALESCE_MS))
    this.onFlushFrame = options.onFlushFrame
  }

  push(kind: "event" | "ide_event", payload: Record<string, unknown>): void {
    const spec = extractCoalesceKeyAndMerge(kind, payload)
    if (!spec || this.coalesceMs <= 0) {
      this.flushNow()
      this.onFlushFrame(kind, payload, 1)
      return
    }
    // Preserve causal order when switching delta streams (e.g. reasoning -> reply)
    if (this.buffered.size > 0 && !this.buffered.has(spec.key)) {
      this.flushNow()
    }
    const existing = this.buffered.get(spec.key)
    if (existing) {
      existing.payload = spec.mergeInto(existing.payload, payload)
      existing.count += 1
    } else {
      this.buffered.set(spec.key, { kind, payload, count: 1 })
    }
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null
        this.flushNow()
      }, this.coalesceMs)
      this.timer.unref?.()
    }
  }

  flushNow(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.buffered.size === 0) return
    const entries = [...this.buffered.values()]
    this.buffered.clear()
    for (const entry of entries) {
      this.onFlushFrame(entry.kind, entry.payload, entry.count)
    }
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.buffered.clear()
  }
}

export class DesktopStreamPortSession {
  readonly streamId: string
  private readonly port: DesktopMessagePortLike
  private readonly highWaterMark: number
  private readonly lowWaterMark: number
  private readonly maxBufferedFrames: number
  private ready: boolean
  private closed = false
  private paused = false
  private nextSeq = 1
  private ackedSeq = 0
  private pauseCount = 0
  private resumeCount = 0
  private readonly queue: Array<{
    readonly kind: "event" | "ide_event"
    payload: Record<string, unknown>
    coalescedCount: number
  }> = []

  constructor(options: {
    readonly streamId: string
    readonly port: DesktopMessagePortLike
    readonly highWaterMark?: number | undefined
    readonly lowWaterMark?: number | undefined
    readonly maxBufferedFrames?: number | undefined
    readonly autoReady?: boolean | undefined
  }) {
    this.streamId = options.streamId
    this.port = options.port
    this.highWaterMark = Math.max(2, Math.trunc(options.highWaterMark ?? DEFAULT_STREAM_HIGH_WATER_MARK))
    this.lowWaterMark = Math.max(
      1,
      Math.min(
        this.highWaterMark - 1,
        Math.trunc(options.lowWaterMark ?? Math.min(DEFAULT_STREAM_LOW_WATER_MARK, Math.floor(this.highWaterMark / 2)))
      )
    )
    this.maxBufferedFrames = Math.max(this.highWaterMark * 2, Math.trunc(options.maxBufferedFrames ?? 512))
    this.ready = options.autoReady === true

    this.port.on?.("message", (raw) => {
      this.handleControlMessage(unwrapPortMessage(raw))
    })
    this.port.on?.("close", () => {
      this.closed = true
      this.ready = false
      this.queue.length = 0
    })
    this.port.start?.()
    this.port.unref?.()
  }

  isReady(): boolean {
    return this.ready && !this.closed
  }

  isPaused(): boolean {
    return this.paused
  }

  inFlight(): number {
    return Math.max(0, this.nextSeq - 1 - this.ackedSeq)
  }

  getStats(): DesktopStreamPortStats {
    return {
      streamId: this.streamId,
      ready: this.isReady(),
      paused: this.paused,
      sentFrames: this.nextSeq - 1,
      ackedSeq: this.ackedSeq,
      inFlight: this.inFlight(),
      queuedFrames: this.queue.length,
      pauseCount: this.pauseCount,
      resumeCount: this.resumeCount
    }
  }

  handleControlMessage(raw: unknown): void {
    if (this.closed) return
    const ctrl = validateDesktopStreamControlMessage(raw)
    if (!ctrl) return
    if (ctrl.type === "ready") {
      this.ready = true
      this.drainQueue()
      return
    }
    if (ctrl.seq > this.ackedSeq) {
      this.ackedSeq = Math.min(this.nextSeq - 1, ctrl.seq)
    }
    if (this.paused && this.inFlight() <= this.lowWaterMark) {
      this.paused = false
      this.resumeCount += 1
      this.drainQueue()
    } else if (!this.paused && this.queue.length > 0 && this.inFlight() < this.highWaterMark) {
      this.drainQueue()
    }
  }

  sendOrQueue(
    kind: "event" | "ide_event",
    payload: Record<string, unknown>,
    coalescedCount = 1
  ): boolean {
    if (!this.isReady()) return false
    if (!this.paused && this.queue.length === 0 && this.inFlight() < this.highWaterMark) {
      this.transmitFrame(kind, payload, coalescedCount)
      if (this.inFlight() >= this.highWaterMark) {
        this.paused = true
        this.pauseCount += 1
      }
      return true
    }

    if (!this.paused) {
      this.paused = true
      this.pauseCount += 1
    }

    const spec = extractCoalesceKeyAndMerge(kind, payload)
    const tail = this.queue[this.queue.length - 1]
    if (spec && tail) {
      const tailSpec = extractCoalesceKeyAndMerge(tail.kind, tail.payload)
      if (tailSpec && tailSpec.key === spec.key) {
        tail.payload = spec.mergeInto(tail.payload, payload)
        tail.coalescedCount += coalescedCount
        return true
      }
    }

    if (this.queue.length >= this.maxBufferedFrames) {
      const dropIdx = this.queue.findIndex(
        (item) => extractCoalesceKeyAndMerge(item.kind, item.payload) !== null
      )
      if (dropIdx >= 0) {
        this.queue.splice(dropIdx, 1)
      } else {
        this.queue.shift()
      }
    }
    this.queue.push({ kind, payload, coalescedCount })
    return true
  }

  private transmitFrame(
    kind: "event" | "ide_event",
    payload: Record<string, unknown>,
    coalescedCount: number
  ): void {
    const seq = this.nextSeq++
    const frame: DesktopStreamFrame = {
      type: "stream_frame",
      seq,
      kind,
      payload,
      ...(coalescedCount > 1 ? { coalescedCount } : {})
    }
    try {
      this.port.postMessage(frame)
    } catch {
      this.closed = true
      this.ready = false
    }
  }

  private drainQueue(): void {
    if (!this.isReady() || this.paused) return
    while (this.queue.length > 0 && this.inFlight() < this.highWaterMark) {
      const next = this.queue.shift()!
      this.transmitFrame(next.kind, next.payload, next.coalescedCount)
      if (this.inFlight() >= this.highWaterMark) {
        this.paused = true
        this.pauseCount += 1
        break
      }
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.ready = false
    this.queue.length = 0
    try {
      this.port.removeAllListeners?.()
      this.port.close?.()
    } catch {
      // Ignore already-closed port
    }
  }
}

export interface DesktopWindowBusDeps {
  readonly windows: DesktopWindowRegistry
  readonly getRuntime: () => DesktopRuntime | null
  readonly coalesceMs?: number | undefined
  readonly highWaterMark?: number | undefined
  readonly lowWaterMark?: number | undefined
  readonly createMessageChannel?: (() => DesktopMessageChannelPair) | undefined
}

export interface DesktopWindowBus {
  readonly primaryWindow: () => BrowserWindow | null
  readonly sendToAllRenderers: (channel: string, payload?: unknown) => void
  readonly sendToFocusedRenderer: (channel: string, payload?: unknown) => void
  readonly pushEventToWeb: (event: Record<string, unknown>) => void
  readonly pushIdeEventToWeb: (event: Record<string, unknown>) => void
  readonly pushCoalescedEventToWeb?: ((event: Record<string, unknown>) => void) | undefined
  readonly pushCoalescedIdeEventToWeb?: ((event: Record<string, unknown>) => void) | undefined
  readonly flushCoalescedEvents?: (() => void) | undefined
  readonly connectWindowStreamPort?: ((win: BrowserWindow) => DesktopStreamPortSession | null) | undefined
  readonly getWindowStreamStats?: ((win: BrowserWindow) => DesktopStreamPortStats | null) | undefined
  readonly disposeStreamPorts?: (() => void) | undefined
  readonly pushRpcReplyToWeb: (
    id: string,
    result: Record<string, unknown>,
    target?: IpcMessageSenderLike | null
  ) => void
  readonly pushSubmitAckToWeb: (
    id: string,
    accepted: boolean,
    target?: IpcMessageSenderLike | null
  ) => void
  readonly focusWebInput: () => void
  readonly pushCwdStateToWeb: () => void
  readonly refreshGitStatusAndPush: (opts?: {
    readonly minIntervalMs?: number
  }) => Promise<GitReviewSnapshot>
  readonly attachWindowListeners: (win: BrowserWindow, onDidFinishLoad: () => void) => void
}

function defaultCreateElectronMessageChannel(): DesktopMessageChannelPair | null {
  const Ctor = (electronNs as Partial<typeof import("electron")>).MessageChannelMain
  if (typeof Ctor !== "function") return null
  try {
    const channel = new Ctor()
    return {
      port1: channel.port1 as unknown as DesktopMessagePortLike,
      port2: channel.port2 as unknown as DesktopMessagePortLike
    }
  } catch {
    return null
  }
}

export function createDesktopWindowBus(deps: DesktopWindowBusDeps): DesktopWindowBus {
  const attachedWindows = new WeakSet<BrowserWindow>()
  const streamSessions = new Map<BrowserWindow, DesktopStreamPortSession>()
  let nextStreamCounter = 1
  const highWaterMark = deps.highWaterMark ?? DEFAULT_STREAM_HIGH_WATER_MARK

  const primaryWindow = (): BrowserWindow | null =>
    deps.windows.getPrimary() ?? getEarlyWindow()

  const sendToAllRenderers = (channel: string, payload?: unknown): void => {
    const all = deps.windows.all()
    if (all.length > 0) {
      deps.windows.broadcast(channel, payload)
      return
    }
    const fallback = getEarlyWindow()
    if (fallback && !fallback.isDestroyed()) {
      fallback.webContents.send(channel, payload)
    }
  }

  const dispatchStreamOrIpc = (
    kind: "event" | "ide_event",
    payload: Record<string, unknown>,
    coalescedCount = 1
  ): void => {
    const channel = kind === "event" ? OA_IPC.EVENT : OA_IPC.IDE_EVENT
    if (streamSessions.size === 0) {
      sendToAllRenderers(channel, payload)
      return
    }
    const all = deps.windows.all()
    const targets = all.length > 0 ? all : (() => {
      const early = getEarlyWindow()
      return early && !early.isDestroyed() ? [early] : []
    })()
    let anyPortReady = false
    for (const win of targets) {
      if (win.isDestroyed()) continue
      const session = streamSessions.get(win)
      if (session?.isReady()) {
        anyPortReady = true
      }
    }
    if (!anyPortReady) {
      sendToAllRenderers(channel, payload)
      return
    }
    for (const win of targets) {
      if (win.isDestroyed()) continue
      const session = streamSessions.get(win)
      if (session && session.sendOrQueue(kind, payload, coalescedCount)) {
        continue
      }
      win.webContents.send(channel, payload)
    }
  }

  const coalescer = new FrameDeltaCoalescer({
    coalesceMs: deps.coalesceMs ?? DEFAULT_STREAM_COALESCE_MS,
    onFlushFrame: (kind, payload, coalescedCount) => {
      dispatchStreamOrIpc(kind, payload, coalescedCount)
    }
  })

  const sendToFocusedRenderer = (channel: string, payload?: unknown): void => {
    const win = primaryWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send(channel, payload)
  }

  const sendToTargetOrFocusedRenderer = (
    target: IpcMessageSenderLike | null | undefined,
    channel: string,
    payload: unknown
  ): void => {
    if (target && typeof target.send === "function") {
      if (typeof target.isDestroyed === "function" && target.isDestroyed()) return
      target.send(channel, payload)
      return
    }
    sendToFocusedRenderer(channel, payload)
  }

  const pushEventToWeb = (event: Record<string, unknown>): void => {
    coalescer.flushNow()
    dispatchStreamOrIpc("event", event, 1)
  }

  const pushIdeEventToWeb = (event: Record<string, unknown>): void => {
    coalescer.flushNow()
    dispatchStreamOrIpc("ide_event", event, 1)
  }

  const pushCoalescedEventToWeb = (event: Record<string, unknown>): void => {
    coalescer.push("event", event)
  }

  const pushCoalescedIdeEventToWeb = (event: Record<string, unknown>): void => {
    coalescer.push("ide_event", event)
  }

  const flushCoalescedEvents = (): void => {
    coalescer.flushNow()
  }

  const connectWindowStreamPort = (win: BrowserWindow): DesktopStreamPortSession | null => {
    if (win.isDestroyed()) return null
    const postMsg = (
      win.webContents as unknown as {
        readonly postMessage?: (
          channel: string,
          message: unknown,
          transfer?: Array<unknown>
        ) => void
      }
    ).postMessage
    if (typeof postMsg !== "function") return null
    const pair = deps.createMessageChannel
      ? deps.createMessageChannel()
      : defaultCreateElectronMessageChannel()
    if (!pair) return null

    const prev = streamSessions.get(win)
    if (prev) {
      prev.close()
      streamSessions.delete(win)
    }

    const streamId = `stream_${nextStreamCounter++}`
    const session = new DesktopStreamPortSession({
      streamId,
      port: pair.port1,
      highWaterMark,
      lowWaterMark: deps.lowWaterMark
    })
    streamSessions.set(win, session)
    try {
      postMsg.call(win.webContents, OA_IPC.STREAM_PORT, { streamId, highWaterMark }, [pair.port2])
      return session
    } catch {
      session.close()
      streamSessions.delete(win)
      return null
    }
  }

  const pushRpcReplyToWeb = (
    id: string,
    result: Record<string, unknown>,
    target?: IpcMessageSenderLike | null
  ): void => {
    if (!id) return
    sendToTargetOrFocusedRenderer(target, OA_IPC.RPC, { id, result })
  }

  const pushSubmitAckToWeb = (
    id: string,
    accepted: boolean,
    target?: IpcMessageSenderLike | null
  ): void => {
    if (!id) return
    sendToTargetOrFocusedRenderer(target, OA_IPC.ACK, { id, accepted })
  }

  const focusWebInput = (): void => {
    sendToFocusedRenderer(OA_IPC.FOCUS)
    const rt = deps.getRuntime()
    if (
      rt &&
      rt.authVerified &&
      !rt.localOnlyMode &&
      !isSmokeExitEnabled()
    ) {
      void rt.engine.prewarmInferenceConnection().catch((err) => {
        recordNonFatalError("desktop/window-bus", err, "prewarm-inference-connection")
      })
    }
  }

  const pushCwdStateToWeb = (): void => {
    const rt = deps.getRuntime()
    if (!rt) return
    const payload = {
      kind: "cwd",
      cwd: rt.activeCwd,
      recentCwds: rt.recentCwds
    }
    pushEventToWeb(payload)
    pushIdeEventToWeb(payload)
  }

  const refreshGitStatusAndPush = async (opts?: {
    readonly minIntervalMs?: number
  }): Promise<GitReviewSnapshot> => {
    const rt = deps.getRuntime()
    if (!rt) {
      return {
        isGitRepo: false,
        cwd: process.cwd(),
        branch: "",
        totalAdditions: 0,
        totalDeletions: 0,
        files: []
      }
    }
    if (rt.gitRefreshInFlight) return rt.gitRefreshInFlight
    const minIntervalMs = opts?.minIntervalMs ?? 0
    if (
      minIntervalMs > 0 &&
      rt.lastGitSnapshot &&
      Date.now() - rt.lastGitRefreshAt < minIntervalMs
    ) {
      return rt.lastGitSnapshot
    }
    const cwd = rt.activeCwd
    const pending = getGitReviewSnapshot(cwd)
      .then((snapshot) => {
        rt.lastGitSnapshot = snapshot
        rt.lastGitRefreshAt = Date.now()
        pushIdeEventToWeb({ kind: "git", snapshot })
        return snapshot
      })
      .finally(() => {
        if (rt.gitRefreshInFlight === pending) {
          rt.gitRefreshInFlight = null
        }
      })
    rt.gitRefreshInFlight = pending
    return pending
  }

  const attachWindowListeners = (win: BrowserWindow, onDidFinishLoad: () => void): void => {
    deps.windows.register(win)
    if (attachedWindows.has(win)) return
    attachedWindows.add(win)
    win.on("closed", () => {
      const s = streamSessions.get(win)
      if (s) {
        s.close()
        streamSessions.delete(win)
      }
    })
    win.on("focus", () => {
      focusWebInput()
      void refreshGitStatusAndPush({ minIntervalMs: 3_000 }).catch((err) => {
        recordNonFatalError("desktop/window-bus", err, "focus-git-refresh")
      })
      const rt = deps.getRuntime()
      if (rt) {
        void rt.authCoordinator.verifyAuthStateOnRecovery("focus").catch((err) => {
          recordNonFatalError("desktop/window-bus", err, "focus-auth-recovery")
        })
      }
    })
    win.webContents.on("did-finish-load", () => {
      connectWindowStreamPort(win)
      pushCwdStateToWeb()
      onDidFinishLoad()
      focusWebInput()
    })
  }

  const disposeStreamPorts = (): void => {
    coalescer.dispose()
    for (const s of streamSessions.values()) {
      s.close()
    }
    streamSessions.clear()
  }

  return {
    primaryWindow,
    sendToAllRenderers,
    sendToFocusedRenderer,
    pushEventToWeb,
    pushIdeEventToWeb,
    pushCoalescedEventToWeb,
    pushCoalescedIdeEventToWeb,
    flushCoalescedEvents,
    connectWindowStreamPort,
    getWindowStreamStats: (win) => streamSessions.get(win)?.getStats() ?? null,
    disposeStreamPorts,
    pushRpcReplyToWeb,
    pushSubmitAckToWeb,
    focusWebInput,
    pushCwdStateToWeb,
    refreshGitStatusAndPush,
    attachWindowListeners
  }
}
