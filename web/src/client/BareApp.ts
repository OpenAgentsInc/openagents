import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { Button } from "../ui/Button.ts"
import { Icon } from "../ui/Icon.ts"
import { MarkdownView } from "../ui/Markdown.ts"
import { Textarea } from "../ui/Textarea.ts"

interface NativeDesktopMessageHandler {
  readonly postMessage: (payload: unknown) => void
}

interface NativeDesktopWindow {
  readonly webkit?: {
    readonly messageHandlers?: {
      readonly oaDesktop?: NativeDesktopMessageHandler | undefined
    } | undefined
  } | undefined
  __oaBareAck?: ((id: string, accepted: boolean) => void) | undefined
  __oaBareEvent?: ((raw: unknown) => void) | undefined
  __oaBareFocus?: (() => void) | undefined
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
const eventListeners = new Set<(event: BareWorkerEvent) => void>()
let nextRequestSeq = 0

const getNativeHandler = (): NativeDesktopMessageHandler | undefined => {
  if (typeof window === "undefined") return undefined
  return (window as unknown as NativeDesktopWindow).webkit?.messageHandlers?.oaDesktop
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
  Schema.Struct({ kind: Schema.Literal("ended"), ending: Schema.String, text: Schema.String })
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
    default:
      return null
  }
}

export const dispatchBareWorkerEvent = (raw: unknown): void => {
  const ev = parseBareWorkerEvent(raw)
  if (ev === null) return
  for (const listener of eventListeners) {
    listener(ev)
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
  getNativeHandler()?.postMessage({ method: "drag" })
}

export const BareBlock = Schema.Union([
  Schema.Struct({
    id: Schema.String,
    kind: Schema.Literal("thought"),
    text: Schema.String
  }),
  Schema.Struct({
    id: Schema.String,
    kind: Schema.Literal("tool"),
    toolKind: Schema.Literals(["command", "view"]),
    label: Schema.String,
    running: Schema.Boolean,
    exit: Schema.NullOr(Schema.Number),
    timedOut: Schema.Boolean,
    output: Schema.String
  }),
  Schema.Struct({
    id: Schema.String,
    kind: Schema.Literal("reply"),
    text: Schema.String
  }),
  Schema.Struct({
    id: Schema.String,
    kind: Schema.Literal("error"),
    text: Schema.String
  })
])
export type BareBlock = typeof BareBlock.Type

export const BareMessage = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  blocks: Schema.Array(BareBlock),
  streaming: Schema.Boolean
})
export type BareMessage = typeof BareMessage.Type

export const BareMsg = UiSchema.TaggedEnum({
  DraftChanged: { value: Schema.String },
  Submit: {},
  SubmitAck: { accepted: Schema.Boolean },
  Interrupt: {},
  WorkerEvent: { event: BareWorkerEvent },
  ToggleBlock: { id: Schema.String }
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
          const handler = getNativeHandler()
          if (!handler) {
            resolve(BareMsg.SubmitAck({ accepted: true }))
            return
          }
          ensureNativeDispatchers()
          const id = `bare_${++nextRequestSeq}`
          pendingAcks.set(id, (accepted) => resolve(BareMsg.SubmitAck({ accepted })))
          handler.postMessage({ id, method: "submit", text })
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
      getNativeHandler()?.postMessage({ method: "interrupt" })
    })
  )
}

const bareWorkerEventsSubscription = Subscription.make(
  "openagents/BareWorkerEvents",
  Stream.callback<BareMsg>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        ensureNativeDispatchers()
        const listener = (event: BareWorkerEvent) => {
          Queue.offerUnsafe(queue, BareMsg.WorkerEvent({ event }))
        }
        eventListeners.add(listener)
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
  nextSeq: Schema.Number,
  messages: Schema.Array(BareMessage),
  expandedIds: Schema.Array(Schema.String)
})
export type BareModel = typeof BareModel.Type

let threadStickyBottom = true
let programmaticScroll = false

export const installThreadScrollTracking = (): void => {
  if (typeof document === "undefined") return
  document.addEventListener(
    "scroll",
    (event) => {
      if (programmaticScroll) return
      const target = event.target
      if (target instanceof HTMLElement && target.dataset.testid === "bare-thread") {
        const distanceFromBottom = target.scrollHeight - target.scrollTop - target.clientHeight
        threadStickyBottom = distanceFromBottom < 48
      }
    },
    { capture: true, passive: true }
  )
}

export const scrollThreadToBottom = (force = false): void => {
  if (typeof document === "undefined") return
  if (force) {
    threadStickyBottom = true
  } else if (!threadStickyBottom) {
    return
  }
  const applyScroll = () => {
    const el = document.querySelector<HTMLElement>('[data-testid="bare-thread"]')
    if (!el) return
    if (!force && !threadStickyBottom) return
    programmaticScroll = true
    el.scrollTop = el.scrollHeight
    queueMicrotask(() => {
      programmaticScroll = false
    })
  }
  applyScroll()
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      applyScroll()
      requestAnimationFrame(applyScroll)
    })
  }
}

const applyWorkerEvent = (model: BareModel, event: BareWorkerEvent): BareModel => {
  if (model.messages.length === 0) return model
  const lastIdx = model.messages.length - 1
  const last = model.messages[lastIdx]
  if (!last || last.role !== "assistant") return model

  let nextSeq = model.nextSeq
  const blocks = [...last.blocks]
  let streaming = last.streaming

  switch (event.kind) {
    case "thought": {
      if (event.text.length === 0) return model
      const prev = blocks[blocks.length - 1]
      if (prev && prev.kind === "thought") {
        blocks[blocks.length - 1] = { ...prev, text: prev.text + event.text }
      } else {
        nextSeq += 1
        blocks.push({ id: `blk-${nextSeq}`, kind: "thought", text: event.text })
      }
      break
    }
    case "ask": {
      nextSeq += 1
      blocks.push({
        id: `blk-${nextSeq}`,
        kind: "tool",
        toolKind: "command",
        label: event.command || "command",
        running: true,
        exit: null,
        timedOut: false,
        output: ""
      })
      break
    }
    case "command": {
      let matched = -1
      for (let i = blocks.length - 1; i >= 0; i -= 1) {
        const b = blocks[i]
        if (b && b.kind === "tool" && b.toolKind === "command" && b.running) {
          if (b.label === event.command || matched === -1) {
            matched = i
            if (b.label === event.command) break
          }
        }
      }
      if (matched !== -1) {
        const cur = blocks[matched]!
        if (cur.kind === "tool") {
          blocks[matched] = {
            ...cur,
            label: event.command || cur.label,
            running: false,
            exit: event.exit,
            timedOut: event.timedOut,
            output: event.output
          }
        }
      } else {
        nextSeq += 1
        blocks.push({
          id: `blk-${nextSeq}`,
          kind: "tool",
          toolKind: "command",
          label: event.command || "command",
          running: false,
          exit: event.exit,
          timedOut: event.timedOut,
          output: event.output
        })
      }
      break
    }
    case "view": {
      nextSeq += 1
      blocks.push({
        id: `blk-${nextSeq}`,
        kind: "tool",
        toolKind: "view",
        label: event.path,
        running: false,
        exit: event.found ? 0 : 1,
        timedOut: false,
        output: ""
      })
      break
    }
    case "reply": {
      if (event.text.length === 0) return model
      const prev = blocks[blocks.length - 1]
      if (prev && prev.kind === "reply") {
        blocks[blocks.length - 1] = { ...prev, text: prev.text + event.text }
      } else {
        nextSeq += 1
        blocks.push({ id: `blk-${nextSeq}`, kind: "reply", text: event.text })
      }
      break
    }
    case "ended": {
      streaming = false
      for (let i = 0; i < blocks.length; i += 1) {
        const b = blocks[i]
        if (b && b.kind === "tool" && b.running) {
          blocks[i] = { ...b, running: false }
        }
      }
      const isErr =
        event.ending === "error" || event.ending === "failed" || event.ending === "usage_limit"
      if (isErr && event.text.trim().length > 0) {
        nextSeq += 1
        blocks.push({ id: `blk-${nextSeq}`, kind: "error", text: event.text.trim() })
      }
      break
    }
  }

  const nextMessages = [...model.messages]
  nextMessages[lastIdx] = { ...last, blocks, streaming }
  scrollThreadToBottom(false)

  return {
    ...model,
    nextSeq,
    streaming,
    messages: nextMessages
  }
}

export const BareApp = Html.component({
  name: "BareApp",
  model: BareModel,
  message: BareMsg,
  restore: false
}).make({
  init: () => ({
    draft: "",
    submitting: false,
    streaming: false,
    nextSeq: 0,
    messages: [],
    expandedIds: []
  }),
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
          blocks: [],
          streaming: false
        },
        {
          id: `msg-${assistantSeq}`,
          role: "assistant",
          text: "",
          blocks: [],
          streaming: true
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
      if (last && last.role === "assistant" && last.blocks.length === 0) {
        return $.evolve({
          submitting: false,
          streaming: false,
          messages: prev.slice(0, -1)
        })
      }
      return $.evolve({ submitting: false, streaming: false })
    },
    Interrupt: ($) => {
      if (!$.model.streaming) return $.model
      return $.run(InterruptBareTurn.make())
    },
    WorkerEvent: ($, msg) => applyWorkerEvent($.model, msg.event),
    ToggleBlock: ($, msg) => {
      const exists = $.model.expandedIds.includes(msg.id)
      return $.evolve({
        expandedIds: exists
          ? $.model.expandedIds.filter((id) => id !== msg.id)
          : [...$.model.expandedIds, msg.id]
      })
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
                    return h.div
                      .key(msg.id)
                      .class("oa-bare-msg")
                      .attrs({ "data-role": "assistant", "data-testid": "bare-assistant-msg" })
                      .children(
                        h.div.class("oa-bare-assistant").children(
                          ...msg.blocks.map((block) => {
                            const expanded = model.expandedIds.includes(block.id)
                            if (block.kind === "thought") {
                              return h.div
                                .key(block.id)
                                .class("oa-bare-thought")
                                .attrs({ "data-testid": "bare-thought" })
                                .children(
                                  Button(h, {
                                    variant: "ghost",
                                    color: "secondary",
                                    size: "xs",
                                    className: "oa-bare-thought-toggle",
                                    onClick: BareMsg.ToggleBlock({ id: block.id }) as BareMsg,
                                    children: [
                                      Icon(h, {
                                        name: expanded ? "chevron-down" : "chevron-right",
                                        size: 13
                                      }),
                                      h.span("Thinking")
                                    ]
                                  }),
                                  expanded
                                    ? h.div.class("oa-bare-thought-body").children(block.text)
                                    : null
                                )
                            }
                            if (block.kind === "tool") {
                              const hasOutput = block.output.trim().length > 0
                              const failed =
                                !block.running &&
                                (block.timedOut || (block.exit !== null && block.exit !== 0))
                              const iconName = block.running
                                ? "loader"
                                : failed
                                  ? "alert-circle"
                                  : block.toolKind === "view"
                                    ? "file-text"
                                    : "terminal"
                              const stateAttr = block.running
                                ? "running"
                                : failed
                                  ? "error"
                                  : "done"
                              const labelText =
                                block.toolKind === "view" ? `Read ${block.label}` : block.label
                              return h.div
                                .key(block.id)
                                .class("oa-bare-tool")
                                .attrs({
                                  "data-testid": "bare-tool",
                                  "data-tool-state": stateAttr
                                })
                                .children(
                                  Button(h, {
                                    variant: "ghost",
                                    color: "secondary",
                                    size: "xs",
                                    block: true,
                                    className: "oa-bare-tool-head",
                                    onClick: hasOutput
                                      ? (BareMsg.ToggleBlock({ id: block.id }) as BareMsg)
                                      : undefined,
                                    children: [
                                      h.span
                                        .class("oa-bare-tool-icon")
                                        .attrs({ "data-state": stateAttr })
                                        .children(Icon(h, { name: iconName, size: 13 })),
                                      h.span.class("oa-bare-tool-label").children(labelText),
                                      hasOutput
                                        ? h.span
                                            .class("oa-bare-tool-chevron")
                                            .children(
                                              Icon(h, {
                                                name: expanded ? "chevron-down" : "chevron-right",
                                                size: 13
                                              })
                                            )
                                        : null
                                    ]
                                  }),
                                  expanded && hasOutput
                                    ? h.pre
                                        .class("oa-bare-tool-output")
                                        .attrs({ "data-testid": "bare-tool-output" })
                                        .children(h.code(block.output))
                                    : null
                                )
                            }
                            if (block.kind === "error") {
                              return h.div
                                .key(block.id)
                                .class("oa-bare-error")
                                .attrs({ "data-testid": "bare-error" })
                                .children(block.text)
                            }
                            return h.div
                              .key(block.id)
                              .attrs({ "data-testid": "bare-reply" })
                              .children(
                                MarkdownView(h, {
                                  content: block.text,
                                  className: "oa-bare-reply"
                                })
                              )
                          }),
                          msg.streaming && msg.blocks.length === 0
                            ? h.div.class("oa-bare-streaming-dot")
                            : null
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
              )
            )
        )
      )
  }
})
