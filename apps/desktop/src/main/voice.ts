// Firm reason: 6 (Electron main voice token broker and macOS microphone permission helper — Electron safeStorage/systemPreferences exist only in Node/TS).
import { safeStorage, systemPreferences } from "electron"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  GEMINI_LIVE_DEFAULT_MODEL,
  GEMINI_LIVE_DEFAULT_VOICE,
  type VoiceConfigSnapshot,
  type VoiceKeySource
} from "@openagentsinc/voice/contracts"
import { mintGeminiEphemeralToken } from "@openagentsinc/voice/tokens"
import { resolveLoginShellEnv } from "./shell-env.ts"
import type { DesktopStore } from "./storage.ts"

export const VOICE_GEMINI_API_KEY_SECRET_NAME = "voice.gemini.apiKey"

export interface ResolvedVoiceApiKey {
  readonly apiKey: string | null
  readonly source: VoiceKeySource
}

function readOpenCodeGoogleApiKey(env: Record<string, string | undefined>): string | null {
  const candidates: Array<string> = []
  const xdgData = env["XDG_DATA_HOME"]?.trim()
  if (xdgData) {
    candidates.push(path.join(xdgData, "opencode", "auth.json"))
  }
  candidates.push(path.join(os.homedir(), ".local", "share", "opencode", "auth.json"))

  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>
      const google = parsed["google"]
      if (google && typeof google === "object" && !Array.isArray(google)) {
        const key = (google as Record<string, unknown>)["key"]
        if (typeof key === "string" && key.trim().length > 0) {
          return key.trim()
        }
      }
    } catch {
      // ignore unreadable auth files
    }
  }
  return null
}

/**
 * Resolves the Gemini API key inside Electron Main (never exposed directly to
 * the renderer). Priority: encrypted Desktop secret -> env/login shell ->
 * local OpenCode Google auth.
 */
export async function resolveVoiceGeminiApiKey(
  store: DesktopStore
): Promise<ResolvedVoiceApiKey> {
  const stored = store.getSecret(VOICE_GEMINI_API_KEY_SECRET_NAME, safeStorage)?.trim()
  if (stored) {
    return { apiKey: stored, source: "desktop_secret" }
  }

  const directEnv = (process.env["GEMINI_API_KEY"] ?? process.env["GOOGLE_API_KEY"] ?? "").trim()
  if (directEnv) {
    return { apiKey: directEnv, source: "env" }
  }

  const shellEnv = await resolveLoginShellEnv().catch(() => process.env as Record<string, string>)
  const shellKey = (shellEnv["GEMINI_API_KEY"] ?? shellEnv["GOOGLE_API_KEY"] ?? "").trim()
  if (shellKey) {
    return { apiKey: shellKey, source: "env" }
  }

  const openCodeKey = readOpenCodeGoogleApiKey(shellEnv)
  if (openCodeKey) {
    return { apiKey: openCodeKey, source: "opencode_auth" }
  }

  return { apiKey: null, source: "none" }
}

export function getMicrophonePermissionStatus(): VoiceConfigSnapshot["micPermission"] {
  if (process.platform !== "darwin") return "granted"
  try {
    const status = systemPreferences.getMediaAccessStatus("microphone")
    if (status === "granted") return "granted"
    if (status === "denied" || status === "restricted") return "denied"
    if (status === "not-determined") return "not-determined"
    return "unknown"
  } catch {
    return "unknown"
  }
}

export async function ensureMicrophonePermission(): Promise<VoiceConfigSnapshot["micPermission"]> {
  if (process.platform !== "darwin") return "granted"
  try {
    const current = systemPreferences.getMediaAccessStatus("microphone")
    if (current === "granted") return "granted"
    if (current === "not-determined") {
      const granted = await systemPreferences.askForMediaAccess("microphone")
      return granted ? "granted" : "denied"
    }
    return "denied"
  } catch {
    return "unknown"
  }
}

export async function getDesktopVoiceConfig(
  store: DesktopStore
): Promise<VoiceConfigSnapshot> {
  const resolved = await resolveVoiceGeminiApiKey(store)
  return {
    configured: resolved.apiKey !== null,
    source: resolved.source,
    model: GEMINI_LIVE_DEFAULT_MODEL,
    voiceName: GEMINI_LIVE_DEFAULT_VOICE,
    micPermission: getMicrophonePermissionStatus()
  }
}

export async function mintDesktopVoiceSessionToken(
  store: DesktopStore,
  options?: { readonly requestMicPermission?: boolean | undefined }
): Promise<
  | {
      readonly ok: true
      readonly authToken: string
      readonly expiresAt: string
      readonly model: string
      readonly voiceName: string
      readonly source: VoiceKeySource
      readonly micPermission: VoiceConfigSnapshot["micPermission"]
    }
  | {
      readonly ok: false
      readonly error: string
      readonly configured: boolean
      readonly source: VoiceKeySource
      readonly micPermission: VoiceConfigSnapshot["micPermission"]
    }
> {
  const micPermission =
    options?.requestMicPermission !== false
      ? await ensureMicrophonePermission()
      : getMicrophonePermissionStatus()

  const resolved = await resolveVoiceGeminiApiKey(store)
  if (!resolved.apiKey) {
    return {
      ok: false,
      error: "No Gemini API key found. Add one below (or set GEMINI_API_KEY) to connect to Sarah (Sulafat).",
      configured: false,
      source: "none",
      micPermission
    }
  }

  try {
    const minted = await mintGeminiEphemeralToken({
      apiKey: resolved.apiKey,
      uses: 1,
      expireMinutes: 30,
      newSessionExpireMinutes: 2
    })
    return {
      ok: true,
      authToken: minted.name,
      expiresAt: minted.expireTime,
      model: GEMINI_LIVE_DEFAULT_MODEL,
      voiceName: GEMINI_LIVE_DEFAULT_VOICE,
      source: resolved.source,
      micPermission
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      configured: true,
      source: resolved.source,
      micPermission
    }
  }
}
