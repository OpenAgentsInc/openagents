/**
 * OpenAgents Web Cloud IDE Workbench Bridge (`window.__oaIdeBridge`) + shared Web helpers.
 *
 * Thin browser `fetch` + `EventSource` transport adapter over `CloudIdeBridge.ts`.
 */
import {
  askCloudBtwInference,
  CLOUD_IDE_NEON_MODELS,
  compactCloudConversation,
  copyTextToClipboard,
  createCloudIdeBridge,
  downloadJsonFile,
  formatCloudTranscriptMarkdown,
  safeParseCloudJson,
  type CloudIdeBridgeHandle,
  type CloudIdeTransport,
  type CloudTranscriptActivity,
  type CloudTranscriptMessage
} from "./CloudIdeBridge.ts"

export type WebTranscriptActivity = CloudTranscriptActivity
export type WebTranscriptMessage = CloudTranscriptMessage
export type WebIdeBridgeHandle = Omit<CloudIdeBridgeHandle<"web">, "pushExternalIdeEvent">

export interface EventSourceLike {
  onmessage: ((ev: { readonly data: string }) => void) | null
  onerror: (() => void) | null
  addEventListener?: (type: string, listener: (ev: { readonly data: string }) => void) => void
  close: () => void
}

export interface WebIdeBridgeDeps {
  readonly fetchFn?: typeof globalThis.fetch
  readonly createEventSource?: (url: string) => EventSourceLike
  readonly storage?: Pick<Storage, "getItem" | "setItem"> | null
  readonly copyClipboard?: (text: string) => Promise<boolean>
  readonly downloadFile?: (filename: string, content: string) => boolean
  readonly postBareNative?: (msg: Record<string, unknown>) => void
  readonly appVersion?: string
}

export const WEB_NEON_MODELS = CLOUD_IDE_NEON_MODELS
export const formatWebTranscriptMarkdown = formatCloudTranscriptMarkdown
export { copyTextToClipboard, downloadJsonFile }

const makeFetchRequestJson =
  (fetchFn: typeof globalThis.fetch): CloudIdeTransport["requestJson"] =>
  async (method, path, body) => {
    try {
      const headers: Record<string, string> = { accept: "application/json" }
      let encodedBody: string | undefined
      if (body !== undefined) {
        headers["content-type"] = "application/json"
        encodedBody = JSON.stringify(body)
      }
      const res = await fetchFn(path, {
        method,
        credentials: "include",
        headers,
        ...(encodedBody !== undefined ? { body: encodedBody } : {})
      })
      const text = await res.text()
      return { status: res.status, json: safeParseCloudJson(text) }
    } catch {
      return null
    }
  }

export const askWebBtwInference = (
  question: string,
  model: string,
  fetchFn: typeof globalThis.fetch = globalThis.fetch
) => askCloudBtwInference(question, model, makeFetchRequestJson(fetchFn))

export const compactWebConversation = (
  messages: ReadonlyArray<WebTranscriptMessage>,
  model: string,
  fetchFn: typeof globalThis.fetch = globalThis.fetch
) => compactCloudConversation(messages, model, makeFetchRequestJson(fetchFn))

const defaultCreateEventSource = (url: string): EventSourceLike =>
  new EventSource(url, { withCredentials: true }) as unknown as EventSourceLike

export const createWebIdeBridge = (deps: WebIdeBridgeDeps = {}): WebIdeBridgeHandle => {
  const fetchFn = deps.fetchFn ?? globalThis.fetch
  const createEventSource = deps.createEventSource ?? defaultCreateEventSource
  const appVersion = deps.appVersion ?? "1.0.0"

  const transport: CloudIdeTransport = {
    requestJson: makeFetchRequestJson(fetchFn),
    openSse: (path, handlers) => {
      if (typeof EventSource === "undefined" && !deps.createEventSource) return null
      const source = createEventSource(path)
      const forward = (raw: string): void => {
        const parsed = safeParseCloudJson(raw)
        if (parsed) handlers.onEvent(parsed)
      }
      source.onmessage = (ev) => forward(ev.data)
      source.addEventListener?.("output", (ev) => forward(ev.data))
      source.addEventListener?.("snapshot", (ev) => forward(ev.data))
      source.addEventListener?.("exit", (ev) => forward(ev.data))
      source.onerror = () => handlers.onClose()
      return {
        close: () => {
          source.close()
        }
      }
    }
  }

  return createCloudIdeBridge({
    transport,
    prefsStorageKey: "oa.web.ide.prefs.v1",
    permsStorageKey: "oa.web.ide.savedPerms.v1",
    storage: deps.storage,
    copyClipboard: deps.copyClipboard,
    downloadFile: deps.downloadFile ?? downloadJsonFile,
    postBareNative: deps.postBareNative,
    unsupportedMethodLabel: "web",
    onCheckUpdate: () => {
      if (typeof window !== "undefined") window.location.reload()
    },
    getHostInfo: () => {
      const origin = typeof window !== "undefined" ? window.location.origin : ""
      return {
        platform: "web" as const,
        appLabel: "OpenAgents Web",
        version: appVersion,
        buildNumber: "",
        channel: "web",
        mcpConfigPath: `${origin || "https://openagents.com"}/mcp`,
        origin,
        diagnosticsFilename: "openagents-web-diagnostics.json"
      }
    }
  })
}

interface WebIdeHostWindow extends Window {
  __oaIdeBridge?: WebIdeBridgeHandle
  OpenAgentsDesktop?: unknown
  electron?: unknown
  __OA_MOBILE_INIT__?: unknown
  webkit?: { messageHandlers?: { oaMobile?: unknown } }
}

export const isStandaloneBrowserHost = (): boolean => {
  if (typeof window === "undefined") return false
  const w = window as unknown as WebIdeHostWindow
  if (w.OpenAgentsDesktop || w.electron || w.__oaIdeBridge) return false
  if (w.__OA_MOBILE_INIT__ || w.webkit?.messageHandlers?.oaMobile) return false
  return true
}

export const installWebIdeBridgeIfBrowser = (
  deps: WebIdeBridgeDeps = {}
): WebIdeBridgeHandle | null => {
  if (!isStandaloneBrowserHost()) return null
  const handle = createWebIdeBridge(deps)
  ;(window as unknown as WebIdeHostWindow).__oaIdeBridge = handle
  return handle
}
