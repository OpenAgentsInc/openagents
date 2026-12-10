// Client-side controller for Episode 289 Composable General Agent Sarah at /sarah.
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  renderSarahEp289BriefMarkdown,
  type SarahEp289CanvasTab,
  type SarahEp289RouteReceipt,
  type SarahExecutionMode,
  type SarahRsiLoopItem,
  type SarahSynthesizedPluginItem
} from "@openagentsinc/shared/sarah-ep289.ts"
import type {
  SarahUiAudioRecording,
  SarahUiGitHubRepoItem,
  SarahUiRepoAudit,
  SarahUiWorkspaceMessage
} from "@openagentsinc/ui/voice"
import {
  DEFAULT_SARAH_STANCE,
  GEMINI_LIVE_DEFAULT_VOICE,
  GeminiLiveVoiceSession,
  SARAH_EP289_VOICE_CONFIG,
  SARAH_EP289_VOICE_TOOLS,
  buildSarahEp289SystemInstruction,
  formatSarahStanceLine,
  updateSarahStanceFromSignal,
  type CompletedVoiceTurn,
  type SarahConversationalStance,
  type SarahMemoryCategory,
  type VoiceSessionSnapshot,
  type VoiceToolCall,
  type VoiceToolResult,
  type VoiceWebSocketFactory
} from "@openagentsinc/voice"
import {
  mergeSarahAudioRecordings,
  parseAuthMeSummary,
  readSarahApiJson,
  uploadBoundedSarahVoiceTurn
} from "./sarahApiHelpers.ts"
import {
  SarahAmbientSessionWatcher,
  SarahLiveScreenShare
} from "./sarahLiveMediaAndAmbient.ts"

export interface SarahMemoryViewPayload {
  readonly items: ReadonlyArray<{
    readonly key: string
    readonly category: SarahMemoryCategory
    readonly text: string
    readonly version: number
    readonly updatedAtIso: string
  }>
  readonly morningPickup: string | null
  readonly lastAction: string | null
  readonly lastDiffPatch: string | null
  readonly updatedAtIso: string
}

export interface SarahLiveSessionViewPayload {
  readonly sessionId: string | null
  readonly chatUrl: string | null
  readonly title: string
  readonly repoSlug: string | null
  readonly status: string
  readonly executionTarget: "cloud" | "desktop"
  readonly messages: ReadonlyArray<{
    readonly id: string
    readonly role: "user" | "assistant"
    readonly text: string
    readonly toolSummary: string | null
  }>
  readonly diffFiles: ReadonlyArray<{
    readonly path: string
    readonly additions: number
    readonly deletions: number
    readonly patch: string
  }>
  readonly machines: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly hostname: string
    readonly platform: string
    readonly online: boolean
  }>
  readonly recentSessions: ReadonlyArray<{
    readonly id: string
    readonly title: string
    readonly workspace: string
    readonly chatUrl: string
    readonly executionTarget: "cloud" | "desktop"
  }>
  readonly updatedAtIso: string
}

export interface SarahRepoCodeViewPayload {
  readonly repoSlug: string
  readonly branch: string
  readonly query: string | null
  readonly matchedPaths: ReadonlyArray<string>
  readonly activeFilePath: string | null
  readonly activeFileContent: string | null
  readonly activeFileTruncated: boolean
  readonly fetchedAtIso: string
  readonly lastCommitSha?: string | null | undefined
  readonly lastCommitUrl?: string | null | undefined
  readonly lastCommitMessage?: string | null | undefined
  readonly lastCommitPatch?: string | null | undefined
  readonly lastCommitAdditions?: number | null | undefined
  readonly lastCommitDeletions?: number | null | undefined
  readonly lastPrNumber?: number | null | undefined
  readonly lastPrUrl?: string | null | undefined
  readonly lastPrState?: "open" | "merged" | null | undefined
}

export interface SarahEp289ServerSnapshotPayload {
  readonly sessionToken?: string
  readonly voiceConfigured?: boolean
  readonly executionMode?: SarahExecutionMode
  readonly activeTab?: SarahEp289CanvasTab
  readonly latestReceipt?: SarahEp289RouteReceipt | null
  readonly routeHistoryCount?: number
  readonly plugins?: ReadonlyArray<SarahSynthesizedPluginItem>
  readonly rsiLoops?: ReadonlyArray<SarahRsiLoopItem>
  readonly transcripts?: ReadonlyArray<{
    readonly role: "user" | "assistant"
    readonly text: string
    readonly atIso: string
  }>
  readonly textTurnCount?: number
  readonly audioRecordingCount?: number
  readonly audioRecordings?: ReadonlyArray<SarahUiAudioRecording>
  readonly repoAudit?: SarahUiRepoAudit | null
  readonly repoCodeView?: SarahRepoCodeViewPayload | null
  readonly linkedAccountId?: string | null
  readonly linkedConversationId?: string | null
  readonly workspaceMessages?: ReadonlyArray<SarahUiWorkspaceMessage>
}

export interface SarahEp289VoiceTestOverrides {
  readonly createWebSocket?: VoiceWebSocketFactory | undefined
  readonly enableMic?: boolean | undefined
}

let ep289VoiceOverrides: SarahEp289VoiceTestOverrides | null = null
export function setSarahEp289VoiceTestOverrides(
  overrides: SarahEp289VoiceTestOverrides | null
): void {
  ep289VoiceOverrides = overrides
}

export class SarahEp289ClientController {
  private readonly listeners = new Set<(patch: Record<string, unknown>) => void>()
  private session: GeminiLiveVoiceSession | null = null
  private sessionUnsub: (() => void) | null = null
  private sessionToken: string | null = null
  private executionMode: SarahExecutionMode = "cloud"
  private latestReceipt: SarahEp289RouteReceipt | null = null
  private accountChecked = false
  private githubConnected = false
  private githubLogin: string | null = null
  private repoCodeViewCache: SarahRepoCodeViewPayload | null = null
  private pinnedMemoryBlock = ""
  private stance: SarahConversationalStance = DEFAULT_SARAH_STANCE
  private speakingStartedAtMs: number | null = null
  private lastAssistantText = ""
  private feedbackSignals: Array<{
    readonly kind: "barge_in" | "negative_feedback" | "positive_feedback"
    readonly note?: string | undefined
    readonly atMs: number
  }> = []
  private readonly screenShare = new SarahLiveScreenShare()
  private readonly sessionWatcher = new SarahAmbientSessionWatcher()
  private plugins: ReadonlyArray<SarahSynthesizedPluginItem> = []
  private rsiLoops: ReadonlyArray<SarahRsiLoopItem> = []
  private transcriptsCache: ReadonlyArray<{
    readonly role: "user" | "assistant"
    readonly text: string
    readonly atIso: string
  }> = []
  private audioRecordingsCache: ReadonlyArray<SarahUiAudioRecording> = []
  private readonly localAudioBlobUrls = new Map<string, string>()
  private voiceName: string = GEMINI_LIVE_DEFAULT_VOICE
  private textTurnSeq = 0
  private magicPendingToken: string | null = null
  private popupListenersAttached = false

  subscribe(listener: (patch: Record<string, unknown>) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(patch: Record<string, unknown>): void {
    for (const fn of this.listeners) {
      fn(patch)
    }
  }

  private attachPopupAuthListeners(): void {
    if (typeof window === "undefined" || this.popupListenersAttached) return
    this.popupListenersAttached = true
    try {
      const params = new URLSearchParams(window.location.search)
      if (params.get("auth_popup") === "1" && window.opener) {
        window.opener.postMessage({ type: "oa-sarah-ep289-auth-complete" }, window.location.origin)
        window.close()
        return
      }
    } catch (err) {
      if (err) void err
    }

    window.addEventListener("message", (ev) => {
      if (
        ev.origin === window.location.origin &&
        ev.data &&
        typeof ev.data === "object" &&
        (ev.data as { readonly type?: unknown }).type === "oa-sarah-ep289-auth-complete"
      ) {
        void this.refreshAccountAndGitHub()
      }
    })
  }

  private applyServerSnapshot(
    snap: SarahEp289ServerSnapshotPayload | undefined,
    extra?: Record<string, unknown>,
    options?: { readonly preserveWorkspaceView?: boolean | undefined }
  ): void {
    if (!snap) {
      if (extra) this.emit(extra)
      return
    }
    if (typeof snap.sessionToken === "string" && snap.sessionToken.length > 0) {
      this.sessionToken = snap.sessionToken
    }
    if (snap.executionMode === "local" || snap.executionMode === "cloud") {
      this.executionMode = snap.executionMode
    }
    if (snap.latestReceipt !== undefined) {
      this.latestReceipt = snap.latestReceipt
    }
    if (snap.plugins) {
      this.plugins = snap.plugins
    }
    if (snap.rsiLoops) {
      this.rsiLoops = snap.rsiLoops
    }

    if (snap.audioRecordings) {
      this.audioRecordingsCache = mergeSarahAudioRecordings(
        this.audioRecordingsCache,
        snap.audioRecordings,
        this.localAudioBlobUrls
      )
    }

    let nextRepoCodeView: SarahRepoCodeViewPayload | undefined
    if (!options?.preserveWorkspaceView && snap.repoCodeView) {
      const incomingMs = Date.parse(snap.repoCodeView.fetchedAtIso)
      const currentMs = this.repoCodeViewCache ? Date.parse(this.repoCodeViewCache.fetchedAtIso) : 0
      if (!this.repoCodeViewCache || !Number.isFinite(incomingMs) || incomingMs >= currentMs) {
        this.repoCodeViewCache = snap.repoCodeView
        nextRepoCodeView = snap.repoCodeView
      }
    }

    const patch: Record<string, unknown> = {
      sessionToken: this.sessionToken,
      ...(typeof snap.voiceConfigured === "boolean" ? { voiceConfigured: snap.voiceConfigured } : {}),
      executionMode: this.executionMode,
      ...(snap.activeTab ? { activeTab: snap.activeTab } : {}),
      latestReceipt: this.latestReceipt,
      ...(typeof snap.routeHistoryCount === "number"
        ? { routeHistoryCount: snap.routeHistoryCount }
        : {}),
      plugins: this.plugins,
      rsiLoops: this.rsiLoops,
      ...(typeof snap.textTurnCount === "number" ? { textTurnCount: snap.textTurnCount } : {}),
      ...(snap.audioRecordings ? { audioRecordings: this.audioRecordingsCache } : {}),
      ...(snap.repoAudit !== undefined ? { repoAudit: snap.repoAudit } : {}),
      ...(nextRepoCodeView
        ? {
            repoCodeView: nextRepoCodeView,
            repoSlugDraft: nextRepoCodeView.repoSlug,
            drawerCodeMode:
              nextRepoCodeView.lastCommitPatch && nextRepoCodeView.lastCommitPatch.length > 0
                ? "diff"
                : "file"
          }
        : {}),
      ...(!options?.preserveWorkspaceView && snap.linkedConversationId !== undefined && snap.linkedConversationId !== null
        ? { linkedConversationId: snap.linkedConversationId }
        : {}),
      ...(snap.workspaceMessages ? { workspaceMessages: snap.workspaceMessages } : {}),
      ...(extra ?? {})
    }

    if (snap.transcripts && snap.transcripts.length >= this.transcriptsCache.length) {
      this.transcriptsCache = snap.transcripts
      if (!this.session || this.session.getSnapshot().status !== "connected") {
        patch["transcripts"] = snap.transcripts.map((t, idx) => ({
          id: `srv-${idx}-${t.atIso}`,
          role: t.role,
          text: t.text,
          final: true,
          timestampMs: Date.parse(t.atIso) || idx
        }))
      }
    }

    this.emit(patch)
  }

  private emitVoiceSnapshot(snap: VoiceSessionSnapshot): void {
    this.emit({
      voiceStatus: snap.status,
      voiceActivity: snap.activity,
      muted: snap.muted,
      micActive: snap.micActive,
      micNotice: snap.micNotice,
      inputLevel: snap.inputLevel,
      outputLevel: snap.outputLevel,
      ttfaMs: snap.ttfaMs,
      voiceError: snap.error,
      transcripts: snap.transcripts,
      actions: snap.actions
    })
    if (snap.activity === "speaking" && this.speakingStartedAtMs === null) {
      this.speakingStartedAtMs = Date.now()
    } else if (snap.activity !== "speaking") {
      this.speakingStartedAtMs = null
    }
    const lastAsst = [...snap.transcripts].reverse().find((t) => t.role === "assistant")
    if (lastAsst?.text) {
      this.lastAssistantText = lastAsst.text
    }
  }

  async initialize(routeSessionToken?: string): Promise<void> {
    this.attachPopupAuthListeners()
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah-agent/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(routeSessionToken ? { sessionToken: routeSessionToken } : {})
        })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly snapshot?: SarahEp289ServerSnapshotPayload
      }>(res)
      if (parsed.ok && parsed.data.ok && parsed.data.snapshot) {
        this.applyServerSnapshot(parsed.data.snapshot)
      }
    } catch (err) {
      this.emit({
        actionError: err instanceof Error ? err.message : "Failed to initialize Sarah session."
      })
    }
    await this.refreshAccountAndGitHub()
  }

  async refreshAccountAndGitHub(): Promise<void> {
    try {
      const authRes = await defaultApiHttpBoundary.fetch("/api/auth/me", {
        method: "GET",
        credentials: "same-origin"
      })
      if (!authRes.ok) {
        this.emit({ accountChecked: true, accountSignedIn: false })
        return
      }
      const authParsed = await readSarahApiJson<Record<string, unknown>>(authRes)
      if (!authParsed.ok) {
        this.emit({ accountChecked: true, accountSignedIn: false })
        return
      }
      const authSummary = parseAuthMeSummary(authParsed.data)
      const signedIn = authSummary.signedIn
      let repos: ReadonlyArray<SarahUiGitHubRepoItem> = []
      let githubConnected = authSummary.githubConnected
      let githubLogin = authSummary.githubLogin

      if (signedIn) {
        const ghRes = await defaultApiHttpBoundary.fetch("/api/public/sarah-agent/github/repos", {
          method: "GET",
          credentials: "same-origin"
        })
        if (ghRes.ok) {
          const ghParsed = await readSarahApiJson<{
            readonly ok?: boolean
            readonly githubConnected?: boolean
            readonly githubLogin?: string | null
            readonly repos?: ReadonlyArray<SarahUiGitHubRepoItem>
          }>(ghRes)
          if (ghParsed.ok && ghParsed.data.ok) {
            githubConnected = Boolean(ghParsed.data.githubConnected)
            githubLogin = ghParsed.data.githubLogin ?? githubLogin
            repos = ghParsed.data.repos ?? []
          }
        }
        await this.refreshMemoryState()
      }

      this.accountChecked = true
      this.githubConnected = githubConnected
      this.githubLogin = githubLogin
      this.emit({
        accountChecked: true,
        accountSignedIn: signedIn,
        accountLabel: authSummary.label,
        accountEmail: authSummary.email,
        workosEnabled: authSummary.workosEnabled,
        githubConnected,
        githubLogin,
        connectedRepos: repos,
        ...(!this.repoCodeViewCache && repos[0]
          ? { repoSlugDraft: repos[0].fullName, repoBranchDraft: repos[0].defaultBranch }
          : {})
      })
    } catch (err) {
      recordNonFatalError("web/sarah-ep289", err, "refresh-account")
      this.emit({
        accountChecked: true
      })
    }
  }

  async startMagicAuth(email: string): Promise<void> {
    const clean = email.trim()
    if (!clean.includes("@")) {
      this.emit({ authError: "Enter a valid email address." })
      return
    }
    this.emit({ authBusy: true, authError: null, authDevCodeHint: null })
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/auth/workos/magic/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ email: clean })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly pending?: string
        readonly devCode?: string
        readonly error?: string
      }>(res)
      if (!parsed.ok || parsed.data.ok === false) {
        this.emit({
          authBusy: false,
          authError: parsed.errorMessage ?? "Could not send verification code."
        })
        return
      }
      this.magicPendingToken =
        typeof parsed.data.pending === "string" ? parsed.data.pending : null
      this.emit({
        authBusy: false,
        authCodeSent: true,
        authDevCodeHint: typeof parsed.data.devCode === "string" ? parsed.data.devCode : null
      })
    } catch (err) {
      this.emit({
        authBusy: false,
        authError: err instanceof Error ? err.message : "Network error sending code."
      })
    }
  }

  async verifyMagicAuth(email: string, code: string): Promise<void> {
    const cleanEmail = email.trim()
    const cleanCode = code.trim()
    if (!cleanCode) {
      this.emit({ authError: "Enter the 6-digit verification code." })
      return
    }
    this.emit({ authBusy: true, authError: null })
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/auth/workos/magic/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          email: cleanEmail,
          ...(this.magicPendingToken ? { pending: this.magicPendingToken } : {}),
          code: cleanCode,
          next: "/sarah"
        })
      })
      const parsed = await readSarahApiJson<{ readonly ok?: boolean; readonly error?: string }>(res)
      if (!parsed.ok || parsed.data.ok === false) {
        this.emit({
          authBusy: false,
          authError: parsed.errorMessage ?? "Invalid or expired verification code."
        })
        return
      }
      this.emit({ authBusy: false, authCodeSent: false, authCodeDraft: "", authError: null })
      await this.refreshAccountAndGitHub()
    } catch (err) {
      this.emit({
        authBusy: false,
        authError: err instanceof Error ? err.message : "Verification failed."
      })
    }
  }

  resetMagicAuth(): void {
    this.magicPendingToken = null
    this.emit({ authCodeSent: false, authCodeDraft: "", authDevCodeHint: null, authError: null })
  }

  openOAuthPopup(provider: "GitHubOAuth" | "GoogleOAuth"): void {
    if (typeof window === "undefined") return
    const url = `/api/auth/workos/oauth/start?provider=${encodeURIComponent(provider)}&next=${encodeURIComponent("/sarah?auth_popup=1")}`
    const popup = window.open(url, "oa_sarah_ep289_oauth", "popup=yes,width=520,height=660")
    if (!popup) {
      window.location.assign(
        `/api/auth/workos/oauth/start?provider=${encodeURIComponent(provider)}&next=${encodeURIComponent("/sarah")}`
      )
      return
    }
    const onFocus = () => {
      window.removeEventListener("focus", onFocus)
      void this.refreshAccountAndGitHub()
    }
    window.addEventListener("focus", onFocus)
  }

  async connectGitHub(): Promise<void> {
    if (typeof window === "undefined") return
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/auth/github/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ returnTo: "/sarah?auth_popup=1" })
      })
      const parsed = await readSarahApiJson<{
        readonly authorizeUrl?: string
        readonly error?: string
      }>(res)
      if (!parsed.ok || !parsed.data.authorizeUrl) {
        this.emit({ repoError: parsed.errorMessage ?? "GitHub integration is not configured." })
        return
      }
      const popup = window.open(
        parsed.data.authorizeUrl,
        "oa_sarah_ep289_gh",
        "popup=yes,width=620,height=720"
      )
      if (!popup) {
        window.location.assign(parsed.data.authorizeUrl)
        return
      }
      const onFocus = () => {
        window.removeEventListener("focus", onFocus)
        void this.refreshAccountAndGitHub()
      }
      window.addEventListener("focus", onFocus)
    } catch (err) {
      this.emit({
        repoError: err instanceof Error ? err.message : "Failed to start GitHub connection."
      })
    }
  }

  private async persistCompletedVoiceTurn(turn: CompletedVoiceTurn): Promise<void> {
    const nowIso = new Date().toISOString()
    const appended = [
      ...this.transcriptsCache,
      ...(turn.userText?.trim()
        ? [{ role: "user" as const, text: turn.userText.trim(), atIso: nowIso }]
        : []),
      ...(turn.assistantText?.trim()
        ? [{ role: "assistant" as const, text: turn.assistantText.trim(), atIso: nowIso }]
        : [])
    ]
    this.transcriptsCache = appended.slice(-40)
    if (turn.userText?.trim()) {
      this.evaluateUserFeedbackSignal(turn.userText.trim())
    }
    try {
      const snapshot = await uploadBoundedSarahVoiceTurn<SarahEp289ServerSnapshotPayload>({
        endpoint: "/api/public/sarah-agent/voice-turn",
        sessionToken: this.sessionToken,
        turn,
        fetchFn: (url, init) => defaultApiHttpBoundary.fetch(url, init),
        localBlobUrlsByAudioId: this.localAudioBlobUrls
      })
      if (snapshot) {
        this.applyServerSnapshot(snapshot, undefined, { preserveWorkspaceView: true })
      }
    } catch (err) {
      recordNonFatalError("web/sarah-ep289", err, "persist-voice-turn")
    }
  }

  private async handleLiveToolCall(call: VoiceToolCall): Promise<VoiceToolResult> {
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah-agent/tool-call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          toolName: call.name,
          args: call.args
        })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly result?: Record<string, unknown>
        readonly liveSessionView?: SarahLiveSessionViewPayload | null
        readonly memoryView?: SarahMemoryViewPayload | null
        readonly snapshot?: SarahEp289ServerSnapshotPayload
      }>(res)
      const data = parsed.data
      const isMemoryTool =
        call.name === "remember_memory" ||
        call.name === "revise_memory" ||
        call.name === "forget_memory" ||
        call.name === "recall_memory"
      const isCloudSessionTool =
        call.name === "run_coding_agent" ||
        call.name === "read_session_status" ||
        call.name === "stop_coding_agent" ||
        call.name === "list_sessions_and_machines"
      const isCodeTool =
        call.name === "inspect_repo_code" ||
        call.name === "open_repo_workspace_flow" ||
        call.name === "edit_repo_file" ||
        call.name === "create_pull_request" ||
        call.name === "merge_pull_request"
      if (data.liveSessionView) {
        const isRunning =
          data.liveSessionView.status === "running" ||
          data.liveSessionView.status === "waiting_approval"
        if (isRunning && data.liveSessionView.sessionId) {
          this.startAmbientSessionWatch(data.liveSessionView.sessionId)
        } else {
          this.stopAmbientSessionWatch()
        }
      }
      if (data.snapshot || data.liveSessionView || data.memoryView) {
        const extraPatch: Record<string, unknown> = isMemoryTool
          ? {
              drawerOpen: true,
              drawerKind: "memory" as const,
              ...(data.memoryView ? { memoryView: data.memoryView } : {})
            }
          : isCloudSessionTool
            ? {
                drawerOpen: true,
                drawerKind: "session" as const,
                ...(data.liveSessionView ? { liveSessionView: data.liveSessionView } : {})
              }
            : isCodeTool
              ? {
                  drawerOpen: true,
                  drawerKind: "workspace" as const,
                  workbenchOpen: true,
                  activeTab: "repo" as const,
                  ...(typeof call.args["repoSlug"] === "string" && call.args["repoSlug"].trim()
                    ? { repoSlugDraft: call.args["repoSlug"].trim() }
                    : {})
                }
              : {}
        if (data.snapshot) {
          this.applyServerSnapshot(data.snapshot, extraPatch)
        } else if (Object.keys(extraPatch).length > 0) {
          this.emit(extraPatch)
        }
      }
      const ok = parsed.ok && Boolean(data.ok)
      const resultObj =
        data.result ??
        (ok
          ? { ok: true }
          : { ok: false, error: parsed.errorMessage ?? `${call.name} failed` })
      return {
        result: resultObj,
        status: ok ? "done" : "error",
        summary: this.summarizeToolResult(call.name, resultObj, ok)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Tool call failed"
      return {
        result: { ok: false, error: message },
        status: "error",
        summary: message
      }
    }
  }

  private summarizeToolResult(
    toolName: string,
    result: Record<string, unknown>,
    ok: boolean
  ): string {
    if (!ok) {
      return typeof result["error"] === "string" ? result["error"] : `${toolName} failed`
    }
    switch (toolName) {
      case "switch_execution_mode":
        return `Switched mode -> ${String(result["executionMode"] ?? "cloud")}`
      case "route_openagents_turn": {
        const rec = result["receipt"] as { readonly badgeLabel?: string } | undefined
        return rec?.badgeLabel ?? "Routed via One Router"
      }
      case "draft_test_time_plugin": {
        const p = result["plugin"] as { readonly slug?: string } | undefined
        return `Drafted plugin ${p?.slug ?? ""}`.trim()
      }
      case "run_test_time_plugin_evals":
        return "Sandbox NIP-EVAL suite verified"
      case "promote_test_time_plugin":
        return "Promoted plugin to OpenAgents Registry"
      case "launch_rsi_loop": {
        const l = result["loop"] as { readonly loopId?: string } | undefined
        return `Started RSI loop ${l?.loopId ?? ""}`.trim()
      }
      case "lookup_openagents_knowledge":
        return "Loaded OpenAgents 2026 knowledge cards"
      case "remember_memory":
        return `Saved ${String(result["key"] ?? "memory")}`
      case "revise_memory":
        return `Updated ${String(result["key"] ?? "memory")}`
      case "forget_memory":
        return `Forgot ${String(result["forgottenKey"] ?? "memory")}`
      case "recall_memory":
        return "Loaded memories"
      case "run_coding_agent": {
        const st = typeof result["status"] === "string" ? result["status"] : "started"
        return result["steered"] ? `Steered coding agent (${st})` : `Started coding agent (${st})`
      }
      case "read_session_status": {
        const st = typeof result["status"] === "string" ? result["status"] : "checked"
        return `Session ${st}`
      }
      case "stop_coding_agent":
        return "Stopped coding agent"
      case "list_sessions_and_machines":
        return "Loaded sessions and machines"
      case "inspect_repo_code": {
        const active = typeof result["activeFilePath"] === "string" ? result["activeFilePath"] : null
        return active ? `Opened ${active}` : "Opened repository code"
      }
      case "edit_repo_file": {
        const file = typeof result["filePath"] === "string" ? result["filePath"] : "file"
        const sha = typeof result["shortSha"] === "string" ? ` (${result["shortSha"]})` : ""
        return `Committed ${file}${sha}`
      }
      case "create_pull_request": {
        const num = typeof result["prNumber"] === "number" ? `#${result["prNumber"]}` : "PR"
        return `Opened ${num}`
      }
      case "merge_pull_request": {
        const num = typeof result["prNumber"] === "number" ? `#${result["prNumber"]}` : "PR"
        return `Merged ${num}`
      }
      case "open_repo_workspace_flow":
        return "Opened Workspace"
      case "handoff_to_quantum_advisor":
        return "Surfaced /quantum Post-Quantum Advisor link"
      default:
        return toolName
    }
  }

  async connectVoice(voiceName: string = this.voiceName): Promise<void> {
    this.voiceName = voiceName
    await this.disconnectVoice()
    this.emit({ voiceStatus: "connecting", voiceError: null })

    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah-agent/voice-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          voiceName
        })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly transport?: "ai_gateway" | "gemini_direct"
        readonly authToken?: string
        readonly wsUrl?: string
        readonly wsProtocols?: ReadonlyArray<string>
        readonly model?: string
        readonly error?: string
        readonly snapshot?: SarahEp289ServerSnapshotPayload
      }>(res)
      const data = parsed.data
      if (data.snapshot) {
        this.applyServerSnapshot(data.snapshot)
      }
      if (!parsed.ok || !data.ok || typeof data.authToken !== "string") {
        this.emit({
          voiceStatus: "idle",
          voiceError: parsed.errorMessage ?? "Voice unavailable. Type below.",
          workbenchOpen: true
        })
        return
      }

      if (!this.accountChecked) {
        await this.refreshAccountAndGitHub()
      }
      const ghSummary = this.githubConnected
        ? `GitHub: @${this.githubLogin ?? "connected"} (write enabled)`
        : "GitHub: disconnected (read-only)"
      const openFileSummary = this.repoCodeViewCache?.activeFilePath
        ? `Currently open in sidebar: ${this.repoCodeViewCache.repoSlug} -> ${this.repoCodeViewCache.activeFilePath}`
        : ""
      const recentTurns = this.transcriptsCache
        .slice(-8)
        .map((t) => `${t.role === "user" ? "User" : "Sarah"}: ${t.text.slice(0, 180)}`)
        .join("\n")
      const contextSummary = [
        ghSummary,
        openFileSummary,
        recentTurns ? `Recent conversation:\n${recentTurns}` : ""
      ]
        .filter(Boolean)
        .join("\n")

      const session = new GeminiLiveVoiceSession({
        config: {
          ...SARAH_EP289_VOICE_CONFIG,
          ...(data.model ? { model: data.model } : {}),
          voiceName,
          systemInstruction: buildSarahEp289SystemInstruction({
            voiceName,
            executionMode: this.executionMode,
            stance: this.stance,
            pinnedMemoryBlock: this.pinnedMemoryBlock || undefined,
            contextSummary
          }),
          tools: SARAH_EP289_VOICE_TOOLS
        },
        ...(ep289VoiceOverrides?.createWebSocket
          ? { createWebSocket: ep289VoiceOverrides.createWebSocket }
          : {}),
        ...(ep289VoiceOverrides?.enableMic !== undefined
          ? { enableMic: ep289VoiceOverrides.enableMic }
          : {}),
        onToolCall: (call) => this.handleLiveToolCall(call),
        onTurnCompleted: (turn) => {
          void this.persistCompletedVoiceTurn(turn)
        }
      })
      this.session = session
      this.sessionUnsub = session.subscribe((snap) => {
        if (this.session === session) {
          this.emitVoiceSnapshot(snap)
        }
      })
      await session.connect({
        transport: data.transport ?? "gemini_direct",
        authToken: data.authToken,
        ...(data.wsUrl ? { wsUrl: data.wsUrl } : {}),
        ...(data.wsProtocols ? { wsProtocols: data.wsProtocols } : {}),
        ...(data.model ? { model: data.model } : {})
      })
    } catch (err) {
      this.emit({
        voiceStatus: "error",
        voiceError: err instanceof Error ? err.message : "Failed to connect live voice."
      })
    }
  }

  async disconnectVoice(): Promise<void> {
    this.stopScreenShare()
    this.stopAmbientSessionWatch()
    const prev = this.session
    this.session = null
    this.sessionUnsub?.()
    this.sessionUnsub = null
    if (prev) {
      await prev.disconnect()
      this.emit({
        voiceStatus: "idle",
        voiceActivity: "idle",
        micActive: false,
        inputLevel: 0,
        outputLevel: 0,
        screenSharing: false
      })
      if (this.transcriptsCache.length >= 2) {
        void this.runDreamConsolidation()
      }
    }
  }

  toggleMute(nextMuted: boolean): void {
    this.session?.setMuted(nextMuted)
    this.emit({ muted: nextMuted })
  }

  interruptVoice(): void {
    const nowMs = Date.now()
    if (this.speakingStartedAtMs !== null && nowMs - this.speakingStartedAtMs <= 2_500) {
      this.applyFeedbackSignal("barge_in")
    }
    this.session?.interrupt()
  }

  async refreshMemoryState(): Promise<void> {
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah-agent/memory", {
        method: "GET",
        credentials: "same-origin"
      })
      if (!res.ok) return
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly pinnedBlock?: string
        readonly memoryView?: SarahMemoryViewPayload | null
      }>(res)
      if (!parsed.ok || !parsed.data.ok) return
      if (typeof parsed.data.pinnedBlock === "string") {
        this.pinnedMemoryBlock = parsed.data.pinnedBlock
      }
      if (parsed.data.memoryView) {
        this.emit({ memoryView: parsed.data.memoryView })
      }
    } catch (err) {
      recordNonFatalError("web/sarah-ep289", err, "refresh-memory")
    }
  }

  async forgetMemoryKey(key: string): Promise<void> {
    this.emit({ actionBusy: true, actionError: null })
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah-agent/tool-call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          toolName: "forget_memory",
          args: { key }
        })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly memoryView?: SarahMemoryViewPayload | null
        readonly result?: { readonly error?: string }
      }>(res)
      this.emit({
        actionBusy: false,
        actionError: parsed.ok && parsed.data.ok ? null : (parsed.data.result?.error ?? "Forget failed."),
        ...(parsed.data.memoryView ? { memoryView: parsed.data.memoryView } : {})
      })
      await this.refreshMemoryState()
    } catch (err) {
      this.emit({
        actionBusy: false,
        actionError: err instanceof Error ? err.message : "Forget failed."
      })
    }
  }

  async runDreamConsolidation(): Promise<void> {
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah-agent/dream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          transcripts: this.transcriptsCache.slice(-24),
          feedbackSignals: this.feedbackSignals.slice(-16),
          activeRepoSlug: this.repoCodeViewCache?.repoSlug ?? null,
          lastCommitSha: this.repoCodeViewCache?.lastCommitSha ?? null,
          lastCommitMessage: this.repoCodeViewCache?.lastCommitMessage ?? null
        })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly pinnedBlock?: string
        readonly memoryView?: SarahMemoryViewPayload | null
      }>(res)
      if (parsed.ok && parsed.data.ok) {
        if (typeof parsed.data.pinnedBlock === "string") {
          this.pinnedMemoryBlock = parsed.data.pinnedBlock
        }
        if (parsed.data.memoryView) {
          this.emit({ memoryView: parsed.data.memoryView })
        }
      }
    } catch (err) {
      recordNonFatalError("web/sarah-ep289", err, "run-dream")
    }
  }

  private evaluateUserFeedbackSignal(userText: string): void {
    const lower = userText.toLowerCase()
    if (
      /\b(too wordy|less words|stop rambling|garbage|shitty|retarded|doesn't make.*sense|stop doing that)\b/i.test(
        lower
      )
    ) {
      this.applyFeedbackSignal("negative_feedback", userText)
    } else if (/\b(nice|awesome|love it|ship it|perfect|great job)\b/i.test(lower)) {
      this.applyFeedbackSignal("positive_feedback", userText)
    }
  }

  private applyFeedbackSignal(
    kind: "barge_in" | "negative_feedback" | "positive_feedback",
    userText?: string
  ): void {
    const nowMs = Date.now()
    this.feedbackSignals = [...this.feedbackSignals.slice(-15), { kind, note: userText, atMs: nowMs }]
    this.stance = updateSarahStanceFromSignal(this.stance, { kind })
    this.session?.sendContextUpdate(formatSarahStanceLine(this.stance))
    void defaultApiHttpBoundary
      .fetch("/api/public/sarah-agent/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          kind,
          assistantTurn: this.lastAssistantText,
          ...(userText ? { userText } : {})
        })
      })
      .catch((err) => {
        recordNonFatalError("web/sarah-ep289", err, "post-feedback")
      })
  }

  async toggleScreenShare(): Promise<void> {
    if (this.screenShare.active) {
      this.stopScreenShare()
      return
    }
    await this.startScreenShare()
  }

  async startScreenShare(): Promise<void> {
    if (!this.session || this.session.getSnapshot().status !== "connected") {
      this.emit({ actionError: "Connect voice first to share your screen." })
      return
    }
    const res = await this.screenShare.start({
      onFrame: (base64) => {
        this.session?.sendVideoFrame(base64, "image/jpeg")
      },
      onEnded: () => {
        this.emit({ screenSharing: false })
      }
    })
    if (!res.ok) {
      if (res.error) this.emit({ actionError: res.error })
      this.emit({ screenSharing: false })
      return
    }
    this.emit({ screenSharing: true, actionError: null })
    this.session.sendContextUpdate("User started sharing their live screen (1 FPS frames streaming).")
  }

  stopScreenShare(): void {
    this.screenShare.stop()
    this.emit({ screenSharing: false })
  }

  private startAmbientSessionWatch(sessionId: string): void {
    if (typeof window === "undefined") return
    this.sessionWatcher.start(sessionId, (id) => this.pollAmbientSessionCompletion(id))
  }

  private stopAmbientSessionWatch(): void {
    this.sessionWatcher.stop()
  }

  private async pollAmbientSessionCompletion(sessionId: string): Promise<void> {
    if (!sessionId || !this.session || this.session.getSnapshot().status !== "connected") {
      this.stopAmbientSessionWatch()
      return
    }
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah-agent/tool-call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          toolName: "read_session_status",
          args: { sessionId }
        })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly liveSessionView?: SarahLiveSessionViewPayload | null
      }>(res)
      const view = parsed.data.liveSessionView
      if (!parsed.ok || !parsed.data.ok || !view) return
      if (view.status === "running" || view.status === "waiting_approval") return

      this.stopAmbientSessionWatch()
      this.emit({ drawerOpen: true, drawerKind: "session", liveSessionView: view })

      const fbRes = await defaultApiHttpBoundary.fetch("/api/public/sarah-agent/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ sessionToken: this.sessionToken, kind: "check_ambient" })
      })
      const fbParsed = await readSarahApiJson<{ readonly ambientAllowed?: boolean }>(fbRes)
      if (fbParsed.ok && fbParsed.data.ambientAllowed === false) return

      const diffSummary =
        view.diffFiles.length > 0
          ? `${view.diffFiles.length} file(s) changed (${view.diffFiles.map((f) => f.path).slice(0, 3).join(", ")})`
          : "no file diffs"
      this.session.sendText(
        `[Proactive check-in] Background coding run finished (${view.status}, ${diffSummary}). Summarize in one short sentence.`
      )
    } catch (err) {
      recordNonFatalError("web/sarah-ep289", err, "ambient-session-watch")
    }
  }

  async sendPromptText(text: string): Promise<void> {
    const trimmed = text.trim()
    if (!trimmed) return

    if (this.session && this.session.getSnapshot().status === "connected") {
      this.session.sendText(trimmed)
      return
    }

    const seq = ++this.textTurnSeq
    this.emit({ textBusy: true, actionError: null })
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah-agent/turn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          message: trimmed
        })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly error?: string
        readonly snapshot?: SarahEp289ServerSnapshotPayload
      }>(res)
      if (seq !== this.textTurnSeq) return
      if (!parsed.ok || !parsed.data.ok) {
        this.emit({
          textBusy: false,
          actionError: parsed.errorMessage ?? "Could not complete turn."
        })
        return
      }
      this.applyServerSnapshot(parsed.data.snapshot, { textBusy: false })
    } catch (err) {
      if (seq !== this.textTurnSeq) return
      this.emit({
        textBusy: false,
        actionError: err instanceof Error ? err.message : "Network error sending message."
      })
    }
  }

  private async invokeServerTool(
    toolName: string,
    args: Record<string, unknown>,
    busyField: "pluginBusy" | "rsiBusy" | "actionBusy" | "repoScanBusy",
    errorField: "pluginError" | "rsiError" | "actionError" | "repoError"
  ): Promise<void> {
    this.emit({ [busyField]: true, [errorField]: null })
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah-agent/tool-call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          toolName,
          args
        })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly result?: { readonly error?: string }
        readonly snapshot?: SarahEp289ServerSnapshotPayload
      }>(res)
      if (!parsed.ok || !parsed.data.ok) {
        this.applyServerSnapshot(parsed.data.snapshot, {
          [busyField]: false,
          [errorField]: parsed.data.result?.error ?? parsed.errorMessage ?? "Action failed."
        })
        return
      }
      this.applyServerSnapshot(parsed.data.snapshot, {
        [busyField]: false,
        [errorField]: null
      })
    } catch (err) {
      this.emit({
        [busyField]: false,
        [errorField]: err instanceof Error ? err.message : "Action failed."
      })
    }
  }

  async switchExecutionMode(mode: SarahExecutionMode): Promise<void> {
    this.executionMode = mode
    await this.invokeServerTool(
      "switch_execution_mode",
      { mode },
      "actionBusy",
      "actionError"
    )
  }

  async draftPlugin(
    prompt: string,
    positiveRule: string,
    negativeRule: string
  ): Promise<void> {
    await this.invokeServerTool(
      "draft_test_time_plugin",
      { prompt, positiveRule, negativeRule },
      "pluginBusy",
      "pluginError"
    )
  }

  async runPluginEvals(pluginId: string): Promise<void> {
    await this.invokeServerTool(
      "run_test_time_plugin_evals",
      { pluginId },
      "pluginBusy",
      "pluginError"
    )
  }

  async promotePlugin(pluginId: string, sampleInput?: string): Promise<void> {
    await this.invokeServerTool(
      "promote_test_time_plugin",
      { pluginId, ...(sampleInput ? { sampleInput } : {}) },
      "pluginBusy",
      "pluginError"
    )
  }

  async launchRsiLoop(goal: string, monthlyCapUsd: number): Promise<void> {
    await this.invokeServerTool(
      "launch_rsi_loop",
      { goal, monthlyCapUsd },
      "rsiBusy",
      "rsiError"
    )
  }

  async openCodeFile(
    repoSlug: string,
    filePath: string,
    query?: string | null
  ): Promise<void> {
    await this.invokeServerTool(
      "inspect_repo_code",
      {
        repoSlug,
        filePath,
        ...(query ? { query } : {})
      },
      "actionBusy",
      "actionError"
    )
    this.emit({ drawerOpen: true, drawerKind: "workspace" })
  }

  async openRepository(repoSlug: string): Promise<void> {
    const cleanSlug = repoSlug.trim()
    if (!cleanSlug) {
      this.emit({ repoError: "Enter a GitHub owner/repo." })
      return
    }
    this.emit({ repoScanBusy: true, repoError: null })
    await this.invokeServerTool(
      "inspect_repo_code",
      { repoSlug: cleanSlug },
      "repoScanBusy",
      "repoError"
    )
    this.emit({ drawerOpen: true, drawerKind: "workspace" })
  }

  async refreshCodingSession(sessionId?: string | null): Promise<void> {
    this.emit({ actionBusy: true, actionError: null })
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah-agent/tool-call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          toolName: "read_session_status",
          args: sessionId ? { sessionId } : {}
        })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly result?: { readonly error?: string }
        readonly liveSessionView?: SarahLiveSessionViewPayload | null
        readonly snapshot?: SarahEp289ServerSnapshotPayload
      }>(res)
      this.applyServerSnapshot(parsed.data.snapshot, {
        actionBusy: false,
        actionError: parsed.ok && parsed.data.ok ? null : (parsed.data.result?.error ?? parsed.errorMessage ?? "Refresh failed."),
        drawerOpen: true,
        drawerKind: "session",
        ...(parsed.data.liveSessionView ? { liveSessionView: parsed.data.liveSessionView } : {})
      })
    } catch (err) {
      this.emit({
        actionBusy: false,
        actionError: err instanceof Error ? err.message : "Refresh failed."
      })
    }
  }

  async stopCodingSession(sessionId?: string | null): Promise<void> {
    this.emit({ actionBusy: true, actionError: null })
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah-agent/tool-call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          toolName: "stop_coding_agent",
          args: sessionId ? { sessionId } : {}
        })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly result?: { readonly error?: string }
        readonly liveSessionView?: SarahLiveSessionViewPayload | null
        readonly snapshot?: SarahEp289ServerSnapshotPayload
      }>(res)
      this.applyServerSnapshot(parsed.data.snapshot, {
        actionBusy: false,
        actionError: parsed.ok && parsed.data.ok ? null : (parsed.data.result?.error ?? parsed.errorMessage ?? "Stop failed."),
        ...(parsed.data.liveSessionView ? { liveSessionView: parsed.data.liveSessionView } : {})
      })
    } catch (err) {
      this.emit({
        actionBusy: false,
        actionError: err instanceof Error ? err.message : "Stop failed."
      })
    }
  }

  async analyzeRepository(input: {
    readonly repoSlug: string
    readonly branch: string
    readonly focusNotes: string
  }): Promise<void> {
    const cleanSlug = input.repoSlug.trim()
    if (!cleanSlug) {
      this.emit({ repoError: "Select or enter a GitHub owner/repo." })
      return
    }
    this.emit({ repoScanBusy: true, repoError: null })
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah-agent/repo-analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          repoSlug: cleanSlug,
          branch: input.branch.trim() || "main",
          focusNotes: input.focusNotes.trim() || undefined
        })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly error?: string
        readonly snapshot?: SarahEp289ServerSnapshotPayload
      }>(res)
      if (!parsed.ok || !parsed.data.ok) {
        this.emit({
          repoScanBusy: false,
          repoError: parsed.errorMessage ?? "Repository analysis failed."
        })
        return
      }
      this.applyServerSnapshot(parsed.data.snapshot, { repoScanBusy: false, repoError: null })
    } catch (err) {
      this.emit({
        repoScanBusy: false,
        repoError: err instanceof Error ? err.message : "Network error analyzing repository."
      })
    }
  }

  async sendWorkspaceChat(message: string): Promise<void> {
    const trimmed = message.trim()
    if (!trimmed) return
    this.emit({ workspaceChatBusy: true, repoError: null })
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah-agent/repo-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          message: trimmed
        })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly error?: string
        readonly snapshot?: SarahEp289ServerSnapshotPayload
      }>(res)
      if (!parsed.ok || !parsed.data.ok) {
        this.emit({
          workspaceChatBusy: false,
          repoError: parsed.errorMessage ?? "Failed to send workspace message."
        })
        return
      }
      this.applyServerSnapshot(parsed.data.snapshot, { workspaceChatBusy: false })
    } catch (err) {
      this.emit({
        workspaceChatBusy: false,
        repoError: err instanceof Error ? err.message : "Network error sending message."
      })
    }
  }

  downloadSessionBrief(): void {
    if (typeof document === "undefined") return
    const md = renderSarahEp289BriefMarkdown({
      prospectRef: this.sessionToken ? this.sessionToken.slice(0, 16) : "local",
      executionMode: this.executionMode,
      latestReceipt: this.latestReceipt,
      plugins: this.plugins,
      rsiLoops: this.rsiLoops,
      transcripts: this.transcriptsCache
    })
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = "openagents-sarah-ep289-brief.md"
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }
}

export const sarahEp289Controller = new SarahEp289ClientController()
