import type { CommandDescriptor } from "../contracts/command.ts"

export type TuiVoiceActivityMode = "idle" | "recording" | "muted" | "speaking"

export interface TuiVoiceSessionState {
  readonly sessionId: string
  readonly active: boolean
  readonly muted: boolean
  readonly speaking: boolean
  readonly mode: TuiVoiceActivityMode
  readonly voicePreset: string
  readonly startedAtMs: number | null
  readonly updatedAtMs: number
}

export const VOICE_USAGE = "Usage: /voice [status|start|mute|unmute|stop]" as const

export const VOICE_COMMAND_DESCRIPTOR: CommandDescriptor = {
  name: "voice",
  kind: "local",
  description: "Control full-duplex voice mode (status, start, mute, unmute, stop)",
  argumentHint: "[status|start|mute|unmute|stop]",
  submitImmediately: true
}

/**
 * Format compact live TUI voice indicator badge (`● REC` / `◌ MUTE` / `◉ TTS`).
 * Returns `""` when no voice session is active.
 */
export function formatTuiVoiceIndicator(
  state: Pick<TuiVoiceSessionState, "active" | "muted" | "speaking" | "mode"> | undefined
): string {
  if (!state || !state.active) return ""
  if (state.speaking || state.mode === "speaking") return "◉ TTS"
  if (state.muted || state.mode === "muted") return "◌ MUTE"
  return "● REC"
}

export function formatTuiVoiceStatusReport(state: TuiVoiceSessionState): string {
  const badge = formatTuiVoiceIndicator(state)
  return [
    `Voice Mode:   ${state.active ? `ACTIVE (${badge})` : "OFF"}`,
    `Session:      ${state.sessionId}`,
    `Voice Preset: ${state.voicePreset}`,
    `State:        ${state.mode}`,
    VOICE_USAGE
  ].join("\n")
}

export class TuiVoiceControllerRegistry {
  private readonly sessions = new Map<string, TuiVoiceSessionState>()
  private activeSessionId: string | null = null
  private readonly listeners = new Set<(state: TuiVoiceSessionState) => void>()

  onChange(listener: (state: TuiVoiceSessionState) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getState(sessionId = "default"): TuiVoiceSessionState {
    const existing = this.sessions.get(sessionId)
    if (existing) return existing
    return {
      sessionId,
      active: false,
      muted: false,
      speaking: false,
      mode: "idle",
      voicePreset: "Sarah",
      startedAtMs: null,
      updatedAtMs: 0
    }
  }

  getActiveState(): TuiVoiceSessionState | undefined {
    if (!this.activeSessionId) return undefined
    const current = this.sessions.get(this.activeSessionId)
    return current?.active ? current : undefined
  }

  start(sessionId = "default", voicePreset?: string, nowMs: number = Date.now()): TuiVoiceSessionState {
    const prev = this.getState(sessionId)
    const next: TuiVoiceSessionState = {
      sessionId,
      active: true,
      muted: false,
      speaking: false,
      mode: "recording",
      voicePreset: voicePreset?.trim() || prev.voicePreset || "Sarah",
      startedAtMs: prev.active && prev.startedAtMs !== null ? prev.startedAtMs : nowMs,
      updatedAtMs: nowMs
    }
    this.activeSessionId = sessionId
    return this.commit(next)
  }

  mute(sessionId = "default", nowMs: number = Date.now()): TuiVoiceSessionState {
    const prev = this.getState(sessionId)
    if (!prev.active) return prev
    return this.commit({
      ...prev,
      muted: true,
      speaking: false,
      mode: "muted",
      updatedAtMs: nowMs
    })
  }

  unmute(sessionId = "default", nowMs: number = Date.now()): TuiVoiceSessionState {
    const prev = this.getState(sessionId)
    if (!prev.active) return prev
    return this.commit({
      ...prev,
      muted: false,
      mode: prev.speaking ? "speaking" : "recording",
      updatedAtMs: nowMs
    })
  }

  setSpeaking(sessionId = "default", speaking: boolean, nowMs: number = Date.now()): TuiVoiceSessionState {
    const prev = this.getState(sessionId)
    if (!prev.active) return prev
    return this.commit({
      ...prev,
      speaking,
      mode: speaking ? "speaking" : prev.muted ? "muted" : "recording",
      updatedAtMs: nowMs
    })
  }

  stop(sessionId = "default", nowMs: number = Date.now()): TuiVoiceSessionState {
    const prev = this.getState(sessionId)
    const next: TuiVoiceSessionState = {
      ...prev,
      active: false,
      muted: false,
      speaking: false,
      mode: "idle",
      startedAtMs: null,
      updatedAtMs: nowMs
    }
    if (this.activeSessionId === sessionId) {
      this.activeSessionId = null
    }
    return this.commit(next)
  }

  resetAll(): void {
    this.sessions.clear()
    this.activeSessionId = null
  }

  private commit(next: TuiVoiceSessionState): TuiVoiceSessionState {
    this.sessions.set(next.sessionId, next)
    for (const listener of this.listeners) {
      listener(next)
    }
    return next
  }
}

export const defaultTuiVoiceRegistry = new TuiVoiceControllerRegistry()

export function executeVoiceSlashCommand(
  args: string,
  options: {
    readonly sessionId?: string | undefined
    readonly registry?: TuiVoiceControllerRegistry | undefined
    readonly nowMs?: number | undefined
  } = {}
): { readonly text: string; readonly state: TuiVoiceSessionState } {
  const registry = options.registry ?? defaultTuiVoiceRegistry
  const sessionId = options.sessionId?.trim() || "default"
  const tokens = args.trim().split(/\s+/).filter((t) => t.length > 0)
  const sub = (tokens[0] ?? "status").toLowerCase()

  if (sub === "status") {
    const state = registry.getState(sessionId)
    return { text: formatTuiVoiceStatusReport(state), state }
  }
  if (sub === "start" || sub === "on") {
    const presetArg = tokens[1]
    const state = registry.start(sessionId, presetArg, options.nowMs)
    return {
      text: `Full-duplex voice session started (${formatTuiVoiceIndicator(state)}).\n${formatTuiVoiceStatusReport(state)}`,
      state
    }
  }
  if (sub === "mute") {
    const current = registry.getState(sessionId)
    if (!current.active) {
      return {
        text: `Voice mode is OFF (start with /voice start).\n${VOICE_USAGE}`,
        state: current
      }
    }
    const state = registry.mute(sessionId, options.nowMs)
    return {
      text: `Microphone muted (${formatTuiVoiceIndicator(state)}).\n${formatTuiVoiceStatusReport(state)}`,
      state
    }
  }
  if (sub === "unmute") {
    const current = registry.getState(sessionId)
    if (!current.active) {
      return {
        text: `Voice mode is OFF (start with /voice start).\n${VOICE_USAGE}`,
        state: current
      }
    }
    const state = registry.unmute(sessionId, options.nowMs)
    return {
      text: `Microphone unmuted (${formatTuiVoiceIndicator(state)}).\n${formatTuiVoiceStatusReport(state)}`,
      state
    }
  }
  if (sub === "stop" || sub === "off") {
    const state = registry.stop(sessionId, options.nowMs)
    return {
      text: `Full-duplex voice session stopped.\n${formatTuiVoiceStatusReport(state)}`,
      state
    }
  }
  const state = registry.getState(sessionId)
  return { text: VOICE_USAGE, state }
}
