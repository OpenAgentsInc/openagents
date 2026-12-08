// Firm reason: 6 (Electron desktop main-process local dictation controller backed by Psionic Cohere Transcribe 2 #14455).

import { Effect, Option, Schema } from "effect"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  COHERE_TRANSCRIBE_LANGUAGES,
  type CohereTranscribeMode,
  type CohereTranscribeModelId,
  type CohereTranscribeQuant,
  type TranscribeLocalDownloadProgress,
  type TranscribeLocalResult,
  type TranscribeLocalSupervisor,
  type TranscribeModelInstallStatus
} from "./psionic/transcribe-local.ts"
import { ensureMicrophonePermission, getMicrophonePermissionStatus } from "./voice.ts"

export interface DesktopDictationConfig {
  readonly modelId: CohereTranscribeModelId
  readonly mode: CohereTranscribeMode
  readonly language: string
  readonly quant: CohereTranscribeQuant
}

export interface DesktopDictationStatus {
  readonly supported: boolean
  readonly backend: string
  readonly binaryReady: boolean
  readonly micPermission: "granted" | "denied" | "not-determined" | "unknown"
  readonly activeSessionId: string | null
  readonly config: DesktopDictationConfig
  readonly models: ReadonlyArray<TranscribeModelInstallStatus>
  readonly languages: ReadonlyArray<{ readonly code: string; readonly label: string }>
  readonly downloadProgress: TranscribeLocalDownloadProgress | null
}

export type DesktopDictationPushEvent =
  | { readonly kind: "partial"; readonly sessionId: string; readonly text: string }
  | { readonly kind: "download_progress"; readonly progress: TranscribeLocalDownloadProgress }
  | { readonly kind: "status"; readonly status: DesktopDictationStatus }

interface ActiveSession {
  readonly id: string
  readonly chunks: Array<Buffer>
  totalBytes: number
  lastPartialAtMs: number
  partialInFlight: boolean
  lastPartialText: string
}

const MAX_SESSION_PCM_BYTES = 16_000 * 4 * 120 // 120 seconds of 16 kHz mono f32
const PARTIAL_MIN_INTERVAL_MS = 750
const PARTIAL_MIN_BYTES = 16_000 * 4 * 0.5 // 0.5 seconds

const DesktopDictationConfigWireSchema = Schema.fromJsonString(
  Schema.Struct({
    modelId: Schema.optional(Schema.String),
    mode: Schema.optional(Schema.String),
    language: Schema.optional(Schema.String),
    quant: Schema.optional(Schema.String)
  })
)

const DEFAULT_CONFIG: DesktopDictationConfig = {
  modelId: "cohere-transcribe-2-nano",
  mode: "clean",
  language: "auto",
  quant: os.totalmem() / (1024 ** 3) <= 16 ? "q8_0" : "bf16"
}

export class DesktopDictationController {
  private readonly supervisor: TranscribeLocalSupervisor
  private readonly configPath: string
  private readonly pushEvent: (event: DesktopDictationPushEvent) => void
  private config: DesktopDictationConfig
  private session: ActiveSession | null = null

  constructor(opts: {
    readonly supervisor: TranscribeLocalSupervisor
    readonly configPath?: string | undefined
    readonly pushEvent?: ((event: DesktopDictationPushEvent) => void) | undefined
  }) {
    this.supervisor = opts.supervisor
    this.configPath =
      opts.configPath ?? path.join(os.homedir(), ".openagents", "desktop", "dictation.json")
    this.pushEvent = opts.pushEvent ?? (() => undefined)
    this.config = this.loadConfig()
  }

  private loadConfig(): DesktopDictationConfig {
    try {
      const text = fs.readFileSync(this.configPath, "utf8")
      const decoded = Schema.decodeUnknownOption(DesktopDictationConfigWireSchema)(text)
      if (Option.isNone(decoded)) {
        return { ...DEFAULT_CONFIG }
      }
      const raw = decoded.value
      const modelId: CohereTranscribeModelId =
        raw.modelId === "cohere-transcribe-2-2b"
          ? "cohere-transcribe-2-2b"
          : "cohere-transcribe-2-nano"
      const mode: CohereTranscribeMode = raw.mode === "verbatim" ? "verbatim" : "clean"
      const quant: CohereTranscribeQuant =
        raw.quant === "q8_0" || raw.quant === "bf16" ? raw.quant : DEFAULT_CONFIG.quant
      const langRaw = typeof raw.language === "string" ? raw.language.trim().toLowerCase() : "auto"
      const validLang = COHERE_TRANSCRIBE_LANGUAGES.some((l) => l.code === langRaw) ? langRaw : "auto"
      return { modelId, mode, language: validLang, quant }
    } catch {
      return { ...DEFAULT_CONFIG }
    }
  }

  readonly getStatusEffect = Effect.fn("DesktopDictationController.getStatus")(function*(
    this: DesktopDictationController
  ) {
    return this.getStatus()
  })

  private saveConfig(): void {
    try {
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true })
      fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), "utf8")
    } catch {
      // non-fatal
    }
  }

  getStatus(): DesktopDictationStatus {
    const paths = this.supervisor.resolvePaths()
    return {
      supported: paths.supported,
      backend: paths.backend,
      binaryReady: paths.binaryPath !== null && paths.kernelPath !== null,
      micPermission: getMicrophonePermissionStatus(),
      activeSessionId: this.session?.id ?? null,
      config: this.config,
      models: this.supervisor.getModelStatuses(),
      languages: COHERE_TRANSCRIBE_LANGUAGES,
      downloadProgress: this.supervisor.getActiveDownloadProgress()
    }
  }

  setConfig(patch: Partial<DesktopDictationConfig>): DesktopDictationStatus {
    const nextModelId: CohereTranscribeModelId =
      patch.modelId === "cohere-transcribe-2-2b" || patch.modelId === "cohere-transcribe-2-nano"
        ? patch.modelId
        : this.config.modelId
    const nextMode: CohereTranscribeMode =
      patch.mode === "clean" || patch.mode === "verbatim" ? patch.mode : this.config.mode
    const nextQuant: CohereTranscribeQuant =
      patch.quant === "q8_0" || patch.quant === "bf16" ? patch.quant : this.config.quant
    const langCandidate =
      typeof patch.language === "string" ? patch.language.trim().toLowerCase() : this.config.language
    const nextLang = COHERE_TRANSCRIBE_LANGUAGES.some((l) => l.code === langCandidate)
      ? langCandidate
      : this.config.language
    this.config = {
      modelId: nextModelId,
      mode: nextMode,
      language: nextLang,
      quant: nextQuant
    }
    this.saveConfig()
    const status = this.getStatus()
    this.pushEvent({ kind: "status", status })
    return status
  }

  async downloadModel(modelId?: CohereTranscribeModelId): Promise<DesktopDictationStatus> {
    const target = modelId ?? this.config.modelId
    await this.supervisor.downloadModel(target, (progress) => {
      this.pushEvent({ kind: "download_progress", progress })
    })
    const status = this.getStatus()
    this.pushEvent({ kind: "status", status })
    return status
  }

  async startSession(opts?: { readonly requestMicPermission?: boolean | undefined }): Promise<
    | { readonly ok: true; readonly sessionId: string; readonly status: DesktopDictationStatus }
    | { readonly ok: false; readonly error: string; readonly needsDownload?: boolean; readonly status: DesktopDictationStatus }
  > {
    const micPermission =
      opts?.requestMicPermission !== false
        ? await ensureMicrophonePermission()
        : getMicrophonePermissionStatus()
    if (micPermission === "denied") {
      return {
        ok: false,
        error: "Microphone access is denied. Enable Microphone for OpenAgents in System Settings.",
        status: this.getStatus()
      }
    }
    const paths = this.supervisor.resolvePaths()
    if (!paths.supported || !paths.binaryPath || !paths.kernelPath) {
      return {
        ok: false,
        error: "Local dictation engine (psionic-transcribe-serve) is not staged on this device.",
        status: this.getStatus()
      }
    }
    if (!this.supervisor.isModelInstalled(this.config.modelId)) {
      return {
        ok: false,
        needsDownload: true,
        error: `Cohere Transcribe 2 (${this.config.modelId}) is not downloaded yet.`,
        status: this.getStatus()
      }
    }

    // Warm the resident server in the background or await readiness so stop is instant
    await this.supervisor.ensureServerBaseUrl(this.config.modelId, this.config.quant)

    const id = `dict-${crypto.randomBytes(6).toString("hex")}`
    this.session = {
      id,
      chunks: [],
      totalBytes: 0,
      lastPartialAtMs: 0,
      partialInFlight: false,
      lastPartialText: ""
    }
    return { ok: true, sessionId: id, status: this.getStatus() }
  }

  async pushChunk(params: {
    readonly sessionId: string
    readonly pcmBase64: string
    readonly requestPartial?: boolean | undefined
  }): Promise<{ readonly ok: true; readonly partial?: string | undefined } | { readonly ok: false; readonly error: string }> {
    const s = this.session
    if (!s || s.id !== params.sessionId) {
      return { ok: false, error: "No matching active dictation session" }
    }
    const chunk = Buffer.from(params.pcmBase64, "base64")
    if (chunk.byteLength > 0 && s.totalBytes + chunk.byteLength <= MAX_SESSION_PCM_BYTES) {
      s.chunks.push(chunk)
      s.totalBytes += chunk.byteLength
    }

    const now = Date.now()
    if (
      params.requestPartial &&
      !s.partialInFlight &&
      s.totalBytes >= PARTIAL_MIN_BYTES &&
      now - s.lastPartialAtMs >= PARTIAL_MIN_INTERVAL_MS
    ) {
      s.partialInFlight = true
      s.lastPartialAtMs = now
      const snapshotBuf = Buffer.concat(s.chunks)
      const sessionId = s.id
      void this.supervisor
        .transcribeAudio({
          audioBytes: snapshotBuf,
          contentType: "audio/pcm",
          modelId: this.config.modelId,
          quant: this.config.quant,
          mode: this.config.mode,
          language: this.config.language,
          timestamps: false
        })
        .then((res) => {
          if (this.session && this.session.id === sessionId) {
            this.session.lastPartialText = res.text
            this.pushEvent({ kind: "partial", sessionId, text: res.text })
          }
        })
        .catch(() => undefined)
        .finally(() => {
          if (this.session && this.session.id === sessionId) {
            this.session.partialInFlight = false
          }
        })
    }

    return { ok: true, partial: s.lastPartialText }
  }

  async stopSession(sessionId?: string): Promise<
    | { readonly ok: true; readonly text: string; readonly result: TranscribeLocalResult | null }
    | { readonly ok: false; readonly error: string }
  > {
    const s = this.session
    if (!s || (sessionId && s.id !== sessionId)) {
      return { ok: true, text: "", result: null }
    }
    this.session = null
    if (s.totalBytes < 1280) {
      return { ok: true, text: "", result: null }
    }
    const pcm = Buffer.concat(s.chunks)
    try {
      const result = await this.supervisor.transcribeAudio({
        audioBytes: pcm,
        contentType: "audio/pcm",
        modelId: this.config.modelId,
        quant: this.config.quant,
        mode: this.config.mode,
        language: this.config.language,
        timestamps: false
      })
      return { ok: true, text: result.text, result }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  cancelSession(sessionId?: string): { readonly ok: true } {
    if (!sessionId || this.session?.id === sessionId) {
      this.session = null
    }
    return { ok: true }
  }

  async transcribeWav(params: {
    readonly wavBase64: string
    readonly mode?: CohereTranscribeMode | undefined
    readonly language?: string | undefined
    readonly timestamps?: boolean | undefined
  }): Promise<
    | { readonly ok: true; readonly result: TranscribeLocalResult }
    | { readonly ok: false; readonly error: string }
  > {
    try {
      const wavBytes = Buffer.from(params.wavBase64, "base64")
      const result = await this.supervisor.transcribeAudio({
        audioBytes: wavBytes,
        contentType: "audio/wav",
        modelId: this.config.modelId,
        quant: this.config.quant,
        mode: params.mode ?? this.config.mode,
        language: params.language ?? this.config.language,
        timestamps: params.timestamps ?? false
      })
      return { ok: true, result }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async dispose(): Promise<void> {
    this.session = null
    await this.supervisor.dispose()
  }
}
