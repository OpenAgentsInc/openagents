/**
 * Ultra-minimal Zeratul Mode (default) and Full Mode toggle for Psionic Code Mobile.
 *
 * Zeratul Mode has ONLY two screens:
 *   - Screen A: Pair (when no host is paired)
 *   - Screen B: Zeratul Chat (single-row minimal header + transcript + single-row composer + tiny Menu drawer)
 *
 * Darklit v2 rules: pure OLED ground, `Psionic Sans` chrome, zero hex literals,
 * zero ALL-CAPS badges/headers, zero rest descriptions, `>= 44px` touch targets,
 * single primary button per view, and `@openagentsinc/ui` primitives (`RingGlyph`, `ArcadeButton`, `Drawer`).
 */
import type { Html } from "effect/ui/html"
import {
  coerceZeratulUiMode,
  loadZeratulPersistedUiMode,
  saveZeratulPersistedUiMode,
  ZERATUL_DEFAULT_UI_MODE,
  ZERATUL_MODE_PERMISSION_UI as COALESCE_ZERATUL_MODE_PERMISSION_UI,
  ZERATUL_MODE_PERMISSION_WIRE as COALESCE_ZERATUL_MODE_PERMISSION_WIRE,
  ZERATUL_UI_MODE_STORAGE_KEY_V1,
  ZERATUL_UI_MODE_STORAGE_KEY_V2
} from "@openagentsinc/coalesce"
import { ArcadeButton, Drawer, Icon, InlinePair, RingGlyph, Row, RowList } from "@openagentsinc/ui"
import {
  type MobileOtaStatus,
  type MobileVoiceModelPackSummary,
  type MobileVoiceStatus,
  type MobileVoiceStyle,
  type PairedHostSummary,
  VOICE_MODEL_AUTO_ID,
  VOICE_MODEL_WHISPER_BASE_ID,
  VOICE_MODEL_WHISPER_SMALL_ID,
  VOICE_MODEL_WHISPER_TINY_ID
} from "./bridge.ts"
import {
  DEFAULT_VOICE_SETTINGS,
  formatDictationTimerMmSs,
  formatVoiceActivePackShortTag,
  type PersistedVoiceSettings,
  VOICE_MODEL_NEMOTRON_STREAMING_ID,
  VOICE_MODEL_PARAKEET_06B_V3_ID,
  VOICE_MODEL_PARAKEET_110M_ID,
  type VoiceDictationViewSnapshot,
  type VoiceLanguageCode,
  ZERO_WAVEFORM_BARS_Q8
} from "./voiceDictationController.ts"
import {
  computeComposerTextareaHeightPx,
  isLocalOrZeratulModel,
  PSIONIC_ZERATUL_MODEL_ID
} from "./workspaceControls.ts"

export type MobileUiMode = "zeratul" | "full"

export const DEFAULT_MOBILE_UI_MODE: "zeratul" = ZERATUL_DEFAULT_UI_MODE
export const UI_MODE_STORAGE_KEY = ZERATUL_UI_MODE_STORAGE_KEY_V1
export const UI_MODE_STORAGE_KEY_V2 = ZERATUL_UI_MODE_STORAGE_KEY_V2
export const ZERATUL_MODE_MODEL_ID = PSIONIC_ZERATUL_MODEL_ID
export const ZERATUL_MODE_REASONING_EFFORT = "medium" as const
export const ZERATUL_MODE_PERMISSION_UI = COALESCE_ZERATUL_MODE_PERMISSION_UI
export const ZERATUL_MODE_PERMISSION_WIRE = COALESCE_ZERATUL_MODE_PERMISSION_WIRE
export const ZERATUL_EMPTY_STATE_COPY = "Speak, and Zeratul shall act."

/**
 * Coerces legacy v1 `"full"` (and any unknown persisted UI mode) to steady-state `"zeratul"` (`#15080`).
 */
export function normalizeMobileUiMode(raw: unknown): "zeratul" {
  return coerceZeratulUiMode(raw)
}

interface AmbientZeratulInitWindow extends Window {
  readonly __PSIONIC_MOBILE_INIT__?: { readonly uiMode?: unknown } | undefined
}

function readAmbientUiModeInit(): unknown {
  let ignoredErr = 0
  try {
    if (typeof window === "undefined") return undefined
    return (window as AmbientZeratulInitWindow).__PSIONIC_MOBILE_INIT__?.uiMode
  } catch {
    ignoredErr += 1
    void ignoredErr
    return undefined
  }
}

function readAmbientLocalStorage(): Storage | null {
  let ignoredErr = 0
  try {
    return globalThis.localStorage ?? null
  } catch {
    ignoredErr += 1
    void ignoredErr
    return null
  }
}

export function loadPersistedUiMode(): "zeratul" {
  return loadZeratulPersistedUiMode({
    storage: readAmbientLocalStorage(),
    initUiMode: readAmbientUiModeInit()
  })
}

export function savePersistedUiMode(mode: MobileUiMode): void {
  saveZeratulPersistedUiMode(mode, readAmbientLocalStorage())
}

export interface ZeratulRecentChatRow {
  readonly hostId: string
  readonly sessionId: string
  readonly title: string
  readonly updatedAt: string
  readonly updatedAtMs?: number | undefined
  readonly status?: string | undefined
  readonly model?: string | undefined
}

export function selectZeratulRecentChats(
  sessions: ReadonlyArray<ZeratulRecentChatRow>,
  limit: number = 10
): ReadonlyArray<ZeratulRecentChatRow> {
  const indexed = sessions.map((session, idx) => ({ session, idx }))
  indexed.sort((a, b) => {
    const aMs = a.session.updatedAtMs ?? 0
    const bMs = b.session.updatedAtMs ?? 0
    if (aMs !== bMs) return bMs - aMs
    return a.idx - b.idx
  })
  return indexed.slice(0, Math.max(0, limit)).map((entry) => entry.session)
}

export function pickMostRecentZeratulSession(
  sessions: ReadonlyArray<ZeratulRecentChatRow>,
  hosts: ReadonlyArray<PairedHostSummary>
): { readonly hostId: string; readonly sessionId: string } | undefined {
  if (hosts.length === 0 || sessions.length === 0) return undefined
  const hostById = new Map(hosts.map((h) => [h.hostId, h]))
  const recent = selectZeratulRecentChats(sessions, sessions.length)
  const zeratulOnConnected = recent.find((s) => {
    const host = hostById.get(s.hostId)
    return host?.reachability === "connected" && isLocalOrZeratulModel(s.model ?? "")
  })
  if (zeratulOnConnected) {
    return { hostId: zeratulOnConnected.hostId, sessionId: zeratulOnConnected.sessionId }
  }
  const zeratulOnAnyPaired = recent.find((s) => {
    const host = hostById.get(s.hostId)
    return host !== undefined && isLocalOrZeratulModel(s.model ?? "")
  })
  if (zeratulOnAnyPaired) {
    return { hostId: zeratulOnAnyPaired.hostId, sessionId: zeratulOnAnyPaired.sessionId }
  }
  return undefined
}

/**
 * Strips verbose `S1 ...` telemetry from live turn activity in Zeratul Mode so the
 * inline working indicator stays quiet (`Thinking…` or `Running <tool>…`).
 */
export function formatZeratulWorkingLabel(activeTurnActivity: string | undefined): string {
  const raw = (activeTurnActivity ?? "").trim()
  if (!raw) return "Thinking…"
  const beforeTelemetry = raw.split(/\s*·\s*S1\b/i)[0]?.trim() ?? ""
  if (/^Running\b/i.test(beforeTelemetry)) {
    return beforeTelemetry.endsWith("…") ? beforeTelemetry : `${beforeTelemetry}…`
  }
  return "Thinking…"
}

export function formatZeratulRelativeTime(
  updatedAt: string | undefined,
  updatedAtMs: number | undefined,
  nowMs: number = Date.now()
): string {
  const raw = (updatedAt ?? "").trim()
  let ts = typeof updatedAtMs === "number" && Number.isFinite(updatedAtMs) ? updatedAtMs : undefined
  if (ts === undefined && raw.length > 0) {
    // Already compact relative label (e.g. "Just now", "2m", "1h", "3d")
    if (/^(just now|\d+[smhdw](\s+ago)?)$/i.test(raw)) {
      return raw
    }
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed)) {
      ts = parsed
    }
  }
  if (ts === undefined) return raw
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1_000))
  if (diffSec < 60) return "Just now"
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h`
  return `${Math.floor(diffHr / 24)}d`
}

export function formatZeratulHostStatus(host: PairedHostSummary | undefined): string {
  if (!host) return "No computer"
  const cleanName = host.displayName.replace(/\.local$/i, "").trim() || "Mac"
  if (host.reachability === "connected") {
    return host.rttMs !== undefined ? `${cleanName} · ${host.rttMs}ms` : `${cleanName} · Connected`
  }
  if (host.reachability === "reconnecting") {
    return `${cleanName} · Reconnecting`
  }
  if (host.reachability === "auth_expired") {
    return `${cleanName} · Re-pair needed`
  }
  return `${cleanName} · Offline`
}

export interface ZeratulHeaderOptions<Msg> {
  readonly host?: PairedHostSummary | undefined
  readonly onNewChat: Msg
  readonly onOpenMenu: Msg
}

export function renderZeratulHeader<Msg>(h: Html.H<Msg>, opts: ZeratulHeaderOptions<Msg>) {
  const reachability = opts.host?.reachability ?? "offline"
  const statusRing =
    reachability === "reconnecting"
      ? RingGlyph(h, {
          state: "working",
          size: 10,
          label: "Reconnecting",
          testId: "zeratul-status-dot"
        })
      : RingGlyph(h, {
          state: "semantic",
          tone:
            reachability === "connected"
              ? "ok"
              : reachability === "auth_expired"
                ? "warn"
                : "alert",
          size: 10,
          label:
            reachability === "connected"
              ? "Connected"
              : reachability === "auth_expired"
                ? "Needs pairing"
                : "Offline",
          testId: "zeratul-status-dot"
        })

  const showHostSubtle = opts.host !== undefined && reachability !== "connected"
  const subtleHostText = showHostSubtle
    ? `${opts.host!.displayName.replace(/\.local$/i, "").trim()} · ${
        reachability === "reconnecting" ? "Reconnecting" : "Offline"
      }`
    : undefined

  return h.header
    .class("pm-zmode-header")
    .attrs({ "data-testid": "zeratul-header" })
    .children(
      h.div.class("pm-zmode-header-left").children(
        statusRing,
        h.span.class("pm-zmode-title").children("Zeratul"),
        subtleHostText
          ? h.span
              .class("pm-zmode-host-subtle")
              .attrs({ "data-testid": "zeratul-header-host-status" })
              .children(subtleHostText)
          : null
      ),
      h.div.class("pm-zmode-header-right").children(
        h.button
          .class("pm-zmode-icon-btn")
          .attrs({
            type: "button",
            "aria-label": "New chat",
            "data-testid": "zeratul-new-chat-btn"
          })
          .on("click", opts.onNewChat)
          .children(
            h.svg
              .attrs({
                width: "18",
                height: "18",
                viewBox: "0 0 24 24",
                fill: "none",
                stroke: "currentColor",
                "stroke-width": "1.8",
                "stroke-linecap": "round",
                "stroke-linejoin": "round",
                "aria-hidden": "true"
              })
              .children(
                h.line.attrs({ x1: "12", y1: "5", x2: "12", y2: "19" }),
                h.line.attrs({ x1: "5", y1: "12", x2: "19", y2: "12" })
              )
          ),
        h.button
          .class("pm-zmode-icon-btn")
          .attrs({
            type: "button",
            "aria-label": "Menu",
            "data-testid": "zeratul-menu-btn"
          })
          .on("click", opts.onOpenMenu)
          .children(
            h.svg
              .attrs({
                width: "18",
                height: "18",
                viewBox: "0 0 24 24",
                fill: "none",
                stroke: "currentColor",
                "stroke-width": "1.8",
                "stroke-linecap": "round",
                "stroke-linejoin": "round",
                "aria-hidden": "true"
              })
              .children(
                h.circle.attrs({ cx: "5", cy: "12", r: "1.4" }),
                h.circle.attrs({ cx: "12", cy: "12", r: "1.4" }),
                h.circle.attrs({ cx: "19", cy: "12", r: "1.4" })
              )
          )
      )
    )
}

export interface ZeratulComposerOptions<Msg> {
  readonly draft: string
  readonly isStreaming: boolean
  readonly disabled?: boolean | undefined
  readonly canSend?: boolean | undefined
  readonly textareaId?: string | undefined
  readonly voiceSnapshot?: VoiceDictationViewSnapshot | undefined
  readonly onInput: (value: string, cursorOffset: number) => Msg
  readonly onKeyDown?:
    | ((ev: { readonly key: string; readonly shift: boolean; readonly composing: boolean }) => Msg | undefined)
    | undefined
  readonly onSend: Msg
  readonly onStop: Msg
  readonly onMicPointerDown?: ((clientX: number) => Msg) | undefined
  readonly onMicPointerMove?: ((clientX: number) => Msg) | undefined
  readonly onMicPointerUp?: Msg | undefined
  readonly onMicClick?: Msg | undefined
  readonly onFinishDictation?: Msg | undefined
  readonly onCancelDictation?: Msg | undefined
  readonly onUndoDictation?: Msg | undefined
}

function quantizeWaveformLevel(q8: number): string {
  const clamped = Math.max(0, Math.min(255, Math.round(q8)))
  return String(Math.min(8, Math.floor((clamped * 9) / 256)))
}

/**
 * Single-row uncontrolled DOM composer for Zeratul Mode:
 * morphs in-place into the Active Dictation Bar while keeping `<textarea id="pm-composer-input">`
 * and the mic pointer-capture host mounted so uncontrolled text, IME state, cursor selection,
 * and hold/slide/tap gestures survive without DOM resets.
 */
export function renderZeratulComposer<Msg>(h: Html.H<Msg>, opts: ZeratulComposerOptions<Msg>) {
  const textareaId = opts.textareaId ?? "pm-composer-input"
  const hasDraft = Boolean(opts.canSend ?? opts.draft.trim().length > 0)
  const isSendDisabled = Boolean(!hasDraft || opts.disabled)
  const voiceSnap = opts.voiceSnapshot
  const dictationState = voiceSnap?.dictationState ?? "idle"
  const isDictating =
    dictationState === "opening" ||
    dictationState === "listening" ||
    dictationState === "transcribing"
  const isTranscribing = dictationState === "transcribing"
  const bars =
    voiceSnap?.barsQ8 && voiceSnap.barsQ8.length === 16
      ? voiceSnap.barsQ8
      : ZERO_WAVEFORM_BARS_Q8
  const timerLabel = isTranscribing
    ? "Transcribing…"
    : formatDictationTimerMmSs(voiceSnap?.elapsedMs ?? 0)
  const previewLabel =
    voiceSnap && voiceSnap.partialText.trim().length > 0
      ? voiceSnap.partialText.trim()
      : voiceSnap?.pointerHeld && !isTranscribing
        ? "Slide left to cancel"
        : undefined
  const showPillRow = Boolean(voiceSnap?.transientPill || voiceSnap?.canUndo)

  const micGestureSlot = h.div
    .key("zeratul-mic-gesture-slot")
    .class("pm-zmode-mic-slot")
    .on(
      "pointerdown",
      ({ x }) =>
        !isDictating && !opts.disabled && opts.onMicPointerDown
          ? opts.onMicPointerDown(x)
          : undefined,
      { capturePointer: true }
    )
    .on("pointermove", ({ x }) =>
      isDictating && opts.onMicPointerMove ? opts.onMicPointerMove(x) : undefined
    )
    .on("pointerup", () => (isDictating ? opts.onMicPointerUp : undefined))
    .on("pointercancel", () => (isDictating ? opts.onCancelDictation : undefined))

  return h.div
    .class("pm-zmode-composer-dock")
    .attrs({ "data-testid": "composer-dock" })
    .children(
      showPillRow
        ? h.div
            .class("pm-zmode-pill-row")
            .attrs({ "data-testid": "zeratul-dictation-pill-row" })
            .children(
              voiceSnap?.transientPill
                ? h.span
                    .class("pm-zmode-status-pill")
                    .attrs({
                      role: "status",
                      "data-testid": "zeratul-dictation-status"
                    })
                    .children(voiceSnap.transientPill.text)
                : null,
              voiceSnap?.canUndo && opts.onUndoDictation
                ? h.button
                    .class("pm-zmode-undo-pill")
                    .attrs({
                      type: "button",
                      "data-testid": "zeratul-dictation-undo",
                      "data-variant": "ghost"
                    })
                    .on("click", opts.onUndoDictation)
                    .children("Undo")
                : null
            )
        : null,
      h.div
        .key("zeratul-composer-bar")
        .class(isDictating ? "pm-zmode-dictation-bar" : "pm-zmode-composer")
        .attrs(
          isDictating
            ? {
                "data-testid": "zeratul-dictation-bar",
                "data-dictation-state": dictationState,
                "data-dictation-mode": voiceSnap?.dictationMode ?? "hold"
              }
            : {
                "data-testid": "zeratul-composer",
                "data-streaming": opts.isStreaming ? "true" : "false"
              }
        )
        .children(
          h.textarea
            .key(textareaId)
            .class(
              isDictating
                ? "pm-zmode-textarea pm-zmode-textarea-hidden"
                : "pm-zmode-textarea"
            )
            .attrs({
              id: textareaId,
              rows: "1",
              placeholder: "Ask or hold mic…",
              "aria-label": "Message composer",
              "aria-hidden": isDictating ? "true" : undefined,
              tabindex: isDictating ? "-1" : undefined,
              "aria-disabled": opts.disabled ? "true" : undefined,
              "data-testid": "composer-input"
            })
            .prop("disabled", Boolean(opts.disabled))
            .on("input", (payload) => {
              const value = payload.value
              let cursor = value.length
              let liveDomTextarea = false
              if (typeof document !== "undefined") {
                const el = document.getElementById(textareaId) as HTMLTextAreaElement | null
                if (el) {
                  liveDomTextarea = true
                  if (el.style) {
                    el.style.height = `${computeComposerTextareaHeightPx(value, 36, 132, 20)}px`
                  }
                  if (typeof el.selectionStart === "number") {
                    cursor = el.selectionStart
                  }
                }
              }
              const prevHasDraft = opts.draft.trim().length > 0
              const nextHasDraft = value.trim().length > 0
              if (!liveDomTextarea || prevHasDraft !== nextHasDraft || voiceSnap?.canUndo) {
                return opts.onInput(value, cursor)
              }
              return undefined
            })
            .on(
              "keydown",
              (ev) => (opts.onKeyDown ? opts.onKeyDown(ev) : undefined),
              { preventDefault: true }
            ),
          isDictating
            ? h.button
                .class("pm-zmode-action-btn")
                .attrs({
                  type: "button",
                  "aria-label": "Cancel",
                  "data-testid": "zeratul-dictation-cancel",
                  "data-variant": "ghost"
                })
                .on("click", () => opts.onCancelDictation)
                .children(Icon(h, { name: "x", size: 16 }))
            : null,
          isDictating
            ? h.div.class("pm-zmode-dictation-center").children(
                h.div.class("pm-zmode-dictation-top").children(
                  h.div
                    .class("pm-zmode-waveform")
                    .attrs({
                      "aria-hidden": "true",
                      "data-testid": "zeratul-dictation-waveform"
                    })
                    .children(
                      ...bars.map((barVal, idx) =>
                        h.span
                          .key(`wf-${idx}`)
                          .class("pm-zmode-waveform-bar")
                          .attrs({
                            "data-level": quantizeWaveformLevel(barVal),
                            "data-q8": String(Math.max(0, Math.min(255, Math.round(barVal))))
                          })
                      )
                    ),
                  h.span
                    .class("pm-zmode-dictation-timer")
                    .attrs({ "data-testid": "zeratul-dictation-timer" })
                    .children(timerLabel)
                ),
                previewLabel
                  ? h.span
                      .class("pm-zmode-dictation-preview")
                      .attrs({ "data-testid": "zeratul-dictation-preview" })
                      .children(previewLabel)
                  : null
              )
            : null,
          isDictating
            ? micGestureSlot.children(
                h.button
                  .class(
                    isTranscribing
                      ? "pm-zmode-action-btn is-disabled"
                      : "pm-zmode-action-btn is-solid"
                  )
                  .attrs({
                    type: "button",
                    "aria-label": "Done",
                    "aria-disabled": isTranscribing ? "true" : undefined,
                    "data-testid": "zeratul-dictation-done",
                    "data-variant": isTranscribing ? "ghost" : "solid"
                  })
                  .prop("disabled", isTranscribing)
                  .on("click", () => (!isTranscribing ? opts.onFinishDictation : undefined))
                  .children(Icon(h, { name: "check", size: 16 }))
              )
            : opts.isStreaming
              ? h.button
                  .class("pm-zmode-action-btn is-solid")
                  .attrs({
                    type: "button",
                    "aria-label": "Stop",
                    "data-testid": "zeratul-composer-action",
                    "data-variant": "solid"
                  })
                  .on("click", opts.onStop)
                  .children("■")
              : hasDraft
                ? h.div.class("pm-zmode-composer-actions").children(
                    micGestureSlot.children(
                      h.button
                        .class("pm-zmode-mic-inline-btn")
                        .attrs({
                          type: "button",
                          "aria-label": "Dictate",
                          "aria-disabled": opts.disabled ? "true" : undefined,
                          "data-testid": "zeratul-composer-mic-inline",
                          "data-variant": "ghost"
                        })
                        .prop("disabled", Boolean(opts.disabled))
                        .on("click", () => (!opts.disabled ? opts.onMicClick : undefined))
                        .children(Icon(h, { name: "mic", size: 16 }))
                    ),
                    h.button
                      .class(
                        isSendDisabled
                          ? "pm-zmode-action-btn is-disabled"
                          : "pm-zmode-action-btn is-solid"
                      )
                      .attrs({
                        type: "button",
                        "aria-label": "Send",
                        "aria-disabled": isSendDisabled ? "true" : undefined,
                        "data-testid": "zeratul-composer-action",
                        "data-variant": isSendDisabled ? "ghost" : "solid"
                      })
                      .prop("disabled", isSendDisabled)
                      .on("click", opts.onSend)
                      .children("↑")
                  )
                : micGestureSlot.children(
                    h.button
                      .class(
                        opts.disabled
                          ? "pm-zmode-action-btn is-disabled"
                          : "pm-zmode-action-btn"
                      )
                      .attrs({
                        type: "button",
                        "aria-label": "Dictate",
                        "aria-disabled": opts.disabled ? "true" : undefined,
                        "data-testid": "zeratul-composer-mic",
                        "data-variant": "ghost"
                      })
                      .prop("disabled", Boolean(opts.disabled))
                      .on("click", () => (!opts.disabled ? opts.onMicClick : undefined))
                      .children(Icon(h, { name: "mic", size: 16 }))
                  )
        )
    )
}

export interface ZeratulMenuDrawerOptions<Msg> {
  readonly open: boolean
  readonly uiMode?: MobileUiMode | undefined
  readonly activeSessionId?: string | undefined
  readonly recentChats: ReadonlyArray<ZeratulRecentChatRow>
  readonly host?: PairedHostSummary | undefined
  readonly otaStatus?: MobileOtaStatus | undefined
  readonly otaChecking: boolean
  readonly otaApplying: boolean
  readonly voiceSettings?: PersistedVoiceSettings | undefined
  readonly voiceStatus?: MobileVoiceStatus | undefined
  readonly onClose: Msg
  readonly onOpenChat: (hostId: string, sessionId: string) => Msg
  readonly onReconnect: (hostId: string) => Msg
  readonly onPairNewMac: Msg
  readonly onUnpair: (hostId: string) => Msg
  readonly onCheckOta: Msg
  readonly onApplyOta: Msg
  readonly onOpenVoice?: Msg | undefined
}

export function renderZeratulMenuDrawer<Msg>(h: Html.H<Msg>, opts: ZeratulMenuDrawerOptions<Msg>) {
  const chats = selectZeratulRecentChats(opts.recentChats, 10)
  const otaHasStaged =
    opts.otaStatus !== undefined && opts.otaStatus.stagedGeneration > opts.otaStatus.activeGeneration
  const displayGen = opts.otaStatus
    ? Math.max(opts.otaStatus.activeGeneration, opts.otaStatus.embeddedGeneration, 1)
    : 1
  const updateSummary = otaHasStaged
    ? `gen ${opts.otaStatus!.stagedGeneration} · Update ready`
    : opts.otaChecking
      ? `gen ${displayGen} · Checking…`
      : `gen ${displayGen} · Up to date`

  return Drawer(h, {
    key: "zeratul-menu-drawer",
    open: opts.open,
    onClose: opts.onClose,
    title: "Zeratul",
    swipeDirection: "down",
    className: "pm-diff-drawer",
    testId: "zeratul-menu-drawer",
    children: h.div.class("pm-zmode-drawer-stack").children(
      // 1. Voice settings launcher row
      opts.onOpenVoice
        ? h.button
            .class("pm-zmode-voice-menu-row")
            .attrs({
              type: "button",
              "data-testid": "zeratul-menu-voice",
              "data-variant": "ghost"
            })
            .on("click", opts.onOpenVoice)
            .children(
              h.span.class("pm-zmode-voice-menu-primary").children("Voice"),
              h.span
                .class("pm-zmode-voice-menu-tag")
                .children(
                  formatVoiceActivePackShortTag(
                    opts.voiceSettings ?? DEFAULT_VOICE_SETTINGS,
                    opts.voiceStatus
                  )
                )
            )
        : null,
      // 2. Recent chats (flat list, max 10 items, title + relative time, bounded scroll)
      chats.length > 0
        ? h.div
            .class("pm-zmode-drawer-section")
            .attrs({ "data-testid": "zeratul-recent-chats" })
            .children(
              h.div.class("pm-zmode-section-label").children("Recent chats"),
              h.div.class("pm-zmode-recent-list").children(
                RowList(h, {
                  label: "Recent chats",
                  dividers: true,
                  children: chats.map((chat) =>
                    Row(h, {
                      key: `zchat-${chat.hostId}-${chat.sessionId}`,
                      size: "settings",
                      selected: chat.sessionId === opts.activeSessionId,
                      pair: {
                        primary: chat.title || "Zeratul",
                        muted: formatZeratulRelativeTime(chat.updatedAt, chat.updatedAtMs)
                      },
                      onSelect: opts.onOpenChat(chat.hostId, chat.sessionId),
                      mainTestId: `zeratul-recent-chat-${chat.sessionId}`
                    })
                  )
                })
              )
            )
        : null,
      // 3. Host: name + latency + Reconnect / Pair new Mac / Unpair
      opts.host
        ? h.div
            .class("pm-zmode-drawer-section")
            .attrs({ "data-testid": "zeratul-host-section" })
            .children(
              h.div.class("pm-zmode-section-label").children("Host"),
              h.div.class("pm-zmode-host-row").children(
                RingGlyph(h, {
                  state:
                    opts.host.reachability === "reconnecting"
                      ? "working"
                      : "semantic",
                  tone:
                    opts.host.reachability === "connected"
                      ? "ok"
                      : opts.host.reachability === "auth_expired"
                        ? "warn"
                        : "alert",
                  size: 10,
                  decorative: true
                }),
                h.span.class("pm-zmode-host-label").children(formatZeratulHostStatus(opts.host))
              ),
              h.div.class("pm-zmode-host-actions").children(
                ArcadeButton(h, {
                  preset: "hud",
                  size: "sm",
                  onClick: opts.onReconnect(opts.host.hostId),
                  testId: "zeratul-reconnect-btn",
                  attrs: { "data-variant": "ghost" },
                  text: "Reconnect"
                }),
                ArcadeButton(h, {
                  preset: "hud",
                  size: "sm",
                  onClick: opts.onPairNewMac,
                  testId: "zeratul-pair-new-btn",
                  attrs: { "data-variant": "ghost" },
                  text: "Pair new Mac"
                }),
                ArcadeButton(h, {
                  preset: "hud",
                  size: "sm",
                  onClick: opts.onUnpair(opts.host.hostId),
                  testId: "zeratul-unpair-btn",
                  attrs: { "data-variant": "ghost" },
                  text: "Unpair"
                })
              )
            )
        : null,
      // 4. Update status: compact one-liner
      h.div
        .class("pm-zmode-ota-row")
        .attrs({ "data-testid": "zeratul-ota-row" })
        .children(
          InlinePair(h, {
            primary: "Updates",
            muted: updateSummary
          }),
          ArcadeButton(h, {
            preset: "hud",
            size: "sm",
            loading: otaHasStaged ? opts.otaApplying : opts.otaChecking,
            onClick: otaHasStaged ? opts.onApplyOta : opts.onCheckOta,
            testId: "zeratul-ota-btn",
            attrs: { "data-variant": "ghost" },
            text: otaHasStaged ? "Reload" : "Check"
          })
        )
    )
  })
}

export interface ZeratulVoiceSheetOptions<Msg> {
  readonly open: boolean
  readonly settings: PersistedVoiceSettings
  readonly voiceStatus?: MobileVoiceStatus | undefined
  readonly preparingModelId?: string | undefined
  readonly prepareProgressPct?: number | undefined
  readonly canRecoverRemoteOnDevice?: boolean | undefined
  readonly onClose: Msg
  readonly onSelectModel: (modelId: string) => Msg
  readonly onPrepareModel: (modelId: string, allowCellular?: boolean) => Msg
  readonly onRecoverRemoteOnDevice?: Msg | undefined
  readonly onSelectLanguage: (language: VoiceLanguageCode) => Msg
  readonly onSelectStyle: (style: MobileVoiceStyle) => Msg
  readonly onToggleSendOnRelease: Msg
}

const VOICE_DOWNLOAD_ROWS: ReadonlyArray<{
  readonly modelId: string
  readonly name: string
  readonly size: string
}> = [
  { modelId: VOICE_MODEL_PARAKEET_110M_ID, name: "Parakeet 110M", size: "117 MB" },
  { modelId: VOICE_MODEL_PARAKEET_06B_V3_ID, name: "Parakeet 0.6B", size: "639 MB" },
  { modelId: VOICE_MODEL_NEMOTRON_STREAMING_ID, name: "Nemotron Stream", size: "628 MB" },
  { modelId: VOICE_MODEL_WHISPER_TINY_ID, name: "Whisper Tiny", size: "31 MB" },
  { modelId: VOICE_MODEL_WHISPER_BASE_ID, name: "Whisper Base", size: "57 MB" },
  { modelId: VOICE_MODEL_WHISPER_SMALL_ID, name: "Whisper Small", size: "181 MB" }
]

const VOICE_LANGUAGE_OPTIONS: ReadonlyArray<{
  readonly code: VoiceLanguageCode
  readonly name: string
}> = [
  { code: "auto", name: "Auto" },
  { code: "en", name: "English" },
  { code: "es", name: "Spanish" },
  { code: "de", name: "German" },
  { code: "fr", name: "French" },
  { code: "ja", name: "Japanese" },
  { code: "zh", name: "Chinese" }
]

const VOICE_STYLE_OPTIONS: ReadonlyArray<{
  readonly style: MobileVoiceStyle
  readonly name: string
}> = [
  { style: "code", name: "Code" },
  { style: "prose", name: "Prose" },
  { style: "verbatim", name: "Verbatim" }
]

function findPackSummary(
  status: MobileVoiceStatus | undefined,
  modelId: string
): MobileVoiceModelPackSummary | undefined {
  return Array.isArray(status?.models)
    ? status.models.find((m) => m.modelId === modelId)
    : undefined
}

export function renderZeratulVoiceSheet<Msg>(
  h: Html.H<Msg>,
  opts: ZeratulVoiceSheetOptions<Msg>
) {
  const autoSelected = opts.settings.modelId === VOICE_MODEL_AUTO_ID
  const autoBadge =
    opts.voiceStatus?.appleSpeechOnDeviceAvailable === false ? "Ready" : "On-device"
  const downgradeRec =
    (opts.voiceStatus as { readonly modelChoiceDowngradeRecommended?: boolean } | undefined)
      ?.modelChoiceDowngradeRecommended === true
  const meteredNet =
    (opts.voiceStatus as { readonly meteredNetwork?: boolean } | undefined)?.meteredNetwork === true

  return Drawer(h, {
    key: "zeratul-voice-sheet",
    open: opts.open,
    onClose: opts.onClose,
    title: "Voice",
    swipeDirection: "down",
    className: "pm-diff-drawer",
    testId: "zeratul-voice-sheet",
    children: h.div.class("pm-zmode-drawer-stack").children(
      downgradeRec
        ? h.button
            .class("pm-zmode-voice-pack-dl")
            .attrs({
              type: "button",
              "data-testid": "zeratul-voice-downgrade-110m",
              "data-variant": "ghost"
            })
            .on("click", opts.onPrepareModel(VOICE_MODEL_PARAKEET_110M_ID, false))
            .children("Switch to Parakeet 110M")
        : null,
      meteredNet
        ? h.button
            .class("pm-zmode-voice-pack-dl")
            .attrs({
              type: "button",
              "data-testid": "zeratul-voice-allow-cellular",
              "data-variant": "ghost"
            })
            .on(
              "click",
              opts.onPrepareModel(
                opts.settings.modelId === VOICE_MODEL_AUTO_ID
                  ? VOICE_MODEL_PARAKEET_110M_ID
                  : opts.settings.modelId,
                true
              )
            )
            .children("Use mobile data")
        : null,
      opts.canRecoverRemoteOnDevice && opts.onRecoverRemoteOnDevice !== undefined
        ? h.button
            .class("pm-zmode-voice-pack-dl")
            .attrs({
              type: "button",
              "data-testid": "zeratul-voice-recover-on-device",
              "data-variant": "ghost"
            })
            .on("click", opts.onRecoverRemoteOnDevice)
            .children("Transcribe on device")
        : null,
      h.div.class("pm-zmode-drawer-section").children(
        h.div.class("pm-zmode-section-label").children("Model"),
        h.div.class("pm-zmode-voice-pack-list").children(
          h.button
            .class(
              autoSelected
                ? "pm-zmode-voice-pack-row is-selected"
                : "pm-zmode-voice-pack-row"
            )
            .attrs({
              type: "button",
              "aria-pressed": autoSelected ? "true" : "false",
              "data-testid": "zeratul-voice-model-auto",
              "data-variant": "ghost"
            })
            .on("click", opts.onSelectModel(VOICE_MODEL_AUTO_ID))
            .children(
              h.span.class("pm-zmode-voice-pack-name").children("Auto"),
              h.span.class("pm-zmode-voice-pack-tag").children(autoBadge)
            ),
          ...VOICE_DOWNLOAD_ROWS.map((row) => {
            const pack = findPackSummary(opts.voiceStatus, row.modelId)
            const isReady = pack?.state === "ready"
            const isPreparing =
              opts.preparingModelId === row.modelId ||
              pack?.state === "downloading" ||
              pack?.state === "verifying" ||
              pack?.state === "loading"
            const pct =
              opts.preparingModelId === row.modelId && opts.prepareProgressPct !== undefined
                ? opts.prepareProgressPct
                : pack && pack.sizeBytes > 0
                  ? Math.round((pack.downloadedBytes / pack.sizeBytes) * 100)
                  : 0
            const isSelected = opts.settings.modelId === row.modelId

            return h.div
              .key(row.modelId)
              .class(
                isSelected
                  ? "pm-zmode-voice-pack-item is-selected"
                  : "pm-zmode-voice-pack-item"
              )
              .children(
                h.button
                  .class("pm-zmode-voice-pack-main")
                  .attrs({
                    type: "button",
                    "aria-pressed": isSelected ? "true" : "false",
                    "data-testid": `zeratul-voice-model-${row.modelId}`,
                    "data-variant": "ghost"
                  })
                  .on(
                    "click",
                    isReady
                      ? opts.onSelectModel(row.modelId)
                      : opts.onPrepareModel(row.modelId, false)
                  )
                  .children(
                    h.span.class("pm-zmode-voice-pack-name").children(row.name),
                    h.span.class("pm-zmode-voice-pack-size").children(row.size)
                  ),
                isReady
                  ? h.span
                      .class("pm-zmode-voice-pack-tag")
                      .attrs({ "data-testid": `zeratul-voice-ready-${row.modelId}` })
                      .children("Ready")
                  : isPreparing
                    ? h.span
                        .class("pm-zmode-voice-pack-tag")
                        .attrs({ "data-testid": `zeratul-voice-progress-${row.modelId}` })
                        .children(`${pct}%`)
                    : h.button
                        .class("pm-zmode-voice-pack-dl")
                        .attrs({
                          type: "button",
                          "data-testid": `zeratul-voice-download-${row.modelId}`,
                          "data-variant": "ghost"
                        })
                        .on("click", opts.onPrepareModel(row.modelId, false))
                        .children("Download")
              )
          })
        )
      ),
      h.div.class("pm-zmode-voice-field-row").children(
        h.label
          .class("pm-zmode-voice-field-label")
          .attrs({ for: "pm-zeratul-voice-lang" })
          .children("Language"),
        h.select
          .class("pm-zmode-select")
          .attrs({
            id: "pm-zeratul-voice-lang",
            "aria-label": "Language",
            "data-testid": "zeratul-voice-language"
          })
          .value(opts.settings.language)
          .on("change", ({ value }) => opts.onSelectLanguage(value as VoiceLanguageCode))
          .children(
            ...VOICE_LANGUAGE_OPTIONS.map((opt) =>
              h.option
                .key(opt.code)
                .attrs({ value: opt.code })
                .children(opt.name)
            )
          )
      ),
      h.div.class("pm-zmode-drawer-section").children(
        h.div.class("pm-zmode-section-label").children("Style"),
        h.div
          .class("pm-zmode-segmented pm-zmode-segmented-3")
          .attrs({
            role: "group",
            "aria-label": "Style",
            "data-testid": "zeratul-voice-style"
          })
          .children(
            ...VOICE_STYLE_OPTIONS.map((item) => {
              const active = opts.settings.style === item.style
              return h.button
                .key(item.style)
                .class(active ? "pm-zmode-seg-btn is-active" : "pm-zmode-seg-btn")
                .attrs({
                  type: "button",
                  "aria-pressed": active ? "true" : "false",
                  "data-active": active ? "true" : "false",
                  "data-testid": `zeratul-voice-style-${item.style}`,
                  "data-variant": "ghost"
                })
                .on("click", opts.onSelectStyle(item.style))
                .children(item.name)
            })
          )
      ),
      h.div.class("pm-zmode-voice-field-row").children(
        h.span.class("pm-zmode-voice-field-label").children("Send on release"),
        h.button
          .class(
            opts.settings.sendOnRelease
              ? "pm-zmode-switch is-checked"
              : "pm-zmode-switch"
          )
          .attrs({
            type: "button",
            role: "switch",
            "aria-label": "Send on release",
            "aria-checked": opts.settings.sendOnRelease ? "true" : "false",
            "data-testid": "zeratul-voice-send-on-release",
            "data-variant": "ghost"
          })
          .on("click", opts.onToggleSendOnRelease)
          .children(h.span.class("pm-zmode-switch-thumb"))
      )
    )
  })
}
