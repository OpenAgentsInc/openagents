// Firm reason: 2 (Client-side controller for /sarah: Vercel AI Gateway Live voice session, WAV turn uploads, in-page WorkOS Magic/Popup auth, GitHub repo PQC scanner, and synced Web UI workspace chat).
import { Context, Effect, Layer } from "effect"
import {
  INITIAL_EXPOSURE_PROFILE,
  type DealEvaluationResult,
  type ExposureProfile,
  type QuantumExposureScorecard,
  type TlsProbeReceipt,
  computeQuantumExposureScorecard,
  renderQuantumExposureBriefMarkdown
} from "@openagentsinc/shared/sarah-funnel.ts"
import {
  GEMINI_LIVE_DEFAULT_VOICE,
  GeminiLiveVoiceSession,
  SARAH_QUANTUM_FUNNEL_TOOLS,
  SARAH_QUANTUM_VOICE_CONFIG,
  buildSarahQuantumSystemInstruction,
  type CompletedVoiceTurn,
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
import type {
  SarahUiAudioRecording,
  SarahUiGitHubRepoItem,
  SarahUiRepoAudit,
  SarahUiWorkspaceMessage
} from "@openagentsinc/ui/voice"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"

export interface ServerSessionSnapshotPayload {
  readonly sessionToken?: string
  readonly voiceConfigured?: boolean
  readonly profile?: ExposureProfile
  readonly probes?: ReadonlyArray<TlsProbeReceipt>
  readonly scorecard?: QuantumExposureScorecard
  readonly lead?: {
    readonly name: string | null
    readonly email: string | null
    readonly company: string | null
  }
  readonly activeQuote?: DealEvaluationResult | null
  readonly paymentUrl?: string | null
  readonly paymentMode?: "live" | "dry_run" | null
  readonly escalated?: boolean
  readonly transcripts?: ReadonlyArray<{
    readonly role: "user" | "assistant"
    readonly text: string
    readonly atIso: string
  }>
  readonly textTurnCount?: number
  readonly audioRecordingCount?: number
  readonly audioRecordings?: ReadonlyArray<SarahUiAudioRecording>
  readonly repoAudit?: SarahUiRepoAudit | null
  readonly linkedAccountId?: string | null
  readonly linkedConversationId?: string | null
  readonly workspaceMessages?: ReadonlyArray<SarahUiWorkspaceMessage>
}

export interface SarahVoiceTestOverrides {
  readonly createWebSocket?: VoiceWebSocketFactory | undefined
  readonly enableMic?: boolean | undefined
}

let testVoiceOverrides: SarahVoiceTestOverrides | null = null
export function setSarahVoiceTestOverrides(overrides: SarahVoiceTestOverrides | null): void {
  testVoiceOverrides = overrides
}

export class SarahFunnelClientController {
  private readonly listeners = new Set<(patch: Record<string, unknown>) => void>()
  private session: GeminiLiveVoiceSession | null = null
  private sessionUnsub: (() => void) | null = null
  private sessionToken: string | null = null
  private profile: ExposureProfile = INITIAL_EXPOSURE_PROFILE
  private probes: ReadonlyArray<TlsProbeReceipt> = []
  private scorecard: QuantumExposureScorecard = computeQuantumExposureScorecard(
    INITIAL_EXPOSURE_PROFILE,
    []
  )
  private audioRecordingsCache: ReadonlyArray<SarahUiAudioRecording> = []
  private readonly localAudioBlobUrls = new Map<string, string>()
  private voiceName: string = GEMINI_LIVE_DEFAULT_VOICE
  private textTurnSeq = 0
  private magicPendingToken: string | null = null
  private popupWindowListenersAttached = false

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
    if (typeof window === "undefined" || this.popupWindowListenersAttached) return
    this.popupWindowListenersAttached = true

    // If this window was opened as an OAuth popup returning to /sarah?auth_popup=1, notify opener & close
    try {
      const params = new URLSearchParams(window.location.search)
      if (params.get("auth_popup") === "1" && window.opener) {
        window.opener.postMessage({ type: "oa-sarah-auth-complete" }, window.location.origin)
        window.close()
        return
      }
    } catch {
      // ignore cross-origin or missing search params
    }

    window.addEventListener("message", (ev) => {
      if (
        ev.origin === window.location.origin &&
        ev.data &&
        typeof ev.data === "object" &&
        (ev.data as { readonly type?: unknown }).type === "oa-sarah-auth-complete"
      ) {
        void this.refreshAccountAndGitHub()
      }
    })
  }

  private applyServerSnapshot(
    snap: ServerSessionSnapshotPayload | undefined,
    extra?: Record<string, unknown>
  ): void {
    if (!snap) {
      if (extra) this.emit(extra)
      return
    }
    if (typeof snap.sessionToken === "string") {
      this.sessionToken = snap.sessionToken
    }
    if (snap.profile) this.profile = snap.profile
    if (snap.probes) this.probes = snap.probes
    if (snap.scorecard) this.scorecard = snap.scorecard

    if (snap.audioRecordings) {
      this.audioRecordingsCache = mergeSarahAudioRecordings(
        this.audioRecordingsCache,
        snap.audioRecordings,
        this.localAudioBlobUrls
      )
    }

    const patch: Record<string, unknown> = {
      ...(typeof snap.sessionToken === "string" ? { sessionToken: snap.sessionToken } : {}),
      ...(typeof snap.voiceConfigured === "boolean"
        ? { voiceConfigured: snap.voiceConfigured }
        : {}),
      ...(snap.probes ? { probes: [...snap.probes] } : {}),
      ...(snap.scorecard
        ? {
            scorecard: snap.scorecard,
            selectedOfferId: snap.activeQuote?.offerId ?? snap.scorecard.recommendedOfferId
          }
        : {}),
      ...(snap.activeQuote !== undefined ? { activeQuote: snap.activeQuote } : {}),
      ...(snap.paymentUrl !== undefined ? { paymentUrl: snap.paymentUrl } : {}),
      ...(snap.paymentMode !== undefined ? { paymentMode: snap.paymentMode } : {}),
      ...(typeof snap.escalated === "boolean" ? { escalationSent: snap.escalated } : {}),
      ...(typeof snap.textTurnCount === "number" ? { textTurnCount: snap.textTurnCount } : {}),
      ...(snap.audioRecordings ? { audioRecordings: [...this.audioRecordingsCache] } : {}),
      ...(snap.repoAudit !== undefined ? { repoAudit: snap.repoAudit } : {}),
      ...(snap.linkedConversationId !== undefined
        ? { linkedConversationId: snap.linkedConversationId }
        : {}),
      ...(snap.workspaceMessages ? { workspaceMessages: [...snap.workspaceMessages] } : {}),
      ...(snap.lead
        ? {
            ...(snap.lead.name ? { leadName: snap.lead.name } : {}),
            ...(snap.lead.email ? { leadEmail: snap.lead.email, leadSaved: true } : {}),
            ...(snap.lead.company ? { leadCompany: snap.lead.company } : {})
          }
        : {}),
      ...(snap.transcripts && !this.session
        ? {
            transcripts: snap.transcripts.map((t, i) => ({
              id: `srv-turn-${i}`,
              role: t.role,
              text: t.text,
              final: true,
              timestampMs: Date.parse(t.atIso) || Date.now()
            }))
          }
        : {}),
      ...(extra ?? {})
    }
    this.emit(patch)
  }

  async initialize(routeSessionToken?: string): Promise<void> {
    if (typeof window === "undefined") return
    this.attachPopupAuthListeners()
    await Promise.all([
      (async () => {
        try {
          const res = await defaultApiHttpBoundary.fetch("/api/public/sarah/session", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...(routeSessionToken ? { sessionToken: routeSessionToken } : {})
            })
          })
          const parsed = await readSarahApiJson<{
            readonly ok?: boolean
            readonly snapshot?: ServerSessionSnapshotPayload
          }>(res)
          if (parsed.ok && parsed.data.ok && parsed.data.snapshot) {
            this.applyServerSnapshot(parsed.data.snapshot)
          }
        } catch {
          // Non-fatal offline init
        }
      })(),
      this.refreshAccountAndGitHub()
    ])
  }

  async refreshAccountAndGitHub(): Promise<void> {
    if (typeof window === "undefined") return
    try {
      const meRes = await defaultApiHttpBoundary.fetch("/api/auth/me", { credentials: "same-origin" })
      if (!meRes.ok) {
        this.emit({ accountChecked: true, accountSignedIn: false })
        return
      }
      const meParsed = await readSarahApiJson<Record<string, unknown>>(meRes)
      if (!meParsed.ok) {
        this.emit({ accountChecked: true, accountSignedIn: false })
        return
      }
      const me = parseAuthMeSummary(meParsed.data)
      const signedIn = me.signedIn
      this.emit({
        accountChecked: true,
        accountSignedIn: signedIn,
        workosEnabled: me.workosEnabled,
        accountLabel: me.label,
        accountEmail: me.email,
        githubConnected: me.githubConnected,
        githubLogin: me.githubLogin,
        ...(signedIn && typeof me.email === "string" && me.email.includes("@")
          ? { leadEmail: me.email }
          : {})
      })
      if (signedIn) {
        const ghRes = await defaultApiHttpBoundary.fetch("/api/public/sarah/github/repos", {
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
            const repos = ghParsed.data.repos ? [...ghParsed.data.repos] : []
            this.emit({
              githubConnected: Boolean(ghParsed.data.githubConnected),
              githubLogin: ghParsed.data.githubLogin ?? null,
              connectedRepos: repos,
              ...(repos[0] ? { repoSlugDraft: repos[0].fullName, repoBranchDraft: repos[0].defaultBranch } : {})
            })
          }
        }
      }
    } catch {
      this.emit({ accountChecked: true })
    }
  }

  async startMagicAuth(email: string): Promise<void> {
    const trimmed = email.trim().toLowerCase()
    if (!trimmed.includes("@")) {
      this.emit({ authError: "Enter a valid email address." })
      return
    }
    this.emit({ authBusy: true, authError: null })
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/auth/workos/magic/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ email: trimmed })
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
        authDevCodeHint: typeof parsed.data.devCode === "string" ? parsed.data.devCode : null,
        authError: null
      })
    } catch (err) {
      this.emit({
        authBusy: false,
        authError: err instanceof Error ? err.message : "Failed to start email verification."
      })
    }
  }

  async verifyMagicAuth(email: string, code: string): Promise<void> {
    const cleanEmail = email.trim().toLowerCase()
    const cleanCode = code.trim()
    if (cleanCode.length < 6) {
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
          next: "/quantum"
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
    const url = `/api/auth/workos/oauth/start?provider=${encodeURIComponent(provider)}&next=${encodeURIComponent("/quantum?auth_popup=1")}`
    const popup = window.open(url, "oa_sarah_oauth", "popup=yes,width=520,height=660")
    if (!popup) {
      // Fallback if browser blocked popup: stay on /quantum via return_to
      window.location.assign(
        `/api/auth/workos/oauth/start?provider=${encodeURIComponent(provider)}&next=${encodeURIComponent("/quantum")}`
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
        body: JSON.stringify({ returnTo: "/quantum?auth_popup=1" })
      })
      const parsed = await readSarahApiJson<{
        readonly authorizeUrl?: string
        readonly error?: string
      }>(res)
      if (!parsed.ok || !parsed.data.authorizeUrl) {
        this.emit({
          repoError: parsed.errorMessage ?? "GitHub integration is not configured on this server."
        })
        return
      }
      const authorizeUrl = parsed.data.authorizeUrl
      const popup = window.open(authorizeUrl, "oa_sarah_gh", "popup=yes,width=540,height=680")
      if (!popup) {
        window.location.assign(authorizeUrl)
        return
      }
      const onFocus = () => {
        window.removeEventListener("focus", onFocus)
        void this.refreshAccountAndGitHub()
      }
      window.addEventListener("focus", onFocus)
    } catch (err) {
      this.emit({
        repoError: err instanceof Error ? err.message : "Could not initiate GitHub connection."
      })
    }
  }

  async runRepoAudit(options: {
    readonly repoSlug: string
    readonly branch: string
    readonly focusNotes: string
  }): Promise<void> {
    const slug = options.repoSlug.trim()
    if (!slug) return
    this.emit({ repoScanBusy: true, repoError: null })
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah/repo-analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          repoSlug: slug,
          branch: options.branch.trim() || "main",
          focusNotes: options.focusNotes.trim() || null
        })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly error?: string
        readonly conversationId?: string
        readonly receipt?: SarahUiRepoAudit
        readonly workspaceMessages?: ReadonlyArray<SarahUiWorkspaceMessage>
        readonly snapshot?: ServerSessionSnapshotPayload
      }>(res)
      const data = parsed.data
      if (res.status === 401) {
        this.emit({
          repoScanBusy: false,
          accountSignedIn: false,
          authError: parsed.errorMessage ?? "Please create or log into your OpenAgents account first."
        })
        return
      }
      if (!parsed.ok || !data.ok) {
        this.emit({
          repoScanBusy: false,
          repoError: parsed.errorMessage ?? "Repository analysis could not complete."
        })
        return
      }
      this.applyServerSnapshot(data.snapshot, {
        repoScanBusy: false,
        repoError: null,
        ...(data.receipt ? { repoAudit: data.receipt } : {}),
        ...(data.conversationId ? { linkedConversationId: data.conversationId } : {}),
        ...(data.workspaceMessages ? { workspaceMessages: [...data.workspaceMessages] } : {})
      })
    } catch (err) {
      this.emit({
        repoScanBusy: false,
        repoError: err instanceof Error ? err.message : "Network error scanning repository."
      })
    }
  }

  async sendWorkspaceChat(message: string): Promise<void> {
    const trimmed = message.trim()
    if (!trimmed) return
    this.emit({ workspaceChatBusy: true, repoError: null })
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah/repo-chat", {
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
        readonly conversationId?: string
        readonly workspaceMessages?: ReadonlyArray<SarahUiWorkspaceMessage>
        readonly snapshot?: ServerSessionSnapshotPayload
      }>(res)
      const data = parsed.data
      if (res.status === 401) {
        this.emit({
          workspaceChatBusy: false,
          accountSignedIn: false,
          authError: parsed.errorMessage ?? "Log in to continue workspace chat."
        })
        return
      }
      if (!parsed.ok || !data.ok) {
        this.emit({
          workspaceChatBusy: false,
          repoError: parsed.errorMessage ?? "Could not send workspace message."
        })
        return
      }
      this.applyServerSnapshot(data.snapshot, {
        workspaceChatBusy: false,
        ...(data.conversationId ? { linkedConversationId: data.conversationId } : {}),
        ...(data.workspaceMessages ? { workspaceMessages: [...data.workspaceMessages] } : {})
      })
    } catch (err) {
      this.emit({
        workspaceChatBusy: false,
        repoError: err instanceof Error ? err.message : "Network error sending workspace chat."
      })
    }
  }

  setVoiceName(voiceName: string): void {
    this.voiceName = voiceName
  }

  private emitVoiceSnapshot(s: VoiceSessionSnapshot): void {
    this.emit({
      voiceStatus: s.status,
      voiceActivity: s.activity,
      voiceName: s.voiceName,
      muted: s.muted,
      micActive: s.micActive,
      micNotice: s.micNotice,
      inputLevel: s.inputLevel,
      outputLevel: s.outputLevel,
      ttfaMs: s.ttfaMs,
      voiceError: s.error,
      transcripts: [...s.transcripts],
      actions: [...s.actions]
    })
  }

  private async persistCompletedVoiceTurn(turn: CompletedVoiceTurn): Promise<void> {
    try {
      const snapshot = await uploadBoundedSarahVoiceTurn<ServerSessionSnapshotPayload>({
        endpoint: "/api/public/sarah/voice-turn",
        sessionToken: this.sessionToken,
        turn,
        fetchFn: (url, init) => defaultApiHttpBoundary.fetch(url, init),
        localBlobUrlsByAudioId: this.localAudioBlobUrls
      })
      if (snapshot) {
        this.applyServerSnapshot(snapshot)
      }
    } catch {
      // Non-blocking background persistence
    }
  }

  private async handleLiveToolCall(call: VoiceToolCall): Promise<VoiceToolResult> {
    if (call.name === "lookup_pqc_reference") {
      const query = typeof call.args["query"] === "string" ? call.args["query"] : ""
      this.emit({ kbQuery: query })
    }
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah/tool-call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          toolName: call.name,
          args: call.args
        })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly result?: Record<string, unknown>
        readonly snapshot?: ServerSessionSnapshotPayload
      }>(res)
      const data = parsed.data
      if (data.snapshot) {
        const switchPatch: Record<string, unknown> =
          call.name === "open_repo_audit_flow"
            ? {
                activeTab: "repo" as const,
                ...(typeof call.args["repoSlug"] === "string" && call.args["repoSlug"].trim()
                  ? { repoSlugDraft: call.args["repoSlug"].trim() }
                  : {}),
                ...(typeof call.args["focusNotes"] === "string" && call.args["focusNotes"].trim()
                  ? { repoNotesDraft: call.args["focusNotes"].trim() }
                  : {})
              }
            : call.name === "create_payment_link" || call.name === "deal_rules_evaluate"
              ? { activeTab: "services" as const }
              : call.name === "lookup_pqc_reference"
                ? { activeTab: "knowledge" as const }
                : {}
        this.applyServerSnapshot(data.snapshot, switchPatch)
      }
      const resultObj = data.result ?? { ok: Boolean(data.ok) }
      return {
        result: resultObj,
        status: data.ok === false ? "error" : "done",
        summary:
          typeof resultObj["summary"] === "string"
            ? resultObj["summary"]
            : typeof resultObj["guidance"] === "string"
              ? resultObj["guidance"]
              : typeof resultObj["error"] === "string"
                ? resultObj["error"]
                : call.name.replaceAll("_", " ")
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Tool request failed"
      return {
        result: { ok: false, error: message },
        status: "error",
        summary: message
      }
    }
  }

  async connectVoice(voiceName: string = this.voiceName): Promise<void> {
    this.voiceName = voiceName
    await this.disconnectVoice()
    this.emit({ voiceStatus: "connecting", voiceError: null })

    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah/voice-token", {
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
        readonly snapshot?: ServerSessionSnapshotPayload
      }>(res)
      const data = parsed.data
      if (data.snapshot) {
        this.applyServerSnapshot(data.snapshot)
      }
      if (!parsed.ok || !data.ok || typeof data.authToken !== "string") {
        this.emit({
          voiceStatus: "idle",
          voiceError:
            parsed.errorMessage ??
            "Live voice token unavailable — you can still ask Sarah anything in the text bar below."
        })
        return
      }

      const contextSummary = `Exposure tier ${this.scorecard.overallTier.toUpperCase()} (${this.scorecard.completenessPct}% mapped) — recommended offer ${this.scorecard.recommendedOfferId}.`
      const session = new GeminiLiveVoiceSession({
        config: {
          ...SARAH_QUANTUM_VOICE_CONFIG,
          ...(data.model ? { model: data.model } : {}),
          voiceName,
          systemInstruction: buildSarahQuantumSystemInstruction({
            voiceName,
            contextSummary
          }),
          tools: SARAH_QUANTUM_FUNNEL_TOOLS
        },
        ...(testVoiceOverrides?.createWebSocket
          ? { createWebSocket: testVoiceOverrides.createWebSocket }
          : {}),
        ...(testVoiceOverrides?.enableMic !== undefined
          ? { enableMic: testVoiceOverrides.enableMic }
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
        outputLevel: 0
      })
    }
  }

  toggleMute(nextMuted: boolean): void {
    this.session?.setMuted(nextMuted)
    this.emit({ muted: nextMuted })
  }

  interruptVoice(): void {
    this.session?.interrupt()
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
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah/turn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          message: trimmed
        })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly error?: string
        readonly snapshot?: ServerSessionSnapshotPayload
      }>(res)
      if (seq !== this.textTurnSeq) return
      if (!parsed.ok || !parsed.data.ok) {
        this.emit({
          textBusy: false,
          actionError: parsed.errorMessage ?? "Could not complete advisor turn."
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

  async runDomainProbe(domain: string): Promise<void> {
    const trimmed = domain.trim()
    if (!trimmed) return
    this.emit({ probeBusy: true, actionError: null })
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah/tls-probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          domain: trimmed
        })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly probe?: TlsProbeReceipt
        readonly snapshot?: ServerSessionSnapshotPayload
        readonly error?: string
      }>(res)
      const data = parsed.data
      if (data.snapshot) {
        this.applyServerSnapshot(data.snapshot, {
          probeBusy: false,
          domainDraft: data.ok ? "" : trimmed
        })
      } else {
        this.emit({
          probeBusy: false,
          actionError: parsed.errorMessage ?? data.probe?.error ?? "TLS probe failed."
        })
      }
    } catch (err) {
      this.emit({
        probeBusy: false,
        actionError: err instanceof Error ? err.message : "TLS probe failed."
      })
    }
  }

  async callServerTool(
    toolName: string,
    args: Record<string, unknown>,
    extraPatch?: Record<string, unknown>
  ): Promise<void> {
    this.emit({ actionBusy: true, actionError: null, briefSentMessage: null })
    try {
      const res = await defaultApiHttpBoundary.fetch("/api/public/sarah/tool-call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionToken: this.sessionToken,
          toolName,
          args
        })
      })
      const parsed = await readSarahApiJson<{
        readonly ok?: boolean
        readonly result?: Record<string, unknown>
        readonly snapshot?: ServerSessionSnapshotPayload
      }>(res)
      const data = parsed.data
      const errStr =
        !parsed.ok || data.ok === false
          ? typeof data.result?.["error"] === "string"
            ? (data.result["error"] as string)
            : parsed.errorMessage
          : null
      this.applyServerSnapshot(data.snapshot, {
        actionBusy: false,
        actionError: errStr,
        ...(parsed.ok && data.ok ? (extraPatch ?? {}) : {})
      })
    } catch (err) {
      this.emit({
        actionBusy: false,
        actionError: err instanceof Error ? err.message : "Request failed."
      })
    }
  }

  downloadCurrentBrief(lead: {
    readonly name: string
    readonly company: string
    readonly activeQuote: DealEvaluationResult | null
  }): void {
    if (typeof document === "undefined") return
    const md = renderQuantumExposureBriefMarkdown({
      generatedAtIso: new Date().toISOString(),
      company: lead.company || null,
      contactName: lead.name || null,
      profile: this.profile,
      probes: this.probes,
      scorecard: this.scorecard,
      quote: lead.activeQuote
    })
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = "openagents-quantum-exposure-brief.md"
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }
}

export const sarahFunnelController = new SarahFunnelClientController()

export class SarahFunnelClientControllerService extends Context.Service<
  SarahFunnelClientControllerService,
  SarahFunnelClientController
>()("@openagentsinc/web/SarahFunnelClientControllerService") {}

export const makeSarahFunnelClientControllerLayer = (): Layer.Layer<SarahFunnelClientControllerService> =>
  Layer.effect(
    SarahFunnelClientControllerService,
    Effect.acquireRelease(
      Effect.sync(() => new SarahFunnelClientController()),
      (ctrl) =>
        Effect.promise(() => ctrl.disconnectVoice().catch(() => undefined))
    )
  )
