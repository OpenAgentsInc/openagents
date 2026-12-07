/**
 * The thread's Terminal view on the IDE bridge.
 *
 * `TerminalWorkspace` speaks the terminal HTTP API (`/api/terminal/sessions`)
 * through the kit's one transport seam (`setUiHttpTransport`). The desktop app
 * has no such origin: its shells are PTY tabs behind `invokeIde`. This
 * transport answers the terminal routes from the bridge and passes every
 * other request to `fetch`, so the view is the same component in both shells.
 */
import type {
  PtyStreamEvent,
  PtyTerminalInfo,
  PtyTerminalListResponse
} from "@openagentsinc/shared/pty-protocol.ts"
import { setUiHttpTransport } from "@openagentsinc/ui/dom"
import { getAppIdeBridge, type IdeHostBridge } from "../app/bridge.ts"

type IdeResult = Record<string, unknown>

const TERMINAL_ROUTE = /\/api\/terminal\/sessions(?:\/([^/?]+))?(?:\/(input|resize|clear|stream))?(?:\?|$)/

const text = (value: unknown): string => (typeof value === "string" ? value : "")
const record = (value: unknown): IdeResult | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as IdeResult) : null

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

const failed = (error: string): Response => json({ error, code: "upstream_error" }, 502)

const toInfo = (tab: IdeResult, sessionId: string): PtyTerminalInfo => ({
  terminalId: text(tab["id"]),
  sessionId,
  label: text(tab["name"]) || "Shell",
  cwd: text(tab["cwd"]),
  shell: text(tab["shell"]),
  cols: 80,
  rows: 24,
  pid: typeof tab["pid"] === "number" ? tab["pid"] : null,
  status: tab["running"] === false && typeof tab["exitCode"] === "number" ? "exited" : "running",
  exitCode: typeof tab["exitCode"] === "number" ? tab["exitCode"] : null,
  signal: null,
  createdAtMs: 0,
  lastActivityMs: 0,
  seq: 0,
  plane: "local"
})

const tabsOf = (result: IdeResult | null): ReadonlyArray<IdeResult> =>
  Array.isArray(result?.["tabs"])
    ? result["tabs"].flatMap((tab) => (record(tab) !== null ? [tab as IdeResult] : []))
    : []

const bodyOf = (init: RequestInit | undefined): IdeResult => {
  if (typeof init?.body !== "string") return {}
  try {
    return record(JSON.parse(init.body)) ?? {}
  } catch {
    return {}
  }
}

const decodeInput = (body: IdeResult): string => {
  const data = text(body["data"])
  if (body["encoding"] !== "base64") return data
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(data), (char) => char.charCodeAt(0)))
  } catch {
    return ""
  }
}

/** One terminal's output as the event stream the terminal surface reads. */
const streamTerminal = (
  bridge: IdeHostBridge,
  invoke: NonNullable<IdeHostBridge["invokeIde"]>,
  terminalId: string,
  sessionId: string,
  signal: AbortSignal | null | undefined
): Response => {
  const encoder = new TextEncoder()
  let seq = 0
  let stop: (() => void) | undefined
  const body = new ReadableStream<Uint8Array>({
    start: async (controller) => {
      let open = true
      const send = (event: PtyStreamEvent) => {
        if (open) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
      }
      const close = () => {
        if (!open) return
        open = false
        stop?.()
        try {
          controller.close()
        } catch {
          // already closed
        }
      }
      signal?.addEventListener("abort", close, { once: true })
      // Output that arrives while the shell starts is held, then sent after the snapshot.
      const held: Array<PtyStreamEvent> = []
      let started = false
      const push = (event: PtyStreamEvent) => (started ? send(event) : held.push(event))
      stop = bridge.onIdeEvent?.((raw) => {
        const event = record(raw)
        if (event === null) return
        if (event["kind"] === "term_data" && event["tabId"] === terminalId) {
          push({ type: "output", terminalId, data: text(event["chunk"]), seq: ++seq })
          return
        }
        const status = record(event["status"])
        if (event["kind"] === "term_status" && status?.["tabId"] === terminalId && status["running"] === false) {
          push({
            type: "exited",
            terminalId,
            exitCode: typeof status["exitCode"] === "number" ? status["exitCode"] : null,
            signal: null,
            seq: ++seq
          })
        }
      })
      try {
        const result = record(await invoke<IdeResult>("ideTermStart", { tabId: terminalId }))
        const tab = record(result?.["tab"])
        if (result === null || result["ok"] === false || tab === null) {
          send({
            type: "error",
            terminalId,
            message: text(result?.["error"]) || "The shell didn't start.",
            code: "pty_spawn_failed"
          })
          close()
          return
        }
        send({
          type: "snapshot",
          terminal: toInfo(tab, sessionId),
          history: text(result["scrollback"]) || text(tab["scrollback"]),
          seq: ++seq,
          truncated: false
        })
        started = true
        for (const event of held) send(event)
      } catch (error) {
        send({
          type: "error",
          terminalId,
          message: error instanceof Error ? error.message : "The shell didn't start.",
          code: "pty_spawn_failed"
        })
        close()
      }
    },
    cancel: () => stop?.()
  })
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
}

/** Answers one terminal request from the bridge, or null when it is not a terminal request. */
export const answerIdeTerminalRequest = async (
  bridge: IdeHostBridge,
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response | null> => {
  const invoke = bridge.invokeIde
  if (invoke === undefined) return null
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  const match = TERMINAL_ROUTE.exec(url)
  if (match === null) return null
  const terminalId = match[1] !== undefined ? decodeURIComponent(match[1]) : ""
  const action = match[2] ?? ""
  const method = (init?.method ?? "GET").toUpperCase()
  const query = new URLSearchParams(url.includes("?") ? url.slice(url.indexOf("?") + 1) : "")
  const body = bodyOf(init)
  const sessionId = query.get("sessionId") ?? text(body["sessionId"])
  const call = async (name: string, params: IdeResult = {}): Promise<IdeResult | null> =>
    record(await invoke<IdeResult>(name, params))

  try {
    if (terminalId.length === 0) {
      if (method === "GET") {
        const list: PtyTerminalListResponse = {
          sessionId,
          plane: "local",
          terminals: tabsOf(await call("ideTermList")).map((tab) => toInfo(tab, sessionId))
        }
        return json(list)
      }
      if (method === "POST") {
        const created = await call("ideTermCreate")
        const tab = record(created?.["tab"])
        if (created === null || created["ok"] === false || tab === null) {
          return failed(text(created?.["error"]) || "The shell didn't open.")
        }
        return json({ terminal: toInfo(tab, sessionId) })
      }
      return null
    }
    if (action === "stream") return streamTerminal(bridge, invoke, terminalId, sessionId, init?.signal)
    if (action === "input") {
      const data = decodeInput(body)
      if (data.length > 0) await call("ideTermWrite", { tabId: terminalId, data })
      return json({ ok: true })
    }
    if (action === "resize") {
      await call("ideTermResize", { tabId: terminalId, cols: body["cols"], rows: body["rows"] })
      return json({ ok: true })
    }
    if (action === "clear") {
      await call("ideTermClear", { tabId: terminalId })
      return json({ ok: true })
    }
    if (method === "DELETE") {
      await call("ideTermClose", { tabId: terminalId })
      return json({ ok: true })
    }
    return null
  } catch (error) {
    return failed(error instanceof Error ? error.message : "The terminal didn't answer.")
  }
}

/**
 * Routes the kit's terminal requests to the IDE bridge of a host whose
 * terminal is a PTY on this machine. Every other request goes to `fetch`.
 */
export const installIdeTerminalTransport = (): boolean => {
  const bridge = getAppIdeBridge()
  if (bridge?.invokeIde === undefined) return false
  if (bridge.platform !== undefined && bridge.platform !== "electron") return false
  setUiHttpTransport(async (input, init) => {
    const answered = await answerIdeTerminalRequest(bridge, input, init)
    return answered ?? globalThis.fetch(input, init)
  })
  return true
}
