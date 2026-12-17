/**
 * Layer 2 — Local 16kHz mono PCM / WAV audio capture & mic preflight for Psionic Code `/voice`.
 *
 * Implements the audio capture portion of R2-24 (S2-42, S2-44):
 * - Cross-platform local capture backend detection (`rec` / `sox` / `ffmpeg` / `arecord` / macOS AVFoundation)
 * - Mic permission preflight & actionable OS-specific error diagnostics
 * - 16kHz mono 16-bit signed little-endian PCM streaming + 44-byte RIFF/WAVE encoding
 *   (aligned with `runtime/dictation/wav.coax` and `@openagentsinc/voice` RMS metering)
 * - Bounded clip capture cap (60s default, matching `runtime/dictation/dictation-policy.coax`)
 * - Injectable mock capture adapter for deterministic unit tests (never spawns mic capture in tests)
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const VOICE_SAMPLE_RATE = 16_000
export const VOICE_CHANNELS = 1
export const VOICE_BITS_PER_SAMPLE = 16
export const VOICE_BYTES_PER_SAMPLE = VOICE_BITS_PER_SAMPLE / 8
export const VOICE_FRAME_MS = 20
export const VOICE_FRAME_SAMPLES = (VOICE_SAMPLE_RATE * VOICE_FRAME_MS) / 1000 // 320 samples
export const VOICE_DEFAULT_MAX_DURATION_MS = 60_000
export const VOICE_WAV_HEADER_BYTES = 44

export type LocalAudioBackend = "rec" | "sox" | "ffmpeg" | "arecord" | "mock"

export type MicPermissionStatus = "granted" | "denied" | "unknown" | "unavailable"

export type MicPreflightErrorCode =
  | "NO_CAPTURE_BACKEND"
  | "PERMISSION_DENIED"
  | "NO_INPUT_DEVICE"
  | "DEVICE_BUSY"
  | "CAPTURE_PROBE_FAILED"

export interface MicPreflightResult {
  readonly ok: boolean
  readonly platform: NodeJS.Platform
  readonly backend: LocalAudioBackend | undefined
  readonly commandPath: string | undefined
  readonly device: string | undefined
  readonly permissionStatus: MicPermissionStatus
  readonly errorCode?: MicPreflightErrorCode | undefined
  readonly diagnostic: string
  readonly remediation?: string | undefined
}

export interface AudioCaptureChunk {
  readonly pcm16: Uint8Array
  readonly samples: Int16Array
  readonly sampleRate: number
  readonly channels: number
  /** Perceptually scaled RMS energy in `[0, 1]` matching `@openagentsinc/voice`. */
  readonly rms: number
  /** Unscaled linear RMS energy in `[0, 1]`. */
  readonly rawRms: number
  readonly durationMs: number
  readonly seq: number
  readonly timestampMs: number
}

export interface CapturedAudioClip {
  readonly pcm16: Uint8Array
  readonly wav: Buffer
  readonly sampleRate: number
  readonly channels: number
  readonly durationMs: number
  readonly peakRms: number
  readonly averageRms: number
  readonly speechDetected: boolean
  readonly chunkCount: number
  readonly truncated: boolean
}

export interface AudioCaptureHandlers {
  readonly onChunk?: ((chunk: AudioCaptureChunk) => void) | undefined
  readonly onLevel?: ((rms: number, rawRms: number) => void) | undefined
  readonly onError?: ((error: AudioCaptureError) => void) | undefined
}

export interface AudioCaptureHandle {
  readonly stop: () => Promise<CapturedAudioClip>
  readonly abort: () => Promise<void>
  readonly isActive: () => boolean
}

export interface AudioCaptureAdapter {
  readonly name: string
  readonly preflight: () => Promise<MicPreflightResult>
  readonly start: (handlers: AudioCaptureHandlers) => Promise<AudioCaptureHandle>
}

export class AudioCaptureError extends Error {
  readonly code: MicPreflightErrorCode | "CAPTURE_RUNTIME_ERROR" | "ALREADY_ACTIVE"
  readonly permissionStatus?: MicPermissionStatus | undefined
  readonly remediation?: string | undefined

  constructor(
    code: MicPreflightErrorCode | "CAPTURE_RUNTIME_ERROR" | "ALREADY_ACTIVE",
    message: string,
    options?: {
      readonly permissionStatus?: MicPermissionStatus | undefined
      readonly remediation?: string | undefined
      readonly cause?: unknown
    }
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = "AudioCaptureError"
    this.code = code
    this.permissionStatus = options?.permissionStatus
    this.remediation = options?.remediation
  }
}

export interface CaptureSpawnSpec {
  readonly backend: Exclude<LocalAudioBackend, "mock">
  readonly command: string
  readonly args: ReadonlyArray<string>
}

export interface MicPreflightOptions {
  readonly platform?: NodeJS.Platform | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly preferredBackend?: Exclude<LocalAudioBackend, "mock"> | undefined
  readonly device?: string | undefined
  readonly sampleRate?: number | undefined
  /** Injectable executable resolver for tests. Returns absolute path or undefined. */
  readonly resolveBinary?: ((name: string) => string | undefined) | undefined
  /** Injectable permission/device probe hook for tests. */
  readonly probeDevice?:
    | ((spec: CaptureSpawnSpec) => Promise<{ readonly ok: boolean; readonly stderr?: string | undefined }>)
    | undefined
}

export interface LocalAudioCaptureOptions extends MicPreflightOptions {
  readonly maxDurationMs?: number | undefined
  readonly speechThreshold?: number | undefined
  readonly now?: (() => number) | undefined
  readonly spawnProcess?:
    | ((command: string, args: readonly string[]) => ChildProcessWithoutNullStreams)
    | undefined
}

export interface WavHeaderInfo {
  readonly sampleRate: number
  readonly channels: number
  readonly bitsPerSample: number
  readonly dataOffset: number
  readonly dataByteLength: number
}

// ---------------------------------------------------------------------------
// Pure PCM / WAV / RMS math (aligned with @openagentsinc/voice & wav.coax)
// ---------------------------------------------------------------------------

/**
 * Converts a little-endian PCM16 byte buffer to an aligned `Int16Array`.
 */
export function bytesToInt16Samples(bytes: Uint8Array): Int16Array {
  const sampleCount = Math.floor(bytes.byteLength / 2)
  if (sampleCount <= 0) return new Int16Array(0)
  const out = new Int16Array(sampleCount)
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2)
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = view.getInt16(i * 2, true)
  }
  return out
}

/**
 * Converts an `Int16Array` to little-endian PCM16 bytes.
 */
export function int16SamplesToBytes(samples: Int16Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2)
  const view = new DataView(out.buffer)
  for (let i = 0; i < samples.length; i += 1) {
    view.setInt16(i * 2, samples[i] ?? 0, true)
  }
  return out
}

/**
 * Converts signed 16-bit PCM samples to normalized Float32 `[-1, 1]`.
 */
export function pcm16ToFloat32(input: Int16Array): Float32Array {
  const out = new Float32Array(input.length)
  for (let i = 0; i < input.length; i += 1) {
    out[i] = (input[i] ?? 0) / 0x8000
  }
  return out
}

/**
 * Converts normalized Float32 samples `[-1, 1]` to signed 16-bit PCM.
 */
export function float32ToPcm16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length)
  for (let i = 0; i < input.length; i += 1) {
    const v = input[i] ?? 0
    const clamped = Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0
    out[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff)
  }
  return out
}

/**
 * Linearly resamples mono Float32 PCM samples from `fromRate` to `toRate`.
 */
export function resampleLinear(
  input: Float32Array,
  fromRate: number,
  toRate: number
): Float32Array {
  if (input.length === 0 || fromRate === toRate || fromRate <= 0 || toRate <= 0) {
    return input
  }
  const ratio = fromRate / toRate
  const outputLength = Math.max(1, Math.round(input.length / ratio))
  const output = new Float32Array(outputLength)
  for (let i = 0; i < outputLength; i += 1) {
    const srcIndex = i * ratio
    const lo = Math.floor(srcIndex)
    const hi = Math.min(lo + 1, input.length - 1)
    const frac = srcIndex - lo
    const s0 = input[lo] ?? 0
    const s1 = input[hi] ?? s0
    output[i] = s0 + (s1 - s0) * frac
  }
  return output
}

/**
 * Computes raw linear RMS in `[0, 1]` from Float32 samples in `[-1, 1]`.
 */
export function computeFloat32RawRms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sumSq = 0
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i] ?? 0
    if (Number.isFinite(v)) {
      sumSq += v * v
    }
  }
  return Math.max(0, Math.min(1, Math.sqrt(sumSq / samples.length)))
}

/**
 * Perceptually scales linear RMS into `[0, 1]` for live HUD metering
 * (matches `packages/voice/src/audio.ts` `computeRmsLevel` speech boost curve).
 */
export function scalePerceptualRms(rawRms: number): number {
  if (!Number.isFinite(rawRms) || rawRms <= 0) return 0
  return Math.max(0, Math.min(1, Math.pow(rawRms * 3.8, 0.72)))
}

/**
 * Computes perceptually scaled RMS energy in `[0, 1]` from Float32 samples.
 */
export function computeFloat32RmsLevel(samples: Float32Array): number {
  return scalePerceptualRms(computeFloat32RawRms(samples))
}

/**
 * Computes raw linear RMS in `[0, 1]` from PCM16 samples or little-endian bytes.
 */
export function computePcm16RawRms(pcm: Int16Array | Uint8Array): number {
  const samples = pcm instanceof Int16Array ? pcm : bytesToInt16Samples(pcm)
  if (samples.length === 0) return 0
  let sumSq = 0
  for (let i = 0; i < samples.length; i += 1) {
    const norm = (samples[i] ?? 0) / 0x8000
    sumSq += norm * norm
  }
  return Math.max(0, Math.min(1, Math.sqrt(sumSq / samples.length)))
}

/**
 * Computes perceptually scaled RMS amplitude in `[0, 1]` from PCM16 samples or bytes.
 */
export function computePcm16RmsLevel(pcm: Int16Array | Uint8Array): number {
  return scalePerceptualRms(computePcm16RawRms(pcm))
}

/**
 * Detects whether a PCM16 clip contains meaningful speech energy above silence floor.
 */
export function hasVoiceActivity(
  pcm: Int16Array | Uint8Array,
  threshold = 0.015
): boolean {
  const samples = pcm instanceof Int16Array ? pcm : bytesToInt16Samples(pcm)
  if (samples.length === 0) return false
  // Slide 20ms windows (320 samples at 16kHz) so brief utterances inside a longer clip still trigger.
  const win = Math.min(VOICE_FRAME_SAMPLES, samples.length)
  for (let offset = 0; offset + win <= samples.length; offset += win) {
    let sumSq = 0
    for (let i = 0; i < win; i += 1) {
      const norm = (samples[offset + i] ?? 0) / 0x8000
      sumSq += norm * norm
    }
    const rms = Math.sqrt(sumSq / win)
    if (rms >= threshold) return true
  }
  return computePcm16RawRms(samples) >= threshold
}

/**
 * Encodes little-endian signed 16-bit PCM into a canonical 44-byte RIFF/WAVE Buffer
 * (matches `runtime/dictation/wav.coax`).
 */
export function encodeWavFromPcm16(
  pcm: Int16Array | Uint8Array,
  options?: {
    readonly sampleRate?: number | undefined
    readonly channels?: number | undefined
  }
): Buffer {
  const sampleRate = Math.max(1, Math.floor(options?.sampleRate ?? VOICE_SAMPLE_RATE))
  const channels = Math.max(1, Math.floor(options?.channels ?? VOICE_CHANNELS))
  const rawBytes = pcm instanceof Int16Array ? int16SamplesToBytes(pcm) : pcm
  // Truncate trailing odd byte if any so PCM16 frame alignment is always valid.
  const alignedDataLen = rawBytes.byteLength - (rawBytes.byteLength % (channels * 2))
  const header = Buffer.alloc(VOICE_WAV_HEADER_BYTES)

  header.write("RIFF", 0, 4, "ascii")
  header.writeUInt32LE(36 + alignedDataLen, 4)
  header.write("WAVE", 8, 4, "ascii")
  header.write("fmt ", 12, 4, "ascii")
  header.writeUInt32LE(16, 16) // PCM fmt chunk size
  header.writeUInt16LE(1, 20) // AudioFormat = 1 (PCM)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * channels * VOICE_BYTES_PER_SAMPLE, 28) // ByteRate
  header.writeUInt16LE(channels * VOICE_BYTES_PER_SAMPLE, 32) // BlockAlign
  header.writeUInt16LE(VOICE_BITS_PER_SAMPLE, 34)
  header.write("data", 36, 4, "ascii")
  header.writeUInt32LE(alignedDataLen, 40)

  const body = Buffer.from(rawBytes.buffer, rawBytes.byteOffset, alignedDataLen)
  return Buffer.concat([header, body])
}

/**
 * Parses a canonical PCM WAV header. Returns `undefined` if not a valid RIFF/WAVE PCM buffer.
 */
export function decodeWavHeader(wav: Uint8Array): WavHeaderInfo | undefined {
  if (wav.byteLength < VOICE_WAV_HEADER_BYTES) return undefined
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  const riff =
    String.fromCharCode(wav[0] ?? 0, wav[1] ?? 0, wav[2] ?? 0, wav[3] ?? 0)
  const wave =
    String.fromCharCode(wav[8] ?? 0, wav[9] ?? 0, wav[10] ?? 0, wav[11] ?? 0)
  if (riff !== "RIFF" || wave !== "WAVE") return undefined

  let offset = 12
  let channels = 0
  let sampleRate = 0
  let bitsPerSample = 0
  let dataOffset = -1
  let dataByteLength = 0

  while (offset + 8 <= wav.byteLength) {
    const chunkId = String.fromCharCode(
      wav[offset] ?? 0,
      wav[offset + 1] ?? 0,
      wav[offset + 2] ?? 0,
      wav[offset + 3] ?? 0
    )
    const chunkSize = view.getUint32(offset + 4, true)
    const payloadOffset = offset + 8
    if (chunkId === "fmt " && chunkSize >= 16 && payloadOffset + 16 <= wav.byteLength) {
      const audioFormat = view.getUint16(payloadOffset, true)
      if (audioFormat !== 1) return undefined
      channels = view.getUint16(payloadOffset + 2, true)
      sampleRate = view.getUint32(payloadOffset + 4, true)
      bitsPerSample = view.getUint16(payloadOffset + 14, true)
    } else if (chunkId === "data") {
      dataOffset = payloadOffset
      dataByteLength = Math.min(chunkSize, wav.byteLength - payloadOffset)
      break
    }
    const padded = chunkSize + (chunkSize % 2)
    offset = payloadOffset + padded
  }

  if (channels < 1 || sampleRate < 1 || bitsPerSample < 8 || dataOffset < 0) {
    return undefined
  }
  return {
    sampleRate,
    channels,
    bitsPerSample,
    dataOffset,
    dataByteLength
  }
}

// ---------------------------------------------------------------------------
// Platform backend discovery, command construction & permission diagnostics
// ---------------------------------------------------------------------------

/**
 * Classifies stderr output from local audio recorders (`rec`, `sox`, `ffmpeg`, `arecord`)
 * into actionable permission or device diagnostics.
 */
export function classifyCaptureStderr(
  stderr: string,
  platform: NodeJS.Platform = process.platform
): {
  readonly code: MicPreflightErrorCode | "CAPTURE_RUNTIME_ERROR"
  readonly permissionStatus: MicPermissionStatus
  readonly diagnostic: string
  readonly remediation: string
} {
  const lower = stderr.toLowerCase()

  if (
    lower.includes("not authorized") ||
    lower.includes("authorization") ||
    lower.includes("permission denied") ||
    lower.includes("operation not permitted") ||
    lower.includes("tcc") ||
    lower.includes("kAudioHardwareNotAllowedError".toLowerCase()) ||
    lower.includes("microphone access")
  ) {
    return {
      code: "PERMISSION_DENIED",
      permissionStatus: "denied",
      diagnostic: "Microphone permission was denied by the operating system.",
      remediation:
        platform === "darwin"
          ? "Open System Settings > Privacy & Security > Microphone and enable access for your terminal app, then retry `/voice`."
          : platform === "linux"
            ? "Add your user to the `audio` group or check PipeWire/PulseAudio microphone permissions, then retry `/voice`."
            : "Enable Microphone access for desktop apps in OS Privacy settings, then retry `/voice`."
    }
  }

  if (
    lower.includes("no such device") ||
    lower.includes("no default audio") ||
    lower.includes("cannot find audio") ||
    lower.includes("no audio input") ||
    lower.includes("can't open input") ||
    lower.includes("failed to open default") ||
    lower.includes("input/output error") ||
    lower.includes("no microphone")
  ) {
    return {
      code: "NO_INPUT_DEVICE",
      permissionStatus: "unavailable",
      diagnostic: "No accessible microphone input device was found.",
      remediation:
        "Connect or select a default microphone in your OS sound settings and retry `/voice`."
    }
  }

  if (
    lower.includes("device or resource busy") ||
    lower.includes("resource busy") ||
    lower.includes("in use by another")
  ) {
    return {
      code: "DEVICE_BUSY",
      permissionStatus: "unknown",
      diagnostic: "Microphone input device is currently busy in another application.",
      remediation: "Close other audio recorders/calls using the microphone and retry `/voice`."
    }
  }

  const snippet = stderr.trim().split(/\r?\n/)[0]?.slice(0, 180)
  return {
    code: "CAPTURE_RUNTIME_ERROR",
    permissionStatus: "unknown",
    diagnostic: snippet ? `Local audio capture failed: ${snippet}` : "Local audio capture failed.",
    remediation:
      platform === "darwin"
        ? "Verify `rec` (`brew install sox`) or `ffmpeg` can access your microphone."
        : "Verify `arecord`, `rec`/`sox`, or `ffmpeg` can record from your default input device."
  }
}

export function getPlatformBackendPriority(
  platform: NodeJS.Platform
): ReadonlyArray<Exclude<LocalAudioBackend, "mock">> {
  if (platform === "darwin") {
    return ["rec", "sox", "ffmpeg"]
  }
  if (platform === "linux") {
    return ["arecord", "rec", "sox", "ffmpeg"]
  }
  if (platform === "win32") {
    return ["ffmpeg", "sox"]
  }
  return ["rec", "sox", "ffmpeg", "arecord"]
}

export function defaultResolveBinaryOnPath(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  const pathVal = env["PATH"] ?? ""
  const dirs = pathVal.split(path.delimiter).filter(Boolean)
  const extraDirs =
    platform === "darwin"
      ? [
          path.join(os.homedir(), ".openagents", "bin"),
          "/opt/homebrew/bin",
          "/usr/local/bin"
        ]
      : [path.join(os.homedir(), ".openagents", "bin")]
  const searchDirs = [...dirs, ...extraDirs]
  const exts = platform === "win32" ? [".exe", ".cmd", ""] : [""]

  for (const dir of searchDirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${name}${ext}`)
      try {
        fs.accessSync(candidate, fs.constants.X_OK)
        return candidate
      } catch {
        // continue searching
      }
    }
  }
  return undefined
}

/**
 * Pure helper building argv to stream raw 16kHz mono signed-16-bit LE PCM to stdout.
 */
export function buildCaptureSpawnSpec(
  backend: Exclude<LocalAudioBackend, "mock">,
  commandPath: string,
  options?: {
    readonly platform?: NodeJS.Platform | undefined
    readonly sampleRate?: number | undefined
    readonly device?: string | undefined
  }
): CaptureSpawnSpec {
  const platform = options?.platform ?? process.platform
  const sampleRate = Math.max(8_000, Math.floor(options?.sampleRate ?? VOICE_SAMPLE_RATE))
  const device = options?.device?.trim()

  switch (backend) {
    case "rec":
      return {
        backend,
        command: commandPath,
        args: [
          "-q",
          "-V0",
          "-t",
          "raw",
          "-r",
          String(sampleRate),
          "-c",
          String(VOICE_CHANNELS),
          "-b",
          String(VOICE_BITS_PER_SAMPLE),
          "-e",
          "signed-integer",
          "-L",
          "-"
        ]
      }
    case "sox": {
      const inputArgs =
        platform === "darwin"
          ? ["-t", "coreaudio", device || "default"]
          : platform === "linux"
            ? ["-t", "alsa", device || "default"]
            : ["-d"]
      return {
        backend,
        command: commandPath,
        args: [
          "-q",
          "-V0",
          ...inputArgs,
          "-t",
          "raw",
          "-r",
          String(sampleRate),
          "-c",
          String(VOICE_CHANNELS),
          "-b",
          String(VOICE_BITS_PER_SAMPLE),
          "-e",
          "signed-integer",
          "-L",
          "-"
        ]
      }
    }
    case "arecord": {
      const args = [
        "-q",
        "-t",
        "raw",
        "-f",
        "S16_LE",
        "-r",
        String(sampleRate),
        "-c",
        String(VOICE_CHANNELS)
      ]
      if (device) {
        args.push("-D", device)
      }
      args.push("-")
      return {
        backend,
        command: commandPath,
        args
      }
    }
    case "ffmpeg": {
      const inputArgs =
        platform === "darwin"
          ? ["-f", "avfoundation", "-i", device || ":0"]
          : platform === "linux"
            ? ["-f", "pulse", "-i", device || "default"]
            : ["-f", "dshow", "-i", device || "audio=default"]
      return {
        backend,
        command: commandPath,
        args: [
          "-nostdin",
          "-loglevel",
          "error",
          ...inputArgs,
          "-ac",
          String(VOICE_CHANNELS),
          "-ar",
          String(sampleRate),
          "-f",
          "s16le",
          "-acodec",
          "pcm_s16le",
          "pipe:1"
        ]
      }
    }
  }
}

/**
 * Performs a non-destructive local microphone preflight check:
 * 1. Discovers an available local capture binary (`rec`, `sox`, `ffmpeg`, or `arecord`).
 * 2. Optionally runs an injected device/permission probe and returns structured diagnostics.
 */
export async function runMicPreflight(
  options: MicPreflightOptions = {}
): Promise<MicPreflightResult> {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const resolveBinary =
    options.resolveBinary ??
    ((name: string) => defaultResolveBinaryOnPath(name, env, platform))

  const ordered = options.preferredBackend
    ? [
        options.preferredBackend,
        ...getPlatformBackendPriority(platform).filter((b) => b !== options.preferredBackend)
      ]
    : getPlatformBackendPriority(platform)

  let foundBackend: Exclude<LocalAudioBackend, "mock"> | undefined
  let foundPath: string | undefined

  for (const backend of ordered) {
    const binPath = resolveBinary(backend)
    if (binPath) {
      foundBackend = backend
      foundPath = binPath
      break
    }
  }

  if (!foundBackend || !foundPath) {
    const installHint =
      platform === "darwin"
        ? "Install SoX (`brew install sox`) or FFmpeg (`brew install ffmpeg`) for local microphone capture."
        : platform === "linux"
          ? "Install ALSA (`sudo apt install alsa-utils`) or SoX (`sudo apt install sox`) for local microphone capture."
          : "Install FFmpeg or SoX and ensure it is on PATH for local microphone capture."
    return {
      ok: false,
      platform,
      backend: undefined,
      commandPath: undefined,
      device: options.device,
      permissionStatus: "unavailable",
      errorCode: "NO_CAPTURE_BACKEND",
      diagnostic: `No local audio capture binary found (checked: ${ordered.join(", ")}).`,
      remediation: installHint
    }
  }

  if (options.probeDevice) {
    const spec = buildCaptureSpawnSpec(foundBackend, foundPath, {
      platform,
      sampleRate: options.sampleRate,
      device: options.device
    })
    const probe = await options.probeDevice(spec)
    if (!probe.ok) {
      const classified = classifyCaptureStderr(probe.stderr ?? "", platform)
      const errorCode: MicPreflightErrorCode =
        classified.code === "CAPTURE_RUNTIME_ERROR" ? "CAPTURE_PROBE_FAILED" : classified.code
      return {
        ok: false,
        platform,
        backend: foundBackend,
        commandPath: foundPath,
        device: options.device,
        permissionStatus: classified.permissionStatus,
        errorCode,
        diagnostic: classified.diagnostic,
        remediation: classified.remediation
      }
    }
    return {
      ok: true,
      platform,
      backend: foundBackend,
      commandPath: foundPath,
      device: options.device ?? "default",
      permissionStatus: "granted",
      diagnostic: `Ready (${foundBackend} @ ${VOICE_SAMPLE_RATE}Hz mono PCM16).`
    }
  }

  return {
    ok: true,
    platform,
    backend: foundBackend,
    commandPath: foundPath,
    device: options.device ?? "default",
    permissionStatus: "unknown",
    diagnostic: `Local recorder available: ${foundBackend} (${foundPath}).`
  }
}

// ---------------------------------------------------------------------------
// Real local subprocess audio capture adapter
// ---------------------------------------------------------------------------

function assembleCapturedClip(
  chunks: ReadonlyArray<Uint8Array>,
  sampleRate: number,
  peakRms: number,
  rmsSum: number,
  chunkCount: number,
  speechThreshold: number,
  truncated: boolean
): CapturedAudioClip {
  let totalBytes = 0
  for (const c of chunks) totalBytes += c.byteLength
  const alignedBytes = totalBytes - (totalBytes % 2)
  const pcm16 = new Uint8Array(alignedBytes)
  let offset = 0
  for (const c of chunks) {
    const remaining = alignedBytes - offset
    if (remaining <= 0) break
    const take = Math.min(c.byteLength, remaining)
    pcm16.set(c.subarray(0, take), offset)
    offset += take
  }
  const sampleCount = Math.floor(pcm16.byteLength / VOICE_BYTES_PER_SAMPLE)
  const durationMs = Math.round((sampleCount / sampleRate) * 1000)
  const averageRms = chunkCount > 0 ? rmsSum / chunkCount : 0
  const speechDetected = hasVoiceActivity(pcm16, speechThreshold)
  const wav = encodeWavFromPcm16(pcm16, { sampleRate, channels: VOICE_CHANNELS })
  return {
    pcm16,
    wav,
    sampleRate,
    channels: VOICE_CHANNELS,
    durationMs,
    peakRms,
    averageRms,
    speechDetected,
    chunkCount,
    truncated
  }
}

export function createLocalAudioCaptureAdapter(
  options: LocalAudioCaptureOptions = {}
): AudioCaptureAdapter {
  const sampleRate = Math.max(8_000, Math.floor(options.sampleRate ?? VOICE_SAMPLE_RATE))
  const maxDurationMs = Math.max(1_000, Math.floor(options.maxDurationMs ?? VOICE_DEFAULT_MAX_DURATION_MS))
  const maxBytes = Math.floor((sampleRate * VOICE_CHANNELS * VOICE_BYTES_PER_SAMPLE * maxDurationMs) / 1000)
  const speechThreshold = options.speechThreshold ?? 0.015
  const now = options.now ?? (() => Date.now())
  const platform = options.platform ?? process.platform

  let active = false

  return {
    name: "local-subprocess",
    async preflight(): Promise<MicPreflightResult> {
      return runMicPreflight(options)
    },
    async start(handlers: AudioCaptureHandlers): Promise<AudioCaptureHandle> {
      if (active) {
        throw new AudioCaptureError("ALREADY_ACTIVE", "Audio capture is already active.")
      }
      const preflight = await runMicPreflight(options)
      if (!preflight.ok || !preflight.backend || !preflight.commandPath || preflight.backend === "mock") {
        throw new AudioCaptureError(
          preflight.errorCode ?? "NO_CAPTURE_BACKEND",
          preflight.diagnostic,
          {
            permissionStatus: preflight.permissionStatus,
            remediation: preflight.remediation
          }
        )
      }

      const spec = buildCaptureSpawnSpec(preflight.backend, preflight.commandPath, {
        platform,
        sampleRate,
        device: options.device
      })

      const spawnImpl =
        options.spawnProcess ??
        ((cmd: string, args: readonly string[]) =>
          spawn(cmd, [...args], { stdio: ["pipe", "pipe", "pipe"] }))

      const child = spawnImpl(spec.command, spec.args)
      active = true

      const collected: Array<Uint8Array> = []
      let collectedBytes = 0
      let trailingOddByte: number | undefined
      let seq = 0
      let peakRms = 0
      let rmsSum = 0
      let truncated = false
      let stopping = false
      let aborted = false
      let stderrBuf = ""

      const emitChunk = (raw: Buffer): void => {
        if (aborted || raw.byteLength === 0) return

        // Preserve odd-byte alignment across streaming stdout buffers.
        let bytes: Uint8Array
        if (trailingOddByte !== undefined) {
          bytes = new Uint8Array(raw.byteLength + 1)
          bytes[0] = trailingOddByte
          bytes.set(raw, 1)
          trailingOddByte = undefined
        } else {
          bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
        }

        if (bytes.byteLength % 2 === 1) {
          trailingOddByte = bytes[bytes.byteLength - 1]
          bytes = bytes.subarray(0, bytes.byteLength - 1)
        }
        if (bytes.byteLength === 0) return

        const remaining = maxBytes - collectedBytes
        if (remaining <= 0) {
          truncated = true
          return
        }
        if (bytes.byteLength > remaining) {
          bytes = bytes.subarray(0, remaining - (remaining % 2))
          truncated = true
        }
        if (bytes.byteLength === 0) return

        const copy = new Uint8Array(bytes.byteLength)
        copy.set(bytes)
        collected.push(copy)
        collectedBytes += copy.byteLength

        const samples = bytesToInt16Samples(copy)
        const rawRms = computePcm16RawRms(samples)
        const rms = scalePerceptualRms(rawRms)
        seq += 1
        if (rms > peakRms) peakRms = rms
        rmsSum += rms

        const chunk: AudioCaptureChunk = {
          pcm16: copy,
          samples,
          sampleRate,
          channels: VOICE_CHANNELS,
          rms,
          rawRms,
          durationMs: Math.round((samples.length / sampleRate) * 1000),
          seq,
          timestampMs: now()
        }
        handlers.onChunk?.(chunk)
        handlers.onLevel?.(rms, rawRms)
      }

      child.stdout.on("data", (buf: Buffer) => {
        emitChunk(buf)
      })

      child.stderr.on("data", (buf: Buffer) => {
        if (stderrBuf.length < 4096) {
          stderrBuf += buf.toString("utf8")
        }
      })

      const exitPromise = new Promise<number | null>((resolve) => {
        child.once("error", (err) => {
          active = false
          if (!stopping && !aborted) {
            handlers.onError?.(
              new AudioCaptureError("CAPTURE_RUNTIME_ERROR", err.message, { cause: err })
            )
          }
          resolve(null)
        })
        child.once("close", (code) => {
          active = false
          if (!stopping && !aborted && code !== 0 && code !== null) {
            const classified = classifyCaptureStderr(stderrBuf, platform)
            handlers.onError?.(
              new AudioCaptureError(classified.code, classified.diagnostic, {
                permissionStatus: classified.permissionStatus,
                remediation: classified.remediation
              })
            )
          }
          resolve(code)
        })
      })

      const terminateChild = async (): Promise<void> => {
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill("SIGINT")
          } catch {
            // ignore
          }
          const killTimer = setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) {
              try {
                child.kill("SIGKILL")
              } catch {
                // ignore
              }
            }
          }, 500)
          killTimer.unref?.()
          await exitPromise
          clearTimeout(killTimer)
        } else {
          await exitPromise
        }
      }

      return {
        isActive: () => active,
        async stop(): Promise<CapturedAudioClip> {
          stopping = true
          await terminateChild()
          active = false
          return assembleCapturedClip(
            collected,
            sampleRate,
            peakRms,
            rmsSum,
            seq,
            speechThreshold,
            truncated
          )
        },
        async abort(): Promise<void> {
          aborted = true
          stopping = true
          await terminateChild()
          active = false
          collected.length = 0
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Deterministic mock capture adapter for unit tests
// ---------------------------------------------------------------------------

export interface MockAudioCaptureController {
  readonly adapter: AudioCaptureAdapter
  readonly pushPcm16: (pcm: Int16Array | Uint8Array) => AudioCaptureChunk | undefined
  readonly pushTone: (options?: {
    readonly amplitude?: number | undefined
    readonly durationMs?: number | undefined
    readonly frequencyHz?: number | undefined
  }) => AudioCaptureChunk | undefined
  readonly pushSilence: (durationMs?: number) => AudioCaptureChunk | undefined
  readonly triggerError: (error: AudioCaptureError) => void
  readonly getStartCount: () => number
  readonly getStopCount: () => number
  readonly getAbortCount: () => number
  readonly isActive: () => boolean
}

export function createMockAudioCaptureAdapter(options?: {
  readonly preflightResult?: MicPreflightResult | undefined
  readonly sampleRate?: number | undefined
  readonly speechThreshold?: number | undefined
  readonly now?: (() => number) | undefined
  readonly autoPushOnStart?: ReadonlyArray<Int16Array | Uint8Array> | undefined
}): MockAudioCaptureController {
  const sampleRate = options?.sampleRate ?? VOICE_SAMPLE_RATE
  const speechThreshold = options?.speechThreshold ?? 0.015
  const now = options?.now ?? (() => Date.now())

  let active = false
  let startCount = 0
  let stopCount = 0
  let abortCount = 0
  let currentHandlers: AudioCaptureHandlers | undefined
  let chunks: Array<Uint8Array> = []
  let seq = 0
  let peakRms = 0
  let rmsSum = 0

  const defaultPreflight: MicPreflightResult = options?.preflightResult ?? {
    ok: true,
    platform: process.platform,
    backend: "mock",
    commandPath: "<mock-mic>",
    device: "mock-default",
    permissionStatus: "granted",
    diagnostic: "Mock local microphone ready (16000Hz mono PCM16)."
  }

  const pushPcm16 = (pcm: Int16Array | Uint8Array): AudioCaptureChunk | undefined => {
    if (!active) return undefined
    const rawBytes = pcm instanceof Int16Array ? int16SamplesToBytes(pcm) : pcm
    const copy = new Uint8Array(rawBytes.byteLength - (rawBytes.byteLength % 2))
    copy.set(rawBytes.subarray(0, copy.byteLength))
    const samples = bytesToInt16Samples(copy)
    const rawRms = computePcm16RawRms(samples)
    const rms = scalePerceptualRms(rawRms)

    chunks.push(copy)
    seq += 1
    if (rms > peakRms) peakRms = rms
    rmsSum += rms

    const chunk: AudioCaptureChunk = {
      pcm16: copy,
      samples,
      sampleRate,
      channels: VOICE_CHANNELS,
      rms,
      rawRms,
      durationMs: Math.round((samples.length / sampleRate) * 1000),
      seq,
      timestampMs: now()
    }
    currentHandlers?.onChunk?.(chunk)
    currentHandlers?.onLevel?.(rms, rawRms)
    return chunk
  }

  const pushTone = (toneOpts?: {
    readonly amplitude?: number | undefined
    readonly durationMs?: number | undefined
    readonly frequencyHz?: number | undefined
  }): AudioCaptureChunk | undefined => {
    const amplitude = Math.max(0, Math.min(1, toneOpts?.amplitude ?? 0.35))
    const durationMs = Math.max(10, Math.floor(toneOpts?.durationMs ?? 100))
    const freq = toneOpts?.frequencyHz ?? 440
    const count = Math.floor((sampleRate * durationMs) / 1000)
    const samples = new Int16Array(count)
    for (let i = 0; i < count; i += 1) {
      const s = Math.sin((2 * Math.PI * freq * i) / sampleRate) * amplitude
      samples[i] = Math.round(s * 0x7fff)
    }
    return pushPcm16(samples)
  }

  const pushSilence = (durationMs = 100): AudioCaptureChunk | undefined => {
    const count = Math.floor((sampleRate * Math.max(10, durationMs)) / 1000)
    return pushPcm16(new Int16Array(count))
  }

  const adapter: AudioCaptureAdapter = {
    name: "mock",
    async preflight(): Promise<MicPreflightResult> {
      return defaultPreflight
    },
    async start(handlers: AudioCaptureHandlers): Promise<AudioCaptureHandle> {
      if (!defaultPreflight.ok) {
        throw new AudioCaptureError(
          defaultPreflight.errorCode ?? "NO_CAPTURE_BACKEND",
          defaultPreflight.diagnostic,
          {
            permissionStatus: defaultPreflight.permissionStatus,
            remediation: defaultPreflight.remediation
          }
        )
      }
      if (active) {
        throw new AudioCaptureError("ALREADY_ACTIVE", "Mock audio capture is already active.")
      }
      active = true
      startCount += 1
      currentHandlers = handlers
      chunks = []
      seq = 0
      peakRms = 0
      rmsSum = 0

      if (options?.autoPushOnStart) {
        for (const c of options.autoPushOnStart) {
          pushPcm16(c)
        }
      }

      return {
        isActive: () => active,
        async stop(): Promise<CapturedAudioClip> {
          if (!active) {
            return assembleCapturedClip([], sampleRate, 0, 0, 0, speechThreshold, false)
          }
          active = false
          stopCount += 1
          const clip = assembleCapturedClip(
            chunks,
            sampleRate,
            peakRms,
            rmsSum,
            seq,
            speechThreshold,
            false
          )
          currentHandlers = undefined
          return clip
        },
        async abort(): Promise<void> {
          if (active) {
            active = false
            abortCount += 1
          }
          chunks = []
          currentHandlers = undefined
        }
      }
    }
  }

  return {
    adapter,
    pushPcm16,
    pushTone,
    pushSilence,
    triggerError(error: AudioCaptureError): void {
      if (!active) return
      currentHandlers?.onError?.(error)
    },
    getStartCount: () => startCount,
    getStopCount: () => stopCount,
    getAbortCount: () => abortCount,
    isActive: () => active
  }
}
