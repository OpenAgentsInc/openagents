import { Schema } from "effect"

/**
 * Lightweight, zero-dependency typed message catalog foundation for OpenAgents UI.
 *
 * All UI copy keys are strictly typed against `EN_MESSAGES`. Non-English locales
 * provide partial overrides that deterministically fall back to English so tests
 * and runtime views never render raw missing keys.
 */
export const SupportedLocale = Schema.Literals(["en", "es", "fr", "de", "ja"])
export type SupportedLocale = typeof SupportedLocale.Type

export interface LocaleDescriptor {
  readonly code: SupportedLocale
  readonly label: string
  readonly nativeLabel: string
}

export const SUPPORTED_LOCALES: ReadonlyArray<LocaleDescriptor> = [
  { code: "en", label: "English", nativeLabel: "English" },
  { code: "es", label: "Spanish", nativeLabel: "Español" },
  { code: "fr", label: "French", nativeLabel: "Français" },
  { code: "de", label: "German", nativeLabel: "Deutsch" },
  { code: "ja", label: "Japanese", nativeLabel: "日本語" }
]

export const EN_MESSAGES = {
  "common.save": "Save",
  "common.saving": "Saving…",
  "common.cancel": "Cancel",
  "common.decline": "Decline",
  "common.refresh": "Refresh",
  "common.refreshing": "Refreshing…",
  "common.copy": "Copy",
  "common.copied": "Copied",
  "common.enabled": "Enabled",
  "common.disabled": "Disabled",
  "common.locked": "Locked by policy",
  "common.unmanaged": "Unmanaged",

  "settings.nav.general": "General",
  "settings.nav.accounts": "Connected Accounts",
  "settings.nav.notifications": "Notifications",
  "settings.nav.voice": "Voice",
  "settings.nav.usage": "Usage & Credits",
  "settings.nav.diagnostics": "Diagnostics",
  "settings.diagnostics.title": "Diagnostics & Policy",
  "settings.diagnostics.description":
    "Inspect Convex, Sandbox, and Desktop connection health, recent traces, host resource pressure, OTLP export, enterprise policy, and display language.",

  "diagnostics.connections.title": "Connection Health",
  "diagnostics.connections.convex": "Convex Sync",
  "diagnostics.connections.sandbox": "Cloud Sandbox",
  "diagnostics.connections.desktop": "Desktop Hosts",
  "diagnostics.connections.healthy": "Healthy",
  "diagnostics.connections.degraded": "Degraded",
  "diagnostics.connections.offline": "Offline",
  "diagnostics.connections.unconfigured": "Not configured",
  "diagnostics.connections.onlineCount": "{online} of {total} online",

  "diagnostics.resources.title": "Host CPU & Memory",
  "diagnostics.resources.cpuLoad": "CPU Load (1m)",
  "diagnostics.resources.memoryUsed": "Memory Used",
  "diagnostics.resources.processRss": "Process RSS",
  "diagnostics.resources.uptime": "Process Uptime",
  "diagnostics.resources.pressureNormal": "Host CPU and memory headroom look healthy.",
  "diagnostics.resources.pressureElevated":
    "Elevated host resource pressure detected ({reason}). Consider closing idle sandboxes or terminals.",
  "diagnostics.resources.pressureCritical":
    "Critical host resource pressure detected ({reason}). Background turns may stall until resources recover.",

  "diagnostics.traces.title": "Recent Trace IDs",
  "diagnostics.traces.empty": "No recent traces recorded yet.",
  "diagnostics.traces.copyAria": "Copy trace ID {traceId}",
  "diagnostics.traces.stepsCount": "{count} steps",

  "diagnostics.otlp.title": "OpenTelemetry (OTLP) Export",
  "diagnostics.otlp.description":
    "Export server spans and diagnostics to an OTLP/HTTP collector.",
  "diagnostics.otlp.enableLabel": "Enable OTLP export",
  "diagnostics.otlp.endpointLabel": "OTLP HTTP Endpoint",
  "diagnostics.otlp.endpointPlaceholder": "https://otel.example.com/v1/traces",
  "diagnostics.otlp.protocolLabel": "Transport Protocol",
  "diagnostics.otlp.save": "Save OTLP config",
  "diagnostics.otlp.saved": "OTLP export configuration saved.",
  "diagnostics.otlp.lockedNotice":
    "OTLP export settings are locked by your organization's managed policy.",

  "diagnostics.policy.title": "Enterprise Managed Policy",
  "diagnostics.policy.unmanagedDescription":
    "No machine-wide or environment managed policy is active.",
  "diagnostics.policy.maxRuntimeMode": "Max runtime mode",
  "diagnostics.policy.allowedProviders": "Allowed providers",
  "diagnostics.policy.webhooks": "Inbound webhooks",
  "diagnostics.policy.previewTunnel": "Preview tunnel",
  "diagnostics.policy.lockedSettings": "Locked settings",
  "diagnostics.policy.allAllowed": "All providers allowed",
  "diagnostics.policy.allowed": "Allowed",
  "diagnostics.policy.blocked": "Blocked",

  "diagnostics.locale.title": "Display Language",
  "diagnostics.locale.description":
    "Preview localized UI catalog strings (English default with catalog fallback).",

  "pushHooks.branch": "Branch",
  "pushHooks.remote": "Remote",
  "pushHooks.hookFile": "Hook file",
  "pushHooks.configuredHook": "Configured hook",
  "pushHooks.digest": "SHA-256 digest",
  "pushHooks.heading": "Repository push hooks require approval",
  "pushHooks.nonBypassNote":
    "Non-bypass mode verified these exact Git hooks. Any change before push aborts automatically.",

  "secretRequest.saveSecurely": "Save securely",
  "secretRequest.decline": "Decline",
  "secretRequest.directInput": "Direct input",
  "secretRequest.onePasswordRef": "1Password (op://)",
  "secretRequest.sourceLabel": "Secret source",
  "secretRequest.defaultPlaceholder": "Paste secret value",
  "secretRequest.openHost": "Open {host}",
  "secretRequest.showValue": "Show {label}",
  "secretRequest.hideValue": "Hide {label}",
  "secretRequest.privacyMemory":
    "Delivered to session memory only — never written to transcripts or Convex events.",
  "secretRequest.privacyFile":
    "Kept out of chat transcripts in a private 0600 file readable by session commands.",
  "secretRequest.statusSaved": "Resolved securely and kept out of transcripts",
  "secretRequest.statusDeclined": "Declined",
  "secretRequest.statusCancelled": "Request ended",
  "secretRequest.invalidReference":
    "Use a 1Password reference like op://vault/item/field.",
  "secretRequest.emptyValueError": "Enter a value for every required field before saving."
} as const

export type MessageKey = keyof typeof EN_MESSAGES
export type MessageCatalog = Readonly<Partial<Record<MessageKey, string>>>

const LOCALE_CATALOGS: Readonly<Record<SupportedLocale, MessageCatalog>> = {
  en: EN_MESSAGES,
  es: {
    "common.save": "Guardar",
    "common.saving": "Guardando…",
    "common.cancel": "Cancelar",
    "common.decline": "Rechazar",
    "common.refresh": "Actualizar",
    "common.copy": "Copiar",
    "common.copied": "Copiado",
    "settings.nav.diagnostics": "Diagnósticos",
    "settings.diagnostics.title": "Diagnósticos y Políticas",
    "diagnostics.connections.title": "Estado de Conexión",
    "diagnostics.resources.title": "CPU y Memoria del Host",
    "diagnostics.traces.title": "IDs de Trazas Recientes",
    "diagnostics.otlp.title": "Exportación OpenTelemetry (OTLP)",
    "diagnostics.policy.title": "Política Administrada",
    "diagnostics.locale.title": "Idioma de Interfaz",
    "secretRequest.saveSecurely": "Guardar de forma segura",
    "secretRequest.decline": "Rechazar"
  },
  fr: {
    "common.save": "Enregistrer",
    "common.saving": "Enregistrement…",
    "common.cancel": "Annuler",
    "common.decline": "Refuser",
    "common.refresh": "Actualiser",
    "common.copy": "Copier",
    "common.copied": "Copié",
    "settings.nav.diagnostics": "Diagnostics",
    "settings.diagnostics.title": "Diagnostics et Politique",
    "diagnostics.connections.title": "État des Connexions",
    "diagnostics.resources.title": "CPU et Mémoire Hôte",
    "diagnostics.traces.title": "IDs de Traces Récents",
    "diagnostics.otlp.title": "Export OpenTelemetry (OTLP)",
    "diagnostics.policy.title": "Politique d'Entreprise",
    "diagnostics.locale.title": "Langue d'Affichage",
    "secretRequest.saveSecurely": "Enregistrer en toute sécurité",
    "secretRequest.decline": "Refuser"
  },
  de: {
    "common.save": "Speichern",
    "common.saving": "Speichern…",
    "common.cancel": "Abbrechen",
    "common.decline": "Ablehnen",
    "common.refresh": "Aktualisieren",
    "common.copy": "Kopieren",
    "common.copied": "Kopiert",
    "settings.nav.diagnostics": "Diagnose",
    "settings.diagnostics.title": "Diagnose & Richtlinien",
    "diagnostics.connections.title": "Verbindungsstatus",
    "diagnostics.resources.title": "Host-CPU & Speicher",
    "diagnostics.traces.title": "Aktuelle Trace-IDs",
    "diagnostics.otlp.title": "OpenTelemetry (OTLP) Export",
    "diagnostics.policy.title": "Unternehmensrichtlinie",
    "diagnostics.locale.title": "Anzeigesprache",
    "secretRequest.saveSecurely": "Sicher speichern",
    "secretRequest.decline": "Ablehnen"
  },
  ja: {
    "common.save": "保存",
    "common.saving": "保存中…",
    "common.cancel": "キャンセル",
    "common.decline": "拒否",
    "common.refresh": "更新",
    "common.copy": "コピー",
    "common.copied": "コピー済み",
    "settings.nav.diagnostics": "診断",
    "settings.diagnostics.title": "診断とポリシー",
    "diagnostics.connections.title": "接続ステータス",
    "diagnostics.resources.title": "ホスト CPU とメモリ",
    "diagnostics.traces.title": "最近のトレース ID",
    "diagnostics.otlp.title": "OpenTelemetry (OTLP) エクスポート",
    "diagnostics.policy.title": "エンタープライズ管理ポリシー",
    "diagnostics.locale.title": "表示言語",
    "secretRequest.saveSecurely": "安全に保存",
    "secretRequest.decline": "拒否"
  }
}

export type InterpolationParams = Readonly<Record<string, string | number>>

export const isSupportedLocale = (value: string): value is SupportedLocale =>
  value === "en" || value === "es" || value === "fr" || value === "de" || value === "ja"

export const normalizeLocale = (raw: string | null | undefined): SupportedLocale => {
  if (!raw) return "en"
  const base = raw.trim().toLowerCase().split(/[-_]/)[0] ?? ""
  return isSupportedLocale(base) ? base : "en"
}

const interpolate = (template: string, params?: InterpolationParams): string => {
  if (!params) return template
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return match
    return String(params[name])
  })
}

let activeLocale: SupportedLocale = "en"
const localeListeners = new Set<(locale: SupportedLocale) => void>()

export const getActiveLocale = (): SupportedLocale => activeLocale

export const setActiveLocale = (locale: SupportedLocale): SupportedLocale => {
  const next = isSupportedLocale(locale) ? locale : "en"
  if (next === activeLocale) return activeLocale
  activeLocale = next
  for (const listener of [...localeListeners]) {
    try {
      listener(next)
    } catch {
      // isolate subscriber errors
    }
  }
  return activeLocale
}

export const subscribeLocale = (listener: (locale: SupportedLocale) => void): (() => void) => {
  localeListeners.add(listener)
  return () => {
    localeListeners.delete(listener)
  }
}

/**
 * Translate a typed message key using the requested or active locale, with deterministic
 * fallback to English (`EN_MESSAGES`) and `{param}` interpolation.
 */
export const t = (
  key: MessageKey,
  params?: InterpolationParams,
  locale: SupportedLocale = activeLocale
): string => {
  const catalog = LOCALE_CATALOGS[locale] ?? EN_MESSAGES
  const template = catalog[key] ?? EN_MESSAGES[key]
  return interpolate(template, params)
}

export type Translator = (key: MessageKey, params?: InterpolationParams) => string

export const createTranslator = (locale: SupportedLocale = "en"): Translator =>
  (key, params) => t(key, params, locale)

export const formatPlural = (count: number, singular: string, plural: string): string =>
  count === 1 ? singular : plural
