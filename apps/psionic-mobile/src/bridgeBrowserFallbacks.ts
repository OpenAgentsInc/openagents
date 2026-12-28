/**
 * Browser / Vitest dev-mode fallback helpers for `bridge.ts` (`#15127`).
 *
 * Extracted from `bridge.ts` so the bridge facade remains lean while preserving
 * identical bounded personal-capability (`calendar`, `reminders`, `contacts`,
 * `location`, `timers`) and ephemeral dev-vault behavior outside native WKWebView.
 */
import {
  decodeMirrorBase64Url,
  encodeMirrorBase64Url
} from "@openagentsinc/shared/cloud-mirror.ts"
import {
  PSIONIC_MOBILE_PERSONAL_CAPABILITIES,
  type MobileBridgeRpcParams,
  type MobileCloudVaultRecord,
  type MobilePersonalCapability,
  type MobilePersonalCapabilityResult
} from "@openagentsinc/shared/mobile-bridge.ts"

const DEV_CLOUD_VAULT_KEY = "oa_mobile_dev_cloud_vault"
const DEV_CLIENT_SYNC_SECRET_KEY = "oa_mobile_dev_client_sync_secret_v1"
let inMemoryFallbackClientSecret32: Uint8Array | undefined

const browserCalendarEvents: Array<Record<string, unknown>> = []
const browserReminders: Array<Record<string, unknown>> = []
const browserTimers: Array<Record<string, unknown>> = []
let browserPersonalSeq = 0

export function normalizePersonalCapabilityParams(
  capability: string,
  params: MobileBridgeRpcParams
): { readonly capability: MobilePersonalCapability; readonly normalizedParams: MobileBridgeRpcParams } {
  if (!(PSIONIC_MOBILE_PERSONAL_CAPABILITIES as ReadonlyArray<string>).includes(capability)) {
    throw new Error(`Unsupported personal capability: ${capability}`)
  }
  const cap = capability as MobilePersonalCapability
  const args = params.personalArgs ?? {}
  const actionRaw =
    typeof params.personalAction === "string" && params.personalAction.trim().length > 0
      ? params.personalAction.trim()
      : typeof args["action"] === "string"
        ? args["action"].trim()
        : ""

  if ((cap === "calendar" || cap === "reminders") && actionRaw === "create") {
    const title = typeof args["title"] === "string" ? args["title"].trim() : ""
    if (!title) {
      throw new Error(
        `${cap === "calendar" ? "Calendar" : "Reminders"} create requires a non-empty title`
      )
    }
  }
  if (cap === "contacts") {
    const query = typeof args["query"] === "string" ? args["query"].trim() : ""
    if (!query) throw new Error("Contacts search requires a non-empty query")
  }
  const defaultAction =
    cap === "contacts" ? "search" : cap === "location" ? "read" : cap === "timers" ? "set" : "list"
  return {
    capability: cap,
    normalizedParams: {
      ...params,
      personalCapability: cap,
      personalAction: actionRaw || defaultAction,
      personalArgs: args
    }
  }
}

export function handleBrowserPersonalCapability(
  capability: MobilePersonalCapability,
  params: MobileBridgeRpcParams,
  sourceOverride: MobilePersonalCapabilityResult["source"] = "browser_fallback"
): MobilePersonalCapabilityResult {
  const args = params.personalArgs ?? {}
  const actionRaw =
    typeof params.personalAction === "string" && params.personalAction.trim().length > 0
      ? params.personalAction.trim()
      : typeof args["action"] === "string"
        ? args["action"].trim()
        : ""

  if (capability === "calendar") {
    const op = actionRaw || "list"
    if (op === "create") {
      const title = typeof args["title"] === "string" ? args["title"].trim() : ""
      if (!title) throw new Error("Calendar create requires a non-empty title")
      if (browserCalendarEvents.length >= 64) browserCalendarEvents.shift()
      const event = {
        id: `cal_${++browserPersonalSeq}`,
        title,
        startEpochMs: Date.now()
      }
      browserCalendarEvents.push(event)
      return { capability: "calendar", action: "create", event, source: sourceOverride }
    }
    return {
      capability: "calendar",
      action: "list",
      events: [...browserCalendarEvents],
      source: sourceOverride
    }
  }

  if (capability === "reminders") {
    const op = actionRaw || "list"
    if (op === "create") {
      const title = typeof args["title"] === "string" ? args["title"].trim() : ""
      if (!title) throw new Error("Reminders create requires a non-empty title")
      if (browserReminders.length >= 64) browserReminders.shift()
      const reminder = {
        id: `rem_${++browserPersonalSeq}`,
        title,
        completed: false
      }
      browserReminders.push(reminder)
      return { capability: "reminders", action: "create", reminder, source: sourceOverride }
    }
    if (op === "complete") {
      const targetId = typeof args["reminderId"] === "string" ? args["reminderId"].trim() : ""
      for (const rem of browserReminders) {
        if (rem["id"] === targetId) rem["completed"] = true
      }
      return {
        capability: "reminders",
        action: "complete",
        reminders: [...browserReminders],
        source: sourceOverride
      }
    }
    return {
      capability: "reminders",
      action: "list",
      reminders: [...browserReminders],
      source: sourceOverride
    }
  }

  if (capability === "contacts") {
    const query = typeof args["query"] === "string" ? args["query"].trim() : ""
    if (!query) throw new Error("Contacts search requires a non-empty query")
    return {
      capability: "contacts",
      action: "search",
      contacts: [],
      source: sourceOverride
    }
  }

  if (capability === "location") {
    const accuracy = typeof args["accuracy"] === "string" ? args["accuracy"].trim() : "coarse"
    return {
      capability: "location",
      action: "read",
      location: { accuracy, available: false },
      source: sourceOverride
    }
  }

  if (capability === "timers") {
    const op = actionRaw || "set"
    const nowMs = Date.now()
    for (let i = browserTimers.length - 1; i >= 0; i--) {
      if (Number(browserTimers[i]?.["firesAtMs"] ?? 0) <= nowMs) {
        browserTimers.splice(i, 1)
      }
    }
    if (op === "cancel") {
      const timerId = typeof args["timerId"] === "string" ? args["timerId"].trim() : ""
      const idx = browserTimers.findIndex((t) => t["timerId"] === timerId)
      if (idx >= 0) browserTimers.splice(idx, 1)
      return {
        capability: "timers",
        action: "cancel",
        cancelled: idx >= 0,
        timers: [...browserTimers],
        source: sourceOverride
      }
    }
    if (op === "list") {
      return {
        capability: "timers",
        action: "list",
        timers: [...browserTimers],
        source: sourceOverride
      }
    }
    const durationSecRaw = typeof args["durationSec"] === "number" ? Math.trunc(args["durationSec"]) : 60
    const durationSec = Math.max(1, Math.min(86_400, durationSecRaw))
    const label =
      typeof args["label"] === "string" && args["label"].trim().length > 0
        ? args["label"].trim()
        : "Timer"
    if (browserTimers.length >= 32) browserTimers.shift()
    const timer = {
      timerId: `tmr_${++browserPersonalSeq}`,
      label,
      durationSec,
      firesAtMs: nowMs + durationSec * 1_000
    }
    browserTimers.push(timer)
    return {
      capability: "timers",
      action: "set",
      timer,
      timers: [...browserTimers],
      source: sourceOverride
    }
  }

  throw new Error(`Unsupported personal capability: ${String(capability)}`)
}

export function loadBrowserFallbackCloudVault(): MobileCloudVaultRecord | null {
  if (typeof localStorage === "undefined") return null
  try {
    const raw = localStorage.getItem(DEV_CLOUD_VAULT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    return typeof parsed === "object" && parsed !== null
      ? (parsed as MobileCloudVaultRecord)
      : null
  } catch {
    return null
  }
}

export function resolveOrCreateBrowserClientSecret32(overrideB64Url?: string | undefined): Uint8Array {
  if (overrideB64Url && overrideB64Url.trim().length > 0) {
    const decoded = decodeMirrorBase64Url(overrideB64Url.trim())
    if (decoded.byteLength === 32) {
      inMemoryFallbackClientSecret32 = decoded
      if (typeof localStorage !== "undefined") {
        try {
          localStorage.setItem(DEV_CLIENT_SYNC_SECRET_KEY, encodeMirrorBase64Url(decoded))
        } catch (err) {
          void String(err)
        }
      }
      return decoded
    }
  }
  const vaultSecret = loadBrowserFallbackCloudVault()?.clientSyncSecretBase64Url
  if (vaultSecret) {
    try {
      const decoded = decodeMirrorBase64Url(vaultSecret)
      if (decoded.byteLength === 32) return decoded
    } catch (err) {
      void String(err)
    }
  }
  if (typeof localStorage !== "undefined") {
    try {
      const stored = localStorage.getItem(DEV_CLIENT_SYNC_SECRET_KEY)
      if (stored) {
        const decoded = decodeMirrorBase64Url(stored)
        if (decoded.byteLength === 32) return decoded
      }
    } catch (err) {
      void String(err)
    }
  }
  if (inMemoryFallbackClientSecret32 && inMemoryFallbackClientSecret32.byteLength === 32) {
    return inMemoryFallbackClientSecret32
  }
  const generated = globalThis.crypto.getRandomValues(new Uint8Array(32))
  inMemoryFallbackClientSecret32 = generated
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(DEV_CLIENT_SYNC_SECRET_KEY, encodeMirrorBase64Url(generated))
    } catch (err) {
      void String(err)
    }
  }
  return generated
}

export function saveBrowserFallbackCloudVault(record: MobileCloudVaultRecord | null): void {
  if (record?.clientSyncSecretBase64Url) {
    try {
      resolveOrCreateBrowserClientSecret32(record.clientSyncSecretBase64Url)
    } catch (err) {
      void String(err)
    }
  }
  if (typeof localStorage === "undefined") return
  try {
    if (record === null) {
      localStorage.removeItem(DEV_CLOUD_VAULT_KEY)
    } else {
      localStorage.setItem(DEV_CLOUD_VAULT_KEY, JSON.stringify(record))
    }
  } catch (err) {
    void String(err)
  }
}
