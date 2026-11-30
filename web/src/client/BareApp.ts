import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Duration, Effect, Queue, Schema, Stream } from "effect"
import { ActivityItem } from "../shared/wire.ts"
import { ActivityGroup } from "../ui/ai/ActivityGroup.ts"
import { WorkingRow } from "../ui/ai/Message.ts"
import { Button } from "../ui/Button.ts"
import { Icon } from "../ui/Icon.ts"
import { MarkdownView } from "../ui/Markdown.ts"
import {
  advanceAssistantTextScan,
  ASSISTANT_DELIVERY_THROTTLE_MS,
  ASSISTANT_IDLE_FLUSH_MS,
  type AssistantTextScan,
  EMPTY_ASSISTANT_TEXT_SCAN,
  readyAssistantBoundary,
  STREAM_FADE_SETTLE_MS
} from "../ui/streamingMarkdown.ts"
import { Textarea } from "../ui/Textarea.ts"
import { WorkingDirPicker } from "../ui/WorkingDirPicker.ts"

interface NativeDesktopMessageHandler {
  readonly postMessage: (payload: unknown) => void
}

interface NativeDesktopWindow {
  readonly __oaDesktopPostMessage?: ((payload: unknown) => void) | undefined
  readonly webkit?: {
    readonly messageHandlers?: {
      readonly oaDesktop?: NativeDesktopMessageHandler | undefined
    } | undefined
  } | undefined
  readonly chrome?: {
    readonly webview?: NativeDesktopMessageHandler | undefined
  } | undefined
  __oaBareAck?: ((id: string, accepted: boolean) => void) | undefined
  __oaBareEvent?: ((raw: unknown) => void) | undefined
  __oaBareFocus?: (() => void) | undefined
  __oaBareInitialCwd?: unknown
}

export const focusBareInput = (force = true): void => {
  if (typeof document === "undefined") return
  const focusNow = () => {
    if (!force && typeof window !== "undefined") {
      const sel = window.getSelection()
      if (sel && sel.toString().length > 0) return
    }
    const el = document.querySelector<HTMLTextAreaElement>('[data-testid="bare-input"]')
    if (el && document.activeElement !== el) {
      el.focus({ preventScroll: true })
    }
  }
  focusNow()
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(focusNow)
  }
}

const pendingAcks = new Map<string, (accepted: boolean) => void>()
const eventListeners = new Set<(event: BareWorkerEvent, at: number) => void>()
const scanByMessageId = new Map<string, AssistantTextScan>()
type BareCwdEvent = Extract<BareWorkerEvent, { readonly kind: "cwd" }>
let lastCwdEvent: { readonly event: BareCwdEvent; readonly at: number } | null = null
let nextRequestSeq = 0

export const postNativeMessage = (payload: unknown): boolean => {
  if (typeof window === "undefined") return false
  const win = window as unknown as NativeDesktopWindow
  if (typeof win.__oaDesktopPostMessage === "function") {
    win.__oaDesktopPostMessage(payload)
    return true
  }
  const wk = win.webkit?.messageHandlers?.oaDesktop
  if (wk) {
    wk.postMessage(payload)
    return true
  }
  const wv2 = win.chrome?.webview
  if (wv2) {
    wv2.postMessage(payload)
    return true
  }
  return false
}

const asString = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback)
const asNumber = (v: unknown, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback
const asBool = (v: unknown, fallback = false): boolean => (typeof v === "boolean" ? v : fallback)

export const BareWorkerEvent = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("thought"), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("ask"), command: Schema.String, ticket: Schema.Number }),
  Schema.Struct({
    kind: Schema.Literal("command"),
    command: Schema.String,
    exit: Schema.Number,
    timedOut: Schema.Boolean,
    output: Schema.String
  }),
  Schema.Struct({ kind: Schema.Literal("view"), path: Schema.String, found: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal("reply"), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("ended"), ending: Schema.String, text: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("cwd"),
    cwd: Schema.String,
    recentCwds: Schema.Array(Schema.String)
  })
])
export type BareWorkerEvent = typeof BareWorkerEvent.Type

export const parseBareWorkerEvent = (raw: unknown): BareWorkerEvent | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  switch (obj["kind"]) {
    case "thought":
      return { kind: "thought", text: asString(obj["text"]) }
    case "ask":
      return { kind: "ask", command: asString(obj["command"]), ticket: asNumber(obj["ticket"]) }
    case "command":
      return {
        kind: "command",
        command: asString(obj["command"]),
        exit: asNumber(obj["exit"]),
        timedOut: asBool(obj["timed_out"] ?? obj["timedOut"]),
        output: asString(obj["output"])
      }
    case "view":
      return {
        kind: "view",
        path: asString(obj["path"]),
        found: asBool(obj["found"])
      }
    case "reply":
      return { kind: "reply", text: asString(obj["text"]) }
    case "ended":
      return {
        kind: "ended",
        ending: asString(obj["ending"], "finished"),
        text: asString(obj["text"])
      }
    case "cwd": {
      const rawRecent = Array.isArray(obj["recentCwds"]) ? obj["recentCwds"] : []
      const recentCwds = rawRecent.filter((item): item is string => typeof item === "string")
      return {
        kind: "cwd",
        cwd: asString(obj["cwd"]),
        recentCwds
      }
    }
    default:
      return null
  }
}

const normalizeCwdPayload = (
  event: BareCwdEvent
): { readonly cwd: string; readonly recentCwds: ReadonlyArray<string> } => {
  const cwd = event.cwd.trim()
  const recentCwds: Array<string> = []
  if (cwd.length > 0) {
    recentCwds.push(cwd)
  }
  for (const entry of event.recentCwds) {
    const trimmed = entry.trim()
    if (trimmed.length > 0 && !recentCwds.includes(trimmed)) {
      recentCwds.push(trimmed)
    }
  }
  return { cwd, recentCwds }
}

const readInitialCwdState = (): { readonly cwd: string; readonly recentCwds: ReadonlyArray<string> } => {
  if (typeof window !== "undefined") {
    const win = window as unknown as NativeDesktopWindow
    if (win.__oaBareInitialCwd !== undefined) {
      const parsed = parseBareWorkerEvent(win.__oaBareInitialCwd)
      if (parsed !== null && parsed.kind === "cwd") {
        return normalizeCwdPayload(parsed)
      }
    }
  }
  if (lastCwdEvent !== null) {
    return normalizeCwdPayload(lastCwdEvent.event)
  }
  return { cwd: "", recentCwds: [] }
}

export const resetBareNativeBridgeForTests = (): void => {
  lastCwdEvent = null
  pendingAcks.clear()
  if (typeof window !== "undefined") {
    const win = window as unknown as NativeDesktopWindow
    delete win.__oaBareInitialCwd
  }
}

export const dispatchBareWorkerEvent = (raw: unknown, at = Date.now()): void => {
  const ev = parseBareWorkerEvent(raw)
  if (ev === null) return
  if (ev.kind === "cwd") {
    lastCwdEvent = { event: ev, at }
  }
  for (const listener of eventListeners) {
    listener(ev, at)
  }
}

const ensureNativeDispatchers = (): void => {
  if (typeof window === "undefined") return
  const win = window as unknown as NativeDesktopWindow
  if (win.__oaBareAck === undefined) {
    win.__oaBareAck = (id: string, accepted: boolean) => {
      const resolve = pendingAcks.get(id)
      if (resolve) {
        pendingAcks.delete(id)
        resolve(accepted)
      }
    }
  }
  if (win.__oaBareEvent === undefined) {
    win.__oaBareEvent = (raw: unknown) => {
      dispatchBareWorkerEvent(raw)
    }
  }
  if (win.__oaBareFocus === undefined) {
    win.__oaBareFocus = () => {
      focusBareInput(false)
    }
  }
}

export const startNativeWindowDrag = (): void => {
  postNativeMessage({ method: "drag" })
}

export const requestNativeCwd = (): void => {
  ensureNativeDispatchers()
  postNativeMessage({ method: "getCwd" })
}

export const BareMessage = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  rawText: Schema.String,
  activity: Schema.Array(ActivityItem),
  errorText: Schema.String,
  startedAtMs: Schema.Number,
  durationMs: Schema.NullOr(Schema.Number),
  streaming: Schema.Boolean,
  fadeActive: Schema.Boolean
})
export type BareMessage = typeof BareMessage.Type

export const BareMsg = UiSchema.TaggedEnum({
  DraftChanged: { value: Schema.String },
  Submit: {},
  SubmitAck: { accepted: Schema.Boolean },
  Interrupt: {},
  WorkerEvent: { event: BareWorkerEvent, at: Schema.Number },
  IdleFlushElapsed: { gen: Schema.Number, at: Schema.Number },
  FadeSettled: { messageId: Schema.String },
  RequestedPickCwd: {},
  SelectedCwd: { path: Schema.String }
})
export type BareMsg = typeof BareMsg.Type

export class SubmitBarePrompt extends Command.Service<SubmitBarePrompt>()(
  "openagents/SubmitBarePrompt",
  {
    args: { text: Schema.String },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ text }) =>
    Effect.promise<BareMsg>(
      () =>
        new Promise((resolve) => {
          const trimmed = text.trim()
          if (trimmed.length === 0) {
            resolve(BareMsg.SubmitAck({ accepted: false }))
            return
          }
          ensureNativeDispatchers()
          const id = `bare_${++nextRequestSeq}`
          pendingAcks.set(id, (accepted) => resolve(BareMsg.SubmitAck({ accepted })))
          if (!postNativeMessage({ id, method: "submit", text })) {
            pendingAcks.delete(id)
            resolve(BareMsg.SubmitAck({ accepted: true }))
          }
        })
    )
  )
}

export class InterruptBareTurn extends Command.Service<InterruptBareTurn>()(
  "openagents/InterruptBareTurn",
  {}
) {
  static readonly layer = this.toLayer(() =>
    Effect.sync(() => {
      postNativeMessage({ method: "interrupt" })
    })
  )
}

export class PickBareCwd extends Command.Service<PickBareCwd>()("openagents/PickBareCwd", {}) {
  static readonly layer = this.toLayer(() =>
    Effect.sync(() => {
      ensureNativeDispatchers()
      postNativeMessage({ method: "pickCwd" })
    })
  )
}

export class SetBareCwd extends Command.Service<SetBareCwd>()("openagents/SetBareCwd", {
  args: { path: Schema.String }
}) {
  static readonly layer = this.toLayer(({ path }) =>
    Effect.sync(() => {
      ensureNativeDispatchers()
      postNativeMessage({ method: "setCwd", path })
    })
  )
}

export class ScheduleBareStreamFlush extends Command.Service<ScheduleBareStreamFlush>()(
  "openagents/ScheduleBareStreamFlush",
  {
    args: { gen: Schema.Number, delayMs: Schema.Number, wakeAt: Schema.Number },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ gen, delayMs, wakeAt }) =>
    Effect.sleep(Duration.millis(Math.max(0, delayMs))).pipe(
      Effect.as(BareMsg.IdleFlushElapsed({ gen, at: wakeAt }))
    )
  )
}

export class ScheduleBareFadeSettle extends Command.Service<ScheduleBareFadeSettle>()(
  "openagents/ScheduleBareFadeSettle",
  {
    args: { messageId: Schema.String },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ messageId }) =>
    Effect.sleep(Duration.millis(STREAM_FADE_SETTLE_MS)).pipe(
      Effect.as(BareMsg.FadeSettled({ messageId }))
    )
  )
}

const bareWorkerEventsSubscription = Subscription.make(
  "openagents/BareWorkerEvents",
  Stream.callback<BareMsg>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        ensureNativeDispatchers()
        const listener = (event: BareWorkerEvent, at: number) => {
          Queue.offerUnsafe(queue, BareMsg.WorkerEvent({ event, at }))
        }
        eventListeners.add(listener)
        if (lastCwdEvent !== null) {
          Queue.offerUnsafe(queue, BareMsg.WorkerEvent({ event: lastCwdEvent.event, at: lastCwdEvent.at }))
        }
        requestNativeCwd()
        return listener
      }),
      (listener) =>
        Effect.sync(() => {
          eventListeners.delete(listener)
        })
    )
  )
)

export const BareModel = Schema.Struct({
  draft: Schema.String,
  submitting: Schema.Boolean,
  streaming: Schema.Boolean,
  cwd: Schema.String,
  recentCwds: Schema.Array(Schema.String),
  nextSeq: Schema.Number,
  lastDeliveryAt: Schema.Number,
  flushGen: Schema.Number,
  idleTimerArmed: Schema.Boolean,
  idleFlushDueAt: Schema.Number,
  messages: Schema.Array(BareMessage)
})
export type BareModel = typeof BareModel.Type

let threadStickyBottom = true
let programmaticScroll = false
let lastThreadScrollTop = 0

export const installThreadScrollTracking = (): void => {
  if (typeof document === "undefined") return
  document.addEventListener(
    "scroll",
    (event) => {
      if (programmaticScroll) return
      const target = event.target
      if (target instanceof HTMLElement && target.dataset.testid === "bare-thread") {
        const distanceFromBottom = target.scrollHeight - target.scrollTop - target.clientHeight
        if (distanceFromBottom < 48) {
          threadStickyBottom = true
        } else if (target.scrollTop < lastThreadScrollTop - 1) {
          threadStickyBottom = false
        }
        lastThreadScrollTop = target.scrollTop
      }
    },
    { capture: true, passive: true }
  )
}

const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches

export const scrollThreadToBottom = (force = false, smooth = false): void => {
  if (typeof document === "undefined") return
  if (force) {
    threadStickyBottom = true
  } else if (!threadStickyBottom) {
    return
  }
  const useSmooth = smooth && !force && !prefersReducedMotion()
  const applyScroll = () => {
    const el = document.querySelector<HTMLElement>('[data-testid="bare-thread"]')
    if (!el) return
    if (!force && !threadStickyBottom) return
    programmaticScroll = true
    if (useSmooth && typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" })
    } else {
      el.scrollTop = el.scrollHeight
    }
    lastThreadScrollTop = el.scrollTop
    queueMicrotask(() => {
      programmaticScroll = false
    })
  }
  if (useSmooth) {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(applyScroll)
    } else {
      applyScroll()
    }
    return
  }
  applyScroll()
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      applyScroll()
      requestAnimationFrame(applyScroll)
    })
  }
}

type BareStreamCommand = Command.Command<BareMsg, ScheduleBareStreamFlush | ScheduleBareFadeSettle>

interface WorkerUpdateResult {
  readonly model: BareModel
  readonly commands: ReadonlyArray<BareStreamCommand>
}

const durationBetween = (
  startedAtMs: number | undefined,
  endedAtMs: number
): number | undefined => {
  if (startedAtMs === undefined || startedAtMs <= 0 || endedAtMs < startedAtMs) {
    return undefined
  }
  return endedAtMs - startedAtMs
}

const closeRunningThoughts = (items: Array<ActivityItem>, at: number): void => {
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    if (item && item.kind === "thought" && item.running === true) {
      const durationMs = durationBetween(item.startedAtMs, at)
      items[i] = {
        ...item,
        running: false,
        ...(durationMs !== undefined ? { durationMs } : {})
      }
    }
  }
}

const applyWorkerEvent = (
  model: BareModel,
  event: BareWorkerEvent,
  at: number
): WorkerUpdateResult => {
  if (event.kind === "cwd") {
    const nextCwd = event.cwd.trim()
    const nextRecent = event.recentCwds.filter((p) => p.trim().length > 0)
    return {
      model: {
        ...model,
        cwd: nextCwd.length > 0 ? nextCwd : model.cwd,
        recentCwds:
          nextRecent.length > 0
            ? nextRecent
            : nextCwd.length > 0
              ? [nextCwd]
              : model.recentCwds
      },
      commands: []
    }
  }
  if (model.messages.length === 0) return { model, commands: [] }
  const lastIdx = model.messages.length - 1
  const last = model.messages[lastIdx]
  if (!last || last.role !== "assistant") return { model, commands: [] }

  let nextSeq = model.nextSeq
  let lastDeliveryAt = model.lastDeliveryAt
  let flushGen = model.flushGen
  let idleTimerArmed = model.idleTimerArmed
  let idleFlushDueAt = model.idleFlushDueAt
  const activity = [...last.activity]
  let replyText = last.text
  let replyRawText = last.rawText
  let errorText = last.errorText
  const startedAtMs = last.startedAtMs > 0 ? last.startedAtMs : at
  let durationMs = last.durationMs
  let streaming = last.streaming
  let fadeActive = last.fadeActive
  const commands: Array<BareStreamCommand> = []
  let shouldScroll = false
  let smoothScroll = false

  const promoteInterimReply = () => {
    const trimmed = replyRawText.trim()
    if (trimmed.length > 0) {
      nextSeq += 1
      activity.push({
        id: `act-${nextSeq}`,
        kind: "said",
        text: trimmed,
        running: false
      })
    }
    replyText = ""
    replyRawText = ""
    scanByMessageId.delete(last.id)
    lastDeliveryAt = -1
    idleFlushDueAt = 0
  }

  switch (event.kind) {
    case "thought": {
      if (event.text.length === 0) return { model, commands: [] }
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      const tail = activity[activity.length - 1]
      if (tail && tail.kind === "thought" && tail.running === true) {
        activity[activity.length - 1] = {
          ...tail,
          text: `${tail.text ?? ""}${event.text}`
        }
      } else {
        nextSeq += 1
        activity.push({
          id: `act-${nextSeq}`,
          kind: "thought",
          text: event.text,
          running: true,
          ...(at > 0 ? { startedAtMs: at } : {})
        })
      }
      shouldScroll = true
      break
    }
    case "ask": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      nextSeq += 1
      activity.push({
        id: `act-${nextSeq}`,
        kind: "command",
        command: event.command || "command",
        output: "",
        running: true,
        ...(at > 0 ? { startedAtMs: at } : {})
      })
      shouldScroll = true
      break
    }
    case "command": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      let matched = -1
      for (let i = activity.length - 1; i >= 0; i -= 1) {
        const item = activity[i]
        if (item && item.kind === "command" && item.running === true) {
          if (item.command === event.command || matched === -1) {
            matched = i
            if (item.command === event.command) break
          }
        }
      }
      if (matched !== -1) {
        const cur = activity[matched]!
        const itemDuration = durationBetween(cur.startedAtMs, at)
        activity[matched] = {
          ...cur,
          command: event.command || cur.command || "command",
          exit: event.exit,
          timedOut: event.timedOut,
          output: event.output,
          running: false,
          ...(itemDuration !== undefined ? { durationMs: itemDuration } : {})
        }
      } else {
        nextSeq += 1
        activity.push({
          id: `act-${nextSeq}`,
          kind: "command",
          command: event.command || "command",
          exit: event.exit,
          timedOut: event.timedOut,
          output: event.output,
          running: false
        })
      }
      shouldScroll = true
      break
    }
    case "view": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      nextSeq += 1
      activity.push({
        id: `act-${nextSeq}`,
        kind: "view",
        path: event.path,
        found: event.found,
        running: false
      })
      shouldScroll = true
      break
    }
    case "reply": {
      if (event.text.length === 0) return { model, commands: [] }
      closeRunningThoughts(activity, at)
      replyRawText += event.text

      const throttled =
        lastDeliveryAt >= 0 && at - lastDeliveryAt < ASSISTANT_DELIVERY_THROTTLE_MS
      if (!throttled) {
        const prevScan = scanByMessageId.get(last.id) ?? EMPTY_ASSISTANT_TEXT_SCAN
        const scan = advanceAssistantTextScan(prevScan, replyRawText)
        scanByMessageId.set(last.id, scan)
        const boundary = readyAssistantBoundary(scan)
        const ready = boundary === -1 ? "" : replyRawText.slice(0, boundary)
        // Never shrink text already revealed by an earlier idle delivery.
        if (ready.length > 0 && !replyText.startsWith(ready)) {
          replyText = ready
          lastDeliveryAt = at
          shouldScroll = true
          smoothScroll = true
        }
      }

      if (replyText !== replyRawText) {
        idleFlushDueAt = at + ASSISTANT_IDLE_FLUSH_MS
        if (!idleTimerArmed) {
          flushGen += 1
          idleTimerArmed = true
          commands.push(
            ScheduleBareStreamFlush.make({
              gen: flushGen,
              delayMs: ASSISTANT_IDLE_FLUSH_MS,
              wakeAt: idleFlushDueAt
            })
          )
        }
      } else {
        idleFlushDueAt = 0
      }
      break
    }
    case "ended": {
      closeRunningThoughts(activity, at)
      const flushed = replyText !== replyRawText
      replyText = replyRawText
      scanByMessageId.delete(last.id)
      streaming = false
      lastDeliveryAt = -1
      idleFlushDueAt = 0
      idleTimerArmed = false
      flushGen += 1
      const interrupted = event.ending === "interrupted" || event.ending === "stopped"
      for (let i = 0; i < activity.length; i += 1) {
        const item = activity[i]
        if (item && item.running === true) {
          const itemDuration = durationBetween(item.startedAtMs, at)
          activity[i] = {
            ...item,
            running: false,
            ...(interrupted ? { interrupted: true } : {}),
            ...(itemDuration !== undefined ? { durationMs: itemDuration } : {})
          }
        }
      }
      const turnDuration = durationBetween(startedAtMs, at)
      if (turnDuration !== undefined) {
        durationMs = turnDuration
      }
      const isErr =
        event.ending === "error" || event.ending === "failed" || event.ending === "usage_limit"
      if (isErr && event.text.trim().length > 0) {
        errorText = event.text.trim()
      }
      if (replyText.length > 0) {
        fadeActive = true
        commands.push(ScheduleBareFadeSettle.make({ messageId: last.id }))
      } else {
        fadeActive = false
      }
      shouldScroll = true
      smoothScroll = flushed
      break
    }
  }

  const nextMessages = [...model.messages]
  nextMessages[lastIdx] = {
    ...last,
    text: replyText,
    rawText: replyRawText,
    activity,
    errorText,
    startedAtMs,
    durationMs,
    streaming,
    fadeActive
  }
  if (shouldScroll) {
    scrollThreadToBottom(false, smoothScroll)
  }

  return {
    model: {
      ...model,
      nextSeq,
      lastDeliveryAt,
      flushGen,
      idleTimerArmed,
      idleFlushDueAt,
      streaming,
      messages: nextMessages
    },
    commands
  }
}

export const BareApp = Html.component({
  name: "BareApp",
  model: BareModel,
  message: BareMsg,
  restore: false
}).make({
  init: () => {
    const initialCwd = readInitialCwdState()
    return {
      draft: "",
      submitting: false,
      streaming: false,
      cwd: initialCwd.cwd,
      recentCwds: [...initialCwd.recentCwds],
      nextSeq: 0,
      lastDeliveryAt: -1,
      flushGen: 0,
      idleTimerArmed: false,
      idleFlushDueAt: 0,
      messages: []
    }
  },
  subscriptions: () => [bareWorkerEventsSubscription],
  update: {
    DraftChanged: ($, msg) =>
      $.model.submitting ? $.model : $.evolve({ draft: msg.value }),
    Submit: ($) => {
      if ($.model.submitting || $.model.streaming) {
        return $.model
      }
      const trimmed = $.model.draft.trim()
      if (trimmed.length === 0) {
        return $.model
      }
      const userSeq = $.model.nextSeq + 1
      const assistantSeq = userSeq + 1
      const nextMessages: ReadonlyArray<BareMessage> = [
        ...$.model.messages,
        {
          id: `msg-${userSeq}`,
          role: "user",
          text: trimmed,
          rawText: trimmed,
          activity: [],
          errorText: "",
          startedAtMs: 0,
          durationMs: null,
          streaming: false,
          fadeActive: false
        },
        {
          id: `msg-${assistantSeq}`,
          role: "assistant",
          text: "",
          rawText: "",
          activity: [],
          errorText: "",
          startedAtMs: 0,
          durationMs: null,
          streaming: true,
          fadeActive: true
        }
      ]
      scrollThreadToBottom(true)
      queueMicrotask(() => {
        scrollThreadToBottom(true)
        focusBareInput(true)
      })
      return $.evolve({
        draft: "",
        submitting: true,
        streaming: true,
        nextSeq: assistantSeq,
        lastDeliveryAt: -1,
        idleTimerArmed: false,
        idleFlushDueAt: 0,
        flushGen: $.model.flushGen + 1,
        messages: nextMessages
      }).run(SubmitBarePrompt.make({ text: trimmed }))
    },
    SubmitAck: ($, msg) => {
      scrollThreadToBottom(true)
      queueMicrotask(() => {
        scrollThreadToBottom(true)
        focusBareInput(true)
      })
      if (msg.accepted) {
        return $.evolve({ submitting: false })
      }
      const prev = $.model.messages
      const last = prev[prev.length - 1]
      if (last && last.role === "assistant" && last.activity.length === 0 && last.rawText.length === 0) {
        return $.evolve({
          submitting: false,
          streaming: false,
          idleTimerArmed: false,
          idleFlushDueAt: 0,
          flushGen: $.model.flushGen + 1,
          messages: prev.slice(0, -1)
        })
      }
      return $.evolve({
        submitting: false,
        streaming: false,
        idleTimerArmed: false,
        idleFlushDueAt: 0,
        flushGen: $.model.flushGen + 1
      })
    },
    Interrupt: ($) => {
      if (!$.model.streaming) return $.model
      return $.run(InterruptBareTurn.make())
    },
    WorkerEvent: ($, msg) => {
      const result = applyWorkerEvent($.model, msg.event, msg.at)
      return result.commands.length > 0
        ? $.set(result.model).run(...result.commands)
        : result.model
    },
    IdleFlushElapsed: ($, msg) => {
      if (msg.gen !== $.model.flushGen) {
        return $.model
      }
      if (!$.model.streaming || $.model.idleFlushDueAt <= 0) {
        return $.model.idleTimerArmed ? $.evolve({ idleTimerArmed: false }) : $.model
      }
      const remaining = $.model.idleFlushDueAt - msg.at
      if (remaining > 0) {
        return $.run(
          ScheduleBareStreamFlush.make({
            gen: msg.gen,
            delayMs: remaining,
            wakeAt: $.model.idleFlushDueAt
          })
        )
      }
      const lastIdx = $.model.messages.length - 1
      const last = $.model.messages[lastIdx]
      if (!last || last.role !== "assistant") {
        return $.evolve({ idleTimerArmed: false, idleFlushDueAt: 0 })
      }
      const changed = last.text !== last.rawText
      const nextMessages = [...$.model.messages]
      if (changed) {
        nextMessages[lastIdx] = { ...last, text: last.rawText }
        scrollThreadToBottom(false, true)
      }
      return $.evolve({
        lastDeliveryAt: changed ? msg.at : $.model.lastDeliveryAt,
        idleTimerArmed: false,
        idleFlushDueAt: 0,
        messages: nextMessages
      })
    },
    FadeSettled: ($, msg) => {
      let changed = false
      const nextMessages = $.model.messages.map((item) => {
        if (item.id === msg.messageId && !item.streaming && item.fadeActive) {
          changed = true
          return { ...item, fadeActive: false }
        }
        return item
      })
      return changed ? $.evolve({ messages: nextMessages }) : $.model
    },
    RequestedPickCwd: ($) => {
      if ($.model.submitting || $.model.streaming) return $.model
      return $.run(PickBareCwd.make())
    },
    SelectedCwd: ($, msg) => {
      if ($.model.submitting || $.model.streaming) return $.model
      const next = msg.path.trim()
      if (next.length === 0 || next === $.model.cwd) return $.model
      const updatedRecent = [next, ...$.model.recentCwds.filter((p) => p !== next)].slice(0, 8)
      return $.evolve({ cwd: next, recentCwds: updatedRecent }).run(
        SetBareCwd.make({ path: next })
      )
    }
  },
  view: (h, model) => {
    const hasMessages = model.messages.length > 0
    const isBusy = model.submitting || model.streaming
    const canSubmit = !isBusy && model.draft.trim().length > 0

    return h.main
      .class("oa-bare-shell")
      .attrs({ "data-has-messages": hasMessages ? "true" : "false" })
      .children(
        hasMessages
          ? h.div
              .key("bare-thread")
              .class("oa-bare-thread")
              .attrs({ "data-testid": "bare-thread" })
              .children(
                h.div.class("oa-bare-thread-inner").children(
                  ...model.messages.map((msg) => {
                    if (msg.role === "user") {
                      return h.div
                        .key(msg.id)
                        .class("oa-bare-msg")
                        .attrs({ "data-role": "user", "data-testid": "bare-user-msg" })
                        .children(h.div.class("oa-bare-user-bubble").children(msg.text))
                    }
                    const hasActivity = msg.activity.length > 0
                    const hasReply = msg.text.length > 0
                    const hasRunningTool = msg.activity.some(
                      (item) =>
                        item.running === true &&
                        (item.kind === "command" || item.kind === "view")
                    )
                    const hasRunningThought = msg.activity.some(
                      (item) => item.running === true && item.kind === "thought"
                    )
                    const workingLabel = hasReply
                      ? "Responding…"
                      : hasRunningTool
                        ? "Working…"
                        : hasRunningThought
                          ? "Thinking…"
                          : "Working…"

                    return h.div
                      .key(msg.id)
                      .class("oa-bare-msg")
                      .attrs({ "data-role": "assistant", "data-testid": "bare-assistant-msg" })
                      .children(
                        h.div.class("oa-bare-assistant").children(
                          hasActivity
                            ? ActivityGroup(h, {
                                key: `act-${msg.id}`,
                                props: {
                                  items: [...msg.activity],
                                  streaming: msg.streaming,
                                  ...(msg.durationMs !== null
                                    ? { durationMs: msg.durationMs }
                                    : {})
                                }
                              })
                            : null,
                          hasReply
                            ? h.div
                                .key(`reply-${msg.id}`)
                                .attrs({ "data-testid": "bare-reply" })
                                .children(
                                  MarkdownView(h, {
                                    content: msg.text,
                                    className: "oa-bare-reply",
                                    streaming: msg.fadeActive
                                  })
                                )
                            : null,
                          msg.errorText.length > 0
                            ? h.div
                                .key(`err-${msg.id}`)
                                .class("oa-bare-error")
                                .attrs({ "data-testid": "bare-error" })
                                .children(msg.errorText)
                            : null,
                          msg.streaming ? WorkingRow(h, { label: workingLabel }) : null
                        )
                      )
                  })
                )
              )
          : null,
        h.div.key("bare-composer").class("oa-bare-composer-wrap").children(
          h.form
            .class("oa-bare-form")
            .on("submit", () => (isBusy ? BareMsg.Interrupt() : BareMsg.Submit()), {
              preventDefault: true
            })
            .children(
              h.div.class("oa-bare-bar").children(
                Textarea(h, {
                  value: model.draft,
                  placeholder: "Message OpenAgents",
                  rows: 1,
                  maxRows: 6,
                  autoResize: true,
                  autoFocus: true,
                  variant: "outline",
                  attrs: {
                    "aria-label": "Message",
                    "data-testid": "bare-input"
                  },
                  onInput: (value): BareMsg => BareMsg.DraftChanged({ value }),
                  onKeyDown: (evt): BareMsg | undefined => {
                    if (evt.key === "Enter" && !evt.shift && !evt.composing) {
                      return BareMsg.Submit()
                    }
                    return undefined
                  }
                }),
                isBusy
                  ? Button(h, {
                      type: "button",
                      color: "primary",
                      variant: "solid",
                      size: "sm",
                      pill: true,
                      uniform: true,
                      className: "oa-bare-submit",
                      onClick: BareMsg.Interrupt() as BareMsg,
                      attrs: {
                        "aria-label": "Stop",
                        "data-testid": "bare-stop"
                      },
                      children: Icon(h, { name: "stop", size: 14 })
                    })
                  : Button(h, {
                      type: "submit",
                      color: "primary",
                      variant: "solid",
                      size: "sm",
                      pill: true,
                      uniform: true,
                      disabled: !canSubmit,
                      className: "oa-bare-submit",
                      attrs: {
                        "aria-label": "Submit",
                        "data-testid": "bare-submit"
                      },
                      children: Icon(h, { name: "arrow-up", size: 16 })
                    })
              ),
              h.div
                .class("oa-bare-context-strip")
                .attrs({ "data-testid": "bare-context-strip" })
                .children(
                  WorkingDirPicker(h, {
                    key: "bare-cwd-picker",
                    props: {
                      cwd: model.cwd,
                      recentCwds: [...model.recentCwds],
                      disabled: isBusy,
                      testId: "bare-cwd-trigger"
                    },
                    onEmit: {
                      RequestedBrowse: () => BareMsg.RequestedPickCwd(),
                      SelectedDirectory: ({ path }) => BareMsg.SelectedCwd({ path })
                    }
                  })
                )
            )
        )
      )
  }
})
