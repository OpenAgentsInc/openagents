import { VoiceError } from "./contracts.ts"

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta"

export const DEFAULT_VOICE_TOKEN_TIMEOUT_MS = 10_000

export interface MintEphemeralTokenOptions {
  readonly apiKey: string
  readonly uses?: number | undefined
  readonly expireMinutes?: number | undefined
  readonly newSessionExpireMinutes?: number | undefined
  readonly nowMs?: number | undefined
  readonly timeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export interface MintedEphemeralToken {
  readonly name: string
  readonly expireTime: string
  readonly newSessionExpireTime: string
}

async function runFetchWithVoiceTimeout<T>(options: {
  readonly timeoutMs?: number | undefined
  readonly operationLabel: string
  readonly run: (signal: AbortSignal) => Promise<T>
}): Promise<T> {
  const timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_VOICE_TOKEN_TIMEOUT_MS)
  const controller = new AbortController()
  let timedOut = false
  let timeoutId: ReturnType<typeof setTimeout> | null = null

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      timedOut = true
      const timeoutError = new VoiceError({
        code: "request_timeout",
        message: `${options.operationLabel} timed out after ${timeoutMs}ms.`
      })
      try {
        controller.abort(timeoutError)
      } catch {
        // ignore abort errors
      }
      reject(timeoutError)
    }, timeoutMs)
  })

  try {
    const task = options.run(controller.signal)
    task.catch(() => {})
    return await Promise.race([task, timeoutPromise])
  } catch (err) {
    if (err instanceof VoiceError) {
      throw err
    }
    if (
      timedOut ||
      controller.signal.aborted ||
      (err instanceof Error && err.name === "AbortError")
    ) {
      throw new VoiceError({
        code: "request_timeout",
        message: `${options.operationLabel} timed out after ${timeoutMs}ms.`,
        cause: err
      })
    }
    throw err
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId)
      timeoutId = null
    }
  }
}

/**
 * Mints a short-lived ephemeral token for direct client-to-Gemini Live API
 * WebSockets (`BidiGenerateContentConstrained?access_token=...`) so long-lived
 * API keys stay strictly inside Electron Main or a backend server.
 */
export async function mintGeminiEphemeralToken(
  options: MintEphemeralTokenOptions
): Promise<MintedEphemeralToken> {
  const apiKey = options.apiKey.trim()
  if (!apiKey) {
    throw new VoiceError({
      code: "auth_missing",
      message: "Gemini API key is required to mint an ephemeral voice token."
    })
  }
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const now = options.nowMs ?? Date.now()
  const expireMinutes = Math.max(1, Math.min(30, options.expireMinutes ?? 30))
  const newSessionExpireMinutes = Math.max(1, Math.min(expireMinutes, options.newSessionExpireMinutes ?? 2))
  const expireTime = new Date(now + expireMinutes * 60_000).toISOString()
  const newSessionExpireTime = new Date(now + newSessionExpireMinutes * 60_000).toISOString()

  const parsed = await runFetchWithVoiceTimeout({
    timeoutMs: options.timeoutMs,
    operationLabel: "Minting Gemini Live ephemeral token",
    run: async (signal) => {
      const response = await fetchFn(`${GEMINI_API_BASE}/auth_tokens`, {
        method: "POST",
        headers: {
          "x-goog-api-key": apiKey,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          uses: options.uses ?? 1,
          expireTime,
          newSessionExpireTime
        }),
        signal
      })

      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(0, 300)
        throw new VoiceError({
          code: "token_mint_failed",
          message: `Failed to mint Gemini Live ephemeral token (HTTP ${response.status})${detail ? `: ${detail}` : ""}`
        })
      }

      return (await response.json()) as Record<string, unknown>
    }
  })

  const name = typeof parsed["name"] === "string" ? parsed["name"].trim() : ""
  if (!name) {
    throw new VoiceError({
      code: "token_mint_failed",
      message: "Gemini auth_tokens response omitted token name."
    })
  }

  return {
    name,
    expireTime,
    newSessionExpireTime
  }
}

export interface GeminiPrebuiltVoiceEntry {
  readonly id: string
  readonly displayName: string
  readonly languageCode: string
  readonly gender?: string | undefined
  readonly description?: string | undefined
}

export interface ListGeminiPrebuiltVoicesOptions {
  readonly apiKey: string
  readonly pageSize?: number | undefined
  readonly pageToken?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export async function listGeminiPrebuiltVoices(
  options: ListGeminiPrebuiltVoicesOptions
): Promise<{
  readonly voices: ReadonlyArray<GeminiPrebuiltVoiceEntry>
  readonly nextPageToken: string | null
}> {
  const apiKey = options.apiKey.trim()
  if (!apiKey) {
    throw new VoiceError({
      code: "auth_missing",
      message: "Gemini API key is required to list prebuilt voices."
    })
  }
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const url = new URL(`${GEMINI_API_BASE}/voices`)
  url.searchParams.set("type", "prebuilt")
  if (options.pageSize) url.searchParams.set("pageSize", String(options.pageSize))
  if (options.pageToken) url.searchParams.set("pageToken", options.pageToken)

  const parsed = await runFetchWithVoiceTimeout({
    timeoutMs: options.timeoutMs,
    operationLabel: "Listing Gemini prebuilt voices",
    run: async (signal) => {
      const response = await fetchFn(url.toString(), {
        headers: { "x-goog-api-key": apiKey },
        signal
      })
      if (!response.ok) {
        throw new VoiceError({
          code: "protocol_error",
          message: `Failed to list Gemini prebuilt voices (HTTP ${response.status})`
        })
      }
      return (await response.json()) as Record<string, unknown>
    }
  })
  const rawVoices = Array.isArray(parsed["voices"]) ? parsed["voices"] : []
  const voices: Array<GeminiPrebuiltVoiceEntry> = []
  for (const item of rawVoices) {
    if (!item || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const id = typeof rec["id"] === "string" ? rec["id"] : ""
    const displayName =
      typeof rec["display_name"] === "string"
        ? rec["display_name"]
        : typeof rec["displayName"] === "string"
          ? rec["displayName"]
          : id
    if (!id) continue
    voices.push({
      id,
      displayName,
      languageCode:
        typeof rec["language_code"] === "string"
          ? rec["language_code"]
          : typeof rec["languageCode"] === "string"
            ? rec["languageCode"]
            : "en-US",
      ...(typeof rec["gender"] === "string" ? { gender: rec["gender"] } : {}),
      ...(typeof rec["description"] === "string" ? { description: rec["description"] } : {})
    })
  }
  const nextPageToken =
    typeof parsed["next_page_token"] === "string"
      ? parsed["next_page_token"]
      : typeof parsed["nextPageToken"] === "string"
        ? parsed["nextPageToken"]
        : null
  return { voices, nextPageToken }
}
