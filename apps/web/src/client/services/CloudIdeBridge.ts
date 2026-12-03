// Firm reason: 6 (Unified Cloud IDE Workbench bridge shared by OpenAgents Web and iOS/Android Mobile).
/**
 * Unified OpenAgents Cloud IDE Workbench Bridge (`window.__oaIdeBridge`).
 *
 * Implements the shared `invokeIde` / `onIdeEvent` state machine, preferences, permission rules,
 * workspace file tree/read/write, Git diff/branch/worktree/commit parsing, interactive PTY
 * terminal tab & SSE scrollback management, `/btw` side inference, conversation compaction,
 * session fork/revert, and Markdown/diagnostics export across Web (`WebIdeBridge.ts`) and
 * Mobile (`MobileIdeBridge.ts`), parameterized over a `CloudIdeTransport` (`requestJson` + `openSse`).
 */
import {
  ALLOWED_MODEL_IDS,
  CLOUD_IDE_NEON_MODELS,
  DEFAULT_CLOUD_IDE_MODEL_ID,
  DEFAULT_PREFS,
  MAX_TERM_SCROLLBACK,
  copyTextToClipboard,
  createCloudIdeSseFrameParser,
  defaultCloudStorage,
  downloadJsonFile,
  encodeCloudQuery,
  formatCloudTranscriptMarkdown,
  safeParseCloudJson,
  type CachedGitState,
  type CloudIdeBridgeConfig,
  type CloudIdeBridgeHandle,
  type CloudIdeHapticStyle,
  type CloudIdeHostInfo,
  type CloudIdeHttpResponse,
  type CloudIdeModelSpec,
  type CloudIdePlatform,
  type CloudIdePrefs,
  type CloudIdeSseHandlers,
  type CloudIdeSseSubscription,
  type CloudIdeTransport,
  type CloudTermTab,
  type CloudTranscriptActivity,
  type CloudTranscriptMessage,
  type SavedPermissionRule
} from "./CloudIdeTypes.ts"

export {
  CLOUD_IDE_NEON_MODELS,
  DEFAULT_CLOUD_IDE_MODEL_ID,
  copyTextToClipboard,
  createCloudIdeSseFrameParser,
  defaultCloudStorage,
  downloadJsonFile,
  encodeCloudQuery,
  formatCloudTranscriptMarkdown,
  safeParseCloudJson,
  type CloudIdeBridgeConfig,
  type CloudIdeBridgeHandle,
  type CloudIdeHapticStyle,
  type CloudIdeHostInfo,
  type CloudIdeHttpResponse,
  type CloudIdeModelSpec,
  type CloudIdePlatform,
  type CloudIdePrefs,
  type CloudIdeSseHandlers,
  type CloudIdeSseSubscription,
  type CloudIdeTransport,
  type CloudTranscriptActivity,
  type CloudTranscriptMessage,
  type SavedPermissionRule
}

const extractInferenceText = (json: Record<string, unknown> | null): string => {
  const choices = Array.isArray(json?.["choices"]) ? json["choices"] : []
  const first =
    choices.length > 0 && typeof choices[0] === "object" && choices[0] !== null
      ? (choices[0] as Record<string, unknown>)
      : null
  const msgObj =
    typeof first?.["message"] === "object" && first["message"] !== null
      ? (first["message"] as Record<string, unknown>)
      : null
  return String(msgObj?.["content"] ?? json?.["output_text"] ?? "").trim()
}

export const extractCloudHttpError = (
  res: CloudIdeHttpResponse | null,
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

export const askCloudBtwInference = async (
  question: string,
  model: string,
  requestJson: CloudIdeTransport["requestJson"],
  systemPrompt = "You are OpenAgents Quick Side Question (/btw). Answer concisely and accurately without assuming edits were applied to the main conversation."
): Promise<
  { readonly ok: true; readonly answer: string } | { readonly ok: false; readonly error: string }
> => {
  const trimmed = question.trim()
  if (!trimmed) return { ok: false, error: "Question is required." }
  const resolvedModel = ALLOWED_MODEL_IDS.has(model) ? model : DEFAULT_CLOUD_IDE_MODEL_ID
  const res = await requestJson("POST", "/api/v1/inference", {
    model: resolvedModel,
    stream: false,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: trimmed }
    ]
  })
  if (!res || res.status < 200 || res.status >= 300) {
    if (res?.status === 401) {
      const customErr = res.json?.["error"]
      return {
        ok: false,
        error:
          typeof customErr === "string" && customErr.trim().length > 0
            ? customErr.trim()
            : "Sign in to OpenAgents to ask a quick side question."
      }
    }
    return {
      ok: false,
      error: res
        ? extractCloudHttpError(res, "Side question failed")
        : "Network error contacting /api/v1/inference."
    }
  }
  const answer = extractInferenceText(res.json)
  if (!answer) return { ok: false, error: "Empty response from Gemini 4 Neon." }
  return { ok: true, answer }
}

export const compactCloudConversation = async (
  messages: ReadonlyArray<CloudTranscriptMessage>,
  model: string,
  requestJson: CloudIdeTransport["requestJson"],
  opts?: { readonly maxTurns?: number | undefined; readonly maxChars?: number | undefined }
): Promise<
  { readonly ok: true; readonly summary: string } | { readonly ok: false; readonly error: string }
> => {
  if (messages.length === 0) {
    return { ok: false, error: "No messages in this conversation to compact yet." }
  }
  const maxTurns = opts?.maxTurns ?? 14
  const maxChars = opts?.maxChars ?? 900
  const excerpt = messages
    .slice(-maxTurns)
    .map((m) => `${m.role.toUpperCase()}: ${m.text.slice(0, maxChars)}`)
    .join("\n\n")
  const resolvedModel = ALLOWED_MODEL_IDS.has(model) ? model : DEFAULT_CLOUD_IDE_MODEL_ID
  const res = await requestJson("POST", "/api/v1/inference", {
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
  if (!res || res.status < 200 || res.status >= 300) {
    const customErr = res?.json?.["error"]
    return {
      ok: false,
      error:
        typeof customErr === "string" && customErr.trim().length > 0
          ? customErr.trim()
          : res
            ? `Compaction summary failed (HTTP ${res.status})`
            : "Network error while compacting session."
    }
  }
  const summary = extractInferenceText(res.json)
  if (!summary) return { ok: false, error: "Empty compaction response." }
  return { ok: true, summary }
}

export const createCloudIdeBridge = <P extends CloudIdePlatform = CloudIdePlatform>(
  config: CloudIdeBridgeConfig<P>
): CloudIdeBridgeHandle<P> => {
  const { transport, prefsStorageKey, permsStorageKey, getHostInfo } = config
  const storage = config.storage !== undefined ? config.storage : defaultCloudStorage()
  const copyClipboard = config.copyClipboard ?? copyTextToClipboard
  const postBareNative = config.postBareNative ?? (() => {})
  const triggerHaptic = (style: CloudIdeHapticStyle = "light"): void => {
    config.onHaptic?.(style)
  }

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

  const loadPrefs = (): CloudIdePrefs => {
    if (!storage) return { ...DEFAULT_PREFS }
    try {
      const parsed = safeParseCloudJson(storage.getItem(prefsStorageKey))
      if (!parsed) return { ...DEFAULT_PREFS }
      const rawModel = String(parsed["selectedModel"] ?? DEFAULT_PREFS.selectedModel)
      const selectedModel = ALLOWED_MODEL_IDS.has(rawModel)
        ? rawModel
        : DEFAULT_PREFS.selectedModel
      const rawTab = String(parsed["activePanelTab"] ?? DEFAULT_PREFS.activePanelTab)
      const activePanelTab: CloudIdePrefs["activePanelTab"] =
        rawTab === "files" || rawTab === "review" || rawTab === "terminal" || rawTab === "context"
          ? rawTab
          : DEFAULT_PREFS.activePanelTab
      return {
        panelOpen: parsed["panelOpen"] === true,
        panelWidth: Math.max(300, Math.min(760, Number(parsed["panelWidth"] ?? 440) || 440)),
        activePanelTab,
        selectedModel,
        colorTheme:
          typeof parsed["colorTheme"] === "string" && parsed["colorTheme"].trim().length > 0
            ? parsed["colorTheme"].trim()
            : DEFAULT_PREFS.colorTheme,
        notificationsEnabled: parsed["notificationsEnabled"] !== false,
        interactiveApprovals: parsed["interactiveApprovals"] === true,
        fontSize: Math.max(11, Math.min(18, Number(parsed["fontSize"] ?? 13) || 13))
      }
    } catch {
      return { ...DEFAULT_PREFS }
    }
  }

  const savePrefs = (next: CloudIdePrefs): void => {
    if (!storage) return
    try {
      storage.setItem(prefsStorageKey, JSON.stringify(next))
    } catch {
      // ignore storage quota errors
    }
  }

  const loadSavedPerms = (): Array<SavedPermissionRule> => {
    if (!storage) return []
    try {
      const raw = storage.getItem(permsStorageKey)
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
      storage.setItem(permsStorageKey, JSON.stringify(rules))
    } catch {
      // ignore
    }
  }

  let prefs: CloudIdePrefs = loadPrefs()
  let savedPerms: Array<SavedPermissionRule> = loadSavedPerms()
  let activeConversationId = (config.initialConversationId ?? "").trim()
  let workspaceCwd = "/workspace"
  let transcriptMessages: ReadonlyArray<CloudTranscriptMessage> = []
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
  const termTabs = new Map<string, CloudTermTab>()
  let activeTermId = ""

  if (config.syncPrefsOnBoot) {
    postBareNative({ method: "setModel", model: prefs.selectedModel })
    postBareNative({ method: "setGated", gated: prefs.interactiveApprovals })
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

  const closeTermStream = async (tab: CloudTermTab): Promise<void> => {
    tab.opening = false
    const stream = tab.stream
    if (!stream) return
    tab.stream = null
    try {
      await stream.close()
    } catch {
      // ignore close errors
    }
  }

  const closeAllTermStreams = (): void => {
    for (const tab of termTabs.values()) {
      void closeTermStream(tab)
    }
    termTabs.clear()
    activeTermId = ""
  }

  const appendTermChunk = (tab: CloudTermTab, chunk: string): void => {
    if (!chunk) return
    const combined = tab.scrollback + chunk
    tab.scrollback =
      combined.length > MAX_TERM_SCROLLBACK
        ? combined.slice(combined.length - MAX_TERM_SCROLLBACK)
        : combined
    emitIdeEvent({ kind: "term_data", tabId: tab.id, chunk })
  }

  const handleTermSseEvent = (tab: CloudTermTab, parsed: Record<string, unknown>): void => {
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

  const openTermStream = async (sessionId: string, tab: CloudTermTab): Promise<void> => {
    if (tab.stream || tab.opening) return
    tab.opening = true
    const path = `/api/terminal/sessions/${encodeURIComponent(tab.id)}/stream${encodeCloudQuery({ sessionId })}`
    try {
      const sub = await transport.openSse(path, {
        tabId: tab.id,
        onEvent: (payload) => handleTermSseEvent(tab, payload),
        onClose: () => {
          void closeTermStream(tab)
        }
      })
      if (!tab.opening || termTabs.get(tab.id) !== tab) {
        if (sub) await sub.close()
        return
      }
      tab.opening = false
      tab.stream = sub
    } catch {
      tab.opening = false
      tab.stream = null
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
      transport.requestJson("GET", `/api/workspace/diff${encodeCloudQuery({ sessionId: sid })}`),
      transport.requestJson("GET", `/api/workspace/git/status${encodeCloudQuery({ sessionId: sid })}`)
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
    const listRes = await transport.requestJson(
      "GET",
      `/api/terminal/sessions${encodeCloudQuery({ sessionId: sid })}`
    )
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
      const tab: CloudTermTab = existing ?? {
        id: tid,
        name: String(rec["label"] ?? rec["name"] ?? `Terminal ${termTabs.size + 1}`),
        running: String(rec["status"] ?? "running") === "running",
        cwd: String(rec["cwd"] ?? workspaceCwd),
        shell: String(rec["shell"] ?? "sh"),
        scrollback: "",
        stream: null,
        opening: false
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
      const createRes = await transport.requestJson("POST", "/api/terminal/sessions", {
        sessionId: sid,
        label: "Terminal 1"
      })
      const createJson =
        createRes && createRes.status >= 200 && createRes.status < 300 ? createRes.json : null
      const info =
        (createJson?.["terminal"] as Record<string, unknown> | undefined) ?? createJson
      const tid = String(info?.["terminalId"] ?? info?.["id"] ?? "")
      if (tid) {
        const tab: CloudTermTab = {
          id: tid,
          name: String(info?.["label"] ?? "Terminal 1"),
          running: true,
          cwd: String(info?.["cwd"] ?? workspaceCwd),
          shell: String(info?.["shell"] ?? "sh"),
          scrollback: "",
          stream: null,
          opening: false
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

  const syncToolsFromMessages = (messages: ReadonlyArray<CloudTranscriptMessage>): void => {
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

  const pushExternalIdeEvent = (payload: Record<string, unknown>): void => {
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

  const invokeIde = async <T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<T> => {
    const host = getHostInfo()
    const reply = (obj: Record<string, unknown>): T => obj as T

    switch (method) {
      case "ideGetState": {
        const git = await refreshGitState()
        const tabs = serializeTermTabs()
        return reply({
          ok: true,
          platform: host.platform,
          cwd: workspaceCwd,
          prefs,
          models: CLOUD_IDE_NEON_MODELS,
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
          version: host.version,
          buildNumber: host.buildNumber,
          channel: host.channel,
          versions: {
            electron: "",
            node: "",
            chrome: ""
          }
        })
      }

      case "idePreviewTheme": {
        const theme =
          typeof params["colorTheme"] === "string" ? params["colorTheme"].trim() : ""
        if (theme.length > 0) {
          postBareNative({ method: "previewColorTheme", colorTheme: theme })
        }
        return reply({ ok: true })
      }

      case "ideSetPrefs":
      case "ideSetPreferences": {
        const next: CloudIdePrefs = { ...prefs }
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
        if (
          typeof params["selectedModel"] === "string" &&
          ALLOWED_MODEL_IDS.has(params["selectedModel"])
        ) {
          next.selectedModel = params["selectedModel"]
          usageSnapshot = { ...usageSnapshot, model: next.selectedModel }
          postBareNative({ method: "setModel", model: next.selectedModel })
          triggerHaptic("selection")
        }
        if (typeof params["colorTheme"] === "string" && params["colorTheme"].trim().length > 0) {
          next.colorTheme = params["colorTheme"].trim()
          postBareNative({ method: "setColorTheme", colorTheme: next.colorTheme })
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
        const res = await transport.requestJson(
          "GET",
          `/api/workspace/tree${encodeCloudQuery({ sessionId: sid, dir: relDir })}`
        )
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractCloudHttpError(res, "Unable to read Cloud workspace") })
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
        const res = await transport.requestJson(
          "GET",
          `/api/sessions/${encodeURIComponent(sid)}/mentions/files${encodeCloudQuery({ q: query, limit })}`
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
        // Fallback to top-level workspace tree if mentions route is unavailable
        const treeRes = await transport.requestJson(
          "GET",
          `/api/workspace/tree${encodeCloudQuery({ sessionId: sid, dir: "" })}`
        )
        const treeJson =
          treeRes && treeRes.status >= 200 && treeRes.status < 300 ? treeRes.json : null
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
        if (!sid) return reply({ ok: false, error: "Select a Cloud conversation first." })
        const relPath = String(params["relPath"] ?? "").replace(/^\/+/, "")
        if (!relPath) return reply({ ok: false, error: "File path is required." })
        const res = await transport.requestJson(
          "GET",
          `/api/workspace/file${encodeCloudQuery({ sessionId: sid, path: relPath })}`
        )
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractCloudHttpError(res, "Unable to read file") })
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
        const res = await transport.requestJson("PUT", "/api/workspace/file", {
          sessionId: sid,
          path: relPath,
          content
        })
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractCloudHttpError(res, "Failed to save file") })
        }
        triggerHaptic("light")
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
          ? (git.patches.get(filePath) ?? "")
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
        if (!sid || !branch) {
          return reply({ ok: false, error: "Session and branch name are required." })
        }
        const res = await transport.requestJson("POST", "/api/workspace/git/action", {
          sessionId: sid,
          action: "switch_branch",
          branch
        })
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractCloudHttpError(res, "Branch switch failed") })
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
        const res = await transport.requestJson("POST", "/api/workspace/git/action", {
          sessionId: sid,
          action: "create_branch",
          branch,
          useWorktree: true
        })
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractCloudHttpError(res, "Worktree creation failed") })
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
        const res = await transport.requestJson("POST", "/api/workspace/git/action", {
          sessionId: sid,
          action: "commit",
          commitMessage: message
        })
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractCloudHttpError(res, "Commit failed") })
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
        const createRes = await transport.requestJson("POST", "/api/terminal/sessions", {
          sessionId: sid,
          label: `Terminal ${termTabs.size + 1}`
        })
        if (!createRes || createRes.status < 200 || createRes.status >= 300) {
          return reply({
            ok: false,
            tabs: serializeTermTabs(),
            error: extractCloudHttpError(createRes, "Could not start Cloud terminal")
          })
        }
        const info =
          (createRes.json?.["terminal"] as Record<string, unknown> | undefined) ?? createRes.json
        const tid = String(info?.["terminalId"] ?? info?.["id"] ?? "")
        if (tid) {
          const tab: CloudTermTab = {
            id: tid,
            name: String(info?.["label"] ?? `Terminal ${termTabs.size + 1}`),
            running: true,
            cwd: String(info?.["cwd"] ?? workspaceCwd),
            shell: String(info?.["shell"] ?? "sh"),
            scrollback: "",
            stream: null,
            opening: false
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
        const res = await transport.requestJson(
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
        await transport.requestJson(
          "POST",
          `/api/terminal/sessions/${encodeURIComponent(tabId)}/input`,
          { sessionId: sid, data: "\u0003" }
        )
        triggerHaptic("medium")
        return reply({ ok: true })
      }

      case "ideTermClear": {
        const sid = requireSessionId()
        const tabId = String(params["tabId"] ?? activeTermId)
        const tab = termTabs.get(tabId)
        if (tab) tab.scrollback = ""
        if (sid && tabId) {
          await transport.requestJson(
            "POST",
            `/api/terminal/sessions/${encodeURIComponent(tabId)}/clear`,
            { sessionId: sid }
          )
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
          await transport.requestJson(
            "DELETE",
            `/api/terminal/sessions/${encodeURIComponent(tabId)}${encodeCloudQuery({ sessionId: sid })}`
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
        const res = await askCloudBtwInference(
          question,
          prefs.selectedModel,
          transport.requestJson,
          config.btwSystemPrompt
        )
        if (!res.ok) return reply({ ok: false, error: res.error })
        triggerHaptic("light")
        return reply({ ok: true, answer: res.answer })
      }

      case "ideForkSession": {
        const sid = requireSessionId()
        if (!sid) return reply({ ok: false, error: "No active Cloud session to fork." })
        const res = await transport.requestJson(
          "POST",
          `/api/sessions/${encodeURIComponent(sid)}/fork`,
          {}
        )
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractCloudHttpError(res, "Fork failed") })
        }
        const forkedId = String(
          res.json?.["forkedSessionId"] ??
            (res.json?.["conversation"] as Record<string, unknown> | undefined)?.["id"] ??
            res.json?.["sessionId"] ??
            res.json?.["id"] ??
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
        const res = await transport.requestJson(
          "POST",
          `/api/sessions/${encodeURIComponent(sid)}/rewind`,
          { restoreFiles: params["files"] === true }
        )
        if (!res || res.status < 200 || res.status >= 300) {
          return reply({ ok: false, error: extractCloudHttpError(res, "Revert failed") })
        }
        triggerHaptic("medium")
        return reply({ ok: true, notice: "Reverted last Cloud turn." })
      }

      case "ideCompactSession": {
        const res = await compactCloudConversation(
          transcriptMessages,
          prefs.selectedModel,
          transport.requestJson,
          {
            maxTurns: config.compactExcerptTurns,
            maxChars: config.compactExcerptChars
          }
        )
        if (!res.ok) return reply({ ok: false, error: res.error })
        await copyClipboard(res.summary)
        triggerHaptic("light")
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
        const markdown = formatCloudTranscriptMarkdown(
          activeConversationId,
          prefs.selectedModel,
          transcriptMessages
        )
        const copied = await copyClipboard(markdown)
        if (!copied && config.shareText) {
          await config.shareText("OpenAgents Transcript.md", markdown).catch(() => undefined)
          const label = host.sharePlatformLabel ?? host.appLabel
          return reply({ ok: true, notice: `Opened ${label} Share Sheet for transcript Markdown.` })
        }
        if (copied) {
          triggerHaptic("light")
          return reply({ ok: true, notice: "Copied conversation Markdown to clipboard." })
        }
        return reply({ ok: false, error: "Clipboard permission unavailable." })
      }

      case "ideExportDiagnostics": {
        const bundle: Record<string, unknown> = {
          app: host.appLabel,
          version: host.version,
          ...(host.buildNumber ? { build: host.buildNumber } : {}),
          ...(host.origin !== undefined ? { origin: host.origin } : {}),
          ...(host.apiOrigin !== undefined ? { apiOrigin: host.apiOrigin } : {}),
          model: prefs.selectedModel,
          interactiveApprovals: prefs.interactiveApprovals,
          activeSessionId: activeConversationId,
          workspaceCwd,
          usage: usageSnapshot,
          recentTools: recentTools.slice(0, 15),
          exportedAt: new Date().toISOString()
        }
        const text = JSON.stringify(bundle, null, 2)
        if (config.shareText) {
          const label = host.sharePlatformLabel ?? host.appLabel
          try {
            await config.shareText(`${host.appLabel} Diagnostics`, text)
            triggerHaptic("light")
            return reply({ ok: true, notice: `Opened ${label} Share Sheet for diagnostics bundle.` })
          } catch {
            const copied = await copyClipboard(text)
            return copied
              ? reply({ ok: true, notice: "Copied diagnostics JSON to clipboard." })
              : reply({ ok: false, error: "Could not share or copy diagnostics." })
          }
        }
        const filename = host.diagnosticsFilename ?? "openagents-web-diagnostics.json"
        if (config.downloadFile?.(filename, text)) {
          return reply({ ok: true, notice: `Downloaded ${filename}.` })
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
          await transport.requestJson("POST", `/api/sessions/${encodeURIComponent(sid)}/approve`, {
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
        triggerHaptic("light")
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
        const res = await transport.requestJson("GET", "/api/runtimes")
        const rawRuntimes =
          res && res.status >= 200 && res.status < 300 && Array.isArray(res.json?.["runtimes"])
            ? res.json["runtimes"]
            : []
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
        return reply({ ok: true, servers, configPath: host.mcpConfigPath })
      }

      case "ideCheckUpdate": {
        await config.onCheckUpdate?.()
        triggerHaptic("light")
        return reply({ ok: true })
      }

      case "ideLogout": {
        if (!config.onLogout) {
          const label = config.unsupportedMethodLabel ?? host.platform
          return reply({ ok: false, error: `Unsupported ${label} IDE method: ${method}` })
        }
        triggerHaptic("medium")
        await config.onLogout()
        return reply({ ok: true })
      }

      case "ideNewWindow":
      case "ideOpenConfig":
      case "ideRevealPath":
      case "ideOpenInApp":
      case "ideSwitchFolder":
        return reply({ ok: false, error: "This action is only available on OpenAgents Desktop." })

      default: {
        const label = config.unsupportedMethodLabel ?? host.platform
        return reply({ ok: false, error: `Unsupported ${label} IDE method: ${method}` })
      }
    }
  }

  return {
    get platform(): P {
      return getHostInfo().platform
    },
    invokeIde,
    onIdeEvent: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    pushExternalIdeEvent,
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
