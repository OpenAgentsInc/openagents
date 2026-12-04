// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 Antigravity & centralized MCP client schemas #14345).
import { Schema } from "effect"

export const AppAntigravityAuthMode = Schema.Literals([
  "oauth_personal",
  "oauth_business",
  "vertex_adc",
  "api_key"
])
export type AppAntigravityAuthMode = typeof AppAntigravityAuthMode.Type

export const AppAntigravityProfileMode = Schema.Literals(["shared", "isolated"])
export type AppAntigravityProfileMode = typeof AppAntigravityProfileMode.Type

export const AppAntigravityExecutionMode = Schema.Literals([
  "default",
  "accept-edits",
  "auto",
  "plan"
])
export type AppAntigravityExecutionMode = typeof AppAntigravityExecutionMode.Type

export const AppAntigravityEffort = Schema.Literals(["", "low", "medium", "high", "xhigh", "max"])
export type AppAntigravityEffort = typeof AppAntigravityEffort.Type

export const AppAntigravityQuotaBucket = Schema.Struct({
  modelGroup: Schema.String,
  bucketName: Schema.String,
  window: Schema.Literals(["5h", "weekly"]),
  usedPercent: Schema.Number,
  remainingFraction: Schema.Number,
  resetsAtMs: Schema.NullOr(Schema.Number),
  disabled: Schema.Boolean
})
export type AppAntigravityQuotaBucket = typeof AppAntigravityQuotaBucket.Type

export const AppAntigravityDiscoveredModel = Schema.Struct({
  id: Schema.String,
  label: Schema.String
})
export type AppAntigravityDiscoveredModel = typeof AppAntigravityDiscoveredModel.Type

export const AppAntigravityDelegateStatus = Schema.Struct({
  enabled: Schema.Boolean,
  installed: Schema.Boolean,
  configured: Schema.Boolean,
  ready: Schema.Boolean,
  binaryPath: Schema.NullOr(Schema.String),
  binarySource: Schema.NullOr(Schema.Literals(["custom", "managed", "system"])),
  detectedVersion: Schema.NullOr(Schema.String),
  latestAvailableVersion: Schema.NullOr(Schema.String),
  minVersionMet: Schema.Boolean,
  authMode: AppAntigravityAuthMode,
  profileMode: AppAntigravityProfileMode,
  hasApiKey: Schema.Boolean,
  tierName: Schema.NullOr(Schema.String),
  tierId: Schema.NullOr(Schema.String),
  tierUpgradeUri: Schema.NullOr(Schema.String),
  quotaBuckets: Schema.Array(AppAntigravityQuotaBucket),
  availableModels: Schema.Array(AppAntigravityDiscoveredModel),
  availableModes: Schema.Array(AppAntigravityExecutionMode),
  activeRuns: Schema.Number,
  installInProgress: Schema.Boolean,
  loginInProgress: Schema.Boolean,
  awaitingAuthCodePaste: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  checkedAtMs: Schema.Number
})
export type AppAntigravityDelegateStatus = typeof AppAntigravityDelegateStatus.Type

export const AppAntigravityPrefsSnapshot = Schema.Struct({
  enabled: Schema.Boolean,
  binaryPath: Schema.String,
  authMode: AppAntigravityAuthMode,
  profileMode: AppAntigravityProfileMode,
  model: Schema.String,
  effort: AppAntigravityEffort,
  executionMode: AppAntigravityExecutionMode,
  enableSandbox: Schema.Boolean,
  gcpProject: Schema.String,
  gcpLocation: Schema.String,
  shareMcpServers: Schema.Boolean,
  worktreeByDefault: Schema.Boolean,
  autoResumeAfterUsageLimit: Schema.Boolean,
  disableTelemetry: Schema.Boolean
})
export type AppAntigravityPrefsSnapshot = typeof AppAntigravityPrefsSnapshot.Type

export const AppAntigravityUiState = Schema.Struct({
  status: Schema.NullOr(AppAntigravityDelegateStatus),
  binaryPathDraft: Schema.String,
  modelDraft: Schema.String,
  effort: AppAntigravityEffort,
  executionMode: AppAntigravityExecutionMode,
  enableSandbox: Schema.Boolean,
  gcpProjectDraft: Schema.String,
  gcpLocationDraft: Schema.String,
  shareMcpServers: Schema.Boolean,
  worktreeByDefault: Schema.Boolean,
  autoResumeAfterUsageLimit: Schema.Boolean,
  disableTelemetry: Schema.Boolean,
  apiKeyDraft: Schema.String,
  authCodeDraft: Schema.String,
  authorizeUrl: Schema.NullOr(Schema.String),
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String)
})
export type AppAntigravityUiState = typeof AppAntigravityUiState.Type

export const INITIAL_APP_ANTIGRAVITY_UI_STATE: AppAntigravityUiState = {
  status: null,
  binaryPathDraft: "",
  modelDraft: "",
  effort: "",
  executionMode: "auto",
  enableSandbox: true,
  gcpProjectDraft: "",
  gcpLocationDraft: "global",
  shareMcpServers: true,
  worktreeByDefault: false,
  autoResumeAfterUsageLimit: false,
  disableTelemetry: true,
  apiKeyDraft: "",
  authCodeDraft: "",
  authorizeUrl: null,
  busy: false,
  error: null
}

export const AppMcpTransportKind = Schema.Literals(["stdio", "http", "sse"])
export type AppMcpTransportKind = typeof AppMcpTransportKind.Type

export const AppMcpServerRecord = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  displayName: Schema.String,
  transport: AppMcpTransportKind,
  command: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  catalogId: Schema.NullOr(Schema.String),
  hasAccessToken: Schema.Boolean,
  supportsOAuth: Schema.Boolean
})
export type AppMcpServerRecord = typeof AppMcpServerRecord.Type

export const AppMcpCatalogItem = Schema.Struct({
  catalogId: Schema.String,
  name: Schema.String,
  displayName: Schema.String,
  description: Schema.String,
  transport: AppMcpTransportKind,
  supportsOAuth: Schema.Boolean
})
export type AppMcpCatalogItem = typeof AppMcpCatalogItem.Type

export const AppMcpStateSnapshot = Schema.Struct({
  repoRoot: Schema.String,
  servers: Schema.Array(AppMcpServerRecord),
  excludedServerIds: Schema.Array(Schema.String),
  catalog: Schema.Array(AppMcpCatalogItem),
  revision: Schema.Number,
  gatewayEndpoint: Schema.NullOr(Schema.String)
})
export type AppMcpStateSnapshot = typeof AppMcpStateSnapshot.Type

export const AppMcpUiState = Schema.Struct({
  snapshot: Schema.NullOr(AppMcpStateSnapshot),
  customNameDraft: Schema.String,
  customTransport: AppMcpTransportKind,
  customTargetDraft: Schema.String,
  customTokenDraft: Schema.String,
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String)
})
export type AppMcpUiState = typeof AppMcpUiState.Type

export const INITIAL_APP_MCP_UI_STATE: AppMcpUiState = {
  snapshot: null,
  customNameDraft: "",
  customTransport: "http",
  customTargetDraft: "",
  customTokenDraft: "",
  busy: false,
  error: null
}

const asObj = (raw: unknown): Record<string, unknown> | null =>
  typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null

const asStr = (raw: unknown, fallback = ""): string =>
  typeof raw === "string" ? raw : fallback

const asNum = (raw: unknown, fallback = 0): number =>
  typeof raw === "number" && Number.isFinite(raw) ? raw : fallback

const asBool = (raw: unknown, fallback = false): boolean =>
  typeof raw === "boolean" ? raw : fallback

export function parseAntigravityDelegateStatus(
  raw: unknown
): AppAntigravityDelegateStatus | null {
  const r = asObj(raw)
  if (!r || typeof r["enabled"] !== "boolean") return null
  const authMode: AppAntigravityAuthMode =
    r["authMode"] === "oauth_business" ||
    r["authMode"] === "vertex_adc" ||
    r["authMode"] === "api_key"
      ? r["authMode"]
      : "oauth_personal"
  const profileMode: AppAntigravityProfileMode =
    r["profileMode"] === "isolated" ? "isolated" : "shared"
  const binarySource =
    r["binarySource"] === "custom" ||
    r["binarySource"] === "managed" ||
    r["binarySource"] === "system"
      ? r["binarySource"]
      : null
  const rawBuckets = Array.isArray(r["quotaBuckets"]) ? r["quotaBuckets"] : []
  const quotaBuckets: Array<AppAntigravityQuotaBucket> = []
  for (const item of rawBuckets) {
    const b = asObj(item)
    if (!b) continue
    quotaBuckets.push({
      modelGroup: asStr(b["modelGroup"], "Gemini"),
      bucketName: asStr(b["bucketName"], "Quota"),
      window: b["window"] === "weekly" ? "weekly" : "5h",
      usedPercent: asNum(b["usedPercent"], 0),
      remainingFraction: asNum(b["remainingFraction"], 1),
      resetsAtMs: typeof b["resetsAtMs"] === "number" ? b["resetsAtMs"] : null,
      disabled: asBool(b["disabled"], false)
    })
  }
  const rawModels = Array.isArray(r["availableModels"]) ? r["availableModels"] : []
  const availableModels: Array<AppAntigravityDiscoveredModel> = []
  for (const m of rawModels) {
    const mo = asObj(m)
    if (!mo || typeof mo["id"] !== "string") continue
    availableModels.push({
      id: mo["id"],
      label: asStr(mo["label"], mo["id"])
    })
  }
  const rawModes = Array.isArray(r["availableModes"]) ? r["availableModes"] : []
  const availableModes = rawModes.filter(
    (x): x is AppAntigravityExecutionMode =>
      x === "default" || x === "accept-edits" || x === "auto" || x === "plan"
  )
  const rawUpgrade = typeof r["tierUpgradeUri"] === "string" ? r["tierUpgradeUri"].trim() : ""
  const safeUpgradeUri = (() => {
    if (!rawUpgrade) return null
    try {
      const parsed = new URL(rawUpgrade)
      return parsed.protocol === "https:" &&
        (parsed.hostname === "google.com" || parsed.hostname.endsWith(".google.com"))
        ? parsed.toString()
        : null
    } catch {
      return null
    }
  })()

  return {
    enabled: asBool(r["enabled"]),
    installed: asBool(r["installed"]),
    configured: asBool(r["configured"]),
    ready: asBool(r["ready"]),
    binaryPath: typeof r["binaryPath"] === "string" ? r["binaryPath"] : null,
    binarySource,
    detectedVersion: typeof r["detectedVersion"] === "string" ? r["detectedVersion"] : null,
    latestAvailableVersion:
      typeof r["latestAvailableVersion"] === "string" ? r["latestAvailableVersion"] : null,
    minVersionMet: asBool(r["minVersionMet"]),
    authMode,
    profileMode,
    hasApiKey: asBool(r["hasApiKey"]),
    tierName: typeof r["tierName"] === "string" ? r["tierName"] : null,
    tierId: typeof r["tierId"] === "string" ? r["tierId"] : null,
    tierUpgradeUri: safeUpgradeUri,
    quotaBuckets,
    availableModels,
    availableModes,
    activeRuns: asNum(r["activeRuns"], 0),
    installInProgress: asBool(r["installInProgress"]),
    loginInProgress: asBool(r["loginInProgress"]),
    awaitingAuthCodePaste: asBool(r["awaitingAuthCodePaste"]),
    error: typeof r["error"] === "string" && r["error"].trim() ? r["error"] : null,
    checkedAtMs: asNum(r["checkedAtMs"], 0)
  }
}

export function parseAntigravityDelegatePrefs(
  raw: unknown
): AppAntigravityPrefsSnapshot | null {
  const r = asObj(raw)
  if (!r || typeof r["antigravityDelegateEnabled"] !== "boolean") return null
  const authMode: AppAntigravityAuthMode =
    r["antigravityDelegateAuthMode"] === "oauth_business" ||
    r["antigravityDelegateAuthMode"] === "vertex_adc" ||
    r["antigravityDelegateAuthMode"] === "api_key"
      ? r["antigravityDelegateAuthMode"]
      : "oauth_personal"
  const profileMode: AppAntigravityProfileMode =
    r["antigravityDelegateProfileMode"] === "isolated" ? "isolated" : "shared"
  const effort: AppAntigravityEffort =
    r["antigravityDelegateEffort"] === "low" ||
    r["antigravityDelegateEffort"] === "medium" ||
    r["antigravityDelegateEffort"] === "high" ||
    r["antigravityDelegateEffort"] === "xhigh" ||
    r["antigravityDelegateEffort"] === "max"
      ? r["antigravityDelegateEffort"]
      : ""
  const executionMode: AppAntigravityExecutionMode =
    r["antigravityDelegateExecutionMode"] === "default" ||
    r["antigravityDelegateExecutionMode"] === "accept-edits" ||
    r["antigravityDelegateExecutionMode"] === "plan"
      ? r["antigravityDelegateExecutionMode"]
      : "auto"

  return {
    enabled: asBool(r["antigravityDelegateEnabled"]),
    binaryPath: asStr(r["antigravityDelegateBinaryPath"]).trim(),
    authMode,
    profileMode,
    model: asStr(r["antigravityDelegateModel"]).trim(),
    effort,
    executionMode,
    enableSandbox: asBool(r["antigravityDelegateEnableSandbox"], true),
    gcpProject: asStr(r["antigravityDelegateGcpProject"]).trim(),
    gcpLocation: asStr(r["antigravityDelegateGcpLocation"], "global").trim() || "global",
    shareMcpServers: asBool(r["antigravityDelegateShareMcpServers"], true),
    worktreeByDefault: asBool(r["antigravityDelegateWorktreeByDefault"], false),
    autoResumeAfterUsageLimit: asBool(r["antigravityDelegateAutoResumeAfterUsageLimit"], false),
    disableTelemetry: asBool(r["antigravityDelegateDisableTelemetry"], true)
  }
}

export function parseMcpStateSnapshot(raw: unknown): AppMcpStateSnapshot | null {
  const r = asObj(raw)
  if (!r || !Array.isArray(r["servers"])) return null
  const servers: Array<AppMcpServerRecord> = []
  for (const item of r["servers"]) {
    const s = asObj(item)
    if (!s || typeof s["id"] !== "string" || typeof s["name"] !== "string") continue
    const transport: AppMcpTransportKind =
      s["transport"] === "stdio" || s["transport"] === "sse" ? s["transport"] : "http"
    servers.push({
      id: s["id"],
      name: s["name"],
      displayName: asStr(s["displayName"], s["name"]),
      transport,
      command: typeof s["command"] === "string" ? s["command"] : null,
      url: typeof s["url"] === "string" ? s["url"] : null,
      enabled: asBool(s["enabled"], true),
      catalogId: typeof s["catalogId"] === "string" ? s["catalogId"] : null,
      hasAccessToken: asBool(s["hasAccessToken"], false),
      supportsOAuth: Boolean(s["oauth"])
    })
  }
  const catalog: Array<AppMcpCatalogItem> = []
  const rawCat = Array.isArray(r["catalog"]) ? r["catalog"] : []
  for (const item of rawCat) {
    const c = asObj(item)
    if (!c || typeof c["catalogId"] !== "string" || typeof c["name"] !== "string") continue
    const transport: AppMcpTransportKind =
      c["transport"] === "stdio" || c["transport"] === "sse" ? c["transport"] : "http"
    catalog.push({
      catalogId: c["catalogId"],
      name: c["name"],
      displayName: asStr(c["displayName"], c["name"]),
      description: asStr(c["description"]),
      transport,
      supportsOAuth: asBool(c["supportsOAuth"], false)
    })
  }
  const excludedServerIds = Array.isArray(r["excludedServerIds"])
    ? r["excludedServerIds"].filter((x): x is string => typeof x === "string")
    : []
  return {
    repoRoot: asStr(r["repoRoot"]),
    servers,
    excludedServerIds,
    catalog,
    revision: asNum(r["revision"], 0),
    gatewayEndpoint: typeof r["gatewayEndpoint"] === "string" ? r["gatewayEndpoint"] : null
  }
}
