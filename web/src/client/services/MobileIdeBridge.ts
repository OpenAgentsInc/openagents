/**
 * OpenAgents iOS Mobile Cloud IDE Workbench Bridge (`window.__oaIdeBridge`).
 *
 * Implements the exact same `invokeIde` / `onIdeEvent` contract as Electron Desktop
 * (`apps/desktop/src/preload/index.ts`), backed by live authenticated `openagents.com`
 * Cloud APIs (proxied via `MobileBridgeHost.swift` WorkOS AppAuth `http.request` &
 * `http.sseOpen`) plus native iOS capabilities (`mobile.haptic`, `mobile.shareText`,
 * `MobileCloudSessionBridge` model & approval sync).
 */
import type { BareMessage } from "../BareApp.ts"
import {
  getInitialMobileMeta,
  invokeMobileRpc,
  subscribeMobileEvents,
  type MobileBridgeEvent,
  type MobileHttpResponsePayload
} from "./MobileBridge.ts"

export interface MobileIdeBridgeHandle {
  readonly platform: "ios" | "android"
  readonly invokeIde: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ) => Promise<T>
  readonly onIdeEvent: (listener: (event: unknown) => void) => () => void
  readonly setActiveConversation: (conversationId: string) => void
  readonly setTranscriptMessages: (messages: ReadonlyArray<BareMessage>) => void
  readonly appendTranscriptMessage: (message: BareMessage) => void
  readonly dispose: () => void
}

export interface MobileIdeBridgeDeps {
  readonly invokeRpc?: typeof invokeMobileRpc
  readonly subscribeEvents?: typeof subscribeMobileEvents
  readonly postBareNative?: (msg: Record<string, unknown>) => void
  readonly getMeta?: typeof getInitialMobileMeta
  readonly storage?: Pick<Storage, "getItem" | "setItem"> | null
  readonly copyClipboard?: (text: string) => Promise<boolean>
}

interface MobileIdePrefs {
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

interface MobileTermTab {
  id: string
  name: string
  running: boolean
  cwd: string
  shell: string
  scrollback: string
  streamId: string | null
  sseBuf: string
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

const PREFS_STORAGE_KEY = "oa.mobile.ide.prefs.v1"
const PERMS_STORAGE_KEY = "oa.mobile.ide.savedPerms.v1"
const MAX_TERM_SCROLLBACK = 64_000

export const MOBILE_NEON_MODELS = [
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

const ALLOWED_MODEL_IDS = new Set<string>(MOBILE_NEON_MODELS.map((m) => m.id))

const DEFAULT_PREFS: MobileIdePrefs = {
  panelOpen: false,
  panelWidth: 440,
  activePanelTab: "review",
  selectedModel: "google/gemini-4-neon",
  notificationsEnabled: true,
  interactiveApprovals: false,
  fontSize: 13
}

const safeParseJson = (raw: string | undefined): Record<string, unknown> | null => {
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

const formatTranscriptMarkdown = (
  sessionId: string,
  model: string,
  messages: ReadonlyArray<BareMessage>
): string => {
  const lines: Array<string> = [
    "# OpenAgents Conversation Transcript",
    "",
    `- **Session:** \`${sessionId || "local"}\``,
    `- **Model:** \`${model}\``,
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
    if (msg.activity.length > 0) {
      for (const act of msg.activity) {
        if (act.kind === "command") {
          lines.push(`- \`$ ${act.command}\`${act.exit !== null ? ` (exit ${act.exit})` : ""}`)
        } else if (act.kind === "view") {
          lines.push(`- Viewed \`${act.path}\``)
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

const extractHttpError = (res: MobileHttpResponsePayload | null, fallback: string): string => {
  if (!res) return fallback
  const body = safeParseJson(res.body)
  const msg = body?.["error"] ?? body?.["message"]
  if (typeof msg === "string" && msg.trim().length > 0) return msg.trim()
  if (res.status === 401) return "Sign in to OpenAgents to access your Cloud workspace."
  if (res.status === 404) return "Start or select a Cloud conversation to inspect its workspace."
  if (res.status === 503) {
    return "No Cloud sandbox or connected Desktop host is attached to this session yet."
  }
  return `${fallback} (HTTP ${res.status})`
}

const defaultCopyClipboard = async (text: string): Promise<boolean> => {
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

const defaultStorage = (): Pick<Storage, "getItem" | "setItem"> | null => {
  if (typeof window === "undefined") return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export const createMobileIdeBridge = (deps: MobileIdeBridgeDeps = {}): MobileIdeBridgeHandle => {
  const rpc = deps.invokeRpc ?? invokeMobileRpc
  const subscribe = deps.subscribeEvents ?? subscribeMobileEvents
  const postBareNative = deps.postBareNative ?? (() => {})
  const getMeta = deps.getMeta ?? getInitialMobileMeta
  const storage = deps.storage !== undefined ? deps.storage : defaultStorage()
  const copyClipboard = deps.copyClipboard ?? defaultCopyClipboard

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

  const loadPrefs = (): MobileIdePrefs => {
    if (!storage) return { ...DEFAULT_PREFS }
    try {
      const raw = storage.getItem(PREFS_STORAGE_KEY)
      const parsed = safeParseJson(raw ?? undefined)
      if (!parsed) return { ...DEFAULT_PREFS }
      const rawModel = String(parsed["selectedModel"] ?? DEFAULT_PREFS.selectedModel)
      const selectedModel = ALLOWED_MODEL_IDS.has(rawModel)
        ? rawModel
        : DEFAULT_PREFS.selectedModel
      const rawTab = String(parsed["activePanelTab"] ?? DEFAULT_PREFS.activePanelTab)
      const activePanelTab: MobileIdePrefs["activePanelTab"] =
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

  const savePrefs = (next: MobileIdePrefs): void => {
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

  let prefs: MobileIdePrefs = loadPrefs()
  let savedPerms: Array<SavedPermissionRule> = loadSavedPerms()
  let activeConversationId = getMeta()?.initialConversationId ?? ""
  let workspaceCwd = "/workspace"
  let transcriptMessages: ReadonlyArray<BareMessage> = []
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
    sessionId: activeConversationId,
    model: prefs.selectedModel,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0
  }
  let recentTools: Array<{ name: string; command: string; ok: boolean; atMs: number }> = []
  const termTabs = new Map<string, MobileTermTab>()
  const streamToTermId = new Map<string, string>()
  let activeTermId = ""
  let sseSeq = 0

  // Sync persisted model & approval preferences to native Swift bridge on boot
  postBareNative({ method: "setModel", model: prefs.selectedModel })
  postBareNative({ method: "setGated", gated: prefs.interactiveApprovals })

  const apiRequest = async (
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    body?: Record<string, unknown>
  ): Promise<MobileHttpResponsePayload | null> => {
    try {
      const headers: Record<string, string> = { accept: "application/json" }
      let encodedBody: string | undefined
      if (body !== undefined) {
        headers["content-type"] = "application/json"
        encodedBody = JSON.stringify(body)
      }
      return await rpc<MobileHttpResponsePayload>("http.request", {
        method,
        path,
        headers,
        ...(encodedBody !== undefined ? { body: encodedBody } : {})
      })
    } catch {
      return null
    }
  }

  const requireSessionId = (): string | null => {
    const trimmed = activeConversationId.trim()
    return trimmed.length > 0 ? trimmed : null
  }

  const triggerHaptic = (style: "light" | "medium" | "selection" = "light"): void => {
    void rpc("mobile.haptic", { style }).catch(() => undefined)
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

  const closeTermStream = async (tab: MobileTermTab): Promise<void> => {
    if (!tab.streamId) return
    const sid = tab.streamId
    tab.streamId = null
    streamToTermId.delete(sid)
    await rpc("http.sseClose", { streamId: sid }).catch(() => undefined)
  }

  const closeAllTermStreams = (): void => {
    for (const tab of termTabs.values()) {
      void closeTermStream(tab)
    }
    termTabs.clear()
    streamToTermId.clear()
    activeTermId = ""
  }

  const openTermStream = async (sessionId: string, tab: MobileTermTab): Promise<void> => {
    if (tab.streamId) return
    sseSeq += 1
    const streamId = `mobile_term_${sseSeq}_${tab.id}`
    tab.streamId = streamId
    streamToTermId.set(streamId, tab.id)
    const path = `/api/terminal/sessions/${encodeURIComponent(tab.id)}/stream${encodeQuery({ sessionId })}`
    try {
      const res = await rpc<Record<string, unknown>>("http.sseOpen", {
        streamId,
        path,
        headers: { accept: "text/event-stream" }
      })
      const status = Number(res?.["status"] ?? 200)
      if (status < 200 || status >= 300) {
        tab.streamId = null
        streamToTermId.delete(streamId)
      }
    } catch {
      tab.streamId = null
      streamToTermId.delete(streamId)
    }
  }

  const appendTermChunk = (tab: MobileTermTab, chunk: string): void => {
    if (!chunk) return
    const combined = tab.scrollback + chunk
    tab.scrollback =
      combined.length > MAX_TERM_SCROLLBACK
        ? combined.slice(combined.length - MAX_TERM_SCROLLBACK)
        : combined
    emitIdeEvent({ kind: "term_data", tabId: tab.id, chunk })
  }

  const processTerminalSseChunk = (tab: MobileTermTab, rawChunk: string): void => {
    tab.sseBuf += rawChunk
    const frames = tab.sseBuf.split(/\r?\n\r?\n/)
    tab.sseBuf = frames.pop() ?? ""
    for (const frame of frames) {
      const dataLines: Array<string> = []
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart())
        }
      }
      if (dataLines.length === 0) continue
      const parsed = safeParseJson(dataLines.join("\n"))
      if (!parsed) continue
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
  }

  const unsubMobileEvents = subscribe((ev: MobileBridgeEvent) => {
    const payload =
      typeof ev.payload === "object" && ev.payload !== null
        ? (ev.payload as Record<string, unknown>)
        : null
    if (!payload) return

    if (ev.topic === "http.sseChunk") {
      const streamId = String(payload["streamId"] ?? "")
      const tabId = streamToTermId.get(streamId)
      if (!tabId) return
      const tab = termTabs.get(tabId)
      if (!tab) return
      const chunk = String(payload["chunk"] ?? "")
      processTerminalSseChunk(tab, chunk)
      return
    }

    if (ev.topic === "http.sseEnd" || ev.topic === "http.sseError") {
      const streamId = String(payload["streamId"] ?? "")
      const tabId = streamToTermId.get(streamId)
      if (!tabId) return
      streamToTermId.delete(streamId)
      const tab = termTabs.get(tabId)
      if (tab) {
        tab.streamId = null
      }
      return
    }

    if (ev.topic === "ide.event") {
      const kind = String(payload["kind"] ?? "")
      if (kind === "session") {
        const sid = String(payload["sessionId"] ?? "").trim()
        if (sid && sid !== activeConversationId) {
          activeConversationId = sid
          usageSnapshot = { ...usageSnapshot, sessionId: sid }
        }
        return
      }
      if (kind === "usage" && typeof payload["usage"] === "object" && payload["usage"] !== null) {
        const u = payload["usage"] as Record<string, unknown>
        usageSnapshot = {
          sessionId: String(u["sessionId"] ?? activeConversationId),
          model: String(u["model"] ?? prefs.selectedModel),
          inputTokens: Number(u["inputTokens"] ?? usageSnapshot.inputTokens) || 0,
          outputTokens: Number(u["outputTokens"] ?? usageSnapshot.outputTokens) || 0,
          reasoningTokens: Number(u["reasoningTokens"] ?? usageSnapshot.reasoningTokens) || 0,
          cacheReadTokens: Number(u["cacheReadTokens"] ?? usageSnapshot.cacheReadTokens) || 0,
          cacheWriteTokens: Number(u["cacheWriteTokens"] ?? usageSnapshot.cacheWriteTokens) || 0,
          costUsd: Number(u["costUsd"] ?? usageSnapshot.costUsd) || 0
        }
        emitIdeEvent({ kind: "usage", usage: usageSnapshot })
        return
      }
      if (kind === "cwd") {
        const cwd = String(payload["cwd"] ?? "").trim()
        if (cwd) {
          workspaceCwd = cwd
          emitIdeEvent({ kind: "cwd", cwd })
        }
        return
      }
      if (kind === "permission_asked") {
        triggerHaptic("medium")
        emitIdeEvent(payload)
        return
      }
      emitIdeEvent(payload)
    }
  })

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
    const diffJson = diffRes && diffRes.status >= 200 && diffRes.status < 300 ? safeParseJson(diffRes.body) : null
    const statusJson = statusRes && statusRes.status >= 200 && statusRes.status < 300 ? safeParseJson(statusRes.body) : null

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
    const listJson = listRes && listRes.status >= 200 && listRes.status < 300 ? safeParseJson(listRes.body) : null
    const rawList = Array.isArray(listJson?.["terminals"]) ? listJson["terminals"] : []
    const liveIds = new Set<string>()
    for (const item of rawList) {
      if (typeof item !== "object" || item === null) continue
      const rec = item as Record<string, unknown>
      const tid = String(rec["terminalId"] ?? rec["id"] ?? "")
      if (!tid) continue
      liveIds.add(tid)
      const existing = termTabs.get(tid)
      const tab: MobileTermTab = existing ?? {
        id: tid,
        name: String(rec["label"] ?? rec["name"] ?? `Terminal ${termTabs.size + 1}`),
        running: String(rec["status"] ?? "running") === "running",
        cwd: String(rec["cwd"] ?? workspaceCwd),
        shell: String(rec["shell"] ?? "sh"),
        scrollback: "",
        streamId: null,
        sseBuf: ""
      }
      tab.running = String(rec["status"] ?? "running") === "running"
      tab.cwd = String(rec["cwd"] ?? tab.cwd)
      termTabs.set(tid, tab)
      await openTermStream(sid, tab)
    }
    for (const [id, tab] of termTabs.entries()) {
      if (!liveIds.has(id)) {
        await closeTermStream(tab)
        termTabs.delete(id)
      }
    }
    if (ensureOne && termTabs.size === 0) {
      const createRes = await apiRequest("POST", "/api/terminal/sessions", {
        sessionId: sid,
        label: "Terminal 1"
      })
      const createJson =
        createRes && createRes.status >= 200 && createRes.status < 300
          ? safeParseJson(createRes.body)
          : null
      const info =
        (createJson?.["terminal"] as Record<string, unknown> | undefined) ?? createJson
      const tid = String(info?.["terminalId"] ?? info?.["id"] ?? "")
      if (tid) {
        const tab: MobileTermTab = {
          id: tid,
          name: String(info?.["label"] ?? "Terminal 1"),
          running: true,
          cwd: String(info?.["cwd"] ?? workspaceCwd),
          shell: String(info?.["shell"] ?? "sh"),
          scrollback: "",
          streamId: null,
          sseBuf: ""
        }
        termTabs.set(tid, tab)
        activeTermId = tid
        await openTermStream(sid, tab)
      }
    }
    if (!activeTermId || !termTabs.has(activeTermId)) {
      activeTermId = Array.from(termTabs.keys())[0] ?? ""
    }
    return serializeTermTabs()
  }

  const syncToolsFromMessages = (messages: ReadonlyArray<BareMessage>): void => {
    const tools: Array<{ name: string; command: string; ok: boolean; atMs: number }> = []
    for (const msg of messages) {
      for (const act of msg.activity) {
        if (act.kind === "command") {
          tools.push({
            name: "shell",
            command: act.command ?? "",
            ok: act.exit == null ? !act.timedOut && !act.interrupted : act.exit === 0,
            atMs: msg.startedAtMs
          })
        } else if (act.kind === "view") {
          tools.push({
            name: "read",
            command: act.path ?? "",
            ok: act.found !== false,
            atMs: msg.startedAtMs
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
    const meta = getMeta()
    const reply = (obj: Record<string, unknown>): T => obj as T

    switch (method) {
      case "ideGetState": {
        const git = await refreshGitState()
        const tabs = serializeTermTabs()
        const platform: "ios" | "android" = meta?.os === "android" ? "android" : "ios"
        return reply({
          ok: true,
          platform,
          cwd: workspaceCwd,
          prefs,
          models: MOBILE_NEON_MODELS,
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
          version: meta?.appVersion ?? "1.0.0",
          buildNumber: meta?.buildNumber ?? "1",
          channel: platform === "android" ? "android" : "testflight",
          versions: {
            electron: "",
            node: "",
            chrome: ""
          }
        })
      }

      case "ideSetPrefs": {
        const next: MobileIdePrefs = { ...prefs }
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
          triggerHaptic("selection")
        }
        if (typeof params["notificationsEnabled"] === "boolean") {
          next.notificationsEnabled = params["notificationsEnabled"]
        }
        if (typeof params["interactiveApprovals"] === "boolean") {
          next.interactiveApprovals = params["interactiveApprovals"]
          postBareNative({ method: "setGated", gated: next.interactiveApprovals })
          triggerHaptic("selection")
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
          return reply({ ok: false, error: extractHttpError(res, "Unable to read Cloud workspace") })
        }
        const json = safeParseJson(res.body)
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
        return reply({
          ok: true,
          relDir: String(json?.["dir"] ?? relDir),
          entries
        })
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
          const json = safeParseJson(res.body)
          const rawFiles = Array.isArray(json?.["files"]) ? json["files"] : []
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
        // Fallback to top-level workspace tree if mentions route is unavailable
        const treeRes = await apiRequest(
          "GET",
          `/api/workspace/tree${encodeQuery({ sessionId: sid, dir: "" })}`
        )
        const treeJson =
          treeRes && treeRes.status >= 200 && treeRes.status < 300
            ? safeParseJson(treeRes.body)
            : null
        const qLower = query.toLowerCase()
        const fallbackFiles = (Array.isArray(treeJson?.["entries"]) ? treeJson["entries"] : [])
          .filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
          .filter((e) => e["kind"] !== "dir")
          .map((e) => String(e["path"] ?? ""))
          .filter((p) => p.length > 0 && (!qLower || p.toLowerCase().includes(qLower)))
          .slice(0, limit)
        return reply({ ok: true, files: fallbackFiles })
      }

      case "ideReadFile": {
        const sid = requireSessionId()
        if (!sid) {
          return reply({ ok: false, error: "Select a Cloud conversation first." })
        }
        const relPath = String(params["relPath"] ?? "").replace(/^\/+/, "")
        if (!relPath) return reply({ ok: false, error: "File path is required." })
        const res = await apiRequest(
          "GET",
          `/api/workspace/file${encodeQuery({ sessionId: sid, path: relPath })}`
        )
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractHttpError(res, "Unable to read file") })
        }
        const json = safeParseJson(res.body)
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
        if (!sid) {
          return reply({ ok: false, error: "Select a Cloud conversation first." })
        }
        const relPath = String(params["relPath"] ?? "").replace(/^\/+/, "")
        const content = String(params["content"] ?? "")
        const res = await apiRequest("PUT", "/api/workspace/file", {
          sessionId: sid,
          path: relPath,
          content
        })
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractHttpError(res, "Failed to save file") })
        }
        triggerHaptic("light")
        const json = safeParseJson(res.body)
        const lineCount = content.length === 0 ? 0 : content.split("\n").length
        return reply({
          ok: true,
          relPath: String(json?.["path"] ?? relPath),
          lineCount,
          size: Number(json?.["bytes"] ?? content.length) || content.length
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
        return reply({
          ok: true,
          branches: cachedBranches,
          worktrees: cachedWorktrees
        })
      }

      case "ideGitSwitchBranch": {
        const sid = requireSessionId()
        const branch = String(params["branch"] ?? "").trim()
        if (!sid || !branch) {
          return reply({ ok: false, error: "Session and branch name are required." })
        }
        const res = await apiRequest("POST", "/api/workspace/git/action", {
          sessionId: sid,
          action: "switch_branch",
          branch
        })
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractHttpError(res, "Branch switch failed") })
        }
        triggerHaptic("light")
        const git = await refreshGitState()
        return reply({ ok: true, git })
      }

      case "ideGitCreateWorktree": {
        const sid = requireSessionId()
        const branch = String(params["branch"] ?? "").trim()
        if (!sid || !branch) {
          return reply({ ok: false, error: "Session and branch name are required." })
        }
        const res = await apiRequest("POST", "/api/workspace/git/action", {
          sessionId: sid,
          action: "create_branch",
          branch,
          useWorktree: true
        })
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractHttpError(res, "Worktree creation failed") })
        }
        triggerHaptic("light")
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
          return reply({ ok: false, error: extractHttpError(res, "Commit failed") })
        }
        triggerHaptic("medium")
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
          error:
            "Cloud sessions commit workspace changes directly via the Commit bar (fine-grained index staging is available on Desktop)."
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
            error: extractHttpError(createRes, "Could not start Cloud terminal")
          })
        }
        const json = safeParseJson(createRes.body)
        const info = (json?.["terminal"] as Record<string, unknown> | undefined) ?? json
        const tid = String(info?.["terminalId"] ?? info?.["id"] ?? "")
        if (tid) {
          const tab: MobileTermTab = {
            id: tid,
            name: String(info?.["label"] ?? `Terminal ${termTabs.size + 1}`),
            running: true,
            cwd: String(info?.["cwd"] ?? workspaceCwd),
            shell: String(info?.["shell"] ?? "sh"),
            scrollback: "",
            streamId: null,
            sseBuf: ""
          }
          termTabs.set(tid, tab)
          activeTermId = tid
          await openTermStream(sid, tab)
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
        triggerHaptic("medium")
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
          await closeTermStream(tab)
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
        if (tabId) {
          await invokeIde("ideTermClose", { tabId })
        }
        return invokeIde<T>("ideTermCreate", {})
      }

      case "ideAskBtw": {
        const question = String(params["question"] ?? "").trim()
        if (!question) return reply({ ok: false, error: "Question is required." })
        const res = await apiRequest("POST", "/api/v1/inference", {
          model: prefs.selectedModel,
          stream: false,
          messages: [
            {
              role: "system",
              content:
                "You are OpenAgents Mobile Quick Side Question (/btw). Answer concisely and accurately without assuming edits were applied to the main session."
            },
            { role: "user", content: question }
          ]
        })
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractHttpError(res, "Side question failed") })
        }
        const json = safeParseJson(res.body)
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
        if (!answer) return reply({ ok: false, error: "Empty response from Gemini 4 Neon." })
        triggerHaptic("light")
        return reply({ ok: true, answer })
      }

      case "ideForkSession": {
        const sid = requireSessionId()
        if (!sid) return reply({ ok: false, error: "No active Cloud session to fork." })
        const res = await apiRequest("POST", `/api/sessions/${encodeURIComponent(sid)}/fork`, {})
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractHttpError(res, "Fork failed") })
        }
        const json = safeParseJson(res.body)
        const forkedId = String(
          json?.["forkedSessionId"] ??
            (json?.["conversation"] as Record<string, unknown> | undefined)?.["id"] ??
            json?.["sessionId"] ??
            json?.["id"] ??
            ""
        )
        triggerHaptic("light")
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
          return reply({ ok: false, error: extractHttpError(res, "Revert failed") })
        }
        triggerHaptic("medium")
        return reply({ ok: true, notice: "Reverted last Cloud turn." })
      }

      case "ideCompactSession": {
        if (transcriptMessages.length === 0) {
          return reply({ ok: false, error: "No messages in this conversation to compact yet." })
        }
        const excerpt = transcriptMessages
          .slice(-12)
          .map((m) => `${m.role.toUpperCase()}: ${m.text.slice(0, 800)}`)
          .join("\n\n")
        const res = await apiRequest("POST", "/api/v1/inference", {
          model: prefs.selectedModel,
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
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractHttpError(res, "Compaction summary failed") })
        }
        const json = safeParseJson(res.body)
        const choices = Array.isArray(json?.["choices"]) ? json["choices"] : []
        const first =
          choices.length > 0 && typeof choices[0] === "object" && choices[0] !== null
            ? (choices[0] as Record<string, unknown>)
            : null
        const msgObj =
          typeof first?.["message"] === "object" && first["message"] !== null
            ? (first["message"] as Record<string, unknown>)
            : null
        const summary = String(msgObj?.["content"] ?? "").trim()
        if (summary) {
          await copyClipboard(summary)
        }
        triggerHaptic("light")
        return reply({
          ok: true,
          summary,
          notice: "Generated concise handoff summary and copied it to clipboard."
        })
      }

      case "ideExportTranscript": {
        if (transcriptMessages.length === 0) {
          return reply({ ok: false, error: "No conversation messages to copy yet." })
        }
        const markdown = formatTranscriptMarkdown(
          activeConversationId,
          prefs.selectedModel,
          transcriptMessages
        )
        const isAndroid = meta?.os === "android"
        const platformName = isAndroid ? "Android" : "iOS"
        const copied = await copyClipboard(markdown)
        if (!copied) {
          await rpc("mobile.shareText", {
            title: "OpenAgents Transcript.md",
            text: markdown
          }).catch(() => undefined)
          return reply({ ok: true, notice: `Opened ${platformName} Share Sheet for transcript Markdown.` })
        }
        triggerHaptic("light")
        return reply({ ok: true, notice: "Copied conversation Markdown to clipboard." })
      }

      case "ideExportDiagnostics": {
        const isAndroid = meta?.os === "android"
        const platformName = isAndroid ? "Android" : "iOS"
        const bundle = {
          app: `OpenAgents ${platformName}`,
          version: meta?.appVersion ?? "1.0.0",
          build: meta?.buildNumber ?? "1",
          apiOrigin: meta?.apiOrigin ?? "https://openagents.com",
          model: prefs.selectedModel,
          interactiveApprovals: prefs.interactiveApprovals,
          activeSessionId: activeConversationId,
          workspaceCwd,
          usage: usageSnapshot,
          recentTools: recentTools.slice(0, 15),
          exportedAt: new Date().toISOString()
        }
        const text = JSON.stringify(bundle, null, 2)
        try {
          await rpc("mobile.shareText", {
            title: `OpenAgents ${platformName} Diagnostics`,
            text
          })
          triggerHaptic("light")
          return reply({ ok: true, notice: `Opened ${platformName} Share Sheet for diagnostics bundle.` })
        } catch {
          const copied = await copyClipboard(text)
          return copied
            ? reply({ ok: true, notice: "Copied diagnostics JSON to clipboard." })
            : reply({ ok: false, error: "Could not share or copy diagnostics." })
        }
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
          const rule: SavedPermissionRule = {
            id: `perm_${Date.now()}`,
            action,
            resource: "*"
          }
          savedPerms = [...savedPerms, rule]
          savePerms(savedPerms)
        }
        triggerHaptic("light")
        return reply({ ok: true })
      }

      case "ideSavedPermissions": {
        return reply({ ok: true, permissions: savedPerms })
      }

      case "ideRemovePermission": {
        const id = String(params["id"] ?? "")
        savedPerms = savedPerms.filter((p) => p.id !== id)
        savePerms(savedPerms)
        return reply({ ok: true, permissions: savedPerms })
      }

      case "ideMcpStatus": {
        const res = await apiRequest("GET", "/api/runtimes")
        const json =
          res && res.status >= 200 && res.status < 300 ? safeParseJson(res.body) : null
        const rawRuntimes = Array.isArray(json?.["runtimes"]) ? json["runtimes"] : []
        const servers: Array<{ name: string; status: string; error: string }> = [
          {
            name: "openagents-cloud-mcp",
            status: "connected",
            error: ""
          },
          ...rawRuntimes
            .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
            .map((r) => ({
              name: String(r["label"] ?? r["name"] ?? r["id"] ?? "runtime"),
              status: String(r["status"] ?? "connected"),
              error: String(r["lastError"] ?? "")
            }))
        ]
        return reply({
          ok: true,
          servers,
          configPath: `${meta?.apiOrigin ?? "https://openagents.com"}/mcp`
        })
      }

      case "ideMcpToggle": {
        // Cloud MCP servers are managed server-side; refresh live list honestly.
        return invokeIde<T>("ideMcpStatus", {})
      }

      case "ideCheckUpdate": {
        postBareNative({ method: "checkForUpdate" })
        triggerHaptic("light")
        return reply({ ok: true })
      }

      case "ideLogout": {
        triggerHaptic("medium")
        postBareNative({ method: "authLogout", id: `logout_${Date.now()}` })
        await rpc("account.logout", {}).catch(() => undefined)
        return reply({ ok: true })
      }

      case "ideNewWindow":
      case "ideOpenConfig":
      case "ideRevealPath":
      case "ideOpenInApp":
      case "ideSwitchFolder": {
        return reply({ ok: false, error: "This action is only available on OpenAgents Desktop." })
      }

      default:
        return reply({ ok: false, error: `Unsupported mobile IDE method: ${method}` })
    }
  }

  return {
    get platform(): "ios" | "android" {
      return getMeta()?.os === "android" ? "android" : "ios"
    },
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
      unsubMobileEvents()
      closeAllTermStreams()
      listeners.clear()
    }
  }
}

interface MobileIdeWindow extends Window {
  __oaIdeBridge?: MobileIdeBridgeHandle
}

export const installMobileIdeBridge = (deps: MobileIdeBridgeDeps = {}): MobileIdeBridgeHandle => {
  const handle = createMobileIdeBridge(deps)
  if (typeof window !== "undefined") {
    ;(window as unknown as MobileIdeWindow).__oaIdeBridge = handle
  }
  return handle
}
