// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: cli-and-chats, #14322).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  type DesktopChatsOptions,
  type DesktopChatsRequest,
  type DesktopChatsResponse,
  handleDesktopChatsRequest as sharedHandleDesktopChatsRequest,
  scrubChatSecrets
} from "@openagentsinc/shared/node/desktop-chat-history.ts"
import { isObj, type UnknownRecord } from "./bridge-types.ts"

export const DESKTOP_CHATS_COMMAND_PREFIX = "__oa_chats__ "

export const DESKTOP_CHATS_REFUSAL_CODE = "chats_read_disabled"

export const DESKTOP_CHATS_DISABLED_ERROR =
  "Desktop chat history reading is disabled on this host. Restart desktop-host-bridge.mjs with --allow-chat-history (or OA_ALLOW_CHAT_HISTORY=1) to opt in."

export { scrubChatSecrets }

export const handleDesktopChatsRequest = (
  req: unknown,
  opts: DesktopChatsOptions = {}
): DesktopChatsResponse => {
  if (!req || typeof req !== "object" || Array.isArray(req)) {
    return {
      ok: false,
      code: "invalid_request",
      error: "Desktop chats request must be a JSON object."
    }
  }
  return sharedHandleDesktopChatsRequest(req as DesktopChatsRequest, opts)
}

export interface DiscoveredProviderModel {
  readonly id: string
  readonly label: string
  readonly supportsEffort: boolean
  readonly supportsPlan: boolean
  readonly supportsVision: boolean
  readonly contextWindow: number
}

export type LocalDiscoveryProvider = "anthropic" | "openai" | "google"

const LOCAL_DISCOVERY_DEFAULT_MODELS: Readonly<
  Record<LocalDiscoveryProvider, ReadonlyArray<DiscoveredProviderModel>>
> = {
  anthropic: [
    {
      id: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 200_000
    },
    {
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 200_000
    },
    {
      id: "claude-haiku-5-5",
      label: "Claude Haiku 5.5",
      supportsEffort: false,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 200_000
    }
  ],
  openai: [
    {
      id: "gpt-6.1-sol",
      label: "GPT-6.1 Sol",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 272_000
    },
    {
      id: "gpt-6-astra",
      label: "GPT-6 Astra",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 272_000
    },
    {
      id: "gpt-6-luna",
      label: "GPT-6 Luna",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 272_000
    }
  ],
  google: [
    {
      id: "gemini-4-neon",
      label: "Gemini 4 Neon",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 1_000_000
    },
    {
      id: "gemini-4-carbon",
      label: "Gemini 4 Carbon",
      supportsEffort: true,
      supportsPlan: true,
      supportsVision: true,
      contextWindow: 1_000_000
    }
  ]
}

const CODEX_PLAN_LABELS: Readonly<Record<string, string>> = {
  free: "Free",
  go: "Go",
  plus: "Plus",
  pro: "Pro",
  prolite: "Pro Lite",
  promax: "Pro Max",
  team: "Team",
  business: "Business",
  enterprise: "Enterprise",
  edu: "Edu"
}

const sanitizeDiscoverySlug = (raw: unknown, fallback = "default"): string => {
  const clean = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  return clean.length > 0 ? clean : fallback
}

const MAX_DISCOVERY_JSON_BYTES = 2 * 1024 * 1024

const SAFE_DISCOVERY_MODEL_ID_RE = /^[a-zA-Z0-9._:/-]{1,96}$/

const SECRET_DISCOVERY_MODEL_ID_RE =
  /(?<![A-Za-z0-9])(?:sk-(?:proj-|ant-|live-|test-|svcacct-|or-)?[A-Za-z0-9_-]{8,}|sk_(?:live|test)_[A-Za-z0-9_-]{6,}|oa_sess_[A-Za-z0-9_-]{6,}|nsec1[A-Za-z0-9]{6,}|eyJ[A-Za-z0-9_-]{6,}|AIza[0-9A-Za-z_-]{10,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{10,}|github_pat_|xox[baprs]-|\bbearer\b)/i

const sanitizeDiscoveryText = (raw: unknown, maxLen = 120): string =>
  scrubChatSecrets(
    String(raw ?? "")
      .replace(/[\r\n\0]+/g, " ")
      .trim()
  ).slice(0, maxLen)

const sanitizeDiscoveredModel = (m: unknown): DiscoveredProviderModel | null => {
  if (!isObj(m)) return null
  const slugVal = m["slug"]
  const idVal = m["id"]
  const rawId =
    typeof slugVal === "string"
      ? slugVal.replace(/[\r\n\0]+/g, " ").trim()
      : typeof idVal === "string"
        ? idVal.replace(/[\r\n\0]+/g, " ").trim()
        : ""
  if (!rawId) return null
  const scrubbedId = sanitizeDiscoveryText(rawId, 96)
  if (
    !scrubbedId ||
    scrubbedId !== rawId ||
    !SAFE_DISCOVERY_MODEL_ID_RE.test(scrubbedId) ||
    SECRET_DISCOVERY_MODEL_ID_RE.test(scrubbedId)
  ) {
    return null
  }
  const dispVal = m["display_name"]
  const labelVal = m["label"]
  const rawLabel =
    typeof dispVal === "string" && dispVal.trim()
      ? dispVal.trim()
      : typeof labelVal === "string" && labelVal.trim()
        ? labelVal.trim()
        : scrubbedId
  const scrubbedLabel = sanitizeDiscoveryText(rawLabel, 96)
  const cleanLabel =
    scrubbedLabel.length > 0 &&
    !scrubbedLabel.includes("[REDACTED") &&
    !SECRET_DISCOVERY_MODEL_ID_RE.test(scrubbedLabel)
      ? scrubbedLabel
      : scrubbedId
  const cwSnake = m["context_window"]
  const cwCamel = m["contextWindow"]
  const contextWindow =
    typeof cwSnake === "number" && Number.isFinite(cwSnake) && cwSnake > 0
      ? Math.floor(cwSnake)
      : typeof cwCamel === "number" && Number.isFinite(cwCamel) && cwCamel > 0
        ? Math.floor(cwCamel)
        : 272_000
  return {
    id: scrubbedId,
    label: cleanLabel,
    supportsEffort: typeof m["supportsEffort"] === "boolean" ? m["supportsEffort"] : true,
    supportsPlan: typeof m["supportsPlan"] === "boolean" ? m["supportsPlan"] : true,
    supportsVision: typeof m["supportsVision"] === "boolean" ? m["supportsVision"] : true,
    contextWindow
  }
}

const sanitizeDiscoveredModels = (
  list: unknown,
  fallback: ReadonlyArray<DiscoveredProviderModel> = [],
  maxCount = 16
): Array<DiscoveredProviderModel> => {
  if (!Array.isArray(list)) return [...fallback]
  const out: Array<DiscoveredProviderModel> = []
  const seen = new Set<string>()
  for (const item of list) {
    const clean = sanitizeDiscoveredModel(item)
    if (!clean || seen.has(clean.id)) continue
    seen.add(clean.id)
    out.push(clean)
    if (out.length >= maxCount) break
  }
  return out.length > 0 ? out : [...fallback]
}

export interface StatLike {
  readonly isFile?: (() => boolean) | undefined
  readonly size?: number | undefined
}

export type ExistsSyncFn = (p: string) => boolean
export type ReadFileSyncFn = (p: string, enc: BufferEncoding) => string
export type StatSyncFn = (p: string) => StatLike
export type AccessSyncFn = (p: string, mode?: number) => void

const safeReadJsonFile = (
  filePath: string,
  existsFn: ExistsSyncFn,
  readFileFn: ReadFileSyncFn,
  statFn?: StatSyncFn | undefined
): UnknownRecord | null => {
  try {
    if (!existsFn(filePath)) return null
    if (typeof statFn === "function") {
      const st = statFn(filePath)
      if (st && typeof st.isFile === "function" && !st.isFile()) return null
      if (st && typeof st.size === "number" && st.size > MAX_DISCOVERY_JSON_BYTES) return null
    }
    const raw = readFileFn(filePath, "utf8")
    if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_DISCOVERY_JSON_BYTES) {
      return null
    }
    const parsed: unknown = JSON.parse(raw)
    return isObj(parsed) ? parsed : null
  } catch {
    return null
  }
}

const extractSafeJwtProfileSummary = (rawJwt: unknown): string | null => {
  if (typeof rawJwt !== "string") return null
  const parts = rawJwt.split(".")
  if (parts.length !== 3 || !parts[1]) return null
  try {
    const payload: unknown = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))
    if (!isObj(payload)) return null
    const email = typeof payload["email"] === "string" ? payload["email"].trim() : ""
    const authClaim = isObj(payload["https://api.openai.com/auth"])
      ? payload["https://api.openai.com/auth"]
      : null
    const rawPlan =
      authClaim && typeof authClaim["chatgpt_plan_type"] === "string"
        ? authClaim["chatgpt_plan_type"].trim().toLowerCase()
        : typeof payload["chatgpt_plan_type"] === "string"
          ? payload["chatgpt_plan_type"].trim().toLowerCase()
          : ""
    const planLabel = rawPlan ? (CODEX_PLAN_LABELS[rawPlan] ?? rawPlan) : ""
    if (!email && !planLabel) return null
    return email && planLabel ? `${email} (${planLabel})` : email || `ChatGPT ${planLabel}`
  } catch {
    return null
  }
}

const splitDirList = (raw: unknown): Array<string> =>
  String(raw ?? "")
    .split(/[,\n]/)
    .flatMap((part) => part.split(path.delimiter))
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

export interface ProbeLocalProviderClisOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly homeDir?: string | undefined
  readonly pathEnv?: string | undefined
  readonly existsSync?: ExistsSyncFn | undefined
  readonly readFileSync?: ReadFileSyncFn | undefined
  readonly statSync?: StatSyncFn | undefined
  readonly accessSync?: AccessSyncFn | undefined
  readonly hostId?: string | undefined
  readonly hostLabel?: string | undefined
}

export interface DiscoveredCliAccount {
  readonly providerAccountId: string
  readonly provider: LocalDiscoveryProvider
  readonly label: string
  readonly authKind: "local_cli_discovered"
  readonly executionScope: "local_only"
  readonly identitySummary: string
  readonly availableModels: ReadonlyArray<DiscoveredProviderModel>
  readonly status: "connected"
  readonly statusDetail?: string | undefined
  readonly cliName: string
  readonly profileHint?: string | undefined
}

export interface ProbeLocalProviderClisResult {
  readonly accounts: ReadonlyArray<DiscoveredCliAccount>
  readonly installedTools: ReadonlyArray<string>
  readonly capabilityTags: ReadonlyArray<string>
}

export const probeLocalProviderClis = (
  probeOpts: ProbeLocalProviderClisOptions = {}
): ProbeLocalProviderClisResult => {
  const env = probeOpts.env ?? process.env
  const homeDir = probeOpts.homeDir !== undefined ? String(probeOpts.homeDir) : os.homedir()
  const hasHomeDir = homeDir.trim().length > 0
  const pathEnv = probeOpts.pathEnv !== undefined ? probeOpts.pathEnv : (env["PATH"] || "")
  const existsFn: ExistsSyncFn = probeOpts.existsSync ?? ((p) => fs.existsSync(p))
  const readFileFn: ReadFileSyncFn =
    probeOpts.readFileSync ?? ((p, enc) => fs.readFileSync(p, enc))
  const statFn: StatSyncFn = probeOpts.statSync ?? ((p) => fs.statSync(p))
  const accessFn: AccessSyncFn = probeOpts.accessSync ?? ((p, mode) => fs.accessSync(p, mode))
  const hostSlug = sanitizeDiscoverySlug(probeOpts.hostId || "workstation", "workstation").slice(
    0,
    28
  )
  const hostLabel = probeOpts.hostLabel ? sanitizeDiscoveryText(probeOpts.hostLabel, 48) : ""

  const isExecutableFile = (candidatePath: string): boolean => {
    try {
      if (!existsFn(candidatePath)) return false
      const st = statFn(candidatePath)
      if (st && typeof st.isFile === "function" && !st.isFile()) return false
      if (typeof accessFn === "function") {
        accessFn(candidatePath, fs.constants.X_OK)
      }
      return true
    } catch {
      return false
    }
  }

  const findBinary = (name: string, extraCandidates: ReadonlyArray<string> = []): boolean => {
    const dirs = String(pathEnv || "")
      .split(path.delimiter)
      .filter(Boolean)
    for (const dir of dirs) {
      if (isExecutableFile(path.join(dir, name))) return true
    }
    for (const candidate of extraCandidates) {
      if (isExecutableFile(candidate)) return true
    }
    return false
  }

  const installedTools: Array<string> = []
  const capabilityTags: Array<string> = []
  const accounts: Array<DiscoveredCliAccount> = []
  const seenAccountIds = new Set<string>()

  const pushAccount = (entry: {
    readonly providerAccountId: string
    readonly provider: LocalDiscoveryProvider
    readonly label: string
    readonly identitySummary: string
    readonly availableModels: unknown
    readonly statusDetail?: string | undefined
    readonly cliName: string
    readonly profileHint?: string | undefined
  }): void => {
    if (!entry.providerAccountId || seenAccountIds.has(entry.providerAccountId)) return
    seenAccountIds.add(entry.providerAccountId)
    const fallbackModels = LOCAL_DISCOVERY_DEFAULT_MODELS[entry.provider] ?? []
    accounts.push({
      providerAccountId: entry.providerAccountId,
      provider: entry.provider,
      label: sanitizeDiscoveryText(entry.label, 96),
      authKind: "local_cli_discovered",
      executionScope: "local_only",
      identitySummary: sanitizeDiscoveryText(entry.identitySummary, 160),
      availableModels: sanitizeDiscoveredModels(entry.availableModels, fallbackModels, 16),
      status: "connected",
      ...(entry.statusDetail
        ? { statusDetail: sanitizeDiscoveryText(entry.statusDetail, 200) }
        : {}),
      cliName: entry.cliName,
      ...(entry.profileHint ? { profileHint: sanitizeDiscoveryText(entry.profileHint, 64) } : {})
    })
  }

  // 1. Claude Code CLI (`claude`, respecting `CLAUDE_CONFIG_DIR` and optional `OA_CLAUDE_CONFIG_DIRS`)
  const claudeInstalled = findBinary("claude", [
    ...(hasHomeDir ? [path.join(homeDir, ".local", "bin", "claude")] : []),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude"
  ])
  if (claudeInstalled) installedTools.push("claude")

  const claudeProfiles: Array<{
    readonly profileName: string
    readonly configDir: string
    readonly accountJsonPath: string
    readonly isDefault: boolean
  }> = []
  const explicitClaudeDir =
    typeof env["CLAUDE_CONFIG_DIR"] === "string" ? env["CLAUDE_CONFIG_DIR"].trim() : ""
  if (explicitClaudeDir.length > 0) {
    const resolved = path.resolve(explicitClaudeDir)
    claudeProfiles.push({
      profileName: path.basename(resolved) || "custom",
      configDir: resolved,
      accountJsonPath: path.join(resolved, ".claude.json"),
      isDefault: false
    })
  } else if (hasHomeDir) {
    claudeProfiles.push({
      profileName: "default",
      configDir: path.join(homeDir, ".claude"),
      accountJsonPath: path.join(homeDir, ".claude.json"),
      isDefault: true
    })
  }
  for (const extraDir of splitDirList(env["OA_CLAUDE_CONFIG_DIRS"])) {
    const resolved = path.resolve(extraDir)
    if (!claudeProfiles.some((p) => p.configDir === resolved)) {
      claudeProfiles.push({
        profileName: path.basename(resolved) || "profile",
        configDir: resolved,
        accountJsonPath: path.join(resolved, ".claude.json"),
        isDefault: false
      })
    }
  }

  let claudeConnectedCount = 0
  for (const prof of claudeProfiles) {
    const claudeJson = safeReadJsonFile(prof.accountJsonPath, existsFn, readFileFn, statFn)
    const oauthAcc = claudeJson && isObj(claudeJson["oauthAccount"]) ? claudeJson["oauthAccount"] : null
    const credsPath = path.join(prof.configDir, ".credentials.json")
    const hasCredsFile = Boolean(existsFn(credsPath))
    const hasSignedInAccount = Boolean(oauthAcc || hasCredsFile)
    if (!hasSignedInAccount) continue

    claudeConnectedCount += 1
    const email =
      oauthAcc && typeof oauthAcc["emailAddress"] === "string"
        ? oauthAcc["emailAddress"].trim()
        : ""
    const displayName =
      oauthAcc && typeof oauthAcc["displayName"] === "string"
        ? oauthAcc["displayName"].trim()
        : ""
    const orgName =
      oauthAcc && typeof oauthAcc["organizationName"] === "string"
        ? oauthAcc["organizationName"].trim()
        : ""
    const billingType =
      oauthAcc && typeof oauthAcc["billingType"] === "string"
        ? oauthAcc["billingType"].trim()
        : ""
    const idParts = [email || displayName || "Claude CLI login", orgName, billingType].filter(
      Boolean
    )
    const profileSlug = sanitizeDiscoverySlug(prof.profileName, "default")
    const profileTag = prof.isDefault ? "" : ` (${prof.profileName})`

    pushAccount({
      providerAccountId: `local_${hostSlug}_claude_${profileSlug}`,
      provider: "anthropic",
      label: `Claude CLI${profileTag}${hostLabel ? ` · ${hostLabel}` : ""}`,
      identitySummary: idParts.join(" · "),
      availableModels: [...LOCAL_DISCOVERY_DEFAULT_MODELS.anthropic],
      statusDetail: "Local workstation Claude CLI session (local_only)",
      cliName: "claude",
      profileHint: prof.profileName
    })
  }
  if (claudeInstalled || claudeConnectedCount > 0) {
    capabilityTags.push(
      `cli_auth:v1:claude:anthropic:${claudeConnectedCount > 0 ? "connected" : "installed"}`
    )
  }

  // 2. OpenAI Codex CLI (`codex`, respecting `CODEX_HOME` and optional `OA_CODEX_HOMES`)
  const codexInstalled = findBinary("codex", [
    ...(hasHomeDir ? [path.join(homeDir, ".local", "bin", "codex")] : []),
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex"
  ])
  if (codexInstalled) installedTools.push("codex")

  const codexHomes: Array<{
    readonly profileName: string
    readonly homePath: string
    readonly isDefault: boolean
  }> = []
  const explicitCodexHome = typeof env["CODEX_HOME"] === "string" ? env["CODEX_HOME"].trim() : ""
  if (explicitCodexHome.length > 0) {
    const primaryCodexHome = path.resolve(explicitCodexHome)
    codexHomes.push({
      profileName: path.basename(primaryCodexHome) || "custom",
      homePath: primaryCodexHome,
      isDefault: false
    })
  } else if (hasHomeDir) {
    codexHomes.push({
      profileName: "default",
      homePath: path.join(homeDir, ".codex"),
      isDefault: true
    })
  }
  for (const extraHome of splitDirList(env["OA_CODEX_HOMES"])) {
    const resolved = path.resolve(extraHome)
    if (!codexHomes.some((h) => h.homePath === resolved)) {
      codexHomes.push({
        profileName: path.basename(resolved) || "profile",
        homePath: resolved,
        isDefault: false
      })
    }
  }

  let codexConnectedCount = 0
  for (const home of codexHomes) {
    const authJson = safeReadJsonFile(
      path.join(home.homePath, "auth.json"),
      existsFn,
      readFileFn,
      statFn
    )
    if (!authJson) continue
    const tokens = isObj(authJson["tokens"]) ? authJson["tokens"] : null
    const hasOAuthTokens = Boolean(
      (tokens && typeof tokens["access_token"] === "string" && tokens["access_token"].trim().length > 0) ||
        (tokens && typeof tokens["refresh_token"] === "string" && tokens["refresh_token"].trim().length > 0) ||
        (tokens && typeof tokens["id_token"] === "string" && tokens["id_token"].trim().length > 0)
    )
    const hasApiKey = Boolean(
      typeof authJson["OPENAI_API_KEY"] === "string" && authJson["OPENAI_API_KEY"].trim().length > 0
    )
    if (!hasOAuthTokens && !hasApiKey) continue

    codexConnectedCount += 1
    const jwtSummary = hasOAuthTokens ? extractSafeJwtProfileSummary(tokens?.["id_token"]) : null
    const modeLabel = hasOAuthTokens ? "ChatGPT OAuth (local CLI)" : "OpenAI API Key (local CLI)"
    const identitySummary = jwtSummary || modeLabel

    let models: Array<DiscoveredProviderModel> = [...LOCAL_DISCOVERY_DEFAULT_MODELS.openai]
    const modelsCache = safeReadJsonFile(
      path.join(home.homePath, "models_cache.json"),
      existsFn,
      readFileFn,
      statFn
    )
    if (modelsCache && Array.isArray(modelsCache["models"]) && modelsCache["models"].length > 0) {
      const visible = modelsCache["models"].filter(
        (m) => isObj(m) && (m["visibility"] === undefined || m["visibility"] === "list")
      )
      models = sanitizeDiscoveredModels(visible, LOCAL_DISCOVERY_DEFAULT_MODELS.openai, 16)
    }

    const profileSlug = sanitizeDiscoverySlug(home.profileName, "default")
    const profileTag = home.isDefault ? "" : ` (${home.profileName})`
    pushAccount({
      providerAccountId: `local_${hostSlug}_codex_${profileSlug}`,
      provider: "openai",
      label: `Codex CLI${profileTag}${hostLabel ? ` · ${hostLabel}` : ""}`,
      identitySummary,
      availableModels: models,
      statusDetail: "Local workstation Codex CLI session (local_only)",
      cliName: "codex",
      profileHint: home.profileName
    })
  }
  if (codexInstalled || codexConnectedCount > 0) {
    capabilityTags.push(
      `cli_auth:v1:codex:openai:${codexConnectedCount > 0 ? "connected" : "installed"}`
    )
  }

  // 3. Antigravity (`agy`) & Gemini CLI (`gemini`), respecting `GEMINI_HOME`
  const explicitGeminiHome = typeof env["GEMINI_HOME"] === "string" ? env["GEMINI_HOME"].trim() : ""
  const geminiHome =
    explicitGeminiHome.length > 0
      ? path.resolve(explicitGeminiHome)
      : hasHomeDir
        ? path.join(homeDir, ".gemini")
        : ""

  const agyInstalled = findBinary("agy", [
    ...(hasHomeDir ? [path.join(homeDir, ".local", "bin", "agy")] : []),
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy"
  ])
  if (agyInstalled) installedTools.push("agy")

  const agyTokenExists =
    geminiHome.length > 0 &&
    Boolean(existsFn(path.join(geminiHome, "antigravity-acp", "acp_token.json")))
  const agySettings =
    geminiHome.length > 0
      ? safeReadJsonFile(
          path.join(geminiHome, "antigravity-acp", "settings.json"),
          existsFn,
          readFileFn,
          statFn
        )
      : null
  const agyAuthObj = agySettings && isObj(agySettings["auth"]) ? agySettings["auth"] : null
  const agyGcpObj = agySettings && isObj(agySettings["gcp"]) ? agySettings["gcp"] : null
  const agyAuthType =
    agyAuthObj && typeof agyAuthObj["type"] === "string" ? agyAuthObj["type"].trim() : ""
  const agyProject =
    agyGcpObj && typeof agyGcpObj["project"] === "string" ? agyGcpObj["project"].trim() : ""
  const agyConnected = agyTokenExists || (agyAuthType.length > 0 && agyAuthType !== "none")
  if (agyConnected) {
    const idSummary = [
      agyAuthType ? `Antigravity (${agyAuthType})` : "Antigravity CLI session",
      agyProject ? `GCP ${agyProject}` : ""
    ]
      .filter(Boolean)
      .join(" · ")
    pushAccount({
      providerAccountId: `local_${hostSlug}_agy_default`,
      provider: "google",
      label: `Antigravity CLI${hostLabel ? ` · ${hostLabel}` : ""}`,
      identitySummary: idSummary,
      availableModels: [...LOCAL_DISCOVERY_DEFAULT_MODELS.google],
      statusDetail: "Local workstation Antigravity CLI session (local_only)",
      cliName: "agy",
      profileHint: "default"
    })
  }
  if (agyInstalled || agyConnected) {
    capabilityTags.push(`cli_auth:v1:agy:google:${agyConnected ? "connected" : "installed"}`)
  }

  const geminiInstalled = findBinary("gemini", [
    ...(hasHomeDir ? [path.join(homeDir, ".local", "bin", "gemini")] : []),
    "/opt/homebrew/bin/gemini",
    "/usr/local/bin/gemini"
  ])
  if (geminiInstalled) installedTools.push("gemini")

  const geminiOAuthExists =
    geminiHome.length > 0 && Boolean(existsFn(path.join(geminiHome, "oauth_creds.json")))
  const geminiAccountsJson =
    geminiHome.length > 0
      ? safeReadJsonFile(
          path.join(geminiHome, "google_accounts.json"),
          existsFn,
          readFileFn,
          statFn
        )
      : null
  const geminiActiveEmail =
    geminiAccountsJson && typeof geminiAccountsJson["active"] === "string"
      ? geminiAccountsJson["active"].trim()
      : ""
  const hasGeminiApiKeyEnv =
    typeof env["GEMINI_API_KEY"] === "string" && env["GEMINI_API_KEY"].trim().length > 0
  const googleAdcPath = env["GOOGLE_APPLICATION_CREDENTIALS"]
  const hasGoogleAdcEnv =
    typeof googleAdcPath === "string" &&
    googleAdcPath.trim().length > 0 &&
    Boolean(existsFn(googleAdcPath.trim()))
  const geminiConnected =
    geminiOAuthExists ||
    geminiActiveEmail.length > 0 ||
    (geminiInstalled && (hasGeminiApiKeyEnv || hasGoogleAdcEnv))
  if (geminiConnected) {
    const summary =
      geminiActiveEmail ||
      (geminiOAuthExists
        ? "Google OAuth (local Gemini CLI)"
        : hasGoogleAdcEnv
          ? "Google ADC (local Gemini CLI)"
          : "Gemini API Key env (local CLI)")
    pushAccount({
      providerAccountId: `local_${hostSlug}_gemini_default`,
      provider: "google",
      label: `Gemini CLI${hostLabel ? ` · ${hostLabel}` : ""}`,
      identitySummary: summary,
      availableModels: [...LOCAL_DISCOVERY_DEFAULT_MODELS.google],
      statusDetail: "Local workstation Gemini CLI session (local_only)",
      cliName: "gemini",
      profileHint: "default"
    })
  }
  if (geminiInstalled || geminiConnected) {
    capabilityTags.push(`cli_auth:v1:gemini:google:${geminiConnected ? "connected" : "installed"}`)
  }

  return {
    accounts,
    installedTools,
    capabilityTags
  }
}

export interface DesktopChatsCommandOutcome {
  readonly refused: boolean
  readonly status: "refused" | "completed"
  readonly refusalCode?: string | undefined
  readonly error?: string | undefined
  readonly exitCode?: number | undefined
  readonly signal?: string | null | undefined
  readonly stdout?: string | undefined
  readonly stderr?: string | undefined
  readonly truncated?: boolean | undefined
  readonly durationMs: number
}

export const executeDesktopChatsCommand = (
  command: string,
  {
    allowChatHistory = false,
    chatHistoryOpts = undefined
  }: {
    readonly allowChatHistory?: boolean | undefined
    readonly chatHistoryOpts?: DesktopChatsOptions | undefined
  } = {}
): DesktopChatsCommandOutcome | null => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_CHATS_COMMAND_PREFIX)) {
    return null
  }
  const startedAt = Date.now()
  if (!allowChatHistory) {
    return {
      refused: true,
      status: "refused",
      refusalCode: DESKTOP_CHATS_REFUSAL_CODE,
      error: DESKTOP_CHATS_DISABLED_ERROR,
      durationMs: Date.now() - startedAt
    }
  }
  const rawJson = command.slice(DESKTOP_CHATS_COMMAND_PREFIX.length).trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    const errRes = {
      ok: false,
      code: "invalid_request",
      error: "Malformed JSON payload for __oa_chats__ command."
    }
    return {
      refused: false,
      status: "completed",
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify(errRes)}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }
  const response = handleDesktopChatsRequest(parsed, chatHistoryOpts)
  return {
    refused: false,
    status: "completed",
    exitCode: response.ok ? 0 : 1,
    signal: null,
    stdout: `${JSON.stringify(response)}\n`,
    stderr: "",
    truncated: false,
    durationMs: Date.now() - startedAt
  }
}
