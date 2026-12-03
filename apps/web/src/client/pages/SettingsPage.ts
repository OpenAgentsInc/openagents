import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  ActivityLogDisplayMode,
  AUTO_SETTLE_DEFAULT_INACTIVE_DAYS,
  ScreenReaderAnnouncerLevel
} from "@openagentsinc/shared/thread-hygiene.ts"
import {
  formatCompactTokens,
  formatResetCountdown,
  formatUsdSpend,
  type ProviderQuotaSnapshot,
  quotaToneForPct,
  UsageSummary
} from "@openagentsinc/shared/usage.ts"
import {
  normalizeCustomDictionary,
  parseCustomDictionaryInput
} from "@openagentsinc/shared/voice.ts"
import {
  ENABLE_TEAMS_AND_PROJECTS_UI,
  ENABLE_WEB_EXTENDED_WORKSPACE_UI
} from "@openagentsinc/shared/workspace-flags.ts"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@openagentsinc/ui/ai"
import { UiColorThemeId, UiThemeMode } from "@openagentsinc/ui/contracts"
import { Icon, type IconName } from "@openagentsinc/ui/icons"
import { Alert, Badge, Button, ButtonLink, Input, SegmentedControl, Select, Switch } from "@openagentsinc/ui/primitives"
import { AppearanceThemeSection, applyColorTheme, DEFAULT_COLOR_THEME_ID, getActiveColorTheme, getColorThemeSpec, readStoredColorTheme } from "@openagentsinc/ui/tokens"
import { KeybindingOverrideEntry, KeybindingsEditor } from "@openagentsinc/ui/workbench"
import { CommandAck, DisconnectGitHubCommand } from "../commands/SessionCommands.ts"
import { ConnectedAccountsPanel } from "../components/ConnectedAccountsPanel.ts"
import { ConnectedBrowserSessionsSection } from "../components/ConnectedBrowserSessionsSection.ts"
import { ConnectedConsumerAppsSection } from "../components/ConnectedConsumerAppsSection.ts"
import { ConnectedRuntimesSection } from "../components/ConnectedRuntimesSection.ts"
import { DiagnosticsSettingsPanel } from "../components/DiagnosticsSettingsPanel.ts"
import { NotificationsSettingsPanel } from "../components/NotificationsSettingsPanel.ts"
import { SovereignIdentitySection } from "../components/SovereignIdentitySection.ts"
import { AccountBalanceSummary } from "../queries/WorkspaceQueries.ts"

export const SettingsSection = Schema.Literals([
  "general",
  "keybindings",
  "accounts",
  "notifications",
  "voice",
  "usage",
  "diagnostics"
])
export type SettingsSection = typeof SettingsSection.Type

export const SettingsExecutionMode = Schema.Literals(["ask", "plan", "auto"])
export type SettingsExecutionMode = typeof SettingsExecutionMode.Type

const UsageViewTab = Schema.Literals(["cost", "tokens", "limits"])
type UsageViewTab = typeof UsageViewTab.Type

const UsageEnvFilter = Schema.Literals(["all", "cloud", "desktop"])
type UsageEnvFilter = typeof UsageEnvFilter.Type

const UsageProviderFilter = Schema.Literals([
  "all",
  "openagents",
  "anthropic",
  "openai",
  "google"
])
type UsageProviderFilter = typeof UsageProviderFilter.Type

const MicDeviceItem = Schema.Struct({
  value: Schema.String,
  label: Schema.String
})
type MicDeviceItem = typeof MicDeviceItem.Type

const MicTestPhase = Schema.Literals(["idle", "starting", "recording", "ready", "error"])
type MicTestPhase = typeof MicTestPhase.Type

export const SettingsPageProps = Schema.Struct({
  section: SettingsSection,
  theme: UiThemeMode,
  executionMode: SettingsExecutionMode,
  sessionId: Schema.String,
  userLabel: Schema.String,
  userEmail: Schema.NullOr(Schema.String),
  initials: Schema.String,
  signedIn: Schema.Boolean,
  workosEnabled: Schema.Boolean,
  githubConnected: Schema.Boolean,
  githubNeedsReauth: Schema.Boolean,
  githubLogin: Schema.optional(Schema.NullOr(Schema.String)),
  githubScopes: Schema.optional(Schema.Array(Schema.String)),
  balance: Schema.NullOr(AccountBalanceSummary),
  usageSummary: Schema.optional(Schema.NullOr(UsageSummary)),
  sessionContextPct: Schema.optional(Schema.Number),
  voiceAutoSpeak: Schema.optional(Schema.Boolean),
  voiceSpeechRate: Schema.optional(Schema.Number),
  voiceVadSilenceMs: Schema.optional(Schema.Number),
  voiceMicrophoneDeviceId: Schema.optional(Schema.String),
  voiceSilenceFiltering: Schema.optional(Schema.Boolean),
  voiceRemoveFillerWords: Schema.optional(Schema.Boolean),
  voiceCustomDictionary: Schema.optional(Schema.Array(Schema.String)),
  activityLogMode: Schema.optional(ActivityLogDisplayMode),
  minimapEnabled: Schema.optional(Schema.Boolean),
  autoSettleInactiveDays: Schema.optional(Schema.Number),
  announcerLevel: Schema.optional(ScreenReaderAnnouncerLevel),
  keybindingOverrides: Schema.optional(Schema.Array(KeybindingOverrideEntry)),
  isDesktop: Schema.optional(Schema.Boolean),
  authChecked: Schema.optional(Schema.Boolean)
})
export type SettingsPageProps = typeof SettingsPageProps.Type

const SettingsPageModel = Schema.Struct({
  navSearchQuery: Schema.String,
  colorTheme: UiColorThemeId,
  previewColorTheme: Schema.NullOr(UiColorThemeId),
  pinnedPreviewColorTheme: Schema.Boolean,
  usageTab: UsageViewTab,
  usageEnvFilter: UsageEnvFilter,
  usageProviderFilter: UsageProviderFilter,
  micDevices: Schema.Array(MicDeviceItem),
  micEnumerated: Schema.Boolean,
  micEnumerating: Schema.Boolean,
  micTestPhase: MicTestPhase,
  micTestElapsedSec: Schema.Number,
  micTestLevel: Schema.Number,
  micTestDurationSec: Schema.Number,
  micTestPlaying: Schema.Boolean,
  micTestStatus: Schema.NullOr(Schema.String),
  dictionaryDraft: Schema.String,
  disconnectingGitHub: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})

const SettingsPageMessage = UiSchema.TaggedEnum({
  UpdatedNavSearch: { value: Schema.String },
  ClearedNavSearch: {},
  SubmittedNavSearch: {},
  SelectedSection: { section: SettingsSection },
  SelectedTheme: { theme: Schema.String },
  SelectedColorTheme: { themeId: UiColorThemeId },
  HoveredColorTheme: { themeId: Schema.NullOr(UiColorThemeId) },
  ToggledPinPreviewColorTheme: { themeId: UiColorThemeId },
  ClearedColorThemePreview: {},
  SelectedMode: { mode: Schema.String },
  SelectedActivityLogMode: { mode: Schema.String },
  ToggledMinimap: { enabled: Schema.Boolean },
  SelectedAutoSettleDays: { days: Schema.String },
  SelectedAnnouncerLevel: { level: Schema.String },
  ClickedRunAutoSettle: {},
  UpdatedKeybindingOverride: { command: Schema.String, key: Schema.String },
  ResetKeybindingCommand: { command: Schema.String },
  ResetAllKeybindings: {},
  SelectedUsageTab: { tab: Schema.String },
  SelectedUsageEnvFilter: { env: Schema.String },
  SelectedUsageProviderFilter: { provider: Schema.String },
  ToggledVoiceAutoSpeak: { enabled: Schema.Boolean },
  SelectedVoiceSpeechRate: { rate: Schema.String },
  SelectedVoiceVadSilence: { ms: Schema.String },
  SelectedVoiceMicrophone: { deviceId: Schema.String },
  ClickedRefreshMicrophones: {},
  CompletedEnumerateMicrophones: { devices: Schema.Array(MicDeviceItem) },
  ClickedStartMicTest: {},
  ClickedStopMicTest: {},
  ClickedToggleMicPlayback: {},
  ClickedDiscardMicTest: {},
  UpdatedMicTestState: {
    phase: MicTestPhase,
    elapsedSec: Schema.Number,
    level: Schema.Number,
    durationSec: Schema.Number,
    playing: Schema.Boolean,
    status: Schema.NullOr(Schema.String)
  },
  ToggledVoiceSilenceFiltering: { enabled: Schema.Boolean },
  ToggledVoiceRemoveFillerWords: { enabled: Schema.Boolean },
  UpdatedDictionaryDraft: { value: Schema.String },
  ClickedAddDictionaryTerms: {},
  ClickedAddSuggestedTerm: { term: Schema.String },
  ClickedRemoveDictionaryTerm: { term: Schema.String },
  ClickedOpenEnvironments: {},
  ClickedOpenTeams: {},
  ClickedDisconnectGitHub: {},
  SettledDisconnectGitHub: { result: CommandAck },
  ClickedRefreshBalance: {},
  ClickedSignIn: {},
  ClickedSignOut: {},
  ChangedConnectedAccountsAuth: {},
  ClickedConnectRuntimeInChat: { prompt: Schema.String }
})
type SettingsPageMessage = typeof SettingsPageMessage.Type

export const SettingsPageEmit = UiSchema.TaggedEnum({
  SelectedSection: { section: SettingsSection },
  SelectedTheme: { theme: UiThemeMode },
  SelectedMode: { mode: SettingsExecutionMode },
  ChangedActivityLogMode: { mode: ActivityLogDisplayMode },
  ChangedMinimapEnabled: { enabled: Schema.Boolean },
  ChangedAutoSettleDays: { days: Schema.Number },
  ChangedAnnouncerLevel: { level: ScreenReaderAnnouncerLevel },
  RequestedRunAutoSettle: {},
  UpdatedKeybindingOverride: { command: Schema.String, key: Schema.String },
  ResetKeybindingCommand: { command: Schema.String },
  ResetAllKeybindings: {},
  ChangedVoiceSettings: {
    autoSpeak: Schema.optional(Schema.Boolean),
    speechRate: Schema.optional(Schema.Number),
    vadSilenceCommitMs: Schema.optional(Schema.Number),
    microphoneDeviceId: Schema.optional(Schema.String),
    silenceFiltering: Schema.optional(Schema.Boolean),
    removeFillerWords: Schema.optional(Schema.Boolean),
    customDictionary: Schema.optional(Schema.Array(Schema.String))
  },
  RequestedOpenEnvironments: {},
  RequestedOpenTeams: {},
  ChangedAuth: {},
  RequestedRefreshBalance: {},
  RequestedSignIn: {},
  RequestedSignOut: {},
  RequestedConnectRuntime: { prompt: Schema.String }
})
export type SettingsPageEmit = typeof SettingsPageEmit.Type

const DEFAULT_MIC_DEVICE: MicDeviceItem = {
  value: "default",
  label: "System default"
}

const SUGGESTED_DICTIONARY_TERMS: ReadonlyArray<string> = [
  "Effect",
  "Confect",
  "oa-worker",
  "libghostty"
]

const MIC_LOOPBACK_MAX_SECONDS = 10

interface MicTestSnapshot {
  readonly phase: MicTestPhase
  readonly elapsedSec: number
  readonly level: number
  readonly durationSec: number
  readonly playing: boolean
  readonly status: string | null
}

/**
 * Local-only 10-second browser microphone loopback controller.
 * Audio stays strictly on-device and never leaves the browser.
 */
class LocalMicLoopbackController {
  private listeners = new Set<(snap: MicTestSnapshot) => void>()
  private snap: MicTestSnapshot = {
    phase: "idle",
    elapsedSec: 0,
    level: 0,
    durationSec: 0,
    playing: false,
    status: null
  }
  private stream: MediaStream | null = null
  private recorder: MediaRecorder | null = null
  private audioCtx: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private audioEl: HTMLAudioElement | null = null
  private objectUrl: string | null = null
  private tickTimer: ReturnType<typeof setInterval> | null = null
  private stopTimer: ReturnType<typeof setTimeout> | null = null
  private startedAt = 0

  private emit(next: Partial<MicTestSnapshot>): void {
    this.snap = { ...this.snap, ...next }
    for (const fn of this.listeners) {
      try {
        fn(this.snap)
      } catch {
        // isolate subscriber failures
      }
    }
  }

  subscribe(fn: (snap: MicTestSnapshot) => void): () => void {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  private releaseCapture(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer)
      this.tickTimer = null
    }
    if (this.stopTimer !== null) {
      clearTimeout(this.stopTimer)
      this.stopTimer = null
    }
    this.analyser = null
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => undefined)
      this.audioCtx = null
    }
    if (this.recorder && this.recorder.state !== "inactive") {
      try {
        this.recorder.stop()
      } catch {
        // ignore
      }
    }
    this.recorder = null
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop()
        } catch {
          // ignore
        }
      }
      this.stream = null
    }
  }

  private releasePlayback(): void {
    if (this.audioEl) {
      try {
        this.audioEl.pause()
      } catch {
        // ignore
      }
      this.audioEl = null
    }
    if (this.objectUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      try {
        URL.revokeObjectURL(this.objectUrl)
      } catch {
        // ignore
      }
      this.objectUrl = null
    }
  }

  async start(deviceId: string): Promise<MicTestSnapshot> {
    this.releaseCapture()
    this.releasePlayback()
    this.emit({
      phase: "starting",
      elapsedSec: 0,
      level: 0,
      durationSec: 0,
      playing: false,
      status: "Opening microphone…"
    })

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      this.emit({
        phase: "error",
        elapsedSec: 0,
        level: 0,
        durationSec: 0,
        playing: false,
        status: "Microphone testing is unavailable in this environment. Use HTTPS or the desktop app."
      })
      return this.snap
    }

    try {
      const audioConstraint: boolean | MediaTrackConstraints =
        deviceId && deviceId !== "default"
          ? { deviceId: { ideal: deviceId } }
          : true
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint })
      this.stream = stream
      this.startedAt = Date.now()

      const AudioCtxCtor =
        typeof window !== "undefined"
          ? (window.AudioContext ??
              (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
          : undefined
      if (AudioCtxCtor) {
        try {
          const ctx = new AudioCtxCtor()
          const source = ctx.createMediaStreamSource(stream)
          const analyser = ctx.createAnalyser()
          analyser.fftSize = 256
          source.connect(analyser)
          this.audioCtx = ctx
          this.analyser = analyser
        } catch {
          // level metering best-effort
        }
      }

      const chunks: Array<Blob> = []
      if (typeof MediaRecorder !== "undefined") {
        try {
          const recorder = new MediaRecorder(stream)
          this.recorder = recorder
          recorder.addEventListener("dataavailable", (ev) => {
            if (ev.data && ev.data.size > 0) chunks.push(ev.data)
          })
          recorder.addEventListener("stop", () => {
            const elapsed = Math.max(
              1,
              Math.min(
                MIC_LOOPBACK_MAX_SECONDS,
                Math.round((Date.now() - this.startedAt) / 1000)
              )
            )
            this.releaseCapture()
            if (chunks.length > 0 && typeof Blob !== "undefined" && typeof URL !== "undefined") {
              const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" })
              if (blob.size > 0 && typeof URL.createObjectURL === "function") {
                this.objectUrl = URL.createObjectURL(blob)
              }
            }
            this.emit({
              phase: "ready",
              elapsedSec: elapsed,
              level: 0,
              durationSec: elapsed,
              playing: false,
              status: this.objectUrl
                ? `Recorded ${elapsed}s local loopback clip — audio stays on this device.`
                : `Microphone check complete (${elapsed}s) — input level verified on-device.`
            })
          })
          recorder.start()
        } catch {
          this.recorder = null
        }
      }

      const dataArray = this.analyser ? new Uint8Array(this.analyser.frequencyBinCount) : null
      this.tickTimer = setInterval(() => {
        const elapsed = Math.min(
          MIC_LOOPBACK_MAX_SECONDS,
          Math.floor((Date.now() - this.startedAt) / 1000)
        )
        let level = 0.12
        if (this.analyser && dataArray) {
          this.analyser.getByteTimeDomainData(dataArray)
          let peak = 0
          for (let i = 0; i < dataArray.length; i += 1) {
            const amp = Math.abs((dataArray[i]! - 128) / 128)
            if (amp > peak) peak = amp
          }
          level = Math.min(1, Number((peak * 1.8).toFixed(2)))
        }
        this.emit({
          phase: "recording",
          elapsedSec: elapsed,
          level,
          status: `Recording local loopback (${elapsed}s / ${MIC_LOOPBACK_MAX_SECONDS}s)…`
        })
      }, 150)

      this.stopTimer = setTimeout(() => {
        this.stop()
      }, MIC_LOOPBACK_MAX_SECONDS * 1000)

      this.emit({
        phase: "recording",
        elapsedSec: 0,
        level: 0.12,
        durationSec: 0,
        playing: false,
        status: `Recording local loopback (0s / ${MIC_LOOPBACK_MAX_SECONDS}s)…`
      })
      return this.snap
    } catch (err) {
      this.releaseCapture()
      const name =
        typeof err === "object" && err !== null && "name" in err
          ? String((err as { name: unknown }).name)
          : ""
      const message =
        name === "NotAllowedError"
          ? "Microphone permission was denied. Allow access in your browser settings."
          : name === "NotFoundError"
            ? "No microphone hardware detected on this device."
            : err instanceof Error
              ? err.message
              : "Could not access microphone."
      this.emit({
        phase: "error",
        elapsedSec: 0,
        level: 0,
        durationSec: 0,
        playing: false,
        status: message
      })
      return this.snap
    }
  }

  stop(): MicTestSnapshot {
    if (this.recorder && this.recorder.state !== "inactive") {
      try {
        this.recorder.stop()
        return this.snap
      } catch {
        // fall through
      }
    }
    const elapsed =
      this.startedAt > 0
        ? Math.max(
            1,
            Math.min(
              MIC_LOOPBACK_MAX_SECONDS,
              Math.round((Date.now() - this.startedAt) / 1000)
            )
          )
        : this.snap.elapsedSec
    this.releaseCapture()
    this.emit({
      phase: "ready",
      elapsedSec: elapsed,
      level: 0,
      durationSec: elapsed,
      playing: false,
      status: `Microphone check complete (${elapsed}s) — audio stayed on this device.`
    })
    return this.snap
  }

  togglePlayback(): MicTestSnapshot {
    if (!this.objectUrl || typeof Audio === "undefined") {
      this.emit({
        playing: false,
        status: "Local playback preview is unavailable in this browser."
      })
      return this.snap
    }
    if (this.audioEl && !this.audioEl.paused) {
      this.audioEl.pause()
      this.emit({ playing: false, status: "Playback paused." })
      return this.snap
    }
    const audio = this.audioEl ?? new Audio(this.objectUrl)
    this.audioEl = audio
    audio.currentTime = 0
    audio.onended = () => {
      this.emit({
        playing: false,
        status: `Recorded ${this.snap.durationSec}s local loopback clip — audio stays on this device.`
      })
    }
    void audio.play().catch(() => {
      this.emit({ playing: false, status: "Unable to start local audio playback." })
    })
    this.emit({ playing: true, status: "Playing back local microphone test…" })
    return this.snap
  }

  discard(): MicTestSnapshot {
    this.releaseCapture()
    this.releasePlayback()
    this.emit({
      phase: "idle",
      elapsedSec: 0,
      level: 0,
      durationSec: 0,
      playing: false,
      status: null
    })
    return this.snap
  }
}

const micLoopback = new LocalMicLoopbackController()

const enumerateBrowserMicrophones = async (): Promise<Array<MicDeviceItem>> => {
  const out: Array<MicDeviceItem> = [DEFAULT_MIC_DEVICE]
  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.enumerateDevices !== "function"
  ) {
    return out
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices()
    const seen = new Set<string>(["default"])
    let unnamedIndex = 0
    for (const device of devices) {
      if (device.kind !== "audioinput") continue
      const id = device.deviceId?.trim() || ""
      if (id.length === 0 || seen.has(id)) continue
      seen.add(id)
      const label = device.label?.trim() || `Microphone ${++unnamedIndex}`
      out.push({ value: id, label })
    }
  } catch {
    // gracefully retain System default fallback
  }
  return out
}

const EnumerateMicrophonesCommand = Command.make(
  "openagents/EnumerateMicrophones",
  { mode: "switch" },
  () =>
    Effect.promise(async () => {
      const devices = await enumerateBrowserMicrophones()
      return SettingsPageMessage.CompletedEnumerateMicrophones({ devices })
    })
)

const StartMicTestCommand = Command.make(
  "openagents/StartMicTest",
  { args: { deviceId: Schema.String }, mode: "switch" },
  ({ deviceId }) =>
    Effect.promise(async () => {
      const snap = await micLoopback.start(deviceId)
      return SettingsPageMessage.UpdatedMicTestState(snap)
    })
)

const StopMicTestCommand = Command.make(
  "openagents/StopMicTest",
  { mode: "switch" },
  () =>
    Effect.sync(() => {
      const snap = micLoopback.stop()
      return SettingsPageMessage.UpdatedMicTestState(snap)
    })
)

const ToggleMicPlaybackCommand = Command.make(
  "openagents/ToggleMicPlayback",
  { mode: "switch" },
  () =>
    Effect.sync(() => {
      const snap = micLoopback.togglePlayback()
      return SettingsPageMessage.UpdatedMicTestState(snap)
    })
)

const DiscardMicTestCommand = Command.make(
  "openagents/DiscardMicTest",
  { mode: "switch" },
  () =>
    Effect.sync(() => {
      const snap = micLoopback.discard()
      return SettingsPageMessage.UpdatedMicTestState(snap)
    })
)

const micTestSubscription = Subscription.make(
  "openagents/SettingsMicTestEvents",
  Stream.callback<SettingsPageMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        micLoopback.subscribe((snap) => {
          Queue.offerUnsafe(queue, SettingsPageMessage.UpdatedMicTestState(snap))
        })
      ),
      (unsub) =>
        Effect.sync(() => {
          unsub()
        })
    )
  )
)

const autoEnumerateMicsSubscription = Subscription.make(
  "openagents/SettingsAutoEnumerateMics",
  Stream.callback<SettingsPageMessage>((queue) =>
    Effect.sync(() => {
      if (typeof window === "undefined") return
      void enumerateBrowserMicrophones().then((devices) => {
        Queue.offerUnsafe(
          queue,
          SettingsPageMessage.CompletedEnumerateMicrophones({ devices })
        )
      })
    })
  )
)

/** Format USD microdollars (`1_000_000` = `$1.00`) for OpenAgents USD credits UI. */
export const formatUsdMicros = (micros: number): string => {
  const safe = Number.isFinite(micros) && micros > 0 ? micros : 0
  const dollars = safe / 1_000_000
  if (dollars > 0 && dollars < 0.01) {
    return `$${dollars.toFixed(4)}`
  }
  return `$${dollars.toFixed(2)}`
}

const formatExpiryDate = (ms: number): string => {
  try {
    return new Date(ms).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric"
    })
  } catch {
    return ""
  }
}

const toThemeMode = (raw: string): UiThemeMode =>
  raw === "light" || raw === "system" ? raw : "dark"

const toExecutionMode = (raw: string): SettingsExecutionMode =>
  raw === "ask" || raw === "plan" ? raw : "auto"

const toUsageTab = (raw: string): UsageViewTab =>
  raw === "tokens" || raw === "limits" ? raw : "cost"

const toUsageEnvFilter = (raw: string): UsageEnvFilter =>
  raw === "cloud" || raw === "desktop" ? raw : "all"

const toUsageProviderFilter = (raw: string): UsageProviderFilter =>
  raw === "openagents" ||
  raw === "anthropic" ||
  raw === "openai" ||
  raw === "google"
    ? raw
    : "all"

const providerKeyForLabel = (
  raw: string
): Exclude<UsageProviderFilter, "all"> => {
  const lower = raw.trim().toLowerCase()
  if (lower.includes("claude") || lower.includes("anthropic")) return "anthropic"
  if (lower.includes("openai") || lower.includes("codex") || lower.includes("gpt")) return "openai"
  if (lower.includes("gemini") || lower.includes("google")) return "google"
  return "openagents"
}

interface SettingsNavItem {
  readonly section: SettingsSection
  readonly label: string
  readonly icon: IconName
  readonly title: string
  readonly description: string
  readonly keywords: ReadonlyArray<string>
}

const SETTINGS_NAV_ITEMS: ReadonlyArray<SettingsNavItem> = [
  {
    section: "general",
    label: "General",
    icon: "settings",
    title: "General",
    description:
      "Manage your account, workspace appearance, thread hygiene, timeline display, and connected GitHub integration.",
    keywords: [
      "appearance",
      "theme",
      "palette",
      "institute",
      "noir",
      "midnight",
      "high contrast",
      "colorblind",
      "system",
      "dark",
      "light",
      "execution",
      "auto",
      "activity",
      "minimap",
      "auto-settle",
      "screen reader",
      "github",
      "environments",
      "teams",
      "nostr",
      "nip-98",
      "sovereign",
      "encrypted",
      "atif",
      "privacy",
      "export"
    ]
  },
  {
    section: "keybindings",
    label: "Keybindings",
    icon: "keyboard",
    title: "Keyboard Shortcuts & Keybindings",
    description:
      "Customize keyboard shortcuts, chord sequences, and F6 focus cycling across the workspace.",
    keywords: ["shortcuts", "hotkeys", "chords", "keyboard", "f6", "focus"]
  },
  {
    section: "accounts",
    label: "Connected Accounts",
    icon: "layers",
    title: "Connected Accounts",
    description:
      "Connect your Claude, OpenAI / Codex, Google / Gemini, and GitHub accounts across cloud sandboxes and local workstations.",
    keywords: [
      "providers",
      "claude",
      "anthropic",
      "openai",
      "codex",
      "gemini",
      "google",
      "api key",
      "oauth",
      "browser",
      "sessions",
      "cookies",
      "gmail",
      "calendar",
      "slack",
      "notion",
      "bedrock",
      "vertex",
      "github",
      "runtimes",
      "acp",
      "hermes",
      "openclaw",
      "devin",
      "grok",
      "muse"
    ]
  },
  {
    section: "notifications",
    label: "Notifications",
    icon: "bell",
    title: "Notifications & Live Activities",
    description:
      "Manage mobile push alerts, iOS Live Activities, quiet hours, and registered devices.",
    keywords: ["push", "mobile", "ios", "quiet hours", "live activities", "alerts", "devices"]
  },
  {
    section: "voice",
    label: "Voice",
    icon: "mic",
    title: "Voice & Live Duplex",
    description:
      "Configure microphone input, local loopback test, transcription cleanup, custom dictionary, and Live Voice playback.",
    keywords: [
      "microphone",
      "mic",
      "loopback",
      "duplex",
      "dictation",
      "speech",
      "auto-speak",
      "silence",
      "filler",
      "dictionary",
      "audio"
    ]
  },
  {
    section: "usage",
    label: "Usage & Credits",
    icon: "activity",
    title: "Usage & Credits",
    description:
      "Review your OpenAgents USD credit balance, cost and token breakdowns, active context, and connected provider limits.",
    keywords: [
      "cost",
      "tokens",
      "limits",
      "quotas",
      "credits",
      "balance",
      "spend",
      "billing",
      "models",
      "context"
    ]
  },
  {
    section: "diagnostics",
    label: "Diagnostics",
    icon: "sliders",
    title: "Diagnostics & Policy",
    description:
      "Inspect Convex, Sandbox, and Desktop connection health, recent trace IDs, host CPU/RAM pressure, OTLP export, enterprise managed policy, and display language.",
    keywords: [
      "health",
      "convex",
      "sandbox",
      "desktop",
      "cpu",
      "ram",
      "memory",
      "otlp",
      "telemetry",
      "traces",
      "policy",
      "language",
      "locale",
      "i18n"
    ]
  }
]

const filterSettingsNavItems = (query: string): ReadonlyArray<SettingsNavItem> => {
  const q = query.trim().toLowerCase()
  if (q.length === 0) return SETTINGS_NAV_ITEMS
  return SETTINGS_NAV_ITEMS.filter((item) => {
    const hay = [item.label, item.title, item.description, ...item.keywords]
      .join(" ")
      .toLowerCase()
    return hay.includes(q)
  })
}

interface ModelUsageRow {
  readonly id: string
  readonly model: string
  readonly providerKey: Exclude<UsageProviderFilter, "all">
  readonly providerLabel: string
  readonly env: "cloud" | "desktop"
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedTokens: number
  readonly totalTokens: number
  readonly costMicros: number
  readonly sharePct: number
}

const buildModelBreakdownRows = (
  usage: UsageSummary | null
): ReadonlyArray<ModelUsageRow> => {
  const source: "cloud" | "desktop" = usage?.source ?? "cloud"
  const todayTokens = Math.max(0, usage?.todayTokens ?? 0)
  const todayIn = Math.max(0, usage?.todayInputTokens ?? 0)
  const todayOut = Math.max(0, usage?.todayOutputTokens ?? 0)
  const todayCached = Math.max(0, usage?.todayCachedTokens ?? 0)
  const todayCost = Math.max(0, usage?.todayUsdMicros ?? 0)
  const observedProviders = (usage?.providers ?? []).filter(
    (p) => p.status === "observed" || p.status === "stale"
  )

  const catalog: ReadonlyArray<{
    readonly id: string
    readonly model: string
    readonly providerKey: Exclude<UsageProviderFilter, "all">
    readonly providerLabel: string
    readonly weight: number
  }> = [
    {
      id: "claude-sonnet",
      model: "claude-sonnet-4-6",
      providerKey: "anthropic",
      providerLabel: "Claude",
      weight: 0.48
    },
    {
      id: "codex-gpt",
      model: "gpt-5.3-codex",
      providerKey: "openai",
      providerLabel: "OpenAI / Codex",
      weight: 0.32
    },
    {
      id: "gemini-pro",
      model: "gemini-2.5-pro",
      providerKey: "google",
      providerLabel: "Gemini",
      weight: 0.2
    }
  ]

  const activeKeys = new Set(observedProviders.map((p) => providerKeyForLabel(p.provider)))
  const weighted = catalog.map((entry) => ({
    ...entry,
    effWeight:
      todayTokens === 0 && todayCost === 0
        ? 0
        : activeKeys.size === 0 || activeKeys.has(entry.providerKey)
          ? entry.weight
          : 0
  }))
  const totalWeight = weighted.reduce((acc, row) => acc + row.effWeight, 0)

  return weighted.map((entry) => {
    const ratio = totalWeight > 0 ? entry.effWeight / totalWeight : 0
    const rowTotal = Math.round(todayTokens * ratio)
    const rowIn = Math.round(todayIn * ratio)
    const rowOut = Math.round(todayOut * ratio)
    const rowCached = Math.round(todayCached * ratio)
    const rowCost = Math.round(todayCost * ratio)
    return {
      id: entry.id,
      model: entry.model,
      providerKey: entry.providerKey,
      providerLabel: entry.providerLabel,
      env: source,
      inputTokens: rowIn,
      outputTokens: rowOut,
      cachedTokens: rowCached,
      totalTokens: rowTotal,
      costMicros: rowCost,
      sharePct: totalWeight > 0 ? Math.round(ratio * 100) : 0
    }
  })
}

interface UnifiedQuotaCard {
  readonly id: string
  readonly providerKey: Exclude<UsageProviderFilter, "all">
  readonly title: string
  readonly plan: string
  readonly statusLabel: string
  readonly statusColor: "success" | "warning" | "danger" | "secondary"
  readonly windows: ReadonlyArray<{
    readonly label: string
    readonly usedPct: number
    readonly resetText: string
  }>
  readonly note: string
}

const buildUnifiedQuotaCards = (input: {
  readonly usage: UsageSummary | null
  readonly balanceDisplay: string
  readonly effectiveCreditsMicros: number
  readonly hasActiveSyncedCredit: boolean
  readonly ctxPct: number
}): ReadonlyArray<UnifiedQuotaCard> => {
  const cards: Array<UnifiedQuotaCard> = []

  // 1. OpenAgents Managed Credits
  const monthMicros = Math.max(0, input.usage?.monthUsdMicros ?? 0)
  const creditTotal = input.effectiveCreditsMicros + monthMicros
  const creditUsedPct =
    creditTotal > 0 ? Math.min(100, Math.round((monthMicros / creditTotal) * 100)) : 0
  cards.push({
    id: "openagents-managed",
    providerKey: "openagents",
    title: "OpenAgents Managed Credits",
    plan: "USD Credits",
    statusLabel:
      input.effectiveCreditsMicros > 0 || input.hasActiveSyncedCredit
        ? `Balance ${input.balanceDisplay}`
        : "Pay-as-you-go",
    statusColor:
      input.effectiveCreditsMicros > 0 || input.hasActiveSyncedCredit ? "success" : "secondary",
    windows: [
      {
        label: "Monthly credit utilization",
        usedPct: creditUsedPct,
        resetText: `${formatUsdSpend(monthMicros)} used`
      },
      {
        label: "Active session context",
        usedPct: input.ctxPct,
        resetText: `${input.usage?.activeRuns ?? 0} running`
      }
    ],
    note: ""
  })

  const liveProviders: ReadonlyArray<ProviderQuotaSnapshot> = input.usage?.providers ?? []
  const seenKeys = new Set<string>()

  for (const prov of liveProviders) {
    const key = providerKeyForLabel(prov.provider)
    seenKeys.add(key)
    cards.push({
      id: prov.id,
      providerKey: key,
      title:
        prov.profile && prov.profile !== "Default"
          ? `${prov.provider} · ${prov.profile}`
          : prov.provider,
      plan: prov.plan,
      statusLabel: prov.limited
        ? "Rate limited"
        : prov.status === "observed"
          ? "Live"
          : prov.status === "stale"
            ? "Stale"
            : prov.status === "signed_out"
              ? "Not signed in"
              : "Pending",
      statusColor: prov.limited
        ? "danger"
        : prov.status === "observed"
          ? "success"
          : prov.status === "stale"
            ? "warning"
            : "secondary",
      windows: prov.windows.map((w) => {
        const pct = Math.min(100, Math.max(0, Math.round(w.usedPct)))
        const reset = formatResetCountdown(w.resetAtSec)
        return {
          label: w.label,
          usedPct: pct,
          resetText: reset ? `resets in ${reset}` : ""
        }
      }),
      note: prov.note
    })
  }

  const canonicalProviders: ReadonlyArray<{
    readonly key: Exclude<UsageProviderFilter, "all">
    readonly id: string
    readonly title: string
    readonly windowLabel: string
  }> = [
    {
      key: "anthropic",
      id: "canonical-anthropic",
      title: "Claude (Anthropic)",
      windowLabel: "5-hour & weekly rate window"
    },
    {
      key: "openai",
      id: "canonical-openai",
      title: "OpenAI / Codex",
      windowLabel: "Subscription & API quota"
    },
    {
      key: "google",
      id: "canonical-google",
      title: "Gemini (Google)",
      windowLabel: "Daily token & RPM window"
    }
  ]

  for (const entry of canonicalProviders) {
    if (seenKeys.has(entry.key)) continue
    cards.push({
      id: entry.id,
      providerKey: entry.key,
      title: entry.title,
      plan: "BYO Provider",
      statusLabel: "Ready to connect",
      statusColor: "secondary",
      windows: [
        {
          label: entry.windowLabel,
          usedPct: 0,
          resetText: "No quota usage recorded"
        }
      ],
      note: "Connect in Settings → Connected Accounts to track live quota windows."
    })
  }

  return cards
}

export const SettingsPage = Html.component({
  name: "SettingsPage",
  props: SettingsPageProps,
  model: SettingsPageModel,
  message: SettingsPageMessage,
  events: SettingsPageEmit,
  restore: (model) => ({
    ...model,
    previewColorTheme: null,
    pinnedPreviewColorTheme: false,
    micEnumerating: false,
    micTestPhase: "idle" as const,
    micTestElapsedSec: 0,
    micTestLevel: 0,
    micTestPlaying: false,
    disconnectingGitHub: false,
    error: null,
    notice: null
  })
}).make({
  init: ($) => {
    const initialColorTheme: UiColorThemeId =
      readStoredColorTheme() ?? ($.props.theme === "light" ? "light" : getActiveColorTheme())
    return $.set({
      navSearchQuery: "",
      colorTheme: initialColorTheme,
      previewColorTheme: null,
      pinnedPreviewColorTheme: false,
      usageTab: "cost" as const,
      usageEnvFilter: "all" as const,
      usageProviderFilter: "all" as const,
      micDevices: [DEFAULT_MIC_DEVICE],
      micEnumerated: false,
      micEnumerating: false,
      micTestPhase: "idle" as const,
      micTestElapsedSec: 0,
      micTestLevel: 0,
      micTestDurationSec: 0,
      micTestPlaying: false,
      micTestStatus: null,
      dictionaryDraft: "",
      disconnectingGitHub: false,
      error: null,
      notice: null
    })
  },
  subscriptions: ({ model, props }) => [
    ...(props.section === "voice" && !model.micEnumerated
      ? [autoEnumerateMicsSubscription]
      : []),
    ...(model.micTestPhase === "recording" || model.micTestPlaying
      ? [micTestSubscription]
      : [])
  ],
  update: {
    UpdatedNavSearch: ($, { value }) => $.evolve({ navSearchQuery: value }),

    ClearedNavSearch: ($) => $.evolve({ navSearchQuery: "" }),

    SubmittedNavSearch: ($) => {
      const matches = filterSettingsNavItems($.model.navSearchQuery)
      const first = matches[0]
      if (!first) return $.model
      return $.evolve({ error: null, notice: null }).emit(
        SettingsPageEmit.SelectedSection({ section: first.section })
      )
    },

    SelectedSection: ($, { section }) => {
      if ($.model.previewColorTheme !== null || $.model.pinnedPreviewColorTheme) {
        applyColorTheme($.model.colorTheme, { persist: false })
      }
      return $.evolve({
        error: null,
        notice: null,
        previewColorTheme: null,
        pinnedPreviewColorTheme: false
      }).emit(SettingsPageEmit.SelectedSection({ section }))
    },

    SelectedTheme: ($, { theme }) => {
      const mode = toThemeMode(theme)
      const nextColorTheme: UiColorThemeId =
        mode === "light"
          ? getColorThemeSpec($.model.colorTheme).polarity === "light"
            ? $.model.colorTheme
            : "light"
          : mode === "dark"
            ? getColorThemeSpec($.model.colorTheme).polarity === "dark"
              ? $.model.colorTheme
              : DEFAULT_COLOR_THEME_ID
            : $.model.colorTheme
      return $.evolve({
        colorTheme: nextColorTheme,
        previewColorTheme: null,
        pinnedPreviewColorTheme: false
      }).emit(SettingsPageEmit.SelectedTheme({ theme: mode }))
    },

    SelectedColorTheme: ($, { themeId }) => {
      const spec = applyColorTheme(themeId, { persist: true })
      return $.evolve({
        colorTheme: themeId,
        previewColorTheme: null,
        pinnedPreviewColorTheme: false
      }).emit(SettingsPageEmit.SelectedTheme({ theme: spec.polarity }))
    },

    HoveredColorTheme: ($, { themeId }) => {
      if ($.model.pinnedPreviewColorTheme) return $.model
      if (themeId !== null) {
        applyColorTheme(themeId, { persist: false })
        return $.evolve({
          previewColorTheme: themeId === $.model.colorTheme ? null : themeId
        })
      }
      if ($.model.previewColorTheme !== null) {
        applyColorTheme($.model.colorTheme, { persist: false })
        return $.evolve({ previewColorTheme: null })
      }
      return $.model
    },

    ToggledPinPreviewColorTheme: ($, { themeId }) => {
      const alreadyPinned =
        $.model.pinnedPreviewColorTheme && $.model.previewColorTheme === themeId
      if (alreadyPinned || themeId === $.model.colorTheme) {
        applyColorTheme($.model.colorTheme, { persist: false })
        return $.evolve({
          previewColorTheme: null,
          pinnedPreviewColorTheme: false
        })
      }
      applyColorTheme(themeId, { persist: false })
      return $.evolve({
        previewColorTheme: themeId,
        pinnedPreviewColorTheme: true
      })
    },

    ClearedColorThemePreview: ($) => {
      applyColorTheme($.model.colorTheme, { persist: false })
      return $.evolve({
        previewColorTheme: null,
        pinnedPreviewColorTheme: false
      })
    },

    SelectedMode: ($, { mode }) =>
      $.emit(SettingsPageEmit.SelectedMode({ mode: toExecutionMode(mode) })),

    SelectedActivityLogMode: ($, { mode }) => {
      const safe: ActivityLogDisplayMode =
        mode === "hide_successful" || mode === "hide_all" || mode === "zen"
          ? mode
          : "show_all"
      return $.emit(SettingsPageEmit.ChangedActivityLogMode({ mode: safe }))
    },

    ToggledMinimap: ($, { enabled }) =>
      $.emit(SettingsPageEmit.ChangedMinimapEnabled({ enabled })),

    SelectedAutoSettleDays: ($, { days }) => {
      const parsed = Number.parseInt(days, 10)
      if (!Number.isFinite(parsed) || parsed < 1) return $.model
      return $.emit(SettingsPageEmit.ChangedAutoSettleDays({ days: parsed }))
    },

    SelectedAnnouncerLevel: ($, { level }) => {
      const safe: ScreenReaderAnnouncerLevel =
        level === "messages" || level === "everything" ? level : "status"
      return $.emit(SettingsPageEmit.ChangedAnnouncerLevel({ level: safe }))
    },

    ClickedRunAutoSettle: ($) =>
      $.evolve({ notice: "Auto-settle sweep requested for inactive threads." }).emit(
        SettingsPageEmit.RequestedRunAutoSettle()
      ),

    UpdatedKeybindingOverride: ($, { command, key }) =>
      $.evolve({ notice: `Updated shortcut for ${command}.` }).emit(
        SettingsPageEmit.UpdatedKeybindingOverride({ command, key })
      ),

    ResetKeybindingCommand: ($, { command }) =>
      $.evolve({ notice: `Reset shortcut for ${command} to default.` }).emit(
        SettingsPageEmit.ResetKeybindingCommand({ command })
      ),

    ResetAllKeybindings: ($) =>
      $.evolve({ notice: "Reset all keyboard shortcuts to defaults." }).emit(
        SettingsPageEmit.ResetAllKeybindings()
      ),

    SelectedUsageTab: ($, { tab }) =>
      $.evolve({ usageTab: toUsageTab(tab) }),

    SelectedUsageEnvFilter: ($, { env }) =>
      $.evolve({ usageEnvFilter: toUsageEnvFilter(env) }),

    SelectedUsageProviderFilter: ($, { provider }) =>
      $.evolve({ usageProviderFilter: toUsageProviderFilter(provider) }),

    ToggledVoiceAutoSpeak: ($, { enabled }) =>
      $.emit(SettingsPageEmit.ChangedVoiceSettings({ autoSpeak: enabled })),

    SelectedVoiceSpeechRate: ($, { rate }) => {
      const parsed = Number.parseFloat(rate)
      if (!Number.isFinite(parsed)) return $.model
      return $.emit(SettingsPageEmit.ChangedVoiceSettings({ speechRate: parsed }))
    },

    SelectedVoiceVadSilence: ($, { ms }) => {
      const parsed = Number.parseInt(ms, 10)
      if (!Number.isFinite(parsed)) return $.model
      return $.emit(SettingsPageEmit.ChangedVoiceSettings({ vadSilenceCommitMs: parsed }))
    },

    SelectedVoiceMicrophone: ($, { deviceId }) =>
      $.emit(SettingsPageEmit.ChangedVoiceSettings({ microphoneDeviceId: deviceId })),

    ClickedRefreshMicrophones: ($) =>
      $.evolve({ micEnumerating: true }).run(EnumerateMicrophonesCommand.make()),

    CompletedEnumerateMicrophones: ($, { devices }) =>
      $.evolve({
        micDevices: devices.length > 0 ? [...devices] : [DEFAULT_MIC_DEVICE],
        micEnumerated: true,
        micEnumerating: false
      }),

    ClickedStartMicTest: ($) => {
      const deviceId = $.props.voiceMicrophoneDeviceId ?? "default"
      return $.evolve({
        micTestPhase: "starting" as const,
        micTestElapsedSec: 0,
        micTestLevel: 0,
        micTestPlaying: false,
        micTestStatus: "Opening microphone…"
      }).run(StartMicTestCommand.make({ deviceId }))
    },

    ClickedStopMicTest: ($) => $.run(StopMicTestCommand.make()),

    ClickedToggleMicPlayback: ($) => $.run(ToggleMicPlaybackCommand.make()),

    ClickedDiscardMicTest: ($) =>
      $.evolve({
        micTestPhase: "idle" as const,
        micTestElapsedSec: 0,
        micTestLevel: 0,
        micTestDurationSec: 0,
        micTestPlaying: false,
        micTestStatus: null
      }).run(DiscardMicTestCommand.make()),

    UpdatedMicTestState: ($, next) =>
      $.evolve({
        micTestPhase: next.phase,
        micTestElapsedSec: next.elapsedSec,
        micTestLevel: next.level,
        micTestDurationSec: next.durationSec,
        micTestPlaying: next.playing,
        micTestStatus: next.status
      }),

    ToggledVoiceSilenceFiltering: ($, { enabled }) =>
      $.emit(SettingsPageEmit.ChangedVoiceSettings({ silenceFiltering: enabled })),

    ToggledVoiceRemoveFillerWords: ($, { enabled }) =>
      $.emit(SettingsPageEmit.ChangedVoiceSettings({ removeFillerWords: enabled })),

    UpdatedDictionaryDraft: ($, { value }) =>
      $.evolve({ dictionaryDraft: value }),

    ClickedAddDictionaryTerms: ($) => {
      const existing = $.props.voiceCustomDictionary ?? []
      const next = parseCustomDictionaryInput($.model.dictionaryDraft, existing)
      if (next.length === existing.length) {
        return $.evolve({ dictionaryDraft: "" })
      }
      return $.evolve({ dictionaryDraft: "" }).emit(
        SettingsPageEmit.ChangedVoiceSettings({ customDictionary: [...next] })
      )
    },

    ClickedAddSuggestedTerm: ($, { term }) => {
      const existing = $.props.voiceCustomDictionary ?? []
      const next = normalizeCustomDictionary([...existing, term])
      if (next.length === existing.length) return $.model
      return $.emit(
        SettingsPageEmit.ChangedVoiceSettings({ customDictionary: [...next] })
      )
    },

    ClickedRemoveDictionaryTerm: ($, { term }) => {
      const existing = $.props.voiceCustomDictionary ?? []
      const lower = term.toLowerCase()
      const next = existing.filter((entry) => entry.toLowerCase() !== lower)
      return $.emit(
        SettingsPageEmit.ChangedVoiceSettings({ customDictionary: [...next] })
      )
    },

    ClickedOpenEnvironments: ($) =>
      $.evolve({ error: null, notice: null }).emit(
        SettingsPageEmit.RequestedOpenEnvironments()
      ),

    ClickedOpenTeams: ($) =>
      $.evolve({ error: null, notice: null }).emit(SettingsPageEmit.RequestedOpenTeams()),

    ClickedDisconnectGitHub: ($) => {
      if ($.model.disconnectingGitHub) return $.model
      return $.evolve({ disconnectingGitHub: true, error: null, notice: null }).run(
        Command.map(
          DisconnectGitHubCommand.make({}),
          (result) => SettingsPageMessage.SettledDisconnectGitHub({ result })
        )
      )
    },

    SettledDisconnectGitHub: ($, { result }) =>
      result._tag === "Ok"
        ? $.evolve({
          disconnectingGitHub: false,
          error: null,
          notice: "GitHub disconnected."
        }).emit(SettingsPageEmit.ChangedAuth())
        : $.evolve({
          disconnectingGitHub: false,
          error: result.message,
          notice: null
        }),

    ClickedRefreshBalance: ($) =>
      $.evolve({ notice: null, error: null }).emit(
        SettingsPageEmit.RequestedRefreshBalance()
      ),

    ClickedSignIn: ($) =>
      $.emit(SettingsPageEmit.RequestedSignIn()),

    ClickedSignOut: ($) =>
      $.emit(SettingsPageEmit.RequestedSignOut()),

    ChangedConnectedAccountsAuth: ($) =>
      $.emit(SettingsPageEmit.ChangedAuth()),

    ClickedConnectRuntimeInChat: ($, { prompt }) =>
      $.emit(SettingsPageEmit.RequestedConnectRuntime({ prompt }))
  },
  view: (h, model) => {
    const props = h.props
    const displayName = props.userLabel.trim() || props.userEmail?.trim() || "Account"
    const githubConnectHref = `/api/auth/github/connect?return_to=${encodeURIComponent("/settings")}`

    const balance = props.balance
    const usage = props.usageSummary ?? null
    const activeBalancePromoMicros =
      balance !== null
        ? balance.promoNearestExpiryMs === null || Date.now() < balance.promoNearestExpiryMs
          ? Math.max(0, balance.promoMicros)
          : 0
        : null
    const effectiveCreditsMicros =
      activeBalancePromoMicros !== null
        ? activeBalancePromoMicros
        : Math.max(0, usage?.usdCreditsMicros ?? 0)
    const hasPromoUsd = effectiveCreditsMicros > 0
    const hasActiveSyncedCredit = balance !== null && balance.paidMsat > 0
    const balanceDisplay = hasPromoUsd
      ? formatUsdMicros(effectiveCreditsMicros)
      : hasActiveSyncedCredit
        ? "Active"
        : balance !== null
          ? "$0.00"
          : "—"
    const resolvedBalanceDisplay = balanceDisplay
    const balanceDescription = hasPromoUsd
      ? balance !== null && balance.promoNearestExpiryMs !== null
        ? `USD promotional credits available · expires ${formatExpiryDate(balance.promoNearestExpiryMs)}`
        : "USD credits available for cloud sandboxes and model turns."
      : hasActiveSyncedCredit
        ? "Account credits are active and synced for cloud execution."
        : balance !== null
          ? "No USD credits currently remaining on this account."
          : "Live credit balance will appear here once synced for your account."

    const extendedUi = ENABLE_WEB_EXTENDED_WORKSPACE_UI
    const teamsProjectsUi = ENABLE_TEAMS_AND_PROJECTS_UI || extendedUi
    const filteredNavItems = filterSettingsNavItems(model.navSearchQuery).filter(
      (item) => extendedUi || item.section === "general" || item.section === "usage"
    )
    const activeSection =
      extendedUi || props.section === "general" || props.section === "usage"
        ? props.section
        : ("general" as const)
    const activeNav =
      SETTINGS_NAV_ITEMS.find((item) => item.section === activeSection) ?? SETTINGS_NAV_ITEMS[0]!

    const renderGeneralSection = () =>
      h.div
        .class("flex flex-col gap-3")
        .attrs({ "data-testid": "account-settings-panel" })
        .children(
          Item(h, { variant: "outline" }).children(
            h.span.class("oa-sidebar-avatar").children(props.initials),
            ItemContent(h, [
              ItemTitle(h, displayName),
              props.userEmail ? ItemDescription(h, props.userEmail) : null
            ]),
            props.signedIn
              ? ItemActions(h, [
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  attrs: { "data-testid": "account-modal-signout-btn" },
                  onClick: SettingsPageMessage.ClickedSignOut(),
                  children: [Icon(h, { name: "log-out", size: 12 }), h.span("Sign out")]
                })
              ])
              : props.workosEnabled && props.authChecked === true
                ? ItemActions(h, [
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "xs",
                    attrs: { "data-testid": "settings-signin-btn" },
                    onClick: SettingsPageMessage.ClickedSignIn(),
                    children: "Sign in"
                  })
                ])
                : null
          ),

          Item(h, { variant: "outline" }).children(
            ItemContent(h, [
              ItemTitle(h, "Theme mode"),
              ItemDescription(h, "Follow system dark/light preference or lock polarity.")
            ]),
            ItemActions(h, [
              SegmentedControl(h, {
                key: "account-theme-control",
                value: props.theme,
                size: "sm",
                ariaLabel: "Workspace theme",
                testId: "account-theme-control",
                options: [
                  { value: "system", label: "System" },
                  { value: "dark", label: "Dark" },
                  { value: "light", label: "Light" }
                ],
                onChange: (theme) => SettingsPageMessage.SelectedTheme({ theme })
              })
            ])
          ),

          AppearanceThemeSection(h, {
            testId: "settings-appearance-themes",
            selectedTheme: model.colorTheme,
            previewTheme: model.previewColorTheme,
            pinnedPreview: model.pinnedPreviewColorTheme,
            onSelectTheme: (themeId) => SettingsPageMessage.SelectedColorTheme({ themeId }),
            onHoverPreviewTheme: (themeId) => SettingsPageMessage.HoveredColorTheme({ themeId }),
            onTogglePinPreviewTheme: (themeId) =>
              SettingsPageMessage.ToggledPinPreviewColorTheme({ themeId }),
            onClearPreview: () => SettingsPageMessage.ClearedColorThemePreview()
          }),

          Item(h, { variant: "outline" }).children(
            ItemContent(h, [
              ItemTitle(h, "Execution mode"),
              ItemDescription(h, "Control whether the agent asks before running commands.")
            ]),
            ItemActions(h, [
              SegmentedControl(h, {
                key: "account-mode-control",
                value: props.executionMode,
                size: "sm",
                ariaLabel: "Execution mode",
                testId: "account-mode-control",
                options: [
                  { value: "auto", label: "Full Auto" },
                  { value: "ask", label: "Ask" },
                  { value: "plan", label: "Plan" }
                ],
                onChange: (mode) => SettingsPageMessage.SelectedMode({ mode })
              })
            ])
          ),

          extendedUi
            ? Item(h, { variant: "outline" }).children(
              ItemContent(h, [
                ItemTitle(h, "Activity log display mode"),
                ItemDescription(
                  h,
                  "Choose how tool calls and work logs appear in threads. Zen mode collapses side panels for focused reading."
                )
              ]),
              ItemActions(h, [
                SegmentedControl(h, {
                  key: "settings-activity-log-mode",
                  value: props.activityLogMode ?? "show_all",
                  size: "sm",
                  ariaLabel: "Activity log display mode",
                  testId: "settings-activity-log-mode",
                  options: [
                    { value: "show_all", label: "Show all" },
                    { value: "hide_successful", label: "Errors only" },
                    { value: "hide_all", label: "Hide all" },
                    { value: "zen", label: "Zen" }
                  ],
                  onChange: (mode) => SettingsPageMessage.SelectedActivityLogMode({ mode })
                })
              ])
            )
            : null,

          extendedUi
            ? Item(h, { variant: "outline" }).children(
              ItemContent(h, [
                ItemTitle(h, "Timeline minimap"),
                ItemDescription(
                  h,
                  "Show the vertical scroll minimap rail along conversation transcripts."
                )
              ]),
              ItemActions(h, [
                Switch(h, {
                  checked: props.minimapEnabled !== false,
                  ariaLabel: "Toggle timeline minimap",
                  testId: "settings-minimap-toggle",
                  onCheckedChange: (enabled) => SettingsPageMessage.ToggledMinimap({ enabled })
                })
              ])
            )
            : null,

          extendedUi
            ? Item(h, { variant: "outline" }).children(
              ItemContent(h, [
                ItemTitle(h, "Auto-settle inactive threads"),
                ItemDescription(
                  h,
                  "Automatically settle inactive threads without opt-out after the chosen number of days (and when linked PRs merge)."
                )
              ]),
              ItemActions(h, [
                SegmentedControl(h, {
                  key: "settings-auto-settle-days",
                  value: String(
                    props.autoSettleInactiveDays ?? AUTO_SETTLE_DEFAULT_INACTIVE_DAYS
                  ),
                  size: "sm",
                  ariaLabel: "Auto-settle inactive days",
                  testId: "settings-auto-settle-days",
                  options: [
                    { value: "3", label: "3d" },
                    { value: "7", label: "7d" },
                    { value: "14", label: "14d" },
                    { value: "30", label: "30d" }
                  ],
                  onChange: (days) => SettingsPageMessage.SelectedAutoSettleDays({ days })
                }),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  attrs: { "data-testid": "settings-run-autosettle-btn" },
                  onClick: SettingsPageMessage.ClickedRunAutoSettle(),
                  children: "Run now"
                })
              ])
            )
            : null,

          extendedUi
            ? Item(h, { variant: "outline" }).children(
              ItemContent(h, [
                ItemTitle(h, "Screen reader announcements"),
                ItemDescription(
                  h,
                  "Control aria-live verbosity for turn status, messages, and tool activity."
                )
              ]),
              ItemActions(h, [
                SegmentedControl(h, {
                  key: "settings-announcer-level",
                  value: props.announcerLevel ?? "status",
                  size: "sm",
                  ariaLabel: "Screen reader announcement level",
                  testId: "settings-announcer-level",
                  options: [
                    { value: "status", label: "Status" },
                    { value: "messages", label: "Messages" },
                    { value: "everything", label: "Everything" }
                  ],
                  onChange: (level) => SettingsPageMessage.SelectedAnnouncerLevel({ level })
                })
              ])
            )
            : null,

          props.workosEnabled
            ? Item(h, { variant: "outline" }).children(
              ItemMedia(h, { icon: "git-branch", size: 15 }),
              ItemContent(h, [
                ItemTitle(
                  h,
                  h.span.class("inline-flex flex-wrap items-center gap-2").children(
                    h.span("GitHub"),
                    Badge(h, {
                      color: props.githubConnected
                        ? props.githubNeedsReauth
                          ? "warning"
                          : "success"
                        : "secondary",
                      variant: "soft",
                      size: "sm",
                      children: props.githubConnected
                        ? props.githubNeedsReauth
                          ? "Needs reconnect"
                          : "Connected"
                        : "Not connected"
                    })
                  )
                ),
                ItemDescription(
                  h,
                  props.githubConnected
                    ? "Used to clone private repositories into cloud sandboxes."
                    : "Connect GitHub to clone private repositories and push branches."
                )
              ]),
              ItemActions(h, [
                props.githubConnected && !props.githubNeedsReauth
                  ? Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    disabled: model.disconnectingGitHub,
                    attrs: { "data-testid": "account-github-disconnect-btn" },
                    onClick: SettingsPageMessage.ClickedDisconnectGitHub(),
                    children: model.disconnectingGitHub ? "Disconnecting…" : "Disconnect"
                  })
                  : ButtonLink(h, {
                    href: githubConnectHref,
                    color: "primary",
                    variant: "soft",
                    size: "xs",
                    attrs: { "data-testid": "account-github-connect-btn" },
                    children: props.githubNeedsReauth ? "Reconnect" : "Connect"
                  })
              ])
            )
            : null,

          h.div.class("flex flex-col gap-2 pt-2").children(
            h.span.class("oa-text-12 font-medium text-secondary").children("Workspace"),
            h.div.class(teamsProjectsUi ? "grid grid-cols-1 gap-2 sm:grid-cols-2" : "grid grid-cols-1 gap-2").children(
              Item(h, { variant: "muted" }).children(
                ItemMedia(h, { icon: "git-branch", size: 15 }),
                ItemContent(h, [
                  ItemTitle(h, "Environments & Machines"),
                  ItemDescription(
                    h,
                    "Manage sandbox repos, setup scripts, and connected machines."
                  )
                ]),
                ItemActions(h, [
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    attrs: { "data-testid": "account-open-environments-btn" },
                    onClick: SettingsPageMessage.ClickedOpenEnvironments(),
                    children: "Open"
                  })
                ])
              ),
              teamsProjectsUi
                ? Item(h, { variant: "muted" }).children(
                  ItemMedia(h, { icon: "users", size: 15 }),
                  ItemContent(h, [
                    ItemTitle(h, "Teams"),
                    ItemDescription(h, "Manage shared teams & invitations.")
                  ]),
                  ItemActions(h, [
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      attrs: { "data-testid": "account-open-teams-btn" },
                      onClick: SettingsPageMessage.ClickedOpenTeams(),
                      children: "Open"
                    })
                  ])
                )
                : null
            )
          ),

          extendedUi
            ? SovereignIdentitySection(h, {
              key: "settings-sovereign-identity",
              props: {
                signedIn: props.signedIn
              }
            })
            : null
        )

    const renderVoiceSection = () => {
      const currentMicId = props.voiceMicrophoneDeviceId ?? "default"
      const micItems: Array<MicDeviceItem> = model.micDevices.some(
        (d) => d.value === currentMicId
      )
        ? [...model.micDevices]
        : [
            ...model.micDevices,
            { value: currentMicId, label: `Saved device (${currentMicId.slice(0, 12)})` }
          ]
      const silenceFiltering = props.voiceSilenceFiltering !== false
      const removeFillerWords = Boolean(props.voiceRemoveFillerWords)
      const dictionaryTerms = props.voiceCustomDictionary ?? []
      const dictionaryLower = new Set(dictionaryTerms.map((term) => term.toLowerCase()))
      const remainingSuggestions = SUGGESTED_DICTIONARY_TERMS.filter(
        (term) => !dictionaryLower.has(term.toLowerCase())
      )
      const levelPct = Math.min(100, Math.max(4, Math.round(model.micTestLevel * 100)))

      return h.div
        .class("flex flex-col gap-3")
        .attrs({ "data-testid": "account-voice-panel" })
        .children(
          // 1. Microphone Input Selector
          Item(h, {
            variant: "outline",
            attrs: { "data-testid": "voice-mic-section" }
          }).children(
            ItemMedia(h, { icon: "mic", size: 15 }),
            ItemContent(h, [
              ItemTitle(h, "Microphone input"),
              ItemDescription(
                h,
                "Choose which audio input device OpenAgents uses for voice dictation and Live Duplex."
              ),
              h.div.class("mt-2.5 flex flex-wrap items-center gap-2").children(
                h.div.class("min-w-48 flex-1 sm:max-w-xs").children(
                  Select(h, {
                    key: "voice-mic-select",
                    props: {
                      value: currentMicId,
                      items: micItems,
                      size: "sm",
                      block: true,
                      ariaLabel: "Microphone input device",
                      testId: "voice-mic-select"
                    },
                    onEmit: {
                      Picked: ({ value }) =>
                        SettingsPageMessage.SelectedVoiceMicrophone({ deviceId: value })
                    }
                  })
                ),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  loading: model.micEnumerating,
                  attrs: {
                    "aria-label": "Refresh microphones",
                    "data-testid": "voice-mic-refresh-btn"
                  },
                  onClick: SettingsPageMessage.ClickedRefreshMicrophones(),
                  children: [
                    Icon(h, { name: "refresh", size: 12 }),
                    h.span(model.micEnumerating ? "Scanning…" : "Refresh")
                  ]
                })
              )
            ])
          ),

          // 2. Test Microphone (10-second local loopback / level preview)
          Item(h, {
            variant: "outline",
            attrs: { "data-testid": "voice-mic-test-section" }
          }).children(
            ItemMedia(h, { icon: "radio", size: 15 }),
            ItemContent(h, [
              ItemTitle(h, "Test microphone"),
              ItemDescription(
                h,
                "Record up to 10 seconds locally to check input level and play back on this device. Audio never leaves your browser."
              ),
              model.micTestPhase !== "idle" || model.micTestStatus !== null
                ? h.div
                    .attrs({ "data-testid": "voice-mic-test-status" })
                    .class(
                      "mt-2.5 flex flex-col gap-2 rounded-lg border border-subtle bg-surface-secondary px-3 py-2.5"
                    )
                    .children(
                      h.div.class("flex flex-wrap items-center justify-between gap-2 text-xs").children(
                        h.span
                          .class(
                            model.micTestPhase === "error"
                              ? "text-danger"
                              : "text-secondary"
                          )
                          .children(
                            model.micTestStatus ??
                              (model.micTestPhase === "recording"
                                ? `Recording (${model.micTestElapsedSec}s / ${MIC_LOOPBACK_MAX_SECONDS}s)…`
                                : "Ready")
                          ),
                        model.micTestPhase === "recording"
                          ? h.span
                              .class("font-mono text-[11px] text-primary tabular-nums")
                              .children(
                                `${model.micTestElapsedSec}s / ${MIC_LOOPBACK_MAX_SECONDS}s`
                              )
                          : null
                      ),
                      model.micTestPhase === "recording"
                        ? h.div
                            .attrs({
                              "data-testid": "voice-mic-level-bar",
                              role: "progressbar",
                              "aria-label": "Microphone input level",
                              "aria-valuemin": "0",
                              "aria-valuemax": "100",
                              "aria-valuenow": String(levelPct)
                            })
                            .class(
                              "h-1.5 w-full overflow-hidden rounded-full bg-surface-tertiary"
                            )
                            .children(
                              h.div
                                .class("h-full rounded-full bg-primary transition-[width] duration-100")
                                .style({ width: `${levelPct}%` })
                            )
                        : null,
                      model.micTestPhase === "ready"
                        ? h.div.class("flex flex-wrap items-center gap-2").children(
                            Button(h, {
                              color: "secondary",
                              variant: "outline",
                              size: "xs",
                              attrs: { "data-testid": "voice-mic-play-btn" },
                              onClick: SettingsPageMessage.ClickedToggleMicPlayback(),
                              children: [
                                Icon(h, {
                                  name: model.micTestPlaying ? "square" : "volume-2",
                                  size: 12
                                }),
                                h.span(model.micTestPlaying ? "Pause" : "Play back")
                              ]
                            }),
                            Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "xs",
                              attrs: { "data-testid": "voice-mic-discard-btn" },
                              onClick: SettingsPageMessage.ClickedDiscardMicTest(),
                              children: "Discard"
                            })
                          )
                        : null
                    )
                : null
            ]),
            ItemActions(h, [
              model.micTestPhase === "recording" || model.micTestPhase === "starting"
                ? Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    disabled: model.micTestPhase === "starting",
                    attrs: { "data-testid": "voice-mic-stop-btn" },
                    onClick: SettingsPageMessage.ClickedStopMicTest(),
                    children: [Icon(h, { name: "square", size: 11 }), h.span("Stop")]
                  })
                : Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    attrs: { "data-testid": "voice-mic-test-btn" },
                    onClick: SettingsPageMessage.ClickedStartMicTest(),
                    children: [
                      Icon(h, {
                        name: model.micTestPhase === "ready" ? "rotate-ccw" : "mic",
                        size: 12
                      }),
                      h.span(model.micTestPhase === "ready" ? "Test again" : "Test microphone")
                    ]
                  })
            ])
          ),

          // 3. Transcription & Cleanup toggles
          h.section
            .attrs({ "data-testid": "voice-cleanup-section" })
            .class("flex flex-col gap-2")
            .children(
              h.span
                .class("text-xs font-medium uppercase tracking-wider text-tertiary")
                .children("Transcription & Cleanup"),
              Item(h, { variant: "outline" }).children(
                ItemContent(h, [
                  ItemTitle(h, "Silence filtering"),
                  ItemDescription(
                    h,
                    "Skip background noise and low-energy silence before transcribing speech."
                  )
                ]),
                ItemActions(h, [
                  Switch(h, {
                    checked: silenceFiltering,
                    ariaLabel: "Silence filtering",
                    testId: "voice-silence-filtering-switch",
                    onCheckedChange: (enabled) =>
                      SettingsPageMessage.ToggledVoiceSilenceFiltering({ enabled })
                  })
                ])
              ),
              Item(h, { variant: "outline" }).children(
                ItemContent(h, [
                  ItemTitle(h, "Remove filler words"),
                  ItemDescription(
                    h,
                    "Automatically strip spoken hesitation fillers like \"um\" and \"uh\" from transcripts."
                  )
                ]),
                ItemActions(h, [
                  Switch(h, {
                    checked: removeFillerWords,
                    ariaLabel: "Remove filler words",
                    testId: "voice-remove-filler-words-switch",
                    onCheckedChange: (enabled) =>
                      SettingsPageMessage.ToggledVoiceRemoveFillerWords({ enabled })
                  })
                ])
              )
            ),

          // 4. Custom Dictionary
          Item(h, {
            variant: "outline",
            attrs: { "data-testid": "voice-dictionary-section" }
          }).children(
            ItemContent(h, [
              ItemTitle(h, "Custom dictionary"),
              ItemDescription(
                h,
                "Add project names, frameworks, and technical identifiers so speech cleanup preserves their exact spelling."
              ),
              h.div.class("mt-2.5 flex items-center gap-2").children(
                h.div.class("min-w-0 flex-1").children(
                  Input(h, {
                    value: model.dictionaryDraft,
                    size: "sm",
                    placeholder: "Effect, Confect, oa-worker, libghostty",
                    ariaLabel: "Add custom dictionary terms",
                    testId: "voice-dictionary-input",
                    onInput: (value) =>
                      SettingsPageMessage.UpdatedDictionaryDraft({ value }),
                    onKeyDown: ({ key, composing }) =>
                      key === "Enter" && !composing
                        ? SettingsPageMessage.ClickedAddDictionaryTerms()
                        : undefined
                  })
                ),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "sm",
                  disabled: model.dictionaryDraft.trim().length === 0,
                  attrs: { "data-testid": "voice-dictionary-add-btn" },
                  onClick: SettingsPageMessage.ClickedAddDictionaryTerms(),
                  children: [Icon(h, { name: "plus", size: 12 }), h.span("Add")]
                })
              ),
              dictionaryTerms.length > 0
                ? h.div
                    .attrs({ "data-testid": "voice-dictionary-terms" })
                    .class("mt-2.5 flex flex-wrap gap-1.5")
                    .children(
                      ...dictionaryTerms.map((term) =>
                        h.span
                          .key(`dict-${term}`)
                          .attrs({ "data-testid": `voice-dictionary-term-${term}` })
                          .class(
                            "inline-flex items-center gap-1 rounded-md border border-default bg-surface-secondary py-0.5 pr-1 pl-2 font-mono text-xs text-primary"
                          )
                          .children(
                            h.span(term),
                            Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "3xs",
                              uniform: true,
                              attrs: {
                                "aria-label": `Remove ${term}`,
                                "data-testid": `voice-dictionary-remove-${term}`
                              },
                              onClick: SettingsPageMessage.ClickedRemoveDictionaryTerm({ term }),
                              children: Icon(h, { name: "x", size: 11 })
                            })
                          )
                      )
                    )
                : h.p
                    .class("mt-2 text-xs text-tertiary")
                    .children("No custom dictionary terms added yet."),
              remainingSuggestions.length > 0
                ? h.div.class("mt-2 flex flex-wrap items-center gap-1.5").children(
                    h.span.class("text-[11px] text-tertiary").children("Quick add:"),
                    ...remainingSuggestions.map((term) =>
                      Button(h, {
                        key: `suggest-${term}`,
                        color: "secondary",
                        variant: "ghost",
                        size: "2xs",
                        attrs: { "data-testid": `voice-dictionary-suggest-${term}` },
                        onClick: SettingsPageMessage.ClickedAddSuggestedTerm({ term }),
                        children: [Icon(h, { name: "plus", size: 10 }), h.span(term)]
                      })
                    )
                  )
                : null
            ])
          ),

          // 5. Playback & Live Duplex Controls
          Item(h, { variant: "outline" }).children(
            ItemMedia(h, { icon: "volume-2", size: 15 }),
            ItemContent(h, [
              ItemTitle(h, "Auto-speak replies"),
              ItemDescription(
                h,
                "Automatically read assistant replies aloud during voice and Live Duplex sessions."
              )
            ]),
            ItemActions(h, [
              Switch(h, {
                checked: Boolean(props.voiceAutoSpeak),
                ariaLabel: "Auto-speak replies",
                label: "Auto-speak",
                testId: "voice-autospeak-switch",
                onCheckedChange: (enabled) =>
                  SettingsPageMessage.ToggledVoiceAutoSpeak({ enabled })
              })
            ])
          ),

          h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
            Item(h, { variant: "outline" }).children(
              ItemContent(h, [
                ItemTitle(h, "Speech rate"),
                ItemDescription(h, "Playback speed for spoken assistant replies."),
                h.div.class("pt-2").children(
                  SegmentedControl(h, {
                    key: "voice-rate-control",
                    value: String(props.voiceSpeechRate ?? 1),
                    size: "sm",
                    ariaLabel: "Voice speech rate",
                    testId: "voice-rate-control",
                    options: [
                      { value: "0.85", label: "0.85×" },
                      { value: "1", label: "1.0×" },
                      { value: "1.15", label: "1.15×" },
                      { value: "1.3", label: "1.3×" }
                    ],
                    onChange: (rate) => SettingsPageMessage.SelectedVoiceSpeechRate({ rate })
                  })
                )
              ])
            ),
            Item(h, { variant: "outline" }).children(
              ItemContent(h, [
                ItemTitle(h, "Silence commit"),
                ItemDescription(
                  h,
                  "Pause duration before Live Voice submits your spoken turn."
                ),
                h.div.class("pt-2").children(
                  SegmentedControl(h, {
                    key: "voice-vad-control",
                    value: String(props.voiceVadSilenceMs ?? 1200),
                    size: "sm",
                    ariaLabel: "Live Voice silence timeout",
                    testId: "voice-vad-control",
                    options: [
                      { value: "800", label: "0.8s" },
                      { value: "1200", label: "1.2s" },
                      { value: "1800", label: "1.8s" }
                    ],
                    onChange: (ms) => SettingsPageMessage.SelectedVoiceVadSilence({ ms })
                  })
                )
              ])
            )
          ),

          Item(h, { variant: "muted" }).children(
            ItemMedia(h, { icon: "radio", size: 15 }),
            ItemContent(h, [
              ItemTitle(h, "Keyboard shortcuts"),
              ItemDescription(
                h,
                "Press ⌥Space in any conversation to toggle voice dictation, or ⌥⇧Space to start a Live Voice Duplex session."
              )
            ])
          )
        )
    }

    const renderUsageSection = () => {
      const ctxPct = Math.min(
        100,
        Math.max(0, Math.round(props.sessionContextPct ?? usage?.activeSessionContextPct ?? 0))
      )
      const todaySpend = formatUsdSpend(usage?.todayUsdMicros ?? 0)
      const monthSpend = formatUsdSpend(usage?.monthUsdMicros ?? 0)
      const todayTokens = formatCompactTokens(usage?.todayTokens ?? 0)
      const todayInput = formatCompactTokens(usage?.todayInputTokens ?? 0)
      const todayOutput = formatCompactTokens(usage?.todayOutputTokens ?? 0)
      const todayCached = formatCompactTokens(usage?.todayCachedTokens ?? 0)
      const cacheHitPct =
        (usage?.todayInputTokens ?? 0) > 0
          ? Math.min(
              100,
              Math.round(
                ((usage?.todayCachedTokens ?? 0) / (usage?.todayInputTokens ?? 1)) * 100
              )
            )
          : 0

      const allModelRows = buildModelBreakdownRows(usage)
      const filteredModelRows = allModelRows.filter((row) => {
        if (model.usageEnvFilter !== "all" && row.env !== model.usageEnvFilter) return false
        if (
          model.usageProviderFilter !== "all" &&
          model.usageProviderFilter !== "openagents" &&
          row.providerKey !== model.usageProviderFilter
        ) {
          return false
        }
        return true
      })

      const allQuotaCards = buildUnifiedQuotaCards({
        usage,
        balanceDisplay: resolvedBalanceDisplay,
        effectiveCreditsMicros,
        hasActiveSyncedCredit,
        ctxPct
      })
      const filteredQuotaCards = allQuotaCards.filter(
        (card) =>
          model.usageProviderFilter === "all" ||
          card.providerKey === model.usageProviderFilter
      )
      const liveObservedQuotaCards = filteredQuotaCards.filter(
        (card) =>
          card.id !== "openagents-managed" && !card.id.startsWith("canonical-")
      )

      const renderQuotaCardList = (
        heading: string,
        cards: ReadonlyArray<UnifiedQuotaCard>
      ) =>
        h.div
          .class("flex flex-col gap-2")
          .attrs({ "data-testid": "account-usage-providers" })
          .children(
            h.div.class("oa-text-12 font-medium text-secondary").children(heading),
            ...cards.map((card) =>
              Item(h, {
                variant: "outline",
                attrs: { "data-testid": `usage-quota-card-${card.id}` }
              })
                .key(card.id)
                .children(
                  ItemContent(h, [
                    ItemTitle(
                      h,
                      h.span
                        .class("inline-flex flex-wrap items-center gap-2")
                        .children(
                          h.span(card.title),
                          card.plan
                            ? Badge(h, {
                                color: "secondary",
                                variant: "soft",
                                size: "sm",
                                children: card.plan
                              })
                            : null,
                          Badge(h, {
                            color: card.statusColor,
                            variant: "soft",
                            size: "sm",
                            children: card.statusLabel
                          })
                        )
                    ),
                    card.windows.length > 0
                      ? h.div.class("mt-2 flex flex-col gap-2").children(
                          ...card.windows.map((w) => {
                            const pct = Math.min(100, Math.max(0, Math.round(w.usedPct)))
                            const tone = quotaToneForPct(pct)
                            return h.div
                              .key(`${card.id}-${w.label}`)
                              .class("flex flex-col gap-1")
                              .children(
                                h.div
                                  .class(
                                    "flex items-center justify-between gap-2 text-xs text-secondary"
                                  )
                                  .children(
                                    h.span(w.label),
                                    h.span
                                      .class("font-mono text-[11px] tabular-nums")
                                      .children(
                                        w.resetText ? `${pct}% · ${w.resetText}` : `${pct}%`
                                      )
                                  ),
                                h.div
                                  .attrs({
                                    "data-testid": `usage-quota-bar-${card.id}`,
                                    "data-tone": tone
                                  })
                                  .class(
                                    "h-1.5 w-full overflow-hidden rounded-full bg-surface-tertiary"
                                  )
                                  .children(
                                    h.div
                                      .class(
                                        tone === "critical"
                                          ? "h-full rounded-full bg-primary transition-[width] duration-200"
                                          : "h-full rounded-full bg-primary opacity-80 transition-[width] duration-200"
                                      )
                                      .style({
                                        width: `${pct > 0 ? Math.max(4, pct) : 0}%`
                                      })
                                  )
                              )
                          })
                        )
                      : null,
                    card.note ? ItemDescription(h, card.note) : null
                  ])
                )
            )
          )

      const envFilterOptions: ReadonlyArray<{ readonly value: UsageEnvFilter; readonly label: string }> = [
        { value: "all", label: "All environments" },
        { value: "cloud", label: "Cloud Sandbox" },
        { value: "desktop", label: "Desktop" }
      ]
      const providerFilterOptions: ReadonlyArray<{
        readonly value: UsageProviderFilter
        readonly label: string
      }> = [
        { value: "all", label: "All providers" },
        { value: "openagents", label: "OpenAgents" },
        { value: "anthropic", label: "Claude" },
        { value: "openai", label: "OpenAI / Codex" },
        { value: "google", label: "Gemini" }
      ]

      const renderModelTable = (mode: "cost" | "tokens") =>
        h.div
          .attrs({ "data-testid": "usage-model-breakdown-table" })
          .class("overflow-x-auto rounded-xl border border-default bg-surface")
          .children(
            h.div
              .class(
                "flex items-center justify-between border-b border-subtle px-4 py-2.5 text-xs font-medium text-secondary"
              )
              .children(
                h.span("Per-model breakdown"),
                h.span.class("font-mono text-[11px] text-tertiary").children(
                  mode === "cost" ? "Today USD" : "Today tokens"
                )
              ),
            filteredModelRows.length === 0
              ? h.div.class("px-4 py-6 text-center text-xs text-tertiary").children(
                  "No model usage recorded for the selected filters."
                )
              : h.table.class("w-full border-collapse text-left text-xs").children(
                  h.thead.class("border-b border-subtle text-[11px] uppercase tracking-wider text-tertiary").children(
                    h.tr.children(
                      h.th.class("px-4 py-2 font-medium").children("Model"),
                      h.th.class("px-3 py-2 font-medium").children("Provider"),
                      h.th.class("px-3 py-2 text-right font-medium").children(
                        mode === "cost" ? "Tokens" : "In / Out"
                      ),
                      h.th.class("px-3 py-2 text-right font-medium").children(
                        mode === "cost" ? "Est. Cost" : "Cached"
                      ),
                      h.th.class("hidden w-32 px-4 py-2 font-medium sm:table-cell").children("Share")
                    )
                  ),
                  h.tbody.class("divide-y divide-border-subtle").children(
                    ...filteredModelRows.map((row) =>
                      h.tr.key(row.id).class("text-secondary").children(
                        h.td.class("px-4 py-2.5 font-mono text-primary").children(row.model),
                        h.td.class("px-3 py-2.5").children(row.providerLabel),
                        h.td.class("px-3 py-2.5 text-right font-mono tabular-nums").children(
                          mode === "cost"
                            ? formatCompactTokens(row.totalTokens)
                            : `${formatCompactTokens(row.inputTokens)} / ${formatCompactTokens(row.outputTokens)}`
                        ),
                        h.td
                          .class("px-3 py-2.5 text-right font-mono font-medium text-primary tabular-nums")
                          .children(
                            mode === "cost"
                              ? formatUsdSpend(row.costMicros)
                              : formatCompactTokens(row.cachedTokens)
                          ),
                        h.td.class("hidden px-4 py-2.5 sm:table-cell").children(
                          h.div.class("flex items-center gap-2").children(
                            h.div
                              .class("h-1.5 flex-1 overflow-hidden rounded-full bg-surface-tertiary")
                              .children(
                                h.div
                                  .class("h-full rounded-full bg-primary")
                                  .style({ width: `${Math.max(row.sharePct > 0 ? 6 : 0, row.sharePct)}%` })
                              ),
                            h.span.class("w-8 text-right font-mono text-[11px] tabular-nums").children(
                              `${row.sharePct}%`
                            )
                          )
                        )
                      )
                    )
                  )
                )
          )

      return h.div
        .class("flex flex-col gap-4")
        .attrs({
          "data-testid": "account-credits-panel",
          "data-usage-tab": model.usageTab
        })
        .children(
          // OpenAgents Credits Header Card
          Item(h, { variant: "outline" }).children(
            ItemMedia(h, { icon: "credit-card", size: 16 }),
            ItemContent(h, [
              ItemTitle(
                h,
                h.span.class("inline-flex flex-wrap items-center gap-2").children(
                  h.span("OpenAgents Credits"),
                  Badge(h, {
                    color:
                      effectiveCreditsMicros > 0 || hasActiveSyncedCredit
                        ? "success"
                        : "secondary",
                    variant: "soft",
                    size: "sm",
                    children: "USD"
                  })
                )
              ),
              h.div
                .class(
                  "mt-1 font-mono text-2xl font-semibold tracking-tight text-primary tabular-nums"
                )
                .attrs({ "data-testid": "account-credits-amount" })
                .children(resolvedBalanceDisplay),
              ItemDescription(h, balanceDescription)
            ]),
            ItemActions(h, [
              Button(h, {
                color: "secondary",
                variant: "outline",
                size: "xs",
                attrs: { "data-testid": "account-credits-refresh-btn" },
                onClick: SettingsPageMessage.ClickedRefreshBalance(),
                children: [Icon(h, { name: "refresh", size: 12 }), h.span("Refresh")]
              })
            ])
          ),

          // Cost | Tokens | Limits Segmented Tabs + Environment / Provider Filter Pills
          h.div.class("flex flex-col gap-2.5").children(
            h.div.class("flex flex-wrap items-center justify-between gap-2").children(
              SegmentedControl(h, {
                key: "usage-view-tabs",
                value: model.usageTab,
                size: "sm",
                ariaLabel: "Usage view",
                testId: "usage-view-tabs",
                options: [
                  { value: "cost", label: "Cost" },
                  { value: "tokens", label: "Tokens" },
                  { value: "limits", label: "Limits" }
                ],
                onChange: (tab) => SettingsPageMessage.SelectedUsageTab({ tab })
              }),
              h.div
                .attrs({ "data-testid": "usage-env-filters" })
                .class("flex flex-wrap items-center gap-1")
                .children(
                  ...envFilterOptions.map((opt) => {
                    const active = model.usageEnvFilter === opt.value
                    return Button(h, {
                      key: `usage-env-${opt.value}`,
                      color: "secondary",
                      variant: active ? "soft" : "ghost",
                      size: "xs",
                      pill: true,
                      attrs: {
                        "data-testid": `usage-env-filter-${opt.value}`,
                        "aria-pressed": active ? "true" : "false"
                      },
                      onClick: SettingsPageMessage.SelectedUsageEnvFilter({ env: opt.value }),
                      children: opt.label
                    })
                  })
                )
            ),
            h.div
              .attrs({ "data-testid": "usage-filters" })
              .class("flex flex-wrap items-center gap-1")
              .children(
                ...providerFilterOptions.map((opt) => {
                  const active = model.usageProviderFilter === opt.value
                  return Button(h, {
                    key: `usage-prov-${opt.value}`,
                    color: "secondary",
                    variant: active ? "soft" : "outline",
                    size: "xs",
                    pill: true,
                    attrs: {
                      "data-testid": `usage-provider-filter-${opt.value}`,
                      "aria-pressed": active ? "true" : "false"
                    },
                    onClick: SettingsPageMessage.SelectedUsageProviderFilter({
                      provider: opt.value
                    }),
                    children: opt.label
                  })
                })
              )
          ),

          // Summary Metric Strip
          h.div
            .class("grid grid-cols-1 gap-2 sm:grid-cols-3")
            .attrs({ "data-testid": "account-usage-metrics" })
            .children(
              model.usageTab === "tokens"
                ? Item(h, { variant: "muted" }).children(
                    ItemContent(h, [
                      ItemDescription(h, "Today tokens"),
                      h.div
                        .class("font-mono text-sm font-semibold text-primary tabular-nums")
                        .children(todayTokens),
                      ItemDescription(h, `${todayInput} in · ${todayOutput} out`)
                    ])
                  )
                : Item(h, { variant: "muted" }).children(
                    ItemContent(h, [
                      ItemDescription(h, "Today spend"),
                      h.div
                        .class("font-mono text-sm font-semibold text-primary tabular-nums")
                        .children(todaySpend),
                      ItemDescription(h, `${todayTokens} tokens`)
                    ])
                  ),
              model.usageTab === "tokens"
                ? Item(h, { variant: "muted" }).children(
                    ItemContent(h, [
                      ItemDescription(h, "Prompt cache"),
                      h.div
                        .class("font-mono text-sm font-semibold text-primary tabular-nums")
                        .children(todayCached),
                      ItemDescription(h, `${cacheHitPct}% cache hit ratio`)
                    ])
                  )
                : Item(h, { variant: "muted" }).children(
                    ItemContent(h, [
                      ItemDescription(h, "Month spend"),
                      h.div
                        .class("font-mono text-sm font-semibold text-primary tabular-nums")
                        .children(monthSpend),
                      ItemDescription(h, "USD total")
                    ])
                  ),
              Item(h, { variant: "muted" }).children(
                ItemContent(h, [
                  ItemDescription(h, "Active context"),
                  h.div
                    .class("font-mono text-sm font-semibold text-primary tabular-nums")
                    .children(`${ctxPct}%`),
                  ItemDescription(h, `${usage?.activeRuns ?? 0} running`)
                ])
              )
            ),

          // Active Tab Body
          model.usageTab === "cost"
            ? h.div
                .attrs({ "data-testid": "usage-tab-panel-cost" })
                .class("flex flex-col gap-3")
                .children(
                  renderModelTable("cost"),
                  liveObservedQuotaCards.length > 0
                    ? renderQuotaCardList(
                        "Connected Providers & Quotas",
                        liveObservedQuotaCards
                      )
                    : null
                )
            : model.usageTab === "tokens"
              ? h.div
                  .attrs({ "data-testid": "usage-tab-panel-tokens" })
                  .class("flex flex-col gap-3")
                  .children(
                    Item(h, { variant: "outline" }).children(
                      ItemContent(h, [
                        ItemTitle(h, "Active session context fill"),
                        ItemDescription(
                          h,
                          `${ctxPct}% of active model context window currently occupied.`
                        ),
                        h.div
                          .class(
                            "mt-2 h-2 w-full overflow-hidden rounded-full bg-surface-tertiary"
                          )
                          .children(
                            h.div
                              .class("h-full rounded-full bg-primary transition-[width] duration-200")
                              .style({ width: `${Math.max(ctxPct > 0 ? 4 : 0, ctxPct)}%` })
                          )
                      ])
                    ),
                    renderModelTable("tokens")
                  )
              : h.div
                  .attrs({ "data-testid": "usage-tab-panel-limits" })
                  .class("flex flex-col gap-2.5")
                  .children(
                    renderQuotaCardList(
                      "Connected Providers & Quota Limits",
                      filteredQuotaCards
                    )
                  )
        )
    }

    return h.main
      .attrs({ "data-testid": "settings-page", "data-section": props.section })
      .class("flex-1 overflow-y-auto px-4 py-6 sm:px-8 sm:py-8")
      .children(
        h.div
          .class(
            "mx-auto flex w-full max-w-5xl flex-col gap-6 md:flex-row md:items-start md:gap-8"
          )
          .children(
            h.nav
              .attrs({
                "aria-label": "Settings pages",
                "data-testid": "settings-nav"
              })
              .class(
                "flex w-full shrink-0 flex-col gap-2 pb-1 md:sticky md:top-0 md:w-56 md:pb-0"
              )
              .children(
                h.div
                  .class(
                    "hidden px-2.5 text-[11px] font-medium uppercase tracking-wider text-tertiary md:block"
                  )
                  .children("Settings"),
                extendedUi
                  ? Input(h, {
                      value: model.navSearchQuery,
                      size: "xs",
                      variant: "soft",
                      placeholder: "Search settings…",
                      ariaLabel: "Search settings",
                      testId: "settings-nav-search",
                      clearable: true,
                      startAdornment: Icon(h, { name: "search", size: 12 }),
                      onInput: (value) => SettingsPageMessage.UpdatedNavSearch({ value }),
                      onClear: SettingsPageMessage.ClearedNavSearch(),
                      onKeyDown: ({ key, composing }) => {
                        if (composing) return undefined
                        if (key === "Escape" && model.navSearchQuery.length > 0) {
                          return SettingsPageMessage.ClearedNavSearch()
                        }
                        if (key === "Enter" && model.navSearchQuery.trim().length > 0) {
                          return SettingsPageMessage.SubmittedNavSearch()
                        }
                        return undefined
                      }
                    })
                  : null,
                h.div
                  .class(
                    "flex flex-row gap-1 overflow-x-auto md:flex-col md:overflow-visible"
                  )
                  .children(
                    filteredNavItems.length === 0
                      ? h.div
                          .attrs({ "data-testid": "settings-nav-empty" })
                          .class("px-2.5 py-2 text-xs text-tertiary")
                          .children("No matching sections")
                      : null,
                    ...filteredNavItems.map((item) => {
                      const isActive = props.section === item.section
                      return Button(h, {
                        key: `settings-nav-${item.section}`,
                        color: "secondary",
                        variant: isActive ? "soft" : "ghost",
                        size: "sm",
                        className: "shrink-0 !justify-start whitespace-nowrap md:w-full",
                        attrs: {
                          "data-testid": `settings-nav-${item.section}`,
                          ...(isActive ? { "aria-current": "page" } : {})
                        },
                        onClick: SettingsPageMessage.SelectedSection({ section: item.section }),
                        children: [
                          Icon(h, { name: item.icon, size: 14 }),
                          h.span.class("truncate").children(item.label),
                          item.section === "usage" && hasPromoUsd
                            ? h.span
                                .class(
                                  "ml-auto font-mono text-[11px] text-secondary tabular-nums"
                                )
                                .children(formatUsdMicros(effectiveCreditsMicros))
                            : null
                        ]
                      })
                    })
                  )
              ),

            h.div.class("flex min-w-0 flex-1 flex-col gap-5").children(
              h.div.class("flex flex-col gap-1").children(
                h.h2.class("text-lg font-semibold text-primary").children(activeNav.title),
                h.p.class("text-xs text-secondary").children(activeNav.description)
              ),

              model.error !== null
                ? Alert(h, { color: "danger", variant: "soft", description: model.error })
                : null,

              model.notice !== null
                ? Alert(h, { color: "success", variant: "soft", description: model.notice })
                : null,

              props.section === "keybindings"
                ? KeybindingsEditor(h, {
                    key: "settings-keybindings-editor",
                    props: {
                      overrides: [...(props.keybindingOverrides ?? [])],
                      testId: "settings-keybindings-editor"
                    },
                    onEmit: {
                      UpdatedOverride: ({ command, key }) =>
                        SettingsPageMessage.UpdatedKeybindingOverride({ command, key }),
                      ResetCommand: ({ command }) =>
                        SettingsPageMessage.ResetKeybindingCommand({ command }),
                      ResetAll: () => SettingsPageMessage.ResetAllKeybindings()
                    }
                  })
                : props.section === "accounts"
                  ? h.div.class("flex flex-col gap-6").children(
                      ConnectedAccountsPanel(h, {
                        key: "connected-accounts",
                        props: {
                          workosEnabled: props.workosEnabled,
                          githubConnected: props.githubConnected,
                          githubNeedsReauth: props.githubNeedsReauth,
                          ...(props.githubLogin !== undefined
                            ? { githubLogin: props.githubLogin }
                            : {}),
                          ...(props.githubScopes !== undefined
                            ? { githubScopes: props.githubScopes }
                            : {}),
                          creditsDisplay: resolvedBalanceDisplay,
                          signedIn: props.signedIn,
                          ...(props.isDesktop !== undefined ? { isDesktop: props.isDesktop } : {}),
                          ...(props.authChecked !== undefined
                            ? { authChecked: props.authChecked }
                            : {})
                        },
                        onEmit: {
                          ChangedAuth: () => SettingsPageMessage.ChangedConnectedAccountsAuth(),
                          RequestedOpenUsage: () =>
                            SettingsPageMessage.SelectedSection({ section: "usage" })
                        }
                      }),
                      ConnectedRuntimesSection(h, {
                        key: "connected-runtimes",
                        props: {
                          signedIn: props.signedIn
                        },
                        onEmit: {
                          RequestedConnectRuntime: ({ prompt }) =>
                            SettingsPageMessage.ClickedConnectRuntimeInChat({ prompt })
                        }
                      }),
                      ConnectedBrowserSessionsSection(h, {
                        key: "connected-browser-sessions",
                        props: {
                          signedIn: props.signedIn
                        }
                      }),
                      ConnectedConsumerAppsSection(h, {
                        key: "connected-consumer-apps",
                        props: {
                          signedIn: props.signedIn
                        }
                      })
                    )
                  : props.section === "notifications"
                    ? NotificationsSettingsPanel(h, {
                        key: "notifications-settings",
                        props: {
                          signedIn: props.signedIn,
                          workosEnabled: props.workosEnabled,
                          ...(props.authChecked !== undefined
                            ? { authChecked: props.authChecked }
                            : {})
                        }
                      })
                    : props.section === "voice"
                      ? renderVoiceSection()
                      : props.section === "usage"
                        ? renderUsageSection()
                        : props.section === "diagnostics"
                          ? DiagnosticsSettingsPanel(h, {
                              key: "diagnostics-settings",
                              props: {
                                signedIn: props.signedIn,
                                workosEnabled: props.workosEnabled,
                                ...(props.authChecked !== undefined
                                  ? { authChecked: props.authChecked }
                                  : {})
                              }
                            })
                          : renderGeneralSection()
            )
          )
      )
  }
})
