/**
 * OpenAgents Web Cloud IDE Workbench Bridge (`window.__oaIdeBridge`) + shared Web helpers.
 *
 * Implements the exact same `invokeIde` / `onIdeEvent` contract as Electron Desktop
 * (`apps/desktop/src/preload/index.ts`) and iOS Mobile (`MobileIdeBridge.ts`), backed by
 * authenticated same-origin `openagents.com` Cloud APIs (`fetch(..., { credentials: "include" })`
 * + `EventSource` SSE for live interactive PTY terminals).
 *
 * Also exports shared browser helpers (`WEB_NEON_MODELS`, `formatWebTranscriptMarkdown`,
 * `askWebBtwInference`, `compactWebConversation`, `copyTextToClipboard`, `downloadJsonFile`)
 * used by both the full Web App (`App.ts`) and Bare Web (`entry.bare.ts`).
 */

export interface WebTranscriptActivity {
  readonly kind: string
  readonly command?: string | undefined
  readonly path?: string | undefined
  readonly exit?: number | null | undefined
  readonly found?: boolean | undefined
  readonly timedOut?: boolean | undefined
  readonly interrupted?: boolean | undefined
}

export interface WebTranscriptMessage {
  readonly id: string
  readonly role: "user" | "assistant" | string
  readonly text: string
  readonly activity?: ReadonlyArray<WebTranscriptActivity> | undefined
  readonly errorText?: string | undefined
  readonly startedAtMs?: number | undefined
}

export interface WebIdeBridgeHandle {
  readonly platform: "web"
  readonly invokeIde: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ) => Promise<T>
  readonly onIdeEvent: (listener: (event: unknown) => void) => () => void
  readonly setActiveConversation: (conversationId: string) => void
  readonly setTranscriptMessages: (messages: ReadonlyArray<WebTranscriptMessage>) => void
  readonly appendTranscriptMessage: (message: WebTranscriptMessage) => void
  readonly dispose: () => void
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

export interface EventSourceLike {
  onmessage: ((ev: { readonly data: string }) => void) | null
  onerror: (() => void) | null
  addEventListener?: (type: string, listener: (ev: { readonly data: string }) => void) => void
  close: () => void
}

interface WebIdePrefs {
  panelOpen: boolean
  panelWidth: number
  activePanelTab: "files" | "review" | "terminal" | "context"
  selectedModel: string
  notificationsEnabled: boolean
  interactiveApprovals: boolean
  fontSize: number
}

interface SavedPermissionRule {
  readonly id: string
  readonly action: string
  readonly resource: string
}

interface WebTermTab {
  id: string
  name: string
  running: boolean
  cwd: string
  shell: string
  scrollback: string
  source: EventSourceLike | null
}

interface CachedGitState {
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

const PREFS_STORAGE_KEY = "oa.web.ide.prefs.v1"
const PERMS_STORAGE_KEY = "oa.web.ide.savedPerms.v1"
const MAX_TERM_SCROLLBACK = 64_000

export const WEB_NEON_MODELS = [
  {
    id: "google/gemini-4-neon",
    name: "Gemini 4 Neon",
    contextLimit: 1_000_000,
    outputLimit: 65_536
  },
  {
    id: "google/gemini-4-carbon",
    name: "Gemini 4 Carbon",
    contextLimit: 1_000_000,
    outputLimit: 65_536
  },
  {
    id: "google/gemini-4-hydrogen",
    name: "Gemini 4 Hydrogen",
    contextLimit: 1_000_000,
    outputLimit: 65_536
  },
  {
    id: "google/gemini-4-argon",
    name: "Gemini 4 Argon",
    contextLimit: 1_000_000,
    outputLimit: 65_536
  },
  {
    id: "google/gemini-3.8-flash",
    name: "Gemini 3.8 Flash",
    contextLimit: 1_000_000,
    outputLimit: 65_536
  }
] as const

const ALLOWED_MODEL_IDS = new Set<string>(WEB_NEON_MODELS.map((m) => m.id))

const DEFAULT_PREFS: WebIdePrefs = {
  panelOpen: false,
  panelWidth: 440,
  activePanelTab: "review",
  selectedModel: "google/gemini-4-neon",
  notificationsEnabled: true,
  interactiveApprovals: false,
  fontSize: 13
}

const safeParseJson = (raw: string | null | undefined): Record<string, unknown> | null => {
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

const encodeQuery = (params: Record<string, string | number | undefined>): string => {
  const parts: Array<string> = []
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue
    const str = String(value)
    if (str.length === 0 && key !== "dir") continue
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(str)}`)
  }
  return parts.length > 0 ? `?${parts.join("&")}` : ""
}

export const formatWebTranscriptMarkdown = (
  sessionId: string,
  model: string,
  messages: ReadonlyArray<WebTranscriptMessage>
): string => {
  const lines: Array<string> = [
    "# OpenAgents Conversation Transcript",
    "",
    `- **Session:** \`${sessionId || "local"}\``,
    `- **Model:** \`${model || "google/gemini-4-neon"}\``,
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

export const askWebBtwInference = async (
  question: string,
  model: string,
  fetchFn: typeof globalThis.fetch = globalThis.fetch
): Promise<{ readonly ok: true; readonly answer: string } | { readonly ok: false; readonly error: string }> => {
  const trimmed = question.trim()
  if (!trimmed) return { ok: false, error: "Question is required." }
  const resolvedModel = ALLOWED_MODEL_IDS.has(model) ? model : "google/gemini-4-neon"
  try {
    const res = await fetchFn("/api/v1/inference", {
      method: "POST",
      credentials: "include",
      headers: {
        accept: "application/json",
        "content-type": "application/json"
      },
      body: JSON.stringify({
        model: resolvedModel,
        stream: false,
        messages: [
          {
            role: "system",
            content:
              "You are OpenAgents Quick Side Question (/btw). Answer concisely and accurately without assuming edits were applied to the main conversation."
          },
          { role: "user", content: trimmed }
        ]
      })
    })
    const raw = await res.text()
    const json = safeParseJson(raw)
    if (!res.ok) {
      const errMsg =
        typeof json?.["error"] === "string" && json["error"].trim().length > 0
          ? json["error"].trim()
          : res.status === 401
            ? "Sign in to OpenAgents to ask a quick side question."
            : `Side question failed (HTTP ${res.status})`
      return { ok: false, error: errMsg }
    }
    const choices = Array.isArray(json?.["choices"]) ? json["choices"] : []
    const first =
      choices.length > 0 && typeof choices[0] === "object" && choices[0] !== null
        ? (choices[0] as Record<string, unknown>)
        : null
    const msgObj =
      typeof first?.["message"] === "object" && first["message"] !== null
        ? (first["message"] as Record<string, unknown>)
        : null
    const answer = String(msgObj?.["content"] ?? json?.["output_text"] ?? "").trim()
    if (!answer) return { ok: false, error: "Empty response from Gemini 4 Neon." }
    return { ok: true, answer }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Network error contacting /api/v1/inference."
    }
  }
}

export const compactWebConversation = async (
  messages: ReadonlyArray<WebTranscriptMessage>,
  model: string,
  fetchFn: typeof globalThis.fetch = globalThis.fetch
): Promise<
  { readonly ok: true; readonly summary: string } | { readonly ok: false; readonly error: string }
> => {
  if (messages.length === 0) {
    return { ok: false, error: "No messages in this conversation to compact yet." }
  }
  const excerpt = messages
    .slice(-14)
    .map((m) => `${m.role.toUpperCase()}: ${m.text.slice(0, 900)}`)
    .join("\n\n")
  const resolvedModel = ALLOWED_MODEL_IDS.has(model) ? model : "google/gemini-4-neon"
  try {
    const res = await fetchFn("/api/v1/inference", {
      method: "POST",
      credentials: "include",
      headers: {
        accept: "application/json",
        "content-type": "application/json"
      },
      body: JSON.stringify({
        model: resolvedModel,
        stream: false,
        messages: [
          {
            role: "system",
            content:
              "Produce a terse bullet summary (max 6 bullets) of the goals, decisions, files touched, and next step from this coding conversation."
          },
          { role: "user", content: excerpt }
        ]
      })
    })
    const raw = await res.text()
    const json = safeParseJson(raw)
    if (!res.ok) {
      const errMsg =
        typeof json?.["error"] === "string" && json["error"].trim().length > 0
          ? json["error"].trim()
          : `Compaction summary failed (HTTP ${res.status})`
      return { ok: false, error: errMsg }
    }
    const choices = Array.isArray(json?.["choices"]) ? json["choices"] : []
    const first =
      choices.length > 0 && typeof choices[0] === "object" && choices[0] !== null
        ? (choices[0] as Record<string, unknown>)
        : null
    const msgObj =
      typeof first?.["message"] === "object" && first["message"] !== null
        ? (first["message"] as Record<string, unknown>)
        : null
    const summary = String(msgObj?.["content"] ?? json?.["output_text"] ?? "").trim()
    if (!summary) return { ok: false, error: "Empty compaction response." }
    return { ok: true, summary }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Network error while compacting session."
    }
  }
}

const defaultStorage = (): Pick<Storage, "getItem" | "setItem"> | null => {
  if (typeof window === "undefined") return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

const defaultCreateEventSource = (url: string): EventSourceLike =>
  new EventSource(url, { withCredentials: true }) as unknown as EventSourceLike

export const createWebIdeBridge = (deps: WebIdeBridgeDeps = {}): WebIdeBridgeHandle => {
  const fetchFn = deps.fetchFn ?? globalThis.fetch
  const createEventSource = deps.createEventSource ?? defaultCreateEventSource
  const storage = deps.storage !== undefined ? deps.storage : defaultStorage()
  const copyClipboard = deps.copyClipboard ?? copyTextToClipboard
  const downloadFile = deps.downloadFile ?? downloadJsonFile
  const postBareNative = deps.postBareNative ?? (() => {})
  const appVersion = deps.appVersion ?? "1.0.0"

  const listeners = new Set<(event: unknown) => void>()
  const emitIdeEvent = (event: Record<string, unknown>): void => {
    for (const listener of listeners) {
      try {
        listener(event)
      } catch {
        // isolate subscriber errors
      }
    }
  }

  const loadPrefs = (): WebIdePrefs => {
    if (!storage) return { ...DEFAULT_PREFS }
    try {
      const parsed = safeParseJson(storage.getItem(PREFS_STORAGE_KEY))
      if (!parsed) return { ...DEFAULT_PREFS }
      const rawModel = String(parsed["selectedModel"] ?? DEFAULT_PREFS.selectedModel)
      const selectedModel = ALLOWED_MODEL_IDS.has(rawModel)
        ? rawModel
        : DEFAULT_PREFS.selectedModel
      const rawTab = String(parsed["activePanelTab"] ?? DEFAULT_PREFS.activePanelTab)
      const activePanelTab: WebIdePrefs["activePanelTab"] =
        rawTab === "files" || rawTab === "review" || rawTab === "terminal" || rawTab === "context"
          ? rawTab
          : DEFAULT_PREFS.activePanelTab
      return {
        panelOpen: parsed["panelOpen"] === true,
        panelWidth: Math.max(300, Math.min(760, Number(parsed["panelWidth"] ?? 440) || 440)),
        activePanelTab,
        selectedModel,
        notificationsEnabled: parsed["notificationsEnabled"] !== false,
        interactiveApprovals: parsed["interactiveApprovals"] === true,
        fontSize: Math.max(11, Math.min(18, Number(parsed["fontSize"] ?? 13) || 13))
      }
    } catch {
      return { ...DEFAULT_PREFS }
    }
  }

  const savePrefs = (next: WebIdePrefs): void => {
    if (!storage) return
    try {
      storage.setItem(PREFS_STORAGE_KEY, JSON.stringify(next))
    } catch {
      // ignore storage quota errors
    }
  }

  const loadSavedPerms = (): Array<SavedPermissionRule> => {
    if (!storage) return []
    try {
      const raw = storage.getItem(PERMS_STORAGE_KEY)
      if (!raw) return []
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) return []
      return parsed
        .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
        .map((r) => ({
          id: String(r["id"] ?? ""),
          action: String(r["action"] ?? ""),
          resource: String(r["resource"] ?? "*")
        }))
        .filter((r) => r.id.length > 0 && r.action.length > 0)
    } catch {
      return []
    }
  }

  const savePerms = (rules: ReadonlyArray<SavedPermissionRule>): void => {
    if (!storage) return
    try {
      storage.setItem(PERMS_STORAGE_KEY, JSON.stringify(rules))
    } catch {
      // ignore
    }
  }

  let prefs: WebIdePrefs = loadPrefs()
  let savedPerms: Array<SavedPermissionRule> = loadSavedPerms()
  let activeConversationId = ""
  let workspaceCwd = "/workspace"
  let transcriptMessages: ReadonlyArray<WebTranscriptMessage> = []
  let cachedBranches: Array<string> = []
  let cachedWorktrees: Array<{ path: string; branch: string; head: string; isCurrent: boolean }> = []
  let cachedGit: CachedGitState = {
    isGitRepo: false,
    branch: "",
    totalAdditions: 0,
    totalDeletions: 0,
    files: [],
    patches: new Map()
  }
  let usageSnapshot = {
    sessionId: "",
    model: prefs.selectedModel,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0
  }
  let recentTools: Array<{ name: string; command: string; ok: boolean; atMs: number }> = []
  const termTabs = new Map<string, WebTermTab>()
  let activeTermId = ""

  const apiRequest = async (
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: Record<string, unknown>
  ): Promise<{ readonly status: number; readonly json: Record<string, unknown> | null } | null> => {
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
      return { status: res.status, json: safeParseJson(text) }
    } catch {
      return null
    }
  }

  const extractErr = (
    res: { readonly status: number; readonly json: Record<string, unknown> | null } | null,
    fallback: string
  ): string => {
    if (!res) return fallback
    const msg = res.json?.["error"] ?? res.json?.["message"]
    if (typeof msg === "string" && msg.trim().length > 0) return msg.trim()
    if (res.status === 401) return "Sign in to OpenAgents to access your Cloud workspace."
    if (res.status === 404) return "Start or select a Cloud conversation to inspect its workspace."
    if (res.status === 503) {
      return "No Cloud sandbox or connected Desktop host is attached to this session yet."
    }
    return `${fallback} (HTTP ${res.status})`
  }

  const requireSessionId = (): string | null => {
    const trimmed = activeConversationId.trim()
    return trimmed.length > 0 ? trimmed : null
  }

  const serializeTermTabs = (): Array<Record<string, unknown>> =>
    Array.from(termTabs.values()).map((t) => ({
      id: t.id,
      name: t.name,
      running: t.running,
      cwd: t.cwd,
      shell: t.shell,
      scrollback: t.scrollback
    }))

  const closeTermStream = (tab: WebTermTab): void => {
    if (!tab.source) return
    try {
      tab.source.close()
    } catch {
      // ignore close errors
    }
    tab.source = null
  }

  const closeAllTermStreams = (): void => {
    for (const tab of termTabs.values()) {
      closeTermStream(tab)
    }
    termTabs.clear()
    activeTermId = ""
  }

  const appendTermChunk = (tab: WebTermTab, chunk: string): void => {
    if (!chunk) return
    const combined = tab.scrollback + chunk
    tab.scrollback =
      combined.length > MAX_TERM_SCROLLBACK
        ? combined.slice(combined.length - MAX_TERM_SCROLLBACK)
        : combined
    emitIdeEvent({ kind: "term_data", tabId: tab.id, chunk })
  }

  const openTermStream = (sessionId: string, tab: WebTermTab): void => {
    if (tab.source || typeof EventSource === "undefined" && !deps.createEventSource) return
    const url = `/api/terminal/sessions/${encodeURIComponent(tab.id)}/stream${encodeQuery({ sessionId })}`
    try {
      const source = createEventSource(url)
      tab.source = source
      const handlePayload = (raw: string) => {
        const parsed = safeParseJson(raw)
        if (!parsed) return
        const evType = String(parsed["type"] ?? "")
        if (evType === "output" || evType === "snapshot") {
          const text =
            typeof parsed["data"] === "string"
              ? parsed["data"]
              : typeof parsed["scrollback"] === "string"
                ? parsed["scrollback"]
                : ""
          if (text) appendTermChunk(tab, text)
        } else if (evType === "exit") {
          tab.running = false
          emitIdeEvent({
            kind: "term_status",
            status: {
              tabId: tab.id,
              name: tab.name,
              running: false,
              cwd: tab.cwd,
              shell: tab.shell
            }
          })
        }
      }
      source.onmessage = (ev) => handlePayload(ev.data)
      source.addEventListener?.("output", (ev) => handlePayload(ev.data))
      source.addEventListener?.("snapshot", (ev) => handlePayload(ev.data))
      source.addEventListener?.("exit", (ev) => handlePayload(ev.data))
      source.onerror = () => {
        closeTermStream(tab)
      }
    } catch {
      tab.source = null
    }
  }

  const refreshGitState = async (): Promise<CachedGitState> => {
    const sid = requireSessionId()
    if (!sid) {
      cachedGit = {
        isGitRepo: false,
        branch: "",
        totalAdditions: 0,
        totalDeletions: 0,
        files: [],
        patches: new Map()
      }
      return cachedGit
    }
    const [diffRes, statusRes] = await Promise.all([
      apiRequest("GET", `/api/workspace/diff${encodeQuery({ sessionId: sid })}`),
      apiRequest("GET", `/api/workspace/git/status${encodeQuery({ sessionId: sid })}`)
    ])
    const diffJson = diffRes && diffRes.status >= 200 && diffRes.status < 300 ? diffRes.json : null
    const statusJson =
      statusRes && statusRes.status >= 200 && statusRes.status < 300 ? statusRes.json : null

    if (typeof diffJson?.["cwd"] === "string" && diffJson["cwd"].trim().length > 0) {
      workspaceCwd = diffJson["cwd"].trim()
    } else if (typeof statusJson?.["cwd"] === "string" && statusJson["cwd"].trim().length > 0) {
      workspaceCwd = statusJson["cwd"].trim()
    }

    const patches = new Map<string, string>()
    let totalAdditions = 0
    let totalDeletions = 0
    const rawFiles = Array.isArray(diffJson?.["files"]) ? diffJson["files"] : []
    const files = rawFiles
      .filter((f): f is Record<string, unknown> => typeof f === "object" && f !== null)
      .map((f) => {
        const p = String(f["path"] ?? "")
        const additions = Number(f["additions"] ?? 0) || 0
        const deletions = Number(f["deletions"] ?? 0) || 0
        totalAdditions += additions
        totalDeletions += deletions
        const patch = String(f["patch"] ?? "")
        if (p && patch) patches.set(p, patch)
        return {
          path: p,
          status: String(f["status"] ?? "modified"),
          staged: false,
          unstaged: true,
          additions,
          deletions
        }
      })

    if (Array.isArray(statusJson?.["branches"])) {
      const parsedBranches: Array<string> = []
      const parsedWorktrees: Array<{ path: string; branch: string; head: string; isCurrent: boolean }> = []
      for (const item of statusJson["branches"]) {
        if (typeof item !== "object" || item === null) continue
        const b = item as Record<string, unknown>
        const name = String(b["name"] ?? "")
        if (!name) continue
        if (b["isRemote"] !== true) parsedBranches.push(name)
        const wtPath = typeof b["worktreePath"] === "string" ? b["worktreePath"] : ""
        if (wtPath) {
          parsedWorktrees.push({
            path: wtPath,
            branch: name,
            head: "",
            isCurrent: b["current"] === true
          })
        }
      }
      cachedBranches = parsedBranches
      cachedWorktrees = parsedWorktrees
    }

    const isGitRepo = diffJson?.["isGitRepo"] === true || statusJson?.["isGitRepo"] === true
    const branch = String(diffJson?.["branch"] ?? statusJson?.["branch"] ?? "")
    cachedGit = {
      isGitRepo,
      branch,
      totalAdditions,
      totalDeletions,
      files,
      patches
    }
    return cachedGit
  }

  const refreshTermSessions = async (ensureOne: boolean): Promise<Array<Record<string, unknown>>> => {
    const sid = requireSessionId()
    if (!sid) return []
    const listRes = await apiRequest("GET", `/api/terminal/sessions${encodeQuery({ sessionId: sid })}`)
    const listJson = listRes && listRes.status >= 200 && listRes.status < 300 ? listRes.json : null
    const rawList = Array.isArray(listJson?.["terminals"]) ? listJson["terminals"] : []
    const liveIds = new Set<string>()
    for (const item of rawList) {
      if (typeof item !== "object" || item === null) continue
      const rec = item as Record<string, unknown>
      const tid = String(rec["terminalId"] ?? rec["id"] ?? "")
      if (!tid) continue
      liveIds.add(tid)
      const existing = termTabs.get(tid)
      const tab: WebTermTab = existing ?? {
        id: tid,
        name: String(rec["label"] ?? rec["name"] ?? `Terminal ${termTabs.size + 1}`),
        running: String(rec["status"] ?? "running") === "running",
        cwd: String(rec["cwd"] ?? workspaceCwd),
        shell: String(rec["shell"] ?? "sh"),
        scrollback: "",
        source: null
      }
      tab.running = String(rec["status"] ?? "running") === "running"
      tab.cwd = String(rec["cwd"] ?? tab.cwd)
      termTabs.set(tid, tab)
      openTermStream(sid, tab)
    }
    for (const [id, tab] of termTabs.entries()) {
      if (!liveIds.has(id)) {
        closeTermStream(tab)
        termTabs.delete(id)
      }
    }
    if (ensureOne && termTabs.size === 0) {
      const createRes = await apiRequest("POST", "/api/terminal/sessions", {
        sessionId: sid,
        label: "Terminal 1"
      })
      const createJson =
        createRes && createRes.status >= 200 && createRes.status < 300 ? createRes.json : null
      const info =
        (createJson?.["terminal"] as Record<string, unknown> | undefined) ?? createJson
      const tid = String(info?.["terminalId"] ?? info?.["id"] ?? "")
      if (tid) {
        const tab: WebTermTab = {
          id: tid,
          name: String(info?.["label"] ?? "Terminal 1"),
          running: true,
          cwd: String(info?.["cwd"] ?? workspaceCwd),
          shell: String(info?.["shell"] ?? "sh"),
          scrollback: "",
          source: null
        }
        termTabs.set(tid, tab)
        activeTermId = tid
        openTermStream(sid, tab)
      }
    }
    if (!activeTermId || !termTabs.has(activeTermId)) {
      activeTermId = Array.from(termTabs.keys())[0] ?? ""
    }
    return serializeTermTabs()
  }

  const syncToolsFromMessages = (messages: ReadonlyArray<WebTranscriptMessage>): void => {
    const tools: Array<{ name: string; command: string; ok: boolean; atMs: number }> = []
    for (const msg of messages) {
      for (const act of msg.activity ?? []) {
        if (act.kind === "command") {
          tools.push({
            name: "shell",
            command: act.command ?? "",
            ok: act.exit == null ? !act.timedOut && !act.interrupted : act.exit === 0,
            atMs: msg.startedAtMs ?? 0
          })
        } else if (act.kind === "view") {
          tools.push({
            name: "read",
            command: act.path ?? "",
            ok: act.found !== false,
            atMs: msg.startedAtMs ?? 0
          })
        }
      }
    }
    recentTools = tools.slice(-20).reverse()
    emitIdeEvent({
      kind: "diagnostics",
      diagnostics: {
        usage: usageSnapshot,
        recentTools
      }
    })
  }

  const invokeIde = async <T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<T> => {
    const reply = (obj: Record<string, unknown>): T => obj as T

    switch (method) {
      case "ideGetState": {
        const git = await refreshGitState()
        const tabs = serializeTermTabs()
        return reply({
          ok: true,
          platform: "web",
          cwd: workspaceCwd,
          prefs,
          models: WEB_NEON_MODELS,
          externalApps: [],
          git: {
            isGitRepo: git.isGitRepo,
            branch: git.branch,
            totalAdditions: git.totalAdditions,
            totalDeletions: git.totalDeletions,
            files: git.files
          },
          branches: cachedBranches,
          worktrees: cachedWorktrees,
          diagnostics: {
            usage: usageSnapshot,
            recentTools
          },
          terminalTabs: tabs,
          activeTerminalId: activeTermId,
          version: appVersion,
          buildNumber: "",
          channel: "web",
          versions: {
            electron: "",
            node: "",
            chrome: ""
          }
        })
      }

      case "ideSetPrefs": {
        const next: WebIdePrefs = { ...prefs }
        if (typeof params["panelOpen"] === "boolean") next.panelOpen = params["panelOpen"]
        if (typeof params["panelWidth"] === "number" && Number.isFinite(params["panelWidth"])) {
          next.panelWidth = Math.max(300, Math.min(760, Math.round(params["panelWidth"])))
        }
        if (
          params["activePanelTab"] === "files" ||
          params["activePanelTab"] === "review" ||
          params["activePanelTab"] === "terminal" ||
          params["activePanelTab"] === "context"
        ) {
          next.activePanelTab = params["activePanelTab"]
        }
        if (typeof params["selectedModel"] === "string" && ALLOWED_MODEL_IDS.has(params["selectedModel"])) {
          next.selectedModel = params["selectedModel"]
          usageSnapshot = { ...usageSnapshot, model: next.selectedModel }
          postBareNative({ method: "setModel", model: next.selectedModel })
        }
        if (typeof params["notificationsEnabled"] === "boolean") {
          next.notificationsEnabled = params["notificationsEnabled"]
        }
        if (typeof params["interactiveApprovals"] === "boolean") {
          next.interactiveApprovals = params["interactiveApprovals"]
          postBareNative({ method: "setGated", gated: next.interactiveApprovals })
        }
        if (typeof params["fontSize"] === "number" && Number.isFinite(params["fontSize"])) {
          next.fontSize = Math.max(11, Math.min(18, Math.round(params["fontSize"])))
        }
        prefs = next
        savePrefs(prefs)
        return reply({ ok: true, prefs })
      }

      case "ideListDir": {
        const sid = requireSessionId()
        if (!sid) {
          return reply({
            ok: false,
            error: "Start or select a Cloud conversation to browse workspace files."
          })
        }
        const relDir = String(params["relDir"] ?? "").replace(/^\/+/, "")
        const res = await apiRequest(
          "GET",
          `/api/workspace/tree${encodeQuery({ sessionId: sid, dir: relDir })}`
        )
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractErr(res, "Unable to read Cloud workspace") })
        }
        const json = res.json
        if (typeof json?.["cwd"] === "string" && json["cwd"].trim().length > 0) {
          workspaceCwd = json["cwd"].trim()
        }
        const rawEntries = Array.isArray(json?.["entries"]) ? json["entries"] : []
        const entries = rawEntries
          .filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
          .map((e) => ({
            name: String(e["name"] ?? ""),
            relPath: String(e["path"] ?? e["relPath"] ?? ""),
            isDir: e["kind"] === "dir" || e["isDir"] === true,
            size: Number(e["size"] ?? 0) || 0
          }))
          .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1))
        return reply({ ok: true, relDir: String(json?.["dir"] ?? relDir), entries })
      }

      case "ideSearchFiles": {
        const sid = requireSessionId()
        if (!sid) return reply({ ok: true, files: [] })
        const query = String(params["query"] ?? "").trim()
        const limit = Math.max(1, Math.min(100, Number(params["limit"] ?? 30) || 30))
        const res = await apiRequest(
          "GET",
          `/api/sessions/${encodeURIComponent(sid)}/mentions/files${encodeQuery({ q: query, limit })}`
        )
        if (res && res.status >= 200 && res.status < 300) {
          const rawFiles = Array.isArray(res.json?.["files"]) ? res.json["files"] : []
          const files = rawFiles
            .map((item) =>
              typeof item === "string"
                ? item
                : typeof item === "object" && item !== null
                  ? String((item as Record<string, unknown>)["path"] ?? "")
                  : ""
            )
            .filter((p) => p.length > 0)
          return reply({ ok: true, files })
        }
        return reply({ ok: true, files: [] })
      }

      case "ideReadFile": {
        const sid = requireSessionId()
        if (!sid) return reply({ ok: false, error: "Select a Cloud conversation first." })
        const relPath = String(params["relPath"] ?? "").replace(/^\/+/, "")
        if (!relPath) return reply({ ok: false, error: "File path is required." })
        const res = await apiRequest(
          "GET",
          `/api/workspace/file${encodeQuery({ sessionId: sid, path: relPath })}`
        )
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractErr(res, "Unable to read file") })
        }
        const json = res.json
        const content = String(json?.["content"] ?? "")
        return reply({
          ok: true,
          relPath: String(json?.["path"] ?? relPath),
          content,
          truncated: json?.["truncated"] === true,
          binary: false,
          lineCount: content.length === 0 ? 0 : content.split("\n").length,
          size: Number(json?.["bytes"] ?? content.length) || content.length
        })
      }

      case "ideWriteFile": {
        const sid = requireSessionId()
        if (!sid) return reply({ ok: false, error: "Select a Cloud conversation first." })
        const relPath = String(params["relPath"] ?? "").replace(/^\/+/, "")
        const content = String(params["content"] ?? "")
        const res = await apiRequest("PUT", "/api/workspace/file", {
          sessionId: sid,
          path: relPath,
          content
        })
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractErr(res, "Failed to save file") })
        }
        const lineCount = content.length === 0 ? 0 : content.split("\n").length
        return reply({
          ok: true,
          relPath: String(res.json?.["path"] ?? relPath),
          lineCount,
          size: Number(res.json?.["bytes"] ?? content.length) || content.length
        })
      }

      case "ideGitStatus": {
        const git = await refreshGitState()
        return reply({
          ok: true,
          git: {
            isGitRepo: git.isGitRepo,
            branch: git.branch,
            totalAdditions: git.totalAdditions,
            totalDeletions: git.totalDeletions,
            files: git.files
          }
        })
      }

      case "ideGitDiff": {
        const filePath = String(params["path"] ?? "")
        if (filePath && cachedGit.patches.has(filePath)) {
          return reply({ ok: true, patch: cachedGit.patches.get(filePath) ?? "" })
        }
        const git = await refreshGitState()
        const patch = filePath
          ? git.patches.get(filePath) ?? ""
          : Array.from(git.patches.values()).join("\n")
        return reply({ ok: true, patch })
      }

      case "ideGitWorktrees": {
        await refreshGitState()
        return reply({ ok: true, branches: cachedBranches, worktrees: cachedWorktrees })
      }

      case "ideGitSwitchBranch": {
        const sid = requireSessionId()
        const branch = String(params["branch"] ?? "").trim()
        if (!sid || !branch) return reply({ ok: false, error: "Session and branch name are required." })
        const res = await apiRequest("POST", "/api/workspace/git/action", {
          sessionId: sid,
          action: "switch_branch",
          branch
        })
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractErr(res, "Branch switch failed") })
        }
        const git = await refreshGitState()
        return reply({ ok: true, git })
      }

      case "ideGitCreateWorktree": {
        const sid = requireSessionId()
        const branch = String(params["branch"] ?? "").trim()
        if (!sid || !branch) return reply({ ok: false, error: "Session and branch name are required." })
        const res = await apiRequest("POST", "/api/workspace/git/action", {
          sessionId: sid,
          action: "create_branch",
          branch,
          useWorktree: true
        })
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractErr(res, "Worktree creation failed") })
        }
        const git = await refreshGitState()
        return reply({ ok: true, git })
      }

      case "ideGitCommit": {
        const sid = requireSessionId()
        const message = String(params["message"] ?? "").trim()
        if (!sid) return reply({ ok: false, error: "Select a Cloud conversation first." })
        if (!message) return reply({ ok: false, error: "Commit message is required." })
        const res = await apiRequest("POST", "/api/workspace/git/action", {
          sessionId: sid,
          action: "commit",
          commitMessage: message
        })
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractErr(res, "Commit failed") })
        }
        const git = await refreshGitState()
        return reply({ ok: true, git })
      }

      case "ideGitStage":
      case "ideGitUnstage":
      case "ideGitStageAll":
      case "ideGitUnstageAll":
      case "ideGitDiscard":
      case "ideGitInit": {
        return reply({
          ok: false,
          error: "Cloud sessions commit workspace changes directly via the Commit bar."
        })
      }

      case "ideTermStart": {
        const tabs = await refreshTermSessions(true)
        return reply({ ok: true, tabs, activeTabId: activeTermId })
      }

      case "ideTermCreate": {
        const sid = requireSessionId()
        if (!sid) return reply({ ok: false, tabs: [], error: "Start a Cloud conversation first." })
        const createRes = await apiRequest("POST", "/api/terminal/sessions", {
          sessionId: sid,
          label: `Terminal ${termTabs.size + 1}`
        })
        if (!createRes || createRes.status < 200 || createRes.status >= 300) {
          return reply({
            ok: false,
            tabs: serializeTermTabs(),
            error: extractErr(createRes, "Could not start Cloud terminal")
          })
        }
        const info =
          (createRes.json?.["terminal"] as Record<string, unknown> | undefined) ?? createRes.json
        const tid = String(info?.["terminalId"] ?? info?.["id"] ?? "")
        if (tid) {
          const tab: WebTermTab = {
            id: tid,
            name: String(info?.["label"] ?? `Terminal ${termTabs.size + 1}`),
            running: true,
            cwd: String(info?.["cwd"] ?? workspaceCwd),
            shell: String(info?.["shell"] ?? "sh"),
            scrollback: "",
            source: null
          }
          termTabs.set(tid, tab)
          activeTermId = tid
          openTermStream(sid, tab)
          return reply({ ok: true, tab, tabs: serializeTermTabs(), activeTabId: tid })
        }
        return reply({ ok: true, tabs: serializeTermTabs(), activeTabId: activeTermId })
      }

      case "ideTermWrite": {
        const sid = requireSessionId()
        const tabId = String(params["tabId"] ?? activeTermId)
        const data = String(params["data"] ?? "")
        if (!sid || !tabId || !data) return reply({ ok: false })
        const res = await apiRequest(
          "POST",
          `/api/terminal/sessions/${encodeURIComponent(tabId)}/input`,
          { sessionId: sid, data }
        )
        return reply({ ok: Boolean(res && res.status >= 200 && res.status < 300) })
      }

      case "ideTermInterrupt": {
        const sid = requireSessionId()
        const tabId = String(params["tabId"] ?? activeTermId)
        if (!sid || !tabId) return reply({ ok: false })
        await apiRequest("POST", `/api/terminal/sessions/${encodeURIComponent(tabId)}/input`, {
          sessionId: sid,
          data: "\u0003"
        })
        return reply({ ok: true })
      }

      case "ideTermClear": {
        const sid = requireSessionId()
        const tabId = String(params["tabId"] ?? activeTermId)
        const tab = termTabs.get(tabId)
        if (tab) tab.scrollback = ""
        if (sid && tabId) {
          await apiRequest("POST", `/api/terminal/sessions/${encodeURIComponent(tabId)}/clear`, {
            sessionId: sid
          })
        }
        return reply({ ok: true })
      }

      case "ideTermClose": {
        const sid = requireSessionId()
        const tabId = String(params["tabId"] ?? activeTermId)
        const tab = termTabs.get(tabId)
        if (tab) {
          closeTermStream(tab)
          termTabs.delete(tabId)
        }
        if (sid && tabId) {
          await apiRequest(
            "DELETE",
            `/api/terminal/sessions/${encodeURIComponent(tabId)}${encodeQuery({ sessionId: sid })}`
          )
        }
        activeTermId = Array.from(termTabs.keys())[0] ?? ""
        return reply({ ok: true, tabs: serializeTermTabs(), activeTabId: activeTermId })
      }

      case "ideTermRestart": {
        const tabId = String(params["tabId"] ?? activeTermId)
        if (tabId) await invokeIde("ideTermClose", { tabId })
        return invokeIde<T>("ideTermCreate", {})
      }

      case "ideAskBtw": {
        const question = String(params["question"] ?? "")
        const res = await askWebBtwInference(question, prefs.selectedModel, fetchFn)
        return reply(res.ok ? { ok: true, answer: res.answer } : { ok: false, error: res.error })
      }

      case "ideForkSession": {
        const sid = requireSessionId()
        if (!sid) return reply({ ok: false, error: "No active Cloud session to fork." })
        const res = await apiRequest("POST", `/api/sessions/${encodeURIComponent(sid)}/fork`, {})
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractErr(res, "Fork failed") })
        }
        const forkedId = String(
          res.json?.["forkedSessionId"] ??
            (res.json?.["conversation"] as Record<string, unknown> | undefined)?.["id"] ??
            res.json?.["sessionId"] ??
            res.json?.["id"] ??
            ""
        )
        return reply({
          ok: true,
          sessionId: forkedId || sid,
          notice: forkedId ? `Forked session (${forkedId.slice(0, 12)})` : "Forked session."
        })
      }

      case "ideRevertSession": {
        const sid = requireSessionId()
        if (!sid) return reply({ ok: false, error: "No active Cloud session to revert." })
        const res = await apiRequest("POST", `/api/sessions/${encodeURIComponent(sid)}/rewind`, {
          restoreFiles: params["files"] === true
        })
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractErr(res, "Revert failed") })
        }
        return reply({ ok: true, notice: "Reverted last Cloud turn." })
      }

      case "ideCompactSession": {
        const res = await compactWebConversation(transcriptMessages, prefs.selectedModel, fetchFn)
        if (!res.ok) return reply({ ok: false, error: res.error })
        await copyClipboard(res.summary)
        return reply({
          ok: true,
          summary: res.summary,
          notice: "Generated concise handoff summary and copied it to clipboard."
        })
      }

      case "ideExportTranscript": {
        if (transcriptMessages.length === 0) {
          return reply({ ok: false, error: "No conversation messages to copy yet." })
        }
        const markdown = formatWebTranscriptMarkdown(
          activeConversationId,
          prefs.selectedModel,
          transcriptMessages
        )
        const copied = await copyClipboard(markdown)
        return copied
          ? reply({ ok: true, notice: "Copied conversation Markdown to clipboard." })
          : reply({ ok: false, error: "Clipboard permission unavailable." })
      }

      case "ideExportDiagnostics": {
        const bundle = {
          app: "OpenAgents Web",
          version: appVersion,
          origin: typeof window !== "undefined" ? window.location.origin : "",
          model: prefs.selectedModel,
          interactiveApprovals: prefs.interactiveApprovals,
          activeSessionId: activeConversationId,
          workspaceCwd,
          usage: usageSnapshot,
          recentTools: recentTools.slice(0, 15),
          exportedAt: new Date().toISOString()
        }
        const text = JSON.stringify(bundle, null, 2)
        if (downloadFile("openagents-web-diagnostics.json", text)) {
          return reply({ ok: true, notice: "Downloaded openagents-web-diagnostics.json." })
        }
        const copied = await copyClipboard(text)
        return copied
          ? reply({ ok: true, notice: "Copied diagnostics JSON to clipboard." })
          : reply({ ok: false, error: "Could not export diagnostics bundle." })
      }

      case "ideReplyPermission": {
        const sid = String(params["sessionId"] ?? activeConversationId).trim()
        const rawId = String(params["id"] ?? "")
        const decision = String(params["decision"] ?? "once")
        const ticket = Number(rawId.replace(/^ticket-/, ""))
        if (sid && Number.isFinite(ticket) && ticket > 0) {
          await apiRequest("POST", `/api/sessions/${encodeURIComponent(sid)}/approve`, {
            ticket,
            answer: decision !== "reject",
            option: decision === "always" ? "always" : decision === "once" ? "allow_once" : "deny"
          })
        }
        if (decision === "always") {
          const action = String(params["action"] ?? rawId)
          savedPerms = [...savedPerms, { id: `perm_${Date.now()}`, action, resource: "*" }]
          savePerms(savedPerms)
        }
        return reply({ ok: true })
      }

      case "ideSavedPermissions":
        return reply({ ok: true, permissions: savedPerms })

      case "ideRemovePermission": {
        const id = String(params["id"] ?? "")
        savedPerms = savedPerms.filter((p) => p.id !== id)
        savePerms(savedPerms)
        return reply({ ok: true, permissions: savedPerms })
      }

      case "ideMcpStatus":
      case "ideMcpToggle": {
        const res = await apiRequest("GET", "/api/runtimes")
        const rawRuntimes =
          res && res.status >= 200 && res.status < 300 && Array.isArray(res.json?.["runtimes"])
            ? res.json["runtimes"]
            : []
        const origin = typeof window !== "undefined" ? window.location.origin : "https://openagents.com"
        const servers: Array<{ name: string; status: string; error: string }> = [
          { name: "openagents-cloud-mcp", status: "connected", error: "" },
          ...rawRuntimes
            .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
            .map((r) => ({
              name: String(r["label"] ?? r["name"] ?? r["id"] ?? "runtime"),
              status: String(r["status"] ?? "connected"),
              error: String(r["lastError"] ?? "")
            }))
        ]
        return reply({ ok: true, servers, configPath: `${origin}/mcp` })
      }

      case "ideCheckUpdate": {
        if (typeof window !== "undefined") {
          window.location.reload()
        }
        return reply({ ok: true })
      }

      case "ideNewWindow":
      case "ideOpenConfig":
      case "ideRevealPath":
      case "ideOpenInApp":
      case "ideSwitchFolder":
        return reply({ ok: false, error: "This action is only available on OpenAgents Desktop." })

      default:
        return reply({ ok: false, error: `Unsupported web IDE method: ${method}` })
    }
  }

  return {
    platform: "web",
    invokeIde,
    onIdeEvent: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setActiveConversation: (conversationId) => {
      const trimmed = conversationId.trim()
      if (trimmed === activeConversationId) return
      activeConversationId = trimmed
      usageSnapshot = { ...usageSnapshot, sessionId: trimmed }
      closeAllTermStreams()
      cachedGit = {
        isGitRepo: false,
        branch: "",
        totalAdditions: 0,
        totalDeletions: 0,
        files: [],
        patches: new Map()
      }
      cachedBranches = []
      cachedWorktrees = []
      if (trimmed) {
        void refreshGitState().then((git) => {
          emitIdeEvent({
            kind: "git",
            snapshot: {
              isGitRepo: git.isGitRepo,
              branch: git.branch,
              totalAdditions: git.totalAdditions,
              totalDeletions: git.totalDeletions,
              files: git.files
            }
          })
        })
      }
    },
    setTranscriptMessages: (messages) => {
      transcriptMessages = messages
      syncToolsFromMessages(messages)
    },
    appendTranscriptMessage: (message) => {
      const idx = transcriptMessages.findIndex((m) => m.id === message.id)
      const next =
        idx >= 0
          ? transcriptMessages.map((m, i) => (i === idx ? message : m))
          : [...transcriptMessages, message]
      transcriptMessages = next
      syncToolsFromMessages(next)
    },
    dispose: () => {
      closeAllTermStreams()
      listeners.clear()
    }
  }
}

interface WebIdeHostWindow extends Window {
  __oaIdeBridge?: WebIdeBridgeHandle
  electron?: unknown
  webkit?: { messageHandlers?: { oaDesktop?: unknown; oaMobile?: unknown } }
}

export const isStandaloneBrowserHost = (): boolean => {
  if (typeof window === "undefined") return false
  const w = window as unknown as WebIdeHostWindow
  if (w.electron || w.__oaIdeBridge) return false
  if (w.webkit?.messageHandlers?.oaDesktop || w.webkit?.messageHandlers?.oaMobile) return false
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
