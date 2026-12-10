// Shared HTTP JSON safety, /api/auth/me parser, and bounded voice-turn uploader for /sarah and /quantum.
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { SarahUiAudioRecording } from "@openagentsinc/ui/voice"
import {
  MAX_VOICE_UPLOAD_WAV_BASE64_CHARS,
  decodeBase64ToUint8,
  fitWavBase64ForUpload,
  type CompletedVoiceTurn
} from "@openagentsinc/voice"

export interface ParsedSarahApiResponse<T> {
  readonly ok: boolean
  readonly status: number
  readonly data: T
  readonly errorMessage: string | null
}

function statusFallbackMessage(status: number, rawBody: string): string {
  if (status === 413) {
    return "Audio recording exceeded upload limit."
  }
  if (status === 429) {
    return "Rate limit reached. Try again in a moment."
  }
  if (status === 401 || status === 403) {
    return "Authentication required."
  }
  if (status === 404) {
    return "Requested service endpoint was not found."
  }
  if (status >= 500) {
    return "Service temporarily unavailable."
  }
  const trimmed = rawBody.trim()
  if (trimmed && !trimmed.startsWith("<") && trimmed.length <= 140) {
    return trimmed
  }
  return `Request failed (HTTP ${status}).`
}

/**
 * Reads an HTTP Response safely without ever throwing a raw `SyntaxError`
 * (`Unexpected token 'R', "Request En"... is not valid JSON`) when an edge proxy
 * or serverless gateway returns plain-text/HTML 413, 404, 502, or 504 bodies.
 */
export async function readSarahApiJson<T extends Record<string, unknown>>(
  res: Response
): Promise<ParsedSarahApiResponse<T>> {
  let rawText = ""
  try {
    if (typeof res.text === "function") {
      rawText = await res.text()
    } else if (typeof res.json === "function") {
      const parsedObj = (await res.json()) as T
      return {
        ok: res.ok,
        status: res.status,
        data: (parsedObj ?? ({} as T)) as T,
        errorMessage: res.ok ? null : statusFallbackMessage(res.status, "")
      }
    }
  } catch (err) {
    recordNonFatalError("web/sarah-api", err, "read-response-body")
    return {
      ok: false,
      status: res.status,
      data: {} as T,
      errorMessage: statusFallbackMessage(res.status, "")
    }
  }

  let parsed: Record<string, unknown> | null = null
  const trimmed = rawText.trim()
  if (trimmed.length > 0) {
    try {
      const val = JSON.parse(trimmed) as unknown
      if (val && typeof val === "object" && !Array.isArray(val)) {
        parsed = val as Record<string, unknown>
      }
    } catch (err) {
      recordNonFatalError("web/sarah-api", err, "parse-response-json")
      parsed = null
    }
  }

  const data = (parsed ?? {}) as T
  const explicitError =
    parsed && typeof parsed["error"] === "string" && parsed["error"].trim().length > 0
      ? parsed["error"].trim()
      : parsed && typeof parsed["detail"] === "string" && parsed["detail"].trim().length > 0
        ? parsed["detail"].trim()
        : parsed && typeof parsed["title"] === "string" && parsed["title"].trim().length > 0
          ? parsed["title"].trim()
          : null

  return {
    ok: res.ok && parsed !== null,
    status: res.status,
    data,
    errorMessage: explicitError ?? (!res.ok || parsed === null ? statusFallbackMessage(res.status, rawText) : null)
  }
}

export interface ParsedAuthMeSummary {
  readonly signedIn: boolean
  readonly workosEnabled: boolean
  readonly label: string
  readonly email: string | null
  readonly githubConnected: boolean
  readonly githubLogin: string | null
}

/**
 * Normalizes `GET /api/auth/me` across both nested production shapes
 * (`principal.{label,email}`, `github.{connected,login}`) and flat test shapes.
 */
export function parseAuthMeSummary(raw: Record<string, unknown>): ParsedAuthMeSummary {
  const principal =
    raw["principal"] && typeof raw["principal"] === "object" && !Array.isArray(raw["principal"])
      ? (raw["principal"] as Record<string, unknown>)
      : null
  const github =
    raw["github"] && typeof raw["github"] === "object" && !Array.isArray(raw["github"])
      ? (raw["github"] as Record<string, unknown>)
      : null

  const label =
    typeof principal?.["label"] === "string"
      ? principal["label"]
      : typeof raw["label"] === "string"
        ? raw["label"]
        : ""
  const email =
    typeof principal?.["email"] === "string"
      ? principal["email"]
      : typeof raw["email"] === "string"
        ? raw["email"]
        : null
  const githubConnected = Boolean(github?.["connected"] ?? raw["githubConnected"])
  const githubLogin =
    typeof github?.["login"] === "string"
      ? github["login"]
      : typeof raw["githubLogin"] === "string"
        ? raw["githubLogin"]
        : null

  return {
    signedIn: Boolean(raw["signedIn"]),
    workosEnabled: Boolean(raw["workosEnabled"]),
    label,
    email,
    githubConnected,
    githubLogin
  }
}

export function createLocalWavObjectUrl(wavBase64: string | null | undefined): string | null {
  if (!wavBase64 || typeof Blob === "undefined" || typeof URL === "undefined") return null
  if (typeof URL.createObjectURL !== "function") return null
  try {
    const bytes = decodeBase64ToUint8(wavBase64)
    if (bytes.byteLength < 44) return null
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return URL.createObjectURL(new Blob([copy.buffer], { type: "audio/wav" }))
  } catch (err) {
    recordNonFatalError("web/sarah-api", err, "create-wav-object-url")
    return null
  }
}

export function mergeSarahAudioRecordings(
  existing: ReadonlyArray<SarahUiAudioRecording>,
  incoming: ReadonlyArray<SarahUiAudioRecording>,
  localBlobUrlsByAudioId: ReadonlyMap<string, string>
): ReadonlyArray<SarahUiAudioRecording> {
  const byId = new Map<string, SarahUiAudioRecording>()
  for (const rec of existing) {
    byId.set(rec.audioId, rec)
  }
  for (const rec of incoming) {
    const localUrl = localBlobUrlsByAudioId.get(rec.audioId)
    const prior = byId.get(rec.audioId)
    byId.set(rec.audioId, {
      ...rec,
      audioUrl: localUrl ?? (prior?.audioUrl?.startsWith("blob:") ? prior.audioUrl : rec.audioUrl)
    })
  }
  return Array.from(byId.values())
}

interface VoiceTurnUploadResponse<TSnap> {
  readonly ok?: boolean
  readonly savedAudio?: ReadonlyArray<{
    readonly audioId?: string
    readonly role?: "user" | "assistant"
  }>
  readonly snapshot?: TSnap
}

/**
 * Uploads a completed voice turn while keeping EVERY HTTP POST strictly below
 * serverless payload limits (~2.6 MB max base64 per request vs Vercel's 4.5 MB cap),
 * splitting user + assistant WAVs into two bounded requests when needed and falling
 * back to transcript-only persistence if an audio upload is rejected by a proxy.
 */
export async function uploadBoundedSarahVoiceTurn<TSnap>(options: {
  readonly endpoint: string
  readonly sessionToken: string | null
  readonly turn: CompletedVoiceTurn
  readonly fetchFn: (url: string, init: RequestInit) => Promise<Response>
  readonly localBlobUrlsByAudioId: Map<string, string>
}): Promise<TSnap | null> {
  const userFitted = fitWavBase64ForUpload(
    options.turn.userAudioWavBase64,
    options.turn.userAudioSampleRateHz ?? 16_000,
    options.turn.userAudioDurationMs ?? 0,
    MAX_VOICE_UPLOAD_WAV_BASE64_CHARS
  )
  const assistantFitted = fitWavBase64ForUpload(
    options.turn.assistantAudioWavBase64,
    options.turn.assistantAudioSampleRateHz ?? 24_000,
    options.turn.assistantAudioDurationMs ?? 0,
    MAX_VOICE_UPLOAD_WAV_BASE64_CHARS
  )

  const registerSavedBlobs = (
    saved: ReadonlyArray<{ readonly audioId?: string; readonly role?: "user" | "assistant" }> | undefined,
    sentUserB64: string | null,
    sentAssistantB64: string | null
  ) => {
    if (!saved) return
    for (const item of saved) {
      if (!item.audioId || options.localBlobUrlsByAudioId.has(item.audioId)) continue
      const srcB64 =
        item.role === "user"
          ? (options.turn.userAudioWavBase64 ?? sentUserB64)
          : item.role === "assistant"
            ? (options.turn.assistantAudioWavBase64 ?? sentAssistantB64)
            : null
      const blobUrl = createLocalWavObjectUrl(srcB64)
      if (blobUrl) {
        options.localBlobUrlsByAudioId.set(item.audioId, blobUrl)
      }
    }
  }

  const postPart = async (payload: Record<string, unknown>) => {
    const res = await options.fetchFn(options.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(payload)
    })
    return readSarahApiJson<VoiceTurnUploadResponse<TSnap> & Record<string, unknown>>(res)
  }

  const combinedChars =
    (userFitted?.wavBase64.length ?? 0) + (assistantFitted?.wavBase64.length ?? 0)
  const splitNeeded =
    Boolean(userFitted && assistantFitted) && combinedChars > MAX_VOICE_UPLOAD_WAV_BASE64_CHARS

  let latestSnapshot: TSnap | null = null
  let transcriptPersisted = false

  if (splitNeeded && userFitted && assistantFitted) {
    const first = await postPart({
      sessionToken: options.sessionToken,
      userText: options.turn.userText,
      assistantText: options.turn.assistantText,
      userAudioWavBase64: userFitted.wavBase64,
      userAudioSampleRateHz: userFitted.sampleRateHz,
      userAudioDurationMs: userFitted.durationMs
    })
    if (first.ok && first.data.ok) {
      transcriptPersisted = true
      registerSavedBlobs(first.data.savedAudio, userFitted.wavBase64, null)
      if (first.data.snapshot) latestSnapshot = first.data.snapshot
    }

    const second = await postPart({
      sessionToken: options.sessionToken,
      userText: transcriptPersisted ? "" : options.turn.userText,
      assistantText: transcriptPersisted ? "" : options.turn.assistantText,
      assistantAudioWavBase64: assistantFitted.wavBase64,
      assistantAudioSampleRateHz: assistantFitted.sampleRateHz,
      assistantAudioDurationMs: assistantFitted.durationMs
    })
    if (second.ok && second.data.ok) {
      transcriptPersisted = true
      registerSavedBlobs(second.data.savedAudio, null, assistantFitted.wavBase64)
      if (second.data.snapshot) latestSnapshot = second.data.snapshot
    }
  } else {
    const single = await postPart({
      sessionToken: options.sessionToken,
      userText: options.turn.userText,
      assistantText: options.turn.assistantText,
      ...(userFitted
        ? {
            userAudioWavBase64: userFitted.wavBase64,
            userAudioSampleRateHz: userFitted.sampleRateHz,
            userAudioDurationMs: userFitted.durationMs
          }
        : {}),
      ...(assistantFitted
        ? {
            assistantAudioWavBase64: assistantFitted.wavBase64,
            assistantAudioSampleRateHz: assistantFitted.sampleRateHz,
            assistantAudioDurationMs: assistantFitted.durationMs
          }
        : {})
    })
    if (single.ok && single.data.ok) {
      transcriptPersisted = true
      registerSavedBlobs(
        single.data.savedAudio,
        userFitted?.wavBase64 ?? null,
        assistantFitted?.wavBase64 ?? null
      )
      if (single.data.snapshot) latestSnapshot = single.data.snapshot
    }
  }

  // Guaranteed transcript fallback if an upstream proxy rejected audio bytes (e.g. 413/502)
  if (
    !transcriptPersisted &&
    (options.turn.userText.trim().length > 0 || options.turn.assistantText.trim().length > 0)
  ) {
    const fallback = await postPart({
      sessionToken: options.sessionToken,
      userText: options.turn.userText,
      assistantText: options.turn.assistantText
    })
    if (fallback.ok && fallback.data.ok && fallback.data.snapshot) {
      latestSnapshot = fallback.data.snapshot
    }
  }

  return latestSnapshot
}
