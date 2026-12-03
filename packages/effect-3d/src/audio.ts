/**
 * 4-bus Spatial Web Audio layer (`music`, `sfx`, `ambient`, `voice`) with
 * provenance-enforced **Streamer Safe Mode** and `HeadlessAudioLayer` for CI tests.
 *
 * All built-in synthesized Mars ambient music & SFX are procedurally generated
 * in-house via Web Audio oscillators/filters — 100% copyright-safe & Content-ID free.
 */

import { Context, Effect, Layer, Schema } from "effect"

export const AUDIO_BUSES = ["music", "sfx", "ambient", "voice"] as const
export const AudioBusSchema = Schema.Literals(AUDIO_BUSES)
export type AudioBus = typeof AudioBusSchema.Type

export const SOUND_PROVENANCE = [
  "openagents-owned",
  "procedural-synth",
  "mod-unverified"
] as const
export const SoundProvenanceSchema = Schema.Literals(SOUND_PROVENANCE)
export type SoundProvenance = typeof SoundProvenanceSchema.Type

export const BUILTIN_SYNTH_CUES = [
  "place",
  "break",
  "jump",
  "chest_open",
  "chest_take",
  "supply_drop",
  "unlock_chime",
  "lock_alarm",
  "mod_toggle",
  "protected_buzz",
  "ambient_pulse"
] as const
export const BuiltinSynthCueSchema = Schema.Literals(BUILTIN_SYNTH_CUES)
export type BuiltinSynthCue = typeof BuiltinSynthCueSchema.Type

export const SoundEventSchema = Schema.Struct({
  cue: Schema.String,
  bus: AudioBusSchema,
  provenance: SoundProvenanceSchema,
  gain: Schema.optional(Schema.Number),
  pitch: Schema.optional(Schema.Number),
  position: Schema.optional(Schema.Tuple([Schema.Number, Schema.Number, Schema.Number]))
})
export type SoundEvent = typeof SoundEventSchema.Type

export interface AudioBusState {
  readonly volume: number
  readonly muted: boolean
}

export interface AudioEngineSnapshot {
  readonly backend: "web-audio" | "headless"
  readonly streamerSafeMode: boolean
  readonly ambientRunning: boolean
  readonly buses: Readonly<Record<AudioBus, AudioBusState>>
  readonly playedCount: number
  readonly blockedCount: number
}

export interface AudioPlayResult {
  readonly played: boolean
  readonly blockedReason?: "streamer-safe-mode" | "bus-muted" | "audio-unavailable" | undefined
}

export interface AudioEngineService {
  readonly play: (event: SoundEvent) => Effect.Effect<AudioPlayResult>
  readonly setBusVolume: (bus: AudioBus, volume: number) => Effect.Effect<void>
  readonly setBusMuted: (bus: AudioBus, muted: boolean) => Effect.Effect<void>
  readonly setStreamerSafeMode: (enabled: boolean) => Effect.Effect<void>
  readonly isStreamerSafeMode: () => boolean
  readonly startAmbientLoop: () => Effect.Effect<void>
  readonly stopAmbientLoop: () => Effect.Effect<void>
  readonly getSnapshot: () => AudioEngineSnapshot
  readonly getRecordedEvents: () => ReadonlyArray<{ readonly event: SoundEvent; readonly result: AudioPlayResult }>
}

export class AudioEngine extends Context.Service<AudioEngine, AudioEngineService>()(
  "@openagentsinc/effect-3d/AudioEngine"
) {}

const isProvenanceAllowedInStreamerSafeMode = (provenance: SoundProvenance): boolean =>
  provenance === "openagents-owned" || provenance === "procedural-synth"

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.7)

const createDefaultBuses = (): Record<AudioBus, { volume: number; muted: boolean }> => ({
  music: { volume: 0.45, muted: false },
  sfx: { volume: 0.75, muted: false },
  ambient: { volume: 0.35, muted: false },
  voice: { volume: 0.85, muted: false }
})

// ---- Headless Recording Audio Layer (Node / Vitest CI) ----

export interface HeadlessAudioOptions {
  readonly initialStreamerSafeMode?: boolean | undefined
}

export const createHeadlessAudioService = (
  options: HeadlessAudioOptions = {}
): AudioEngineService => {
  const buses = createDefaultBuses()
  let streamerSafeMode = options.initialStreamerSafeMode ?? true
  let ambientRunning = false
  let playedCount = 0
  let blockedCount = 0
  const recorded: Array<{ readonly event: SoundEvent; readonly result: AudioPlayResult }> = []

  return {
    play: (event) =>
      Effect.sync(() => {
        if (streamerSafeMode && !isProvenanceAllowedInStreamerSafeMode(event.provenance)) {
          blockedCount += 1
          const result: AudioPlayResult = { played: false, blockedReason: "streamer-safe-mode" }
          recorded.push({ event, result })
          return result
        }
        if (buses[event.bus].muted || buses[event.bus].volume <= 0) {
          blockedCount += 1
          const result: AudioPlayResult = { played: false, blockedReason: "bus-muted" }
          recorded.push({ event, result })
          return result
        }
        playedCount += 1
        const result: AudioPlayResult = { played: true }
        recorded.push({ event, result })
        return result
      }),
    setBusVolume: (bus, volume) =>
      Effect.sync(() => {
        buses[bus].volume = clamp01(volume)
      }),
    setBusMuted: (bus, muted) =>
      Effect.sync(() => {
        buses[bus].muted = muted
      }),
    setStreamerSafeMode: (enabled) =>
      Effect.sync(() => {
        streamerSafeMode = enabled
      }),
    isStreamerSafeMode: () => streamerSafeMode,
    startAmbientLoop: () =>
      Effect.sync(() => {
        ambientRunning = true
      }),
    stopAmbientLoop: () =>
      Effect.sync(() => {
        ambientRunning = false
      }),
    getSnapshot: () => ({
      backend: "headless",
      streamerSafeMode,
      ambientRunning,
      buses: {
        music: { ...buses.music },
        sfx: { ...buses.sfx },
        ambient: { ...buses.ambient },
        voice: { ...buses.voice }
      },
      playedCount,
      blockedCount
    }),
    getRecordedEvents: () => recorded.slice()
  }
}

export const HeadlessAudioLayer = (
  options?: HeadlessAudioOptions
): Layer.Layer<AudioEngine> =>
  Layer.succeed(AudioEngine, createHeadlessAudioService(options))

// ---- Browser 4-Bus Procedural Web Audio Layer ----

interface WebAudioGainLike {
  readonly gain: {
    value: number
    setValueAtTime: (value: number, time: number) => void
    exponentialRampToValueAtTime: (value: number, time: number) => void
    linearRampToValueAtTime: (value: number, time: number) => void
  }
  connect: (dest: unknown) => void
}

interface WebAudioOscLike {
  type: "sine" | "triangle" | "sawtooth" | "square"
  readonly frequency: {
    value: number
    setValueAtTime: (value: number, time: number) => void
    exponentialRampToValueAtTime: (value: number, time: number) => void
  }
  connect: (dest: unknown) => void
  start: (time?: number) => void
  stop: (time?: number) => void
}

interface WebAudioContextLike {
  readonly state: string
  readonly currentTime: number
  readonly destination: unknown
  resume?: () => Promise<void>
  createGain: () => WebAudioGainLike
  createOscillator: () => WebAudioOscLike
}

export interface WebAudioOptions {
  readonly initialStreamerSafeMode?: boolean | undefined
}

export const createWebAudioService = (
  options: WebAudioOptions = {}
): AudioEngineService => {
  const buses = createDefaultBuses()
  let streamerSafeMode = options.initialStreamerSafeMode ?? true
  let ambientRunning = false
  let ambientTimer: ReturnType<typeof setInterval> | null = null
  let ambientStep = 0
  let playedCount = 0
  let blockedCount = 0
  const recorded: Array<{ readonly event: SoundEvent; readonly result: AudioPlayResult }> = []

  let ctx: WebAudioContextLike | null = null
  let busGains: Record<AudioBus, WebAudioGainLike> | null = null

  const ensureContext = (): WebAudioContextLike | null => {
    if (ctx) {
      if (ctx.state === "suspended" && ctx.resume) {
        void ctx.resume().catch(() => undefined)
      }
      return ctx
    }
    const g = globalThis as unknown as {
      AudioContext?: new () => WebAudioContextLike
      webkitAudioContext?: new () => WebAudioContextLike
    }
    const Ctor = g.AudioContext ?? g.webkitAudioContext
    if (!Ctor) return null
    try {
      ctx = new Ctor()
      const master = ctx.createGain()
      master.gain.value = 0.85
      master.connect(ctx.destination)
      busGains = {
        music: ctx.createGain(),
        sfx: ctx.createGain(),
        ambient: ctx.createGain(),
        voice: ctx.createGain()
      }
      for (const bus of AUDIO_BUSES) {
        busGains[bus].gain.value = buses[bus].muted ? 0 : buses[bus].volume
        busGains[bus].connect(master)
      }
      return ctx
    } catch {
      return null
    }
  }

  const syncBusGain = (bus: AudioBus) => {
    if (!busGains) return
    busGains[bus].gain.value = buses[bus].muted ? 0 : buses[bus].volume
  }

  const playTone = (
    audioCtx: WebAudioContextLike,
    target: WebAudioGainLike,
    wave: "sine" | "triangle" | "sawtooth" | "square",
    freqStart: number,
    freqEnd: number,
    durationSec: number,
    peakGain: number,
    delaySec = 0
  ) => {
    const now = audioCtx.currentTime + delaySec
    const osc = audioCtx.createOscillator()
    const env = audioCtx.createGain()
    osc.type = wave
    osc.frequency.setValueAtTime(Math.max(30, freqStart), now)
    if (Math.abs(freqEnd - freqStart) > 0.5) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(30, freqEnd), now + durationSec)
    }
    env.gain.setValueAtTime(0.0001, now)
    env.gain.linearRampToValueAtTime(Math.max(0.001, peakGain), now + Math.min(0.02, durationSec * 0.25))
    env.gain.exponentialRampToValueAtTime(0.0001, now + durationSec)
    osc.connect(env)
    env.connect(target)
    osc.start(now)
    osc.stop(now + durationSec + 0.02)
  }

  const triggerCueSynth = (event: SoundEvent) => {
    const audioCtx = ensureContext()
    if (!audioCtx || !busGains) return
    const dest = busGains[event.bus]
    const gain = clamp01(event.gain ?? 0.35)
    const pitch = event.pitch ?? 1.0

    switch (event.cue) {
      case "place":
        playTone(audioCtx, dest, "triangle", 220 * pitch, 340 * pitch, 0.09, gain * 0.5)
        playTone(audioCtx, dest, "sine", 440 * pitch, 520 * pitch, 0.07, gain * 0.3, 0.02)
        break
      case "break":
        playTone(audioCtx, dest, "sawtooth", 260 * pitch, 95 * pitch, 0.12, gain * 0.35)
        break
      case "jump":
        playTone(audioCtx, dest, "sine", 190 * pitch, 460 * pitch, 0.14, gain * 0.35)
        break
      case "chest_open":
      case "chest_take":
        playTone(audioCtx, dest, "triangle", 392 * pitch, 523.25 * pitch, 0.11, gain * 0.4)
        playTone(audioCtx, dest, "sine", 659.25 * pitch, 783.99 * pitch, 0.12, gain * 0.3, 0.05)
        break
      case "supply_drop":
        // Bright copyright-safe Mars fanfare arpeggio (D minor pentatonic -> major lift)
        playTone(audioCtx, dest, "triangle", 293.66, 293.66, 0.16, gain * 0.45, 0)
        playTone(audioCtx, dest, "triangle", 440.0, 440.0, 0.18, gain * 0.45, 0.09)
        playTone(audioCtx, dest, "triangle", 587.33, 587.33, 0.24, gain * 0.5, 0.18)
        playTone(audioCtx, dest, "sine", 880.0, 880.0, 0.32, gain * 0.35, 0.27)
        break
      case "unlock_chime":
        playTone(audioCtx, dest, "sine", 523.25, 523.25, 0.15, gain * 0.45, 0)
        playTone(audioCtx, dest, "sine", 659.25, 659.25, 0.18, gain * 0.45, 0.1)
        playTone(audioCtx, dest, "sine", 1046.5, 1046.5, 0.28, gain * 0.4, 0.2)
        break
      case "lock_alarm":
        playTone(audioCtx, dest, "square", 440, 330, 0.18, gain * 0.25, 0)
        playTone(audioCtx, dest, "square", 330, 220, 0.22, gain * 0.25, 0.2)
        break
      case "protected_buzz":
        playTone(audioCtx, dest, "sawtooth", 145, 115, 0.16, gain * 0.3, 0)
        break
      case "mod_toggle":
        playTone(audioCtx, dest, "sine", 330, 660, 0.22, gain * 0.35, 0)
        playTone(audioCtx, dest, "triangle", 495, 990, 0.22, gain * 0.25, 0.08)
        break
      default:
        playTone(audioCtx, dest, "sine", 329.63 * pitch, 329.63 * pitch, 0.14, gain * 0.25)
        break
    }
  }

  // Original OpenAgents copyright-safe Mars Solar Farm synth progression (D Dorian)
  const MARS_NOTES = [146.83, 220.0, 261.63, 293.66, 329.63, 440.0, 392.0, 293.66]

  const tickAmbientMusic = () => {
    const audioCtx = ensureContext()
    if (!audioCtx || !busGains) return
    if (!buses.music.muted && buses.music.volume > 0) {
      const note = MARS_NOTES[ambientStep % MARS_NOTES.length]!
      playTone(audioCtx, busGains.music, "sine", note, note, 1.35, 0.14, 0)
      if (ambientStep % 2 === 0) {
        playTone(audioCtx, busGains.music, "triangle", note * 1.5, note * 1.5, 0.9, 0.06, 0.25)
      }
    }
    if (!buses.ambient.muted && buses.ambient.volume > 0 && ambientStep % 4 === 0) {
      playTone(audioCtx, busGains.ambient, "sine", 73.42, 82.41, 2.8, 0.1, 0)
    }
    ambientStep += 1
  }

  return {
    play: (event) =>
      Effect.sync(() => {
        if (streamerSafeMode && !isProvenanceAllowedInStreamerSafeMode(event.provenance)) {
          blockedCount += 1
          const result: AudioPlayResult = { played: false, blockedReason: "streamer-safe-mode" }
          recorded.push({ event, result })
          return result
        }
        if (buses[event.bus].muted || buses[event.bus].volume <= 0) {
          blockedCount += 1
          const result: AudioPlayResult = { played: false, blockedReason: "bus-muted" }
          recorded.push({ event, result })
          return result
        }
        triggerCueSynth(event)
        playedCount += 1
        const result: AudioPlayResult = { played: true }
        recorded.push({ event, result })
        return result
      }),
    setBusVolume: (bus, volume) =>
      Effect.sync(() => {
        buses[bus].volume = clamp01(volume)
        syncBusGain(bus)
      }),
    setBusMuted: (bus, muted) =>
      Effect.sync(() => {
        buses[bus].muted = muted
        syncBusGain(bus)
      }),
    setStreamerSafeMode: (enabled) =>
      Effect.sync(() => {
        streamerSafeMode = enabled
      }),
    isStreamerSafeMode: () => streamerSafeMode,
    startAmbientLoop: () =>
      Effect.sync(() => {
        if (ambientRunning) return
        ambientRunning = true
        tickAmbientMusic()
        ambientTimer = setInterval(tickAmbientMusic, 1400)
      }),
    stopAmbientLoop: () =>
      Effect.sync(() => {
        ambientRunning = false
        if (ambientTimer !== null) {
          clearInterval(ambientTimer)
          ambientTimer = null
        }
      }),
    getSnapshot: () => ({
      backend: "web-audio",
      streamerSafeMode,
      ambientRunning,
      buses: {
        music: { ...buses.music },
        sfx: { ...buses.sfx },
        ambient: { ...buses.ambient },
        voice: { ...buses.voice }
      },
      playedCount,
      blockedCount
    }),
    getRecordedEvents: () => recorded.slice()
  }
}

export const WebAudioLayer = (
  options?: WebAudioOptions
): Layer.Layer<AudioEngine> =>
  Layer.succeed(AudioEngine, createWebAudioService(options))
