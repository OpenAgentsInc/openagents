// Firm reason: 6 (Electron main Local Psionic Sarah voice session broker and macOS microphone permission helper — Electron systemPreferences/safeStorage exist only in Node/TS).
import { systemPreferences } from "electron"
import type { VoiceConfigSnapshot, VoiceKeySource } from "@openagentsinc/voice/contracts"
import {
  DEFAULT_DESKTOP_SARAH_MODEL,
  getDesktopSarahVoicePreset,
  probeSarahPsionicStack,
  resetDesktopSarahSession,
  type SarahPsionicStackStatus
} from "./sarahPsionicVoice.ts"
import type { DesktopStore } from "./storage.ts"

export const VOICE_GEMINI_API_KEY_SECRET_NAME = "voice.gemini.apiKey"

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
  _store: DesktopStore
): Promise<VoiceConfigSnapshot & { readonly mode: "psionic_local"; readonly stack: SarahPsionicStackStatus }> {
  const stack = await probeSarahPsionicStack()
  return {
    configured: true,
    source: "desktop_secret" as VoiceKeySource,
    model: DEFAULT_DESKTOP_SARAH_MODEL,
    voiceName: getDesktopSarahVoicePreset(),
    micPermission: getMicrophonePermissionStatus(),
    mode: "psionic_local",
    stack
  }
}

export async function mintDesktopVoiceSessionToken(
  _store: DesktopStore,
  options?: { readonly requestMicPermission?: boolean | undefined; readonly preserveConversation?: boolean | undefined }
): Promise<{
  readonly ok: true
  readonly mode: "psionic_local"
  readonly authToken: string
  readonly expiresAt: string
  readonly model: string
  readonly voiceName: string
  readonly source: VoiceKeySource
  readonly micPermission: VoiceConfigSnapshot["micPermission"]
  readonly stack: SarahPsionicStackStatus
}> {
  const micPermission =
    options?.requestMicPermission !== false
      ? await ensureMicrophonePermission()
      : getMicrophonePermissionStatus()

  if (!options?.preserveConversation) {
    resetDesktopSarahSession()
  }
  const stack = await probeSarahPsionicStack()
  return {
    ok: true,
    mode: "psionic_local",
    authToken: "psionic-local-sarah",
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    model: DEFAULT_DESKTOP_SARAH_MODEL,
    voiceName: getDesktopSarahVoicePreset(),
    source: "desktop_secret",
    micPermission,
    stack
  }
}
