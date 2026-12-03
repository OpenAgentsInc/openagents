import { uiFetch } from "./dom/httpTransport.ts"
import { Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import type { PtyStreamEvent } from "@openagentsinc/shared/pty-protocol.ts"
import { isTerminalUrl, parseTerminalFileLink } from "./terminal/ghostty/links.ts"
import { GhosttyTerminalSurface, resolveMonochromeThemeFromDom } from "./terminal/ghostty/surface.ts"

export const TerminalMountProps = Schema.Struct({
  sessionId: Schema.String,
  terminalId: Schema.String,
  label: Schema.String,
  cwd: Schema.optional(Schema.String),
  autoFocus: Schema.optional(Schema.Boolean),
  apiBaseUrl: Schema.optional(Schema.String)
})
export type TerminalMountProps = typeof TerminalMountProps.Type

export const TerminalMountModel = Schema.Struct({
  state: Schema.Literals(["loading", "connected", "exited", "error"]),
  exitCode: Schema.NullOr(Schema.Number),
  errorMessage: Schema.NullOr(Schema.String),
  selectionText: Schema.String,
  selectionLineStart: Schema.Number,
  selectionLineEnd: Schema.Number
})
export type TerminalMountModel = typeof TerminalMountModel.Type

export const TerminalMountMessage = UiSchema.TaggedEnum({
  BecameConnected: {},
  ExitedProcess: { exitCode: Schema.NullOr(Schema.Number) },
  FailedConnection: { message: Schema.String },
  ChangedSelection: {
    text: Schema.String,
    lineStart: Schema.Number,
    lineEnd: Schema.Number
  },
  ActivatedLink: {
    kind: Schema.Literals(["url", "file"]),
    target: Schema.String
  }
})
export type TerminalMountMessage = typeof TerminalMountMessage.Type

export const TerminalMountEvents = UiSchema.TaggedEnum({
  SelectionChanged: {
    terminalId: Schema.String,
    terminalLabel: Schema.String,
    text: Schema.String,
    lineStart: Schema.Number,
    lineEnd: Schema.Number
  },
  ActivatedFileLink: { path: Schema.String },
  ProcessExited: { terminalId: Schema.String, exitCode: Schema.NullOr(Schema.Number) },
  ConnectionFailed: { terminalId: Schema.String, message: Schema.String }
})
export type TerminalMountEvents = typeof TerminalMountEvents.Type

type MountSignal =
  | { readonly _tag: "Connected" }
  | { readonly _tag: "Exited"; readonly exitCode: number | null }
  | { readonly _tag: "Error"; readonly message: string }
  | {
    readonly _tag: "Selection"
    readonly text: string
    readonly lineStart: number
    readonly lineEnd: number
  }
  | { readonly _tag: "Link"; readonly kind: "url" | "file"; readonly target: string }

const encodeBase64Bytes = (binaryString: string): string => {
  const bytes = new Uint8Array(binaryString.length)
  for (let i = 0; i < binaryString.length; i += 1) {
    bytes[i] = binaryString.charCodeAt(i) & 0xff
  }
  let bin = ""
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]!)
  }
  return btoa(bin)
}

const AttachGhosttyTerminal = Mount.makeStream(
  "AttachGhosttyTerminal",
  {
    args: {
      sessionId: Schema.String,
      terminalId: Schema.String,
      cwd: Schema.String,
      autoFocus: Schema.Boolean,
      apiBaseUrl: Schema.String
    }
  },
  (node: HTMLElement, args) =>
    Stream.callback<MountSignal>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let disposed = false
          let surface: GhosttyTerminalSurface | null = null
          let streamAbort: AbortController | null = null
          let reconnectTimer: number | null = null
          let lastSeq = 0
          let writeChain: Promise<void> = Promise.resolve()
          let themeObserver: MutationObserver | null = null

          const base = args.apiBaseUrl.replace(/\/+$/, "")
          const tid = encodeURIComponent(args.terminalId)

          const postJson = (path: string, payload: Record<string, unknown>): Promise<void> =>
            uiFetch(`${base}${path}`, {
              method: "POST",
              credentials: "same-origin",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(payload)
            })
              .then(() => undefined)
              .catch(() => undefined)

          const enqueueInput = (data: string, encoding: "utf8" | "base64" = "utf8") => {
            if (disposed || data.length === 0) return
            writeChain = writeChain.then(() =>
              postJson(`/api/terminal/sessions/${tid}/input`, {
                sessionId: args.sessionId,
                data,
                encoding
              })
            )
          }

          const sendResize = (cols: number, rows: number) => {
            if (disposed) return
            void postJson(`/api/terminal/sessions/${tid}/resize`, {
              sessionId: args.sessionId,
              cols,
              rows
            })
          }

          const handleSsePayload = (ev: PtyStreamEvent) => {
            if (disposed || !surface) return
            if ("seq" in ev && typeof ev.seq === "number" && ev.seq > lastSeq) {
              lastSeq = ev.seq
            }
            if (ev.type === "snapshot") {
              surface.resetAndWrite(ev.history)
              Queue.offerUnsafe(queue, { _tag: "Connected" })
              if (ev.terminal.status === "exited") {
                Queue.offerUnsafe(queue, { _tag: "Exited", exitCode: ev.terminal.exitCode })
              }
              return
            }
            if (ev.type === "output") {
              surface.write(ev.data)
              return
            }
            if (ev.type === "cleared") {
              surface.resetAndWrite("")
              return
            }
            if (ev.type === "exited") {
              surface.write(
                `\r\n[process exited${ev.exitCode !== null ? ` with code ${ev.exitCode}` : ""}]\r\n`
              )
              Queue.offerUnsafe(queue, { _tag: "Exited", exitCode: ev.exitCode })
              return
            }
            if (ev.type === "error") {
              Queue.offerUnsafe(queue, { _tag: "Error", message: ev.message })
            }
          }

          const connectStream = async (attempt = 0): Promise<void> => {
            if (disposed) return
            streamAbort?.abort()
            const controller = new AbortController()
            streamAbort = controller

            const qs = new URLSearchParams({ sessionId: args.sessionId })
            if (lastSeq > 0) qs.set("afterSeq", String(lastSeq))

            try {
              const res = await uiFetch(`${base}/api/terminal/sessions/${tid}/stream?${qs.toString()}`, {
                method: "GET",
                credentials: "same-origin",
                headers: { accept: "text/event-stream" },
                signal: controller.signal
              })
              if (disposed) return
              if (!res.ok || !res.body) {
                const raw = await res.text().catch(() => "")
                let msg = `Terminal stream failed (${res.status})`
                try {
                  const parsed = JSON.parse(raw) as { error?: unknown }
                  if (typeof parsed.error === "string" && parsed.error.length > 0) msg = parsed.error
                } catch {
                  // ignore
                }
                Queue.offerUnsafe(queue, { _tag: "Error", message: msg })
                return
              }

              Queue.offerUnsafe(queue, { _tag: "Connected" })
              const reader = res.body.getReader()
              const decoder = new TextDecoder()
              let buf = ""
              let currentData: Array<string> = []

              while (!disposed && !controller.signal.aborted) {
                const { done, value } = await reader.read()
                if (done) break
                buf += decoder.decode(value, { stream: true })
                let nl = buf.indexOf("\n")
                while (nl !== -1) {
                  const line = buf.slice(0, nl).replace(/\r$/, "")
                  buf = buf.slice(nl + 1)
                  if (line === "") {
                    if (currentData.length > 0) {
                      const rawJson = currentData.join("\n")
                      currentData = []
                      try {
                        handleSsePayload(JSON.parse(rawJson) as PtyStreamEvent)
                      } catch {
                        // ignore malformed SSE frame
                      }
                    }
                  } else if (line.startsWith("data:")) {
                    currentData.push(line.slice(5).trimStart())
                  }
                  nl = buf.indexOf("\n")
                }
              }

              if (!disposed && !controller.signal.aborted) {
                const delay = Math.min(5_000, 400 * Math.pow(1.6, attempt))
                reconnectTimer = window.setTimeout(() => {
                  reconnectTimer = null
                  void connectStream(attempt + 1)
                }, delay)
              }
            } catch (err) {
              if (disposed || controller.signal.aborted) return
              if (attempt < 4) {
                const delay = Math.min(5_000, 500 * Math.pow(1.8, attempt))
                reconnectTimer = window.setTimeout(() => {
                  reconnectTimer = null
                  void connectStream(attempt + 1)
                }, delay)
              } else {
                Queue.offerUnsafe(queue, {
                  _tag: "Error",
                  message: err instanceof Error ? err.message : "Terminal connection lost"
                })
              }
            }
          }

          void (async () => {
            try {
              const created = await GhosttyTerminalSurface.create(node, {
                theme: resolveMonochromeThemeFromDom(),
                onData: (data) => enqueueInput(data, "utf8"),
                onBinary: (data) => enqueueInput(encodeBase64Bytes(data), "base64"),
                onReply: (data) => enqueueInput(data, "utf8"),
                onResize: (cols, rows) => sendResize(cols, rows),
                onSelectionChange: () => {
                  if (!surface) return
                  const text = surface.getSelection()
                  const pos = surface.getSelectionPosition()
                  Queue.offerUnsafe(queue, {
                    _tag: "Selection",
                    text,
                    lineStart: pos ? pos.start.y + 1 : 1,
                    lineEnd: pos ? pos.end.y + 1 : 1
                  })
                },
                onLinkActivate: (text) => {
                  if (isTerminalUrl(text)) {
                    window.open(text, "_blank", "noopener,noreferrer")
                    Queue.offerUnsafe(queue, { _tag: "Link", kind: "url", target: text })
                    return
                  }
                  const fileLink = parseTerminalFileLink(text, args.cwd)
                  if (fileLink) {
                    Queue.offerUnsafe(queue, { _tag: "Link", kind: "file", target: fileLink.path })
                  }
                }
              })
              if (disposed) {
                created.dispose()
                return
              }
              surface = created
              if (args.autoFocus) created.focus()

              if (typeof MutationObserver !== "undefined") {
                themeObserver = new MutationObserver(() => {
                  surface?.setTheme(resolveMonochromeThemeFromDom())
                })
                themeObserver.observe(document.documentElement, {
                  attributes: true,
                  attributeFilter: ["data-theme", "class"]
                })
              }

              void connectStream(0)
            } catch (err) {
              if (!disposed) {
                Queue.offerUnsafe(queue, {
                  _tag: "Error",
                  message: err instanceof Error ? err.message : String(err)
                })
              }
            }
          })()

          return () => {
            disposed = true
            if (reconnectTimer !== null) {
              window.clearTimeout(reconnectTimer)
              reconnectTimer = null
            }
            streamAbort?.abort()
            streamAbort = null
            themeObserver?.disconnect()
            themeObserver = null
            surface?.dispose()
            surface = null
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

/**
 * Isolated `@effect/ui` `Mount` wrapper around the `libghostty-vt` WASM Canvas 2D renderer.
 * Loaded strictly inside the lazy `TerminalWorkspace` chunk so zero terminal/WASM bytes
 * ship in the initial chat bundle.
 */
export const TerminalMount = Html.component({
  name: "TerminalMount",
  props: TerminalMountProps,
  model: TerminalMountModel,
  message: TerminalMountMessage,
  events: TerminalMountEvents,
  restore: false
}).make({
  init: () => ({
    state: "loading" as const,
    exitCode: null,
    errorMessage: null,
    selectionText: "",
    selectionLineStart: 1,
    selectionLineEnd: 1
  }),
  update: {
    BecameConnected: ($) => $.evolve({ state: "connected", errorMessage: null }),
    ExitedProcess: ($, { exitCode }) =>
      $.evolve({ state: "exited", exitCode }).emit(
        TerminalMountEvents.ProcessExited({ terminalId: $.props.terminalId, exitCode })
      ),
    FailedConnection: ($, { message }) =>
      $.evolve({ state: "error", errorMessage: message }).emit(
        TerminalMountEvents.ConnectionFailed({ terminalId: $.props.terminalId, message })
      ),
    ChangedSelection: ($, { text, lineStart, lineEnd }) =>
      $.evolve({
        selectionText: text,
        selectionLineStart: lineStart,
        selectionLineEnd: lineEnd
      }).emit(
        TerminalMountEvents.SelectionChanged({
          terminalId: $.props.terminalId,
          terminalLabel: $.props.label,
          text,
          lineStart,
          lineEnd
        })
      ),
    ActivatedLink: ($, { kind, target }) =>
      kind === "file"
        ? $.emit(TerminalMountEvents.ActivatedFileLink({ path: target }))
        : $.model
  },
  view: (h, model) =>
    h.div
      .class("oa-terminal-pane-surface")
      .attrs({
        "data-slot": "terminal-mount",
        "data-terminal-id": h.props.terminalId,
        "data-terminal-state": model.state,
        "data-testid": `terminal-surface-${h.props.terminalId}`
      })
      .children(
        h.div
          .class("oa-terminal-canvas-host")
          .attrs({ "data-slot": "terminal-canvas-host" })
          .onMount(
            AttachGhosttyTerminal({
              sessionId: h.props.sessionId,
              terminalId: h.props.terminalId,
              cwd: h.props.cwd ?? "",
              autoFocus: Boolean(h.props.autoFocus),
              apiBaseUrl: h.props.apiBaseUrl ?? ""
            }).pipe(
              Mount.map((sig) => {
                switch (sig._tag) {
                  case "Connected":
                    return TerminalMountMessage.BecameConnected()
                  case "Exited":
                    return TerminalMountMessage.ExitedProcess({ exitCode: sig.exitCode })
                  case "Error":
                    return TerminalMountMessage.FailedConnection({ message: sig.message })
                  case "Selection":
                    return TerminalMountMessage.ChangedSelection({
                      text: sig.text,
                      lineStart: sig.lineStart,
                      lineEnd: sig.lineEnd
                    })
                  case "Link":
                    return TerminalMountMessage.ActivatedLink({
                      kind: sig.kind,
                      target: sig.target
                    })
                }
              })
            )
          ),
        model.state === "error" && model.errorMessage !== null
          ? h.div
            .class("oa-terminal-overlay-error")
            .attrs({ role: "alert", "data-testid": "terminal-mount-error" })
            .children(h.span.class("font-mono text-xs text-primary").children(model.errorMessage))
          : null
      )
})
