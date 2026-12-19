/**
 * Unified ACP v1 <-> v2 compatibility & normalization layer.
 *
 * Bridges wire differences between ACP v1 and ACP v2 without leaking version
 * conditionals into callers:
 *   - `authenticate` <-> `auth/login`, `logout` <-> `auth/logout`
 *   - `agentCapabilities` boolean flags <-> `capabilities` object markers
 *   - `agentInfo` <-> `info`, `clientInfo` <-> `info`
 *   - `AuthMethodTerminal.env` Record<string, string> <-> EnvVariable[]
 *   - `AuthMethod.id` <-> `AuthMethod.methodId`
 *   - `SessionConfigOption.id` <-> `SessionConfigOption.configId`
 *   - `session/load` (v1) <-> `session/resume` (v2)
 *   - `McpServer` stdio with/without `type: "stdio"`
 *   - `session/update` `notice`, `plan`/`plan_update`, `usage_update`, `state_update`, etc.
 */
import { ACP_V1_VERSION, ACP_V2_VERSION, AGENT_METHODS } from "./_generated/meta.gen.ts"

export const ACP_EXTENSION_METHODS = {
  session_steering: "_session/steering"
} as const

export type AcpProtocolGeneration = 1 | 2

export type AcpMeta = Readonly<Record<string, unknown>>

export interface AcpEnvVariable {
  readonly name: string
  readonly value: string
  readonly _meta?: AcpMeta | null | undefined
}

export interface AcpImplementation {
  readonly name: string
  readonly version: string
  readonly title?: string | null | undefined
  readonly _meta?: AcpMeta | null | undefined
}

export interface AcpClientElicitationCapabilities {
  readonly form?: Readonly<Record<string, unknown>> | null | undefined
  readonly url?: Readonly<Record<string, unknown>> | null | undefined
  readonly _meta?: AcpMeta | null | undefined
}

export interface AcpClientPromptSuggestionsCapabilities {
  readonly image?: AcpMeta | boolean | null | undefined
  readonly audio?: AcpMeta | boolean | null | undefined
  readonly embeddedContext?: AcpMeta | boolean | null | undefined
  readonly _meta?: AcpMeta | null | undefined
}

export interface AcpClientCapabilities {
  readonly fs?: {
    readonly readTextFile?: boolean | undefined
    readonly writeTextFile?: boolean | undefined
  } | undefined
  readonly terminal?: boolean | undefined
  readonly auth?: {
    readonly terminal?: boolean | undefined
  } | undefined
  readonly elicitation?: AcpClientElicitationCapabilities | Readonly<Record<string, unknown>> | null | undefined
  readonly promptSuggestions?: AcpClientPromptSuggestionsCapabilities | boolean | null | undefined
  readonly session?: {
    readonly list?: AcpMeta | undefined
    readonly notices?: AcpMeta | undefined
    readonly compaction?: AcpMeta | undefined
    readonly promptSuggestions?: AcpClientPromptSuggestionsCapabilities | boolean | null | undefined
  } | null | undefined
  readonly _meta?: AcpMeta | null | undefined
}

export interface AcpAgentCapabilities {
  readonly loadSession: boolean
  readonly session: {
    readonly supported: boolean
    readonly list: boolean
    readonly resume: boolean
    readonly fork: boolean
    readonly close: boolean
    readonly delete: boolean
    readonly archive: boolean
    readonly title: boolean
    readonly options: boolean
    readonly additionalDirectories: boolean
  }
  readonly prompt: {
    readonly image: boolean
    readonly audio: boolean
    readonly embeddedContext: boolean
  }
  readonly mcp: {
    readonly stdio: boolean
    readonly http: boolean
    readonly sse: boolean
    readonly acp: boolean
  }
  readonly auth: {
    readonly logout: boolean
    readonly status: boolean
  }
  readonly providers: boolean
  readonly raw: Readonly<Record<string, unknown>>
}

export interface AcpAuthMethodBase {
  readonly id: string
  readonly name: string
  readonly description?: string | null | undefined
  readonly _meta?: AcpMeta | null | undefined
}

export type AcpAuthMethod =
  | (AcpAuthMethodBase & {
      readonly type: "agent"
    })
  | (AcpAuthMethodBase & {
      readonly type: "terminal"
      readonly args?: ReadonlyArray<string> | undefined
      readonly env?: Readonly<Record<string, string>> | undefined
    })
  | (AcpAuthMethodBase & {
      readonly type: "env_var"
      readonly vars: ReadonlyArray<{ readonly name: string; readonly label?: string | undefined }>
      readonly link?: string | null | undefined
    })
  | (AcpAuthMethodBase & {
      readonly type: "other"
      readonly originalType: string
      readonly raw: Readonly<Record<string, unknown>>
    })

export interface AcpInitializeInput {
  readonly protocolVersion?: number | undefined
  readonly clientInfo?: AcpImplementation | undefined
  readonly clientCapabilities?: AcpClientCapabilities | undefined
  readonly _meta?: AcpMeta | undefined
}

export interface AcpInitializeResult {
  readonly protocolVersion: number
  readonly generation: AcpProtocolGeneration
  readonly agentInfo?: AcpImplementation | null | undefined
  readonly agentCapabilities: AcpAgentCapabilities
  readonly authMethods: ReadonlyArray<AcpAuthMethod>
  readonly connectionId?: string | undefined
  readonly _meta?: AcpMeta | null | undefined
  readonly raw: Readonly<Record<string, unknown>>
}

export interface AcpMcpServerStdio {
  readonly type?: "stdio" | undefined
  readonly name: string
  readonly command: string
  readonly args?: ReadonlyArray<string> | undefined
  readonly env?: ReadonlyArray<AcpEnvVariable> | Readonly<Record<string, string>> | undefined
  readonly _meta?: AcpMeta | null | undefined
}

export interface AcpMcpServerHttp {
  readonly type: "http" | "sse"
  readonly name: string
  readonly url: string
  readonly headers?: ReadonlyArray<{ readonly name: string; readonly value: string }> | undefined
  readonly _meta?: AcpMeta | null | undefined
}

export interface AcpMcpServerAcp {
  readonly type: "acp"
  readonly name: string
  readonly serverId: string
  readonly _meta?: AcpMeta | null | undefined
}

export type AcpMcpServer = AcpMcpServerStdio | AcpMcpServerHttp | AcpMcpServerAcp

export interface AcpSessionConfigOption {
  readonly id: string
  readonly name: string
  readonly type: string
  readonly currentValue: unknown
  readonly description?: string | null | undefined
  readonly category?: string | null | undefined
  readonly options?: ReadonlyArray<unknown> | undefined
  readonly _meta?: AcpMeta | null | undefined
}

export interface AcpSetConfigOptionInput {
  readonly sessionId: string
  readonly configId: string
  readonly value: string | boolean
  readonly type?: "id" | "boolean" | undefined
  readonly _meta?: AcpMeta | undefined
}

export interface AcpNoticeUpdate {
  readonly sessionUpdate: "notice"
  readonly severity: string
  readonly title: string
  readonly description?: string | null | undefined
  readonly _meta?: AcpMeta | null | undefined
}

export interface AcpPromptSuggestion {
  readonly prompt: ReadonlyArray<Readonly<Record<string, unknown>>>
  readonly text: string
  readonly _meta?: AcpMeta | null | undefined
}

export interface AcpPromptSuggestionsUpdate {
  readonly sessionUpdate: "prompt_suggestions_update"
  readonly suggestions: ReadonlyArray<AcpPromptSuggestion>
  readonly withdrawn: boolean
  readonly transient: true
  readonly _meta?: AcpMeta | null | undefined
}

export interface AcpPromptSuggestionSupportedContentTypes {
  readonly image?: boolean | undefined
  readonly audio?: boolean | undefined
  readonly embeddedContext?: boolean | undefined
}

export interface NormalizePromptSuggestionsOptions {
  readonly supportedContentTypes?: AcpPromptSuggestionSupportedContentTypes | undefined
}

export interface AcpSessionUpdateEnvelope {
  readonly sessionId: string
  readonly update: Readonly<Record<string, unknown>> & { readonly sessionUpdate: string }
  readonly _meta?: AcpMeta | null | undefined
}

export interface AcpServerCapabilitiesInput {
  readonly loadSession?: boolean | undefined
  readonly session?: {
    readonly list?: boolean | undefined
    readonly resume?: boolean | undefined
    readonly fork?: boolean | undefined
    readonly close?: boolean | undefined
    readonly delete?: boolean | undefined
    readonly archive?: boolean | undefined
    readonly status?: boolean | undefined
    readonly options?: boolean | undefined
    readonly title?: boolean | undefined
    readonly additionalDirectories?: boolean | undefined
  } | undefined
  readonly prompt?: {
    readonly image?: boolean | undefined
    readonly audio?: boolean | undefined
    readonly embeddedContext?: boolean | undefined
  } | undefined
  readonly mcp?: {
    readonly stdio?: boolean | undefined
    readonly http?: boolean | undefined
    readonly sse?: boolean | undefined
    readonly acp?: boolean | undefined
  } | undefined
  readonly auth?: {
    readonly logout?: boolean | undefined
    readonly status?: boolean | undefined
  } | undefined
  readonly providers?: boolean | undefined
  readonly steering?: boolean | undefined
  readonly _meta?: AcpMeta | undefined
}

export interface AcpBuildInitializeResponseInput {
  readonly agentInfo: AcpImplementation
  readonly capabilities?: AcpServerCapabilitiesInput | undefined
  readonly authMethods?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined
  readonly _meta?: AcpMeta | undefined
}

export interface AcpConfigSelectOptionInput {
  readonly value: string
  readonly name: string
  readonly description?: string | null | undefined
  readonly _meta?: AcpMeta | undefined
}

export type AcpServerConfigOptionInput =
  | {
      readonly id: string
      readonly name: string
      readonly type: "select"
      readonly currentValue: string
      readonly options: ReadonlyArray<AcpConfigSelectOptionInput>
      readonly description?: string | null | undefined
      readonly category?: string | null | undefined
      readonly _meta?: AcpMeta | undefined
    }
  | {
      readonly id: string
      readonly name: string
      readonly type: "boolean"
      readonly currentValue: boolean
      readonly description?: string | null | undefined
      readonly category?: string | null | undefined
      readonly _meta?: AcpMeta | undefined
    }

// ---- Low-level Helpers ----

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const isMarkerPresent = (value: unknown): boolean =>
  value !== undefined && value !== null && value !== false

export const envMapToArray = (
  env: Readonly<Record<string, string>>
): ReadonlyArray<AcpEnvVariable> =>
  Object.entries(env).map(([name, value]) => ({ name, value }))

export const envArrayToMap = (
  env: ReadonlyArray<AcpEnvVariable>
): Readonly<Record<string, string>> => {
  const out: Record<string, string> = {}
  for (const item of env) {
    out[item.name] = item.value
  }
  return out
}

export const normalizeEnvToMap = (
  raw: unknown
): Readonly<Record<string, string>> | undefined => {
  if (Array.isArray(raw)) {
    const out: Record<string, string> = {}
    for (const item of raw) {
      const rec = asRecord(item)
      if (rec && typeof rec["name"] === "string" && typeof rec["value"] === "string") {
        out[rec["name"]] = rec["value"]
      }
    }
    return out
  }
  const rec = asRecord(raw)
  if (!rec) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(rec)) {
    if (typeof v === "string") out[k] = v
  }
  return out
}

export const normalizeEnvToArray = (
  raw: ReadonlyArray<AcpEnvVariable> | Readonly<Record<string, string>> | undefined
): ReadonlyArray<AcpEnvVariable> => {
  if (!raw) return []
  if (Array.isArray(raw)) return raw
  return envMapToArray(raw as Readonly<Record<string, string>>)
}

// ---- Protocol Version Negotiation ----

export const negotiateProtocolVersion = (
  requested: number,
  supported: ReadonlyArray<number>
): number | null => {
  let best: number | null = null
  for (const version of supported) {
    if (version <= requested && (best === null || version > best)) {
      best = version
    }
  }
  return best
}

export const detectProtocolGeneration = (
  initResponse: Readonly<Record<string, unknown>>
): AcpProtocolGeneration => {
  const pv = initResponse["protocolVersion"]
  if (typeof pv === "number" && pv >= ACP_V2_VERSION) return 2
  if (typeof pv === "number" && pv <= ACP_V1_VERSION) {
    // Respect explicit v1 selection even if extra fields exist
    return 1
  }
  return "info" in initResponse || "capabilities" in initResponse ? 2 : 1
}

// ---- Method Resolution ----

export const resolveAuthLoginMethod = (
  generation: AcpProtocolGeneration
): typeof AGENT_METHODS.authenticate | typeof AGENT_METHODS.auth_login =>
  generation === 2 ? AGENT_METHODS.auth_login : AGENT_METHODS.authenticate

export const resolveAuthLogoutMethod = (
  generation: AcpProtocolGeneration
): typeof AGENT_METHODS.logout | typeof AGENT_METHODS.auth_logout =>
  generation === 2 ? AGENT_METHODS.auth_logout : AGENT_METHODS.logout

export const resolveLoadSessionMethod = (
  generation: AcpProtocolGeneration
): typeof AGENT_METHODS.session_load | typeof AGENT_METHODS.session_resume =>
  generation === 2 ? AGENT_METHODS.session_resume : AGENT_METHODS.session_load

// ---- Initialize Request & Response ----

export const buildPromptSuggestionsClientCapability = (
  input: boolean | AcpClientPromptSuggestionsCapabilities | null | undefined
): Record<string, unknown> | undefined => {
  if (input === undefined || input === null || input === false) return undefined
  if (input === true) return {}
  const out: Record<string, unknown> = {}
  if (isMarkerPresent(input.image)) out["image"] = {}
  if (isMarkerPresent(input.audio)) out["audio"] = {}
  if (isMarkerPresent(input.embeddedContext)) out["embeddedContext"] = {}
  if (input._meta !== undefined && input._meta !== null) out["_meta"] = input._meta
  return out
}

const buildSessionClientCapabilities = (
  caps: AcpClientCapabilities | undefined
): Record<string, unknown> | undefined => {
  if (!caps) return undefined
  const rawSession = caps.session
  const rawPromptSuggestions =
    rawSession !== undefined && rawSession !== null && "promptSuggestions" in rawSession
      ? rawSession.promptSuggestions
      : caps.promptSuggestions
  const normalizedPromptSuggestions = buildPromptSuggestionsClientCapability(rawPromptSuggestions)

  const out: Record<string, unknown> = {}
  if (rawSession !== undefined && rawSession !== null) {
    if (rawSession.list !== undefined) out["list"] = rawSession.list
    if (rawSession.notices !== undefined) out["notices"] = rawSession.notices
    if (rawSession.compaction !== undefined) out["compaction"] = rawSession.compaction
  }
  if (normalizedPromptSuggestions !== undefined) {
    out["promptSuggestions"] = normalizedPromptSuggestions
  }
  if (Object.keys(out).length === 0) {
    return rawSession !== undefined && rawSession !== null && rawPromptSuggestions === undefined
      ? {}
      : undefined
  }
  return out
}

const toV2ClientCapabilities = (
  caps: AcpClientCapabilities | undefined
): Record<string, unknown> => {
  if (!caps) return {}
  const out: Record<string, unknown> = {}
  if (caps.auth?.terminal === true) {
    out["auth"] = { terminal: {} }
  }
  if (caps.elicitation !== undefined && caps.elicitation !== null) {
    out["elicitation"] = caps.elicitation
  }
  const sessionCaps = buildSessionClientCapabilities(caps)
  if (sessionCaps !== undefined) {
    out["session"] = sessionCaps
  }
  if (caps._meta !== undefined) {
    out["_meta"] = caps._meta
  }
  return out
}

const toV1ClientCapabilities = (
  caps: AcpClientCapabilities | undefined
): Record<string, unknown> => {
  if (!caps) return {}
  const out: Record<string, unknown> = {}
  if (caps.fs) {
    out["fs"] = {
      ...(caps.fs.readTextFile !== undefined ? { readTextFile: caps.fs.readTextFile } : {}),
      ...(caps.fs.writeTextFile !== undefined ? { writeTextFile: caps.fs.writeTextFile } : {})
    }
  }
  if (caps.terminal !== undefined) {
    out["terminal"] = caps.terminal
  }
  if (caps.auth?.terminal !== undefined) {
    out["auth"] = { terminal: caps.auth.terminal }
  }
  if (caps.elicitation !== undefined && caps.elicitation !== null) {
    out["elicitation"] = caps.elicitation
  }
  const sessionCaps = buildSessionClientCapabilities(caps)
  if (sessionCaps !== undefined) {
    out["session"] = sessionCaps
  }
  if (caps._meta !== undefined) {
    out["_meta"] = caps._meta
  }
  return out
}

export const buildInitializeParams = (
  input: AcpInitializeInput = {},
  mode: "negotiate" | 1 | 2 = "negotiate"
): Record<string, unknown> => {
  const clientInfo: AcpImplementation = input.clientInfo ?? {
    name: "openagents",
    version: "1.0.0"
  }
  const protocolVersion =
    input.protocolVersion ?? (mode === 1 ? ACP_V1_VERSION : ACP_V2_VERSION)

  if (mode === 1) {
    return {
      protocolVersion,
      clientCapabilities: toV1ClientCapabilities(input.clientCapabilities),
      clientInfo,
      ...(input._meta !== undefined ? { _meta: input._meta } : {})
    }
  }

  if (mode === 2) {
    return {
      protocolVersion,
      info: clientInfo,
      capabilities: toV2ClientCapabilities(input.clientCapabilities),
      ...(input._meta !== undefined ? { _meta: input._meta } : {})
    }
  }

  // Dual-stack negotiation payload: carries v2 `info`/`capabilities` alongside v1 `clientInfo`/`clientCapabilities`
  return {
    protocolVersion,
    info: clientInfo,
    capabilities: toV2ClientCapabilities(input.clientCapabilities),
    clientInfo,
    clientCapabilities: toV1ClientCapabilities(input.clientCapabilities),
    ...(input._meta !== undefined ? { _meta: input._meta } : {})
  }
}

export const normalizeAuthMethod = (raw: unknown): AcpAuthMethod | undefined => {
  const rec = asRecord(raw)
  if (!rec) return undefined
  const id =
    typeof rec["methodId"] === "string"
      ? rec["methodId"]
      : typeof rec["id"] === "string"
        ? rec["id"]
        : undefined
  const name = typeof rec["name"] === "string" ? rec["name"] : id
  if (!id || !name) return undefined

  const base: AcpAuthMethodBase = {
    id,
    name,
    ...(typeof rec["description"] === "string" || rec["description"] === null
      ? { description: rec["description"] as string | null }
      : {}),
    ...(asRecord(rec["_meta"]) ? { _meta: asRecord(rec["_meta"])! } : {})
  }

  const kind = typeof rec["type"] === "string" ? rec["type"] : "agent"
  if (kind === "terminal") {
    const args = Array.isArray(rec["args"])
      ? rec["args"].filter((a): a is string => typeof a === "string")
      : undefined
    const env = normalizeEnvToMap(rec["env"])
    return {
      ...base,
      type: "terminal",
      ...(args !== undefined ? { args } : {}),
      ...(env !== undefined ? { env } : {})
    }
  }

  if (kind === "env_var" && Array.isArray(rec["vars"])) {
    const vars: Array<{ readonly name: string; readonly label?: string | undefined }> = []
    for (const entry of rec["vars"]) {
      const vRec = asRecord(entry)
      if (!vRec || typeof vRec["name"] !== "string") continue
      vars.push({
        name: vRec["name"],
        ...(typeof vRec["label"] === "string" ? { label: vRec["label"] } : {})
      })
    }
    return {
      ...base,
      type: "env_var",
      vars,
      ...(typeof rec["link"] === "string" || rec["link"] === null
        ? { link: rec["link"] as string | null }
        : {})
    }
  }

  if (kind === "agent") {
    return { ...base, type: "agent" }
  }

  return { ...base, type: "other", originalType: kind, raw: rec }
}

export const normalizeAgentCapabilities = (
  rawResponse: Readonly<Record<string, unknown>>,
  generation: AcpProtocolGeneration
): AcpAgentCapabilities => {
  if (generation === 2) {
    const caps = asRecord(rawResponse["capabilities"]) ?? {}
    const session = asRecord(caps["session"])
    const prompt = asRecord(session?.["prompt"])
    const mcp = asRecord(session?.["mcp"])
    const auth = asRecord(caps["auth"])
    const hasSession = session !== null

    return {
      loadSession: hasSession,
      session: {
        supported: hasSession,
        list: hasSession,
        resume: hasSession,
        fork: isMarkerPresent(session?.["fork"]),
        close: hasSession,
        delete: isMarkerPresent(session?.["delete"]),
        archive: isMarkerPresent(session?.["archive"]),
        title: isMarkerPresent(session?.["title"]) || hasSession,
        options: isMarkerPresent(session?.["options"]),
        additionalDirectories: isMarkerPresent(session?.["additionalDirectories"])
      },
      prompt: {
        image: isMarkerPresent(prompt?.["image"]),
        audio: isMarkerPresent(prompt?.["audio"]),
        embeddedContext: isMarkerPresent(prompt?.["embeddedContext"])
      },
      mcp: {
        stdio: isMarkerPresent(mcp?.["stdio"]),
        http: isMarkerPresent(mcp?.["http"]),
        sse: isMarkerPresent(mcp?.["sse"]),
        acp: isMarkerPresent(mcp?.["acp"])
      },
      auth: {
        logout: isMarkerPresent(auth?.["logout"]) || Array.isArray(rawResponse["authMethods"]),
        status: isMarkerPresent(auth?.["status"])
      },
      providers: isMarkerPresent(caps["providers"]),
      raw: caps
    }
  }

  // ACP v1 `agentCapabilities` shape
  const caps = asRecord(rawResponse["agentCapabilities"]) ?? {}
  const sessionCaps = asRecord(caps["sessionCapabilities"])
  const promptCaps = asRecord(caps["promptCapabilities"])
  const mcpCaps = asRecord(caps["mcpCapabilities"])
  const authCaps = asRecord(caps["auth"])

  return {
    loadSession: caps["loadSession"] === true,
    session: {
      supported: true,
      list: isMarkerPresent(sessionCaps?.["list"]),
      resume: isMarkerPresent(sessionCaps?.["resume"]),
      fork: isMarkerPresent(sessionCaps?.["fork"]),
      close: isMarkerPresent(sessionCaps?.["close"]),
      delete: isMarkerPresent(sessionCaps?.["delete"]),
      archive: isMarkerPresent(sessionCaps?.["archive"]),
      title: isMarkerPresent(sessionCaps?.["title"]),
      options: isMarkerPresent(sessionCaps?.["options"]),
      additionalDirectories: isMarkerPresent(sessionCaps?.["additionalDirectories"])
    },
    prompt: {
      image: promptCaps?.["image"] === true,
      audio: promptCaps?.["audio"] === true,
      embeddedContext: promptCaps?.["embeddedContext"] === true
    },
    mcp: {
      stdio: mcpCaps?.["stdio"] !== false,
      http: mcpCaps?.["http"] === true,
      sse: mcpCaps?.["sse"] === true,
      acp: mcpCaps?.["acp"] === true
    },
    auth: {
      logout: isMarkerPresent(authCaps?.["logout"]),
      status: isMarkerPresent(authCaps?.["status"])
    },
    providers: isMarkerPresent(caps["providers"]),
    raw: caps
  }
}

const normalizeImplementation = (raw: unknown): AcpImplementation | null | undefined => {
  if (raw === undefined) return undefined
  if (raw === null) return null
  const rec = asRecord(raw)
  if (!rec || typeof rec["name"] !== "string" || typeof rec["version"] !== "string") {
    return undefined
  }
  return {
    name: rec["name"],
    version: rec["version"],
    ...(typeof rec["title"] === "string" || rec["title"] === null
      ? { title: rec["title"] as string | null }
      : {}),
    ...(asRecord(rec["_meta"]) ? { _meta: asRecord(rec["_meta"])! } : {})
  }
}

export const normalizeInitializeResponse = (raw: unknown): AcpInitializeResult => {
  const rec = asRecord(raw) ?? {}
  const generation = detectProtocolGeneration(rec)
  const protocolVersion =
    typeof rec["protocolVersion"] === "number" ? rec["protocolVersion"] : generation
  const agentInfo = normalizeImplementation(
    generation === 2 ? (rec["info"] ?? rec["agentInfo"]) : (rec["agentInfo"] ?? rec["info"])
  )
  const rawAuthMethods = Array.isArray(rec["authMethods"]) ? rec["authMethods"] : []
  const authMethods = rawAuthMethods
    .map(normalizeAuthMethod)
    .filter((m): m is AcpAuthMethod => m !== undefined)
  const connectionId =
    typeof rec["connectionId"] === "string" ? rec["connectionId"] : undefined

  return {
    protocolVersion,
    generation,
    ...(agentInfo !== undefined ? { agentInfo } : {}),
    agentCapabilities: normalizeAgentCapabilities(rec, generation),
    authMethods,
    ...(connectionId !== undefined ? { connectionId } : {}),
    ...(asRecord(rec["_meta"]) ? { _meta: asRecord(rec["_meta"])! } : {}),
    raw: rec
  }
}

// ---- MCP Servers ----

export const encodeMcpServerForGeneration = (
  server: AcpMcpServer,
  generation: AcpProtocolGeneration
): Record<string, unknown> => {
  if ("url" in server) {
    return {
      type: server.type,
      name: server.name,
      url: server.url,
      headers: server.headers ?? [],
      ...(server._meta !== undefined ? { _meta: server._meta } : {})
    }
  }
  if (server.type === "acp" || "serverId" in server) {
    const acpServer = server as AcpMcpServerAcp & { readonly id?: string | undefined }
    return {
      type: "acp",
      name: acpServer.name,
      serverId: acpServer.serverId ?? acpServer.id ?? "",
      ...(acpServer._meta !== undefined ? { _meta: acpServer._meta } : {})
    }
  }
  const env = normalizeEnvToArray(server.env)
  return {
    ...(generation === 2 ? { type: "stdio" } : {}),
    name: server.name,
    command: server.command,
    args: server.args ?? [],
    env,
    ...(server._meta !== undefined ? { _meta: server._meta } : {})
  }
}

// ---- Session Config Options ----

export const normalizeConfigOption = (raw: unknown): AcpSessionConfigOption | undefined => {
  const rec = asRecord(raw)
  if (!rec) return undefined
  const id =
    typeof rec["configId"] === "string"
      ? rec["configId"]
      : typeof rec["id"] === "string"
        ? rec["id"]
        : undefined
  const name = typeof rec["name"] === "string" ? rec["name"] : id
  if (!id || !name) return undefined

  return {
    id,
    name,
    type: typeof rec["type"] === "string" ? rec["type"] : "select",
    currentValue: rec["currentValue"],
    ...(typeof rec["description"] === "string" || rec["description"] === null
      ? { description: rec["description"] as string | null }
      : {}),
    ...(typeof rec["category"] === "string" || rec["category"] === null
      ? { category: rec["category"] as string | null }
      : {}),
    ...(Array.isArray(rec["options"]) ? { options: rec["options"] } : {}),
    ...(asRecord(rec["_meta"]) ? { _meta: asRecord(rec["_meta"])! } : {})
  }
}

export const normalizeConfigOptions = (
  raw: unknown
): ReadonlyArray<AcpSessionConfigOption> => {
  if (!Array.isArray(raw)) return []
  return raw
    .map(normalizeConfigOption)
    .filter((opt): opt is AcpSessionConfigOption => opt !== undefined)
}

export const encodeSetConfigOptionParams = (
  input: AcpSetConfigOptionInput,
  generation: AcpProtocolGeneration
): Record<string, unknown> => {
  const isBoolean = input.type === "boolean" || typeof input.value === "boolean"
  if (isBoolean) {
    return {
      sessionId: input.sessionId,
      configId: input.configId,
      type: "boolean",
      value: Boolean(input.value),
      ...(input._meta !== undefined ? { _meta: input._meta } : {})
    }
  }
  return {
    sessionId: input.sessionId,
    configId: input.configId,
    ...(generation === 2 ? { type: "id" } : {}),
    value: String(input.value),
    ...(input._meta !== undefined ? { _meta: input._meta } : {})
  }
}

// ---- Session Notification & Notice Normalization ----

export const normalizeNoticeUpdate = (raw: unknown): AcpNoticeUpdate | undefined => {
  const rec = asRecord(raw)
  if (!rec || rec["sessionUpdate"] !== "notice") return undefined
  const title =
    typeof rec["title"] === "string" && rec["title"].length > 0
      ? rec["title"]
      : typeof rec["message"] === "string" && rec["message"].length > 0
        ? rec["message"]
        : undefined
  if (!title) return undefined
  const severity = typeof rec["severity"] === "string" ? rec["severity"] : "info"
  const description =
    typeof rec["description"] === "string" || rec["description"] === null
      ? (rec["description"] as string | null)
      : undefined
  return {
    sessionUpdate: "notice",
    severity,
    title,
    ...(description !== undefined ? { description } : {}),
    ...(asRecord(rec["_meta"]) ? { _meta: asRecord(rec["_meta"])! } : {})
  }
}

export const normalizePromptSuggestionsUpdate = (
  raw: unknown,
  opts?: NormalizePromptSuggestionsOptions
): AcpPromptSuggestionsUpdate | undefined => {
  const rec = asRecord(raw)
  if (!rec || rec["sessionUpdate"] !== "prompt_suggestions_update") return undefined
  if (!Array.isArray(rec["suggestions"])) return undefined

  const supported = opts?.supportedContentTypes
  const suggestions: Array<AcpPromptSuggestion> = []

  for (const item of rec["suggestions"]) {
    const itemRec = asRecord(item)
    if (!itemRec || !Array.isArray(itemRec["prompt"]) || itemRec["prompt"].length === 0) {
      continue
    }

    const validBlocks: Array<Readonly<Record<string, unknown>>> = []
    const textParts: Array<string> = []
    let invalidSuggestion = false

    for (const rawBlock of itemRec["prompt"]) {
      const block = asRecord(rawBlock)
      if (!block || typeof block["type"] !== "string") {
        invalidSuggestion = true
        break
      }
      const blockType = block["type"]
      if (blockType === "text") {
        if (typeof block["text"] !== "string") {
          invalidSuggestion = true
          break
        }
        validBlocks.push(block)
        textParts.push(block["text"])
      } else if (blockType === "resource_link") {
        const name = typeof block["name"] === "string" ? block["name"].trim() : ""
        const title = typeof block["title"] === "string" ? block["title"].trim() : ""
        const uri = typeof block["uri"] === "string" ? block["uri"].trim() : ""
        if (uri.length === 0 && name.length === 0 && title.length === 0) {
          invalidSuggestion = true
          break
        }
        validBlocks.push(block)
        textParts.push(name || title || uri)
      } else if (blockType === "image") {
        if (supported?.image !== true) {
          invalidSuggestion = true
          break
        }
        validBlocks.push(block)
        const mime = typeof block["mimeType"] === "string" ? block["mimeType"] : "image"
        textParts.push(`[image:${mime}]`)
      } else if (blockType === "audio") {
        if (supported?.audio !== true) {
          invalidSuggestion = true
          break
        }
        validBlocks.push(block)
        const mime = typeof block["mimeType"] === "string" ? block["mimeType"] : "audio"
        textParts.push(`[audio:${mime}]`)
      } else if (blockType === "resource") {
        if (supported?.embeddedContext !== true) {
          invalidSuggestion = true
          break
        }
        const inner = asRecord(block["resource"])
        if (!inner) {
          invalidSuggestion = true
          break
        }
        validBlocks.push(block)
        if (typeof inner["text"] === "string" && inner["text"].trim().length > 0) {
          textParts.push(inner["text"])
        } else if (typeof inner["uri"] === "string" && inner["uri"].trim().length > 0) {
          textParts.push(inner["uri"])
        }
      } else {
        // Per ACP Prompt Suggestions RFD: skip the entire suggestion on unknown/unsupported block
        invalidSuggestion = true
        break
      }
    }

    if (invalidSuggestion || validBlocks.length === 0) continue

    const joined = textParts.join("").replace(/\s+/g, " ").trim()
    if (joined.length === 0) continue

    const itemMeta = asRecord(itemRec["_meta"])
    suggestions.push({
      prompt: validBlocks,
      text: joined,
      ...(itemMeta ? { _meta: itemMeta } : {})
    })
  }

  const updateMeta = asRecord(rec["_meta"])
  return {
    sessionUpdate: "prompt_suggestions_update",
    suggestions,
    withdrawn: suggestions.length === 0,
    transient: true,
    ...(updateMeta ? { _meta: updateMeta } : {})
  }
}

export const normalizeSessionUpdateEnvelope = (
  raw: unknown
): AcpSessionUpdateEnvelope | undefined => {
  const rec = asRecord(raw)
  if (!rec || typeof rec["sessionId"] !== "string") return undefined
  const update = asRecord(rec["update"])
  if (!update || typeof update["sessionUpdate"] !== "string") return undefined

  const sessionUpdate = update["sessionUpdate"]
  if (sessionUpdate === "notice") {
    const notice = normalizeNoticeUpdate(update)
    if (notice) {
      return {
        sessionId: rec["sessionId"],
        update: notice as unknown as Readonly<Record<string, unknown>> & {
          readonly sessionUpdate: string
        },
        ...(asRecord(rec["_meta"]) ? { _meta: asRecord(rec["_meta"])! } : {})
      }
    }
  }

  if (sessionUpdate === "prompt_suggestions_update") {
    const promptSuggestions = normalizePromptSuggestionsUpdate(update)
    if (promptSuggestions) {
      return {
        sessionId: rec["sessionId"],
        update: promptSuggestions as unknown as Readonly<Record<string, unknown>> & {
          readonly sessionUpdate: string
        },
        ...(asRecord(rec["_meta"]) ? { _meta: asRecord(rec["_meta"])! } : {})
      }
    }
  }

  if (sessionUpdate === "config_option_update" && Array.isArray(update["configOptions"])) {
    return {
      sessionId: rec["sessionId"],
      update: {
        ...update,
        sessionUpdate: "config_option_update",
        configOptions: normalizeConfigOptions(update["configOptions"])
      },
      ...(asRecord(rec["_meta"]) ? { _meta: asRecord(rec["_meta"])! } : {})
    }
  }

  if (
    (sessionUpdate === "tool_call" || sessionUpdate === "tool_call_update") &&
    update["name"] === null
  ) {
    const { name: _omittedNullName, ...restUpdate } = update
    return {
      sessionId: rec["sessionId"],
      update: restUpdate as Readonly<Record<string, unknown>> & { readonly sessionUpdate: string },
      ...(asRecord(rec["_meta"]) ? { _meta: asRecord(rec["_meta"])! } : {})
    }
  }

  return {
    sessionId: rec["sessionId"],
    update: update as Readonly<Record<string, unknown>> & { readonly sessionUpdate: string },
    ...(asRecord(rec["_meta"]) ? { _meta: asRecord(rec["_meta"])! } : {})
  }
}

// ---- ASCII Label Sanitization, Refusal Classification & Server Encoders ----

const isPrintableAsciiOnly = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code > 0x7e) return false
  }
  return true
}

/**
 * Normalizes config-option and mode display labels/descriptions to pure printable
 * 7-bit ASCII (`0x20..0x7E`, `Buffer.byteLength(out, "utf8") === out.length`) so
 * Rust ACP hosts that truncate dropdown strings by raw UTF-8 byte index (`&s[..N]`)
 * never panic on multi-byte codepoints (`—`, `–`, `…`, smart quotes, bullets, emojis).
 */
export const asciiSafeLabel = (input: string): string => {
  if (isPrintableAsciiOnly(input)) return input

  const replaced = input
    .replace(/\u2026/g, "...")
    .replace(/\u2194/g, "<->")
    .replace(/\u2192/g, "->")
    .replace(/\u2190/g, "<-")
    .replace(/\u21D2/g, "=>")
    .replace(/[\u2012\u2013\u2014\u2015\u2212]/g, "-")
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2022\u00B7\u2219\u25AA\u25CF]/g, "-")
    .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000\r\n\t]/g, " ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")

  if (isPrintableAsciiOnly(replaced)) return replaced

  let out = ""
  for (const ch of replaced) {
    const code = ch.codePointAt(0) ?? 0x2d
    if (code >= 0x20 && code <= 0x7e) {
      out += ch
    } else if (code < 0x20 || code === 0x7f) {
      out += " "
    } else {
      out += "-"
    }
  }
  return out
}

const SAFETY_REFUSAL_FINISH_REASONS = new Set([
  "content_filter",
  "content_filtered",
  "refusal",
  "safety",
  "safety_refusal",
  "prohibited_content",
  "recitation"
])

const SAFETY_REFUSAL_ERROR_RE =
  /\b(?:content_filter|content_filtered|content_policy_violation|safety_refusal|prohibited_content|blind_refusal|OaciBlindRefusalError)\b|finish_reason["':=\s]+(?:content_filter|refusal|safety)\b/i

/**
 * Classifies whether a turn termination represents an explicit model safety /
 * `content_filter` refusal (the ONLY case where ACP `stopReason: "refusal"` is
 * valid) vs an ordinary runtime, transport, HTTP, auth, or tool execution error.
 */
export const isProviderSafetyRefusal = (input: {
  readonly finishReason?: string | null | undefined
  readonly errorMessage?: string | null | undefined
}): boolean => {
  if (typeof input.finishReason === "string") {
    const normalized = input.finishReason.trim().toLowerCase()
    if (SAFETY_REFUSAL_FINISH_REASONS.has(normalized)) return true
  }
  if (typeof input.errorMessage === "string" && input.errorMessage.length > 0) {
    return SAFETY_REFUSAL_ERROR_RE.test(input.errorMessage)
  }
  return false
}

const hasSteeringMarker = (meta: Record<string, unknown> | null): boolean => {
  if (!meta) return false
  const val = meta["steering"]
  if (val === true) return true
  const rec = asRecord(val)
  return rec !== null && rec["supported"] === true
}

export const supportsSessionSteering = (raw: unknown): boolean => {
  const rec = asRecord(raw)
  if (!rec) return false
  if (hasSteeringMarker(asRecord(rec["_meta"]))) return true
  const caps = asRecord(rec["capabilities"])
  if (caps && hasSteeringMarker(asRecord(caps["_meta"]))) return true
  const v1Caps = asRecord(rec["agentCapabilities"])
  if (v1Caps) {
    if (hasSteeringMarker(asRecord(v1Caps["_meta"]))) return true
    const rawNested = asRecord(v1Caps["raw"])
    if (rawNested && hasSteeringMarker(asRecord(rawNested["_meta"]))) return true
  }
  const rawEnvelope = asRecord(rec["raw"])
  if (rawEnvelope && rawEnvelope !== rec) {
    return supportsSessionSteering(rawEnvelope)
  }
  return false
}

/**
 * Encodes a version-strict `InitializeResponse` for ACP v1 (`protocolVersion: 1`)
 * or ACP v2 (`protocolVersion: 2`):
 * - On v2: emits `info` + `capabilities` where enabled capabilities are `{}` structs
 *   and unsupported capabilities are omitted (never booleans like `image: false` or `sse: false`).
 * - On v1: emits `agentInfo` + `agentCapabilities` (`loadSession`, boolean `promptCapabilities`,
 *   boolean `mcpCapabilities`, and `sessionCapabilities` markers).
 */
export const buildInitializeResponse = (
  input: AcpBuildInitializeResponseInput,
  generation: AcpProtocolGeneration
): Record<string, unknown> => {
  const caps = input.capabilities ?? {}
  const s = caps.session ?? {}
  const p = caps.prompt ?? {}
  const m = caps.mcp ?? {}
  const a = caps.auth ?? {}

  const mergedTopMeta: Record<string, unknown> = {
    ...(input._meta ?? {}),
    ...(caps.steering ? { steering: { supported: true } } : {})
  }
  const hasTopMeta = Object.keys(mergedTopMeta).length > 0

  const mergedCapsMeta: Record<string, unknown> = {
    ...(caps._meta ?? {}),
    ...(caps.steering ? { steering: { supported: true } } : {})
  }
  const hasCapsMeta = Object.keys(mergedCapsMeta).length > 0

  if (generation === 2) {
    const v2Prompt: Record<string, unknown> = {
      ...(p.image ? { image: {} } : {}),
      ...(p.audio ? { audio: {} } : {}),
      ...(p.embeddedContext ? { embeddedContext: {} } : {})
    }
    const v2Mcp: Record<string, unknown> = {
      ...(m.stdio ? { stdio: {} } : {}),
      ...(m.http ? { http: {} } : {}),
      ...(m.acp ? { acp: {} } : {})
    }
    const v2Session: Record<string, unknown> = {
      ...(Object.keys(v2Prompt).length > 0 ? { prompt: v2Prompt } : {}),
      ...(Object.keys(v2Mcp).length > 0 ? { mcp: v2Mcp } : {}),
      ...(s.delete ? { delete: {} } : {}),
      ...(s.additionalDirectories ? { additionalDirectories: {} } : {}),
      ...(s.fork ? { fork: {} } : {}),
      ...(s.archive ? { archive: {} } : {}),
      ...(s.status ? { status: {} } : {}),
      ...(s.options ? { options: {} } : {}),
      ...(s.title ? { title: {} } : {})
    }
    const v2Auth: Record<string, unknown> = {
      ...(a.status ? { status: {} } : {})
    }
    const v2Capabilities: Record<string, unknown> = {
      session: v2Session,
      ...(Object.keys(v2Auth).length > 0 ? { auth: v2Auth } : {}),
      ...(caps.providers ? { providers: {} } : {}),
      ...(hasCapsMeta ? { _meta: mergedCapsMeta } : {})
    }

    return {
      protocolVersion: ACP_V2_VERSION,
      info: input.agentInfo,
      capabilities: v2Capabilities,
      authMethods: input.authMethods ?? [],
      ...(hasTopMeta ? { _meta: mergedTopMeta } : {})
    }
  }

  const v1SessionCaps: Record<string, unknown> = {
    ...(s.list ? { list: {} } : {}),
    ...(s.resume ? { resume: {} } : {}),
    ...(s.fork ? { fork: {} } : {}),
    ...(s.close ? { close: {} } : {}),
    ...(s.delete ? { delete: {} } : {}),
    ...(s.archive ? { archive: {} } : {}),
    ...(s.status ? { status: {} } : {}),
    ...(s.options ? { options: {} } : {}),
    ...(s.title ? { title: {} } : {}),
    ...(s.additionalDirectories ? { additionalDirectories: {} } : {})
  }
  const v1AuthCaps: Record<string, unknown> = {
    ...(a.status ? { status: {} } : {}),
    ...(a.logout ? { logout: {} } : {})
  }
  const v1AgentCapabilities: Record<string, unknown> = {
    loadSession: Boolean(caps.loadSession),
    promptCapabilities: {
      image: Boolean(p.image),
      audio: Boolean(p.audio),
      embeddedContext: Boolean(p.embeddedContext)
    },
    mcpCapabilities: {
      http: Boolean(m.http),
      sse: Boolean(m.sse),
      ...(m.acp !== undefined ? { acp: Boolean(m.acp) } : {})
    },
    ...(Object.keys(v1SessionCaps).length > 0 ? { sessionCapabilities: v1SessionCaps } : {}),
    ...(Object.keys(v1AuthCaps).length > 0 ? { auth: v1AuthCaps } : {}),
    ...(caps.providers ? { providers: {} } : {}),
    ...(hasCapsMeta ? { _meta: mergedCapsMeta } : {})
  }

  return {
    protocolVersion: ACP_V1_VERSION,
    agentInfo: input.agentInfo,
    agentCapabilities: v1AgentCapabilities,
    authMethods: input.authMethods ?? [],
    ...(hasTopMeta ? { _meta: mergedTopMeta } : {})
  }
}

/**
 * Encodes a `SessionConfigOption` for ACP v1 (`id`) vs ACP v2 (`configId`),
 * applying `asciiSafeLabel` to option names and descriptions so Rust editors
 * that byte-slice dropdown labels never panic on multi-byte UTF-8 codepoints.
 */
export const encodeConfigOptionForGeneration = (
  option: AcpServerConfigOptionInput,
  generation: AcpProtocolGeneration
): Record<string, unknown> => {
  const idField = generation === 2 ? { configId: option.id } : { id: option.id }
  const base: Record<string, unknown> = {
    ...idField,
    name: asciiSafeLabel(option.name),
    ...(option.description !== undefined
      ? { description: option.description === null ? null : asciiSafeLabel(option.description) }
      : {}),
    ...(option.category !== undefined ? { category: option.category } : {}),
    ...(option._meta !== undefined ? { _meta: option._meta } : {})
  }

  if (option.type === "boolean") {
    return {
      ...base,
      type: "boolean",
      currentValue: option.currentValue
    }
  }

  return {
    ...base,
    type: "select",
    currentValue: option.currentValue,
    options: option.options.map((item) => ({
      value: item.value,
      name: asciiSafeLabel(item.name),
      ...(item.description !== undefined
        ? { description: item.description === null ? null : asciiSafeLabel(item.description) }
        : {}),
      ...(item._meta !== undefined ? { _meta: item._meta } : {})
    }))
  }
}
