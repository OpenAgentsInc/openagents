// Firm reason: 6 (Shared types, Neon catalog, and pure formatting/SSE helpers for CloudIdeBridge).
import { DEFAULT_PROVIDER_MODELS } from "@openagentsinc/shared/provider-accounts.ts"

export interface CloudTranscriptActivity {
  readonly kind: string
  readonly command?: string | undefined
  readonly path?: string | undefined
  readonly exit?: number | null | undefined
  readonly found?: boolean | undefined
  readonly timedOut?: boolean | undefined
  readonly interrupted?: boolean | undefined
}

export interface CloudTranscriptMessage {
  readonly id: string
  readonly role: "user" | "assistant" | string
  readonly text: string
  readonly activity?: ReadonlyArray<CloudTranscriptActivity> | undefined
  readonly errorText?: string | undefined
  readonly startedAtMs?: number | undefined
}

export interface CloudIdeModelSpec {
  readonly id: string
  readonly name: string
  readonly contextLimit: number
  readonly outputLimit: number
}

export interface CloudIdePrefs {
  panelOpen: boolean
  panelWidth: number
  activePanelTab: "files" | "review" | "terminal" | "context"
  selectedModel: string
  colorTheme: string
  notificationsEnabled: boolean
  interactiveApprovals: boolean
  fontSize: number
}

export interface SavedPermissionRule {
  readonly id: string
  readonly action: string
  readonly resource: string
}

export interface CloudIdeHttpResponse {
  readonly status: number
  readonly json: Record<string, unknown> | null
}

export interface CloudIdeSseSubscription {
  readonly close: () => Promise<void> | void
}

export interface CloudIdeSseHandlers {
  readonly tabId: string
  readonly onEvent: (payload: Record<string, unknown>) => void
  readonly onClose: () => void
}

export interface CloudIdeTransport {
  readonly requestJson: (
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: Record<string, unknown>
  ) => Promise<CloudIdeHttpResponse | null>
  readonly openSse: (
    path: string,
    handlers: CloudIdeSseHandlers
  ) => Promise<CloudIdeSseSubscription | null> | CloudIdeSseSubscription | null
}

export type CloudIdePlatform = "web" | "ios" | "android"
export type CloudIdeHapticStyle = "light" | "medium" | "selection"

export interface CloudIdeHostInfo {
  readonly platform: CloudIdePlatform
  readonly appLabel: string
  readonly version: string
  readonly buildNumber: string
  readonly channel: string
  readonly mcpConfigPath: string
  readonly origin?: string | undefined
  readonly apiOrigin?: string | undefined
  readonly sharePlatformLabel?: string | undefined
  readonly diagnosticsFilename?: string | undefined
}

export interface CloudIdeBridgeConfig<P extends CloudIdePlatform = CloudIdePlatform> {
  readonly transport: CloudIdeTransport
  readonly prefsStorageKey: string
  readonly permsStorageKey: string
  readonly getHostInfo: () => CloudIdeHostInfo & { readonly platform: P }
  readonly initialConversationId?: string | undefined
  readonly syncPrefsOnBoot?: boolean | undefined
  readonly storage?: Pick<Storage, "getItem" | "setItem"> | null | undefined
  readonly copyClipboard?: ((text: string) => Promise<boolean>) | undefined
  readonly downloadFile?: ((filename: string, content: string) => boolean) | undefined
  readonly shareText?: ((title: string, text: string) => Promise<void>) | undefined
  readonly postAppNative?: ((msg: Record<string, unknown>) => void) | undefined
  readonly onHaptic?: ((style: CloudIdeHapticStyle) => void) | undefined
  readonly onCheckUpdate?: (() => Promise<void> | void) | undefined
  readonly onLogout?: (() => Promise<void>) | undefined
  readonly unsupportedMethodLabel?: string | undefined
  readonly btwSystemPrompt?: string | undefined
  readonly compactExcerptTurns?: number | undefined
  readonly compactExcerptChars?: number | undefined
}

export interface CloudIdeBridgeHandle<P extends CloudIdePlatform = CloudIdePlatform> {
  readonly platform: P
  readonly invokeIde: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ) => Promise<T>
  readonly onIdeEvent: (listener: (event: unknown) => void) => () => void
  readonly pushExternalIdeEvent: (payload: Record<string, unknown>) => void
  readonly setActiveConversation: (conversationId: string) => void
  readonly setTranscriptMessages: (messages: ReadonlyArray<CloudTranscriptMessage>) => void
  readonly appendTranscriptMessage: (message: CloudTranscriptMessage) => void
  readonly dispose: () => void
}

export interface CloudTermTab {
  id: string
  name: string
  running: boolean
  cwd: string
  shell: string
  scrollback: string
  stream: CloudIdeSseSubscription | null
  opening: boolean
}

export interface CachedGitState {
  isGitRepo: boolean
  branch: string
  totalAdditions: number
  totalDeletions: number
  files: Array<{
    path: string
    status: string
    staged: boolean
    unstaged: boolean
    additions: number
    deletions: number
  }>
  patches: Map<string, string>
}

export const MAX_TERM_SCROLLBACK = 64_000
export const DEFAULT_CLOUD_IDE_MODEL_ID = "agent-q/agent-q"
const DEFAULT_NEON_OUTPUT_LIMIT = 65_536

/**
 * Canonical Agent Q + cloud model catalog derived from `@openagentsinc/shared` (#14457).
 */
export const CLOUD_IDE_NEON_MODELS: ReadonlyArray<CloudIdeModelSpec> = Object.freeze([
  {
    id: DEFAULT_CLOUD_IDE_MODEL_ID,
    name: "Agent Q",
    contextLimit: 262_144,
    outputLimit: 32_768
  },
  ...DEFAULT_PROVIDER_MODELS.openagents
    .filter((m) => m.id.startsWith("google/gemini-4-"))
    .map((m) => ({
      id: m.id,
      name: m.label,
      contextLimit: m.contextWindow,
      outputLimit: DEFAULT_NEON_OUTPUT_LIMIT
    }))
])

export const ALLOWED_MODEL_IDS = new Set<string>([DEFAULT_CLOUD_IDE_MODEL_ID])

export const DEFAULT_PREFS: CloudIdePrefs = {
  panelOpen: false,
  panelWidth: 440,
  activePanelTab: "review",
  selectedModel: DEFAULT_CLOUD_IDE_MODEL_ID,
  colorTheme: "darklit",
  notificationsEnabled: true,
  interactiveApprovals: false,
  fontSize: 13
}

export const safeParseCloudJson = (
  raw: string | null | undefined
): Record<string, unknown> | null => {
  if (!raw || raw.trim().length === 0) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return null
  } catch {
    return null
  }
}

export const encodeCloudQuery = (params: Record<string, string | number | undefined>): string => {
  const parts: Array<string> = []
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue
    const str = String(value)
    if (str.length === 0 && key !== "dir") continue
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(str)}`)
  }
  return parts.length > 0 ? `?${parts.join("&")}` : ""
}

export const createCloudIdeSseFrameParser = (
  onEvent: (payload: Record<string, unknown>) => void
): ((rawChunk: string) => void) => {
  let sseBuf = ""
  return (rawChunk: string): void => {
    sseBuf += rawChunk
    const frames = sseBuf.split(/\r?\n\r?\n/)
    sseBuf = frames.pop() ?? ""
    for (const frame of frames) {
      const dataLines: Array<string> = []
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart())
        }
      }
      if (dataLines.length === 0) continue
      const parsed = safeParseCloudJson(dataLines.join("\n"))
      if (parsed) onEvent(parsed)
    }
  }
}

export const formatCloudTranscriptMarkdown = (
  sessionId: string,
  model: string,
  messages: ReadonlyArray<CloudTranscriptMessage>
): string => {
  const lines: Array<string> = [
    "# OpenAgents Conversation Transcript",
    "",
    `- **Session:** \`${sessionId || "local"}\``,
    `- **Model:** \`${model || DEFAULT_CLOUD_IDE_MODEL_ID}\``,
    `- **Exported:** ${new Date().toISOString()}`,
    ""
  ]
  for (const msg of messages) {
    lines.push(msg.role === "user" ? "## User" : "## Assistant")
    lines.push("")
    if (msg.text.trim().length > 0) {
      lines.push(msg.text.trim())
      lines.push("")
    }
    const acts = msg.activity ?? []
    if (acts.length > 0) {
      for (const act of acts) {
        if (act.kind === "command") {
          lines.push(`- \`$ ${act.command ?? ""}\`${act.exit != null ? ` (exit ${act.exit})` : ""}`)
        } else if (act.kind === "view") {
          lines.push(`- Viewed \`${act.path ?? ""}\``)
        }
      }
      lines.push("")
    }
    if (msg.errorText) {
      lines.push(`> Error: ${msg.errorText}`)
      lines.push("")
    }
  }
  return lines.join("\n").trim() + "\n"
}

export const copyTextToClipboard = async (text: string): Promise<boolean> => {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // fall through
    }
  }
  return false
}

export const downloadJsonFile = (filename: string, content: string): boolean => {
  if (typeof document === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) {
    return false
  }
  try {
    const blob = new Blob([content], { type: "application/json;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = filename
    link.style.display = "none"
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    return true
  } catch {
    return false
  }
}

export const defaultCloudStorage = (): Pick<Storage, "getItem" | "setItem"> | null => {
  if (typeof window === "undefined") return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

