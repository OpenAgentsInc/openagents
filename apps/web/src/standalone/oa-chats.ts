// Firm reason: 6 (Approved apps/web strict TypeScript source for standalone oa-chats CLI, #14322).
/**
 * OpenAgents tenant-scoped cross-chat & project thread reader CLI (`oa-chats`).
 *
 * Works seamlessly across:
 *   1. Direct Sandbox Env (`OA_SANDBOX_BASE_URL` + `OA_SANDBOX_SESSION_SECRET` / `OA_SANDBOX_CHATS_SECRET`)
 *   2. Cloud Run Sandbox (`OA_DESKTOP_AUTH_FILE` set)
 *   3. Direct Mac/Linux Desktop or CLI (`OA_DESKTOP_TOKEN` or `~/.openagents/desktop-bridge/bridge.env`)
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { isRecord, parseEnvFile, parseJsonSafe } from "./env-utils.ts"

export { parseEnvFile }

export type EnvMap = Readonly<Record<string, string | undefined>>

export interface OaChatsTransport {
  readonly mode: "sandbox" | "direct"
  readonly baseUrl: string
  readonly headers: Readonly<Record<string, string>>
  readonly listPath: string
  readonly readPath: string
  readonly searchPath: string
  readonly accountId: string
  readonly defaultProjectId: string
}

export interface ReadChatsTransportOptions {
  readonly env?: EnvMap | undefined
  readonly envFile?: string | undefined
}

export const readTransport = (opts: ReadChatsTransportOptions = {}): OaChatsTransport => {
  const env: EnvMap = opts.env ?? process.env

  const directBaseUrl = (env["OA_SANDBOX_BASE_URL"] ?? "").trim().replace(/\/+$/, "")
  const directSecret = (
    env["OA_SANDBOX_SESSION_SECRET"] ??
    env["OA_SANDBOX_CHATS_SECRET"] ??
    ""
  ).trim()
  if (directBaseUrl && directSecret) {
    return {
      mode: "sandbox",
      baseUrl: directBaseUrl,
      headers: { "x-oa-session-secret": directSecret },
      listPath: "/local/chats/list",
      readPath: "/local/chats/read",
      searchPath: "/local/chats/search",
      accountId: "",
      defaultProjectId: ""
    }
  }

  const authPath = (env["OA_DESKTOP_AUTH_FILE"] ?? "").trim()
  if (authPath) {
    const parsed = parseJsonSafe(fs.readFileSync(authPath, "utf8"))
    if (
      !parsed.ok ||
      !isRecord(parsed.value) ||
      typeof parsed.value["baseUrl"] !== "string" ||
      typeof parsed.value["secret"] !== "string"
    ) {
      throw new Error("Invalid OA_DESKTOP_AUTH_FILE payload.")
    }
    return {
      mode: "sandbox",
      baseUrl: parsed.value["baseUrl"].replace(/\/+$/, ""),
      headers: { "x-oa-session-secret": parsed.value["secret"] },
      listPath: "/local/chats/list",
      readPath: "/local/chats/read",
      searchPath: "/local/chats/search",
      accountId: "",
      defaultProjectId: ""
    }
  }

  const envFile =
    opts.envFile ?? path.join(os.homedir(), ".openagents", "desktop-bridge", "bridge.env")
  const fileVars = parseEnvFile(envFile)

  const origin = (
    env["OA_DESKTOP_ORIGIN"] ||
    env["OA_CONTROL_PLANE_ORIGIN"] ||
    fileVars["OA_DESKTOP_ORIGIN"] ||
    fileVars["OA_CONTROL_PLANE_ORIGIN"] ||
    "https://openagents.com"
  )
    .trim()
    .replace(/\/+$/, "")
  const desktopToken = (env["OA_DESKTOP_TOKEN"] || fileVars["OA_DESKTOP_TOKEN"] || "").trim()
  const bridgeToken = (
    env["OA_SANDBOX_BRIDGE_TOKEN"] ||
    fileVars["OA_SANDBOX_BRIDGE_TOKEN"] ||
    ""
  ).trim()
  const accountId = (env["OA_ACCOUNT_ID"] || fileVars["OA_ACCOUNT_ID"] || "").trim()
  const defaultProjectId = (env["OA_PROJECT_ID"] || fileVars["OA_PROJECT_ID"] || "").trim()

  if (desktopToken) {
    return {
      mode: "direct",
      baseUrl: origin,
      headers: { authorization: `Bearer ${desktopToken}` },
      listPath: "/api/internal/chats/list",
      readPath: "/api/internal/chats/read",
      searchPath: "/api/internal/chats/search",
      accountId: "",
      defaultProjectId
    }
  }

  if (bridgeToken) {
    return {
      mode: "direct",
      baseUrl: origin,
      headers: { "x-oa-sandbox-token": bridgeToken },
      listPath: "/api/internal/chats/list",
      readPath: "/api/internal/chats/read",
      searchPath: "/api/internal/chats/search",
      accountId,
      defaultProjectId
    }
  }

  throw new Error(
    "No OpenAgents chat credentials found. Run inside an OpenAgents Cloud Sandbox (OA_DESKTOP_AUTH_FILE), set OA_DESKTOP_TOKEN, or configure ~/.openagents/desktop-bridge/bridge.env."
  )
}

export type FetchLike = typeof fetch

export interface JsonHttpResult {
  readonly status: number
  readonly ok: boolean
  readonly body: unknown
}

export const requestJson = async (
  transport: Pick<OaChatsTransport, "baseUrl" | "headers">,
  pathname: string,
  body: unknown,
  fetchImpl: FetchLike = fetch
): Promise<JsonHttpResult> => {
  const res = await fetchImpl(`${transport.baseUrl}${pathname}`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      ...transport.headers
    },
    body: JSON.stringify(body)
  })
  const text = await res.text()
  const parsed = parseJsonSafe(text)
  const decoded = parsed.ok ? parsed.value : { error: text || `HTTP ${res.status}` }
  return { status: res.status, ok: res.ok, body: decoded }
}

const usageText = (): string =>
  "Usage:\n" +
  "  oa-chats list [--project | --all] [--project-id ID] [--limit N] [--archived] [--include-empty] [--json]\n" +
  "  oa-chats search <query> [--project | --all] [--project-id ID] [--limit N] [--archived] [--json]\n" +
  "  oa-chats read <conversationId> [--tail N] [--max-chars N] [--json]\n"

export type ChatsScope = "account" | "project"

export type ParsedChatsCliArgs =
  | { readonly kind: "help" }
  | {
      readonly kind: "list"
      readonly scope: ChatsScope | undefined
      readonly projectId: string | undefined
      readonly limit: number | undefined
      readonly includeArchived: boolean
      readonly includeEmpty: boolean
      readonly asJson: boolean
    }
  | {
      readonly kind: "search"
      readonly query: string
      readonly scope: ChatsScope | undefined
      readonly projectId: string | undefined
      readonly limit: number | undefined
      readonly includeArchived: boolean
      readonly asJson: boolean
    }
  | {
      readonly kind: "read"
      readonly conversationId: string
      readonly tail: number | undefined
      readonly maxChars: number | undefined
      readonly asJson: boolean
    }
  | { readonly kind: "unknown"; readonly sub: string }

export const parseCliArgs = (argv: ReadonlyArray<string>): ParsedChatsCliArgs => {
  const sub = argv[0]
  if (!sub || sub === "-h" || sub === "--help") {
    return { kind: "help" }
  }

  let scope: ChatsScope | undefined = undefined
  let projectId: string | undefined = undefined
  let limit: number | undefined = undefined
  let tail: number | undefined = undefined
  let maxChars: number | undefined = undefined
  let asJson = false
  let includeArchived = false
  let includeEmpty = false
  const positionals: Array<string> = []

  for (let i = 1; i < argv.length; i++) {
    const tok = argv[i]
    if (tok === undefined) continue
    if (tok === "--json") {
      asJson = true
      continue
    }
    if (tok === "--all") {
      scope = "account"
      continue
    }
    if (tok === "--project") {
      scope = "project"
      continue
    }
    if (tok.startsWith("--project=")) {
      scope = "project"
      const v = tok.slice("--project=".length).trim()
      if (v) projectId = v
      continue
    }
    if (tok === "--project-id" && i + 1 < argv.length) {
      scope = "project"
      projectId = argv[++i]
      continue
    }
    if (tok.startsWith("--project-id=")) {
      scope = "project"
      const v = tok.slice("--project-id=".length).trim()
      if (v) projectId = v
      continue
    }
    if (tok === "--archived" || tok === "--include-archived") {
      includeArchived = true
      continue
    }
    if (tok === "--include-empty") {
      includeEmpty = true
      continue
    }
    if (tok === "--limit" && i + 1 < argv.length) {
      limit = Number(argv[++i])
      continue
    }
    if (tok.startsWith("--limit=")) {
      limit = Number(tok.slice("--limit=".length))
      continue
    }
    if (tok === "--tail" && i + 1 < argv.length) {
      tail = Number(argv[++i])
      continue
    }
    if (tok.startsWith("--tail=")) {
      tail = Number(tok.slice("--tail=".length))
      continue
    }
    if (tok === "--max-chars" && i + 1 < argv.length) {
      maxChars = Number(argv[++i])
      continue
    }
    if (tok.startsWith("--max-chars=")) {
      maxChars = Number(tok.slice("--max-chars=".length))
      continue
    }
    positionals.push(tok)
  }

  if (sub === "list") {
    return {
      kind: "list",
      scope,
      projectId,
      limit,
      includeArchived,
      includeEmpty,
      asJson
    }
  }
  if (sub === "search") {
    const query = positionals.join(" ").trim()
    return {
      kind: "search",
      query,
      scope,
      projectId,
      limit,
      includeArchived,
      asJson
    }
  }
  if (sub === "read") {
    const conversationId = (positionals[0] ?? "").trim()
    return {
      kind: "read",
      conversationId,
      tail,
      maxChars,
      asJson
    }
  }
  return { kind: "unknown", sub }
}

const formatTimestamp = (ms: unknown): string => {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return ""
  try {
    return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z")
  } catch {
    return ""
  }
}

export const formatListOutput = (body: unknown): string => {
  const chats = isRecord(body) && Array.isArray(body["chats"]) ? body["chats"] : []
  if (chats.length === 0) {
    return "No conversations found.\n"
  }
  const lines: Array<string> = []
  for (const rawChat of chats) {
    if (!isRecord(rawChat)) continue
    const titleRaw = typeof rawChat["title"] === "string" && rawChat["title"] ? rawChat["title"] : "(untitled)"
    const title = titleRaw.replace(/\s+/g, " ").trim()
    const tags: Array<string> = []
    if (rawChat["isCoordinator"]) tags.push("coordinator")
    if (typeof rawChat["triageState"] === "string" && rawChat["triageState"]) {
      tags.push(rawChat["triageState"])
    }
    const tagStr = tags.length > 0 ? `  [${tags.join(", ")}]` : ""
    const branchStr =
      typeof rawChat["branchName"] === "string" && rawChat["branchName"]
        ? `  branch=${rawChat["branchName"]}`
        : ""
    const openPrNumbers = rawChat["openPrNumbers"]
    const prs =
      Array.isArray(openPrNumbers) && openPrNumbers.length > 0
        ? `  PRs=${openPrNumbers.map((n) => `#${String(n)}`).join(",")}`
        : ""
    const updated = formatTimestamp(rawChat["updatedAtMs"])
    const updatedStr = updated ? `  updated=${updated}` : ""
    lines.push(`${String(rawChat["id"] ?? "")}  ${title}${tagStr}${branchStr}${prs}${updatedStr}`)
    const triageSummary = rawChat["triageSummary"]
    if (triageSummary !== undefined && triageSummary !== null && String(triageSummary).trim().length > 0) {
      lines.push(`  summary: ${String(triageSummary).replace(/\s+/g, " ").trim()}`)
    }
  }
  return `${lines.join("\n")}\n`
}

export const formatSearchOutput = (body: unknown, query: string): string => {
  const results = isRecord(body) && Array.isArray(body["results"]) ? body["results"] : []
  if (results.length === 0) {
    return `No matching conversations found for "${query}".\n`
  }
  const lines: Array<string> = []
  for (const hit of results) {
    if (!isRecord(hit)) continue
    const titleRaw = typeof hit["title"] === "string" && hit["title"] ? hit["title"] : "(untitled)"
    const title = titleRaw.replace(/\s+/g, " ").trim()
    const updated = formatTimestamp(hit["updatedAtMs"])
    const updatedStr = updated ? `  updated=${updated}` : ""
    const projStr =
      typeof hit["projectId"] === "string" && hit["projectId"] ? `  project=${hit["projectId"]}` : ""
    lines.push(`${String(hit["conversationId"] ?? "")}  ${title}${projStr}${updatedStr}`)
    const matches = Array.isArray(hit["matches"]) ? hit["matches"] : []
    for (const m of matches) {
      if (!isRecord(m)) continue
      lines.push(`  [${String(m["role"] ?? "")}] ${String(m["snippet"] ?? "")}`)
    }
  }
  return `${lines.join("\n")}\n`
}

export const formatReadOutput = (body: unknown): string => {
  const rec = isRecord(body) ? body : {}
  const conv = isRecord(rec["conversation"]) ? rec["conversation"] : {}
  const messages = Array.isArray(rec["messages"]) ? rec["messages"] : []
  const titleRaw = typeof conv["title"] === "string" && conv["title"] ? conv["title"] : "(untitled)"
  const title = titleRaw.replace(/\s+/g, " ").trim()
  const projStr =
    typeof conv["projectId"] === "string" && conv["projectId"]
      ? ` [project=${conv["projectId"]}]`
      : ""
  const truncated = Boolean(rec["truncated"])
  const truncStr = truncated ? " [truncated]" : ""
  const convId = typeof conv["id"] === "string" && conv["id"] ? conv["id"] : "unknown"
  const out = [`# ${title} (${convId})${projStr}${truncStr}`]
  if (messages.length === 0) {
    out.push("(no messages)")
  } else {
    for (const m of messages) {
      if (!isRecord(m)) continue
      const role = String(m["role"] || "unknown").toUpperCase()
      const turnLabel = typeof m["turn"] === "number" ? `Turn ${m["turn"]} · ` : ""
      const toolCount = m["toolCount"]
      const toolsLabel =
        typeof toolCount === "number" && toolCount > 0
          ? ` (${toolCount} tool ${toolCount === 1 ? "call" : "calls"})`
          : ""
      out.push("")
      out.push(`[${turnLabel}${role}]${toolsLabel}`)
      out.push(String(m["text"] ?? ""))
    }
  }
  if (truncated) {
    out.push("")
    out.push("[oa-chats: output truncated; pass --tail N or --max-chars N to adjust]")
  }
  return `${out.join("\n")}\n`
}

export interface RunChatsCliDeps {
  readonly fetchImpl?: FetchLike | undefined
  readonly stdout?: ((s: string) => void) | undefined
  readonly stderr?: ((s: string) => void) | undefined
  readonly transport?: OaChatsTransport | undefined
  readonly env?: EnvMap | undefined
  readonly envFile?: string | undefined
}

const bodyErrorText = (body: unknown): string => {
  if (isRecord(body) && typeof body["error"] === "string" && body["error"].length > 0) {
    return body["error"]
  }
  return JSON.stringify(body)
}

export const runCli = async (
  argv: ReadonlyArray<string>,
  deps: RunChatsCliDeps = {}
): Promise<number> => {
  const fetchImpl = deps.fetchImpl ?? fetch
  const stdout = deps.stdout ?? ((s: string) => process.stdout.write(s))
  const stderr = deps.stderr ?? ((s: string) => process.stderr.write(s))
  const parsed = parseCliArgs(argv)

  if (parsed.kind === "help") {
    stderr(usageText())
    return 0
  }
  if (parsed.kind === "unknown") {
    stderr(`Unknown subcommand: ${parsed.sub}\n${usageText()}`)
    return 2
  }

  const transport = deps.transport ?? readTransport({ env: deps.env, envFile: deps.envFile })

  if (parsed.kind === "list") {
    const payload = {
      ...(transport.accountId ? { accountId: transport.accountId } : {}),
      ...(parsed.scope ? { scope: parsed.scope } : {}),
      ...(parsed.projectId
        ? { projectId: parsed.projectId }
        : parsed.scope !== "account" && transport.defaultProjectId
          ? { projectId: transport.defaultProjectId }
          : {}),
      ...(typeof parsed.limit === "number" && Number.isFinite(parsed.limit) ? { limit: parsed.limit } : {}),
      ...(parsed.includeArchived ? { includeArchived: true } : {}),
      ...(parsed.includeEmpty ? { includeEmpty: true } : {})
    }
    const { ok, status, body } = await requestJson(transport, transport.listPath, payload, fetchImpl)
    if (!ok) {
      stderr(`oa-chats list failed (${status}): ${bodyErrorText(body)}\n`)
      return 1
    }
    stdout(parsed.asJson ? `${JSON.stringify(body, null, 2)}\n` : formatListOutput(body))
    return 0
  }

  if (parsed.kind === "search") {
    if (!parsed.query) {
      stderr(`oa-chats search requires a query.\n${usageText()}`)
      return 2
    }
    const payload = {
      query: parsed.query,
      ...(transport.accountId ? { accountId: transport.accountId } : {}),
      ...(parsed.scope ? { scope: parsed.scope } : {}),
      ...(parsed.projectId
        ? { projectId: parsed.projectId }
        : parsed.scope !== "account" && transport.defaultProjectId
          ? { projectId: transport.defaultProjectId }
          : {}),
      ...(typeof parsed.limit === "number" && Number.isFinite(parsed.limit) ? { limit: parsed.limit } : {}),
      ...(parsed.includeArchived ? { includeArchived: true } : {})
    }
    const { ok, status, body } = await requestJson(
      transport,
      transport.searchPath,
      payload,
      fetchImpl
    )
    if (!ok) {
      stderr(`oa-chats search failed (${status}): ${bodyErrorText(body)}\n`)
      return 1
    }
    stdout(parsed.asJson ? `${JSON.stringify(body, null, 2)}\n` : formatSearchOutput(body, parsed.query))
    return 0
  }

  if (!parsed.conversationId) {
    stderr(`oa-chats read requires a conversationId.\n${usageText()}`)
    return 2
  }
  const payload = {
    conversationId: parsed.conversationId,
    ...(transport.accountId ? { accountId: transport.accountId } : {}),
    ...(typeof parsed.tail === "number" && Number.isFinite(parsed.tail) ? { tail: parsed.tail } : {}),
    ...(typeof parsed.maxChars === "number" && Number.isFinite(parsed.maxChars)
      ? { maxChars: parsed.maxChars }
      : {})
  }
  const { ok, status, body } = await requestJson(transport, transport.readPath, payload, fetchImpl)
  if (!ok) {
    stderr(`oa-chats read failed (${status}): ${bodyErrorText(body)}\n`)
    return 1
  }
  stdout(parsed.asJson ? `${JSON.stringify(body, null, 2)}\n` : formatReadOutput(body))
  return 0
}
