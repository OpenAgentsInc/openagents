// Firm reason: 6 (Approved apps/web strict TypeScript source for standalone oa-desktop chats/worktree subcommands, #14322).
import {
  DESKTOP_CHATS_CAPABILITY,
  DESKTOP_CHATS_COMMAND_PREFIX
} from "@openagentsinc/shared/node/desktop-chat-history.ts"
import {
  DESKTOP_WORKTREE_CAPABILITY,
  DESKTOP_WORKTREE_COMMAND_PREFIX
} from "@openagentsinc/shared/node/desktop-worktree.ts"
import { isRecord, parseJsonSafe } from "../env-utils.ts"
import {
  type CliHostGrant,
  type CliHostSummary,
  type DesktopTransport,
  type ExecConvexDeps,
  type SelectHostResult,
  execConvex,
  listHostsAnyTransport,
  requestJson,
  selectHost
} from "./convex.ts"

export {
  DESKTOP_CHATS_CAPABILITY,
  DESKTOP_CHATS_COMMAND_PREFIX,
  DESKTOP_WORKTREE_CAPABILITY,
  DESKTOP_WORKTREE_COMMAND_PREFIX
}

const hostHasChatsRead = (host: CliHostSummary | null | undefined): boolean =>
  Boolean(
    host &&
      Array.isArray(host.capabilities) &&
      host.capabilities.includes(DESKTOP_CHATS_CAPABILITY)
  )

export const selectChatsHost = (
  hosts: ReadonlyArray<CliHostSummary>,
  selectorRaw?: string | undefined
): SelectHostResult => {
  const list = Array.isArray(hosts) ? hosts : []
  const selector = String(selectorRaw ?? "").trim()
  if (!selector) {
    const preferred = list.find(
      (h) =>
        h.online &&
        hostHasChatsRead(h) &&
        Array.isArray(h.activeGrants) &&
        h.activeGrants.some((g: CliHostGrant) => g.rights.includes("terminal") || g.rights.includes("operate"))
    )
    if (preferred) return { ok: true, host: preferred }
    const anyChatsOnline = list.find((h) => h.online && hostHasChatsRead(h))
    if (anyChatsOnline) return { ok: true, host: anyChatsOnline }
    const online = list.filter((h) => h.online)
    if (online.length === 0) {
      return { ok: false, status: 503, code: "offline", error: "No online desktop hosts found." }
    }
    const labels = online
      .map((h) => h.label || h.hostname || String(h.id || "").slice(0, 12))
      .join(", ")
    return {
      ok: false,
      status: 403,
      code: "chats_read_disabled",
      error: `No online desktop host has chat history reading enabled (online: ${labels}). Restart desktop-host-bridge.mjs with --allow-chat-history (or OA_ALLOW_CHAT_HISTORY=1) on that computer to opt in.`
    }
  }

  const picked = selectHost(list, selector)
  if (!picked.ok) return picked
  const host = picked.host
  if (!host.online) {
    return {
      ok: false,
      status: 503,
      code: "offline",
      error: `Desktop host "${host.label || host.hostname || host.id}" is offline.`
    }
  }
  if (!hostHasChatsRead(host)) {
    return {
      ok: false,
      status: 403,
      code: "chats_read_disabled",
      error: `Desktop host "${host.label || host.hostname || host.id}" does not have chat history reading enabled. Restart desktop-host-bridge.mjs with --allow-chat-history (or OA_ALLOW_CHAT_HISTORY=1) to opt in.`
    }
  }
  return { ok: true, host }
}

export type ParsedDesktopChatsArgs =
  | { readonly ok: false; readonly error: string }
  | {
      readonly ok: true
      readonly hostId: string | undefined
      readonly asJson: boolean
      readonly timeoutMs: number | undefined
      readonly request: Record<string, unknown>
    }

export const parseChatsArgs = (args: ReadonlyArray<string>): ParsedDesktopChatsArgs => {
  const action = args[0]
  if (action !== "list" && action !== "search" && action !== "read") {
    return {
      ok: false,
      error: `Unknown chats action "${String(action ?? "")}". Expected: list, search, or read.`
    }
  }

  let hostId: string | undefined = undefined
  let source: string | undefined = undefined
  let limit: number | undefined = undefined
  let tail: number | undefined = undefined
  let maxChars: number | undefined = undefined
  let asJson = false
  let timeoutMs: number | undefined = undefined
  const positional: Array<string> = []

  for (let i = 1; i < args.length; i++) {
    const tok = args[i]
    if (tok === undefined) continue
    if (tok === "--json") {
      asJson = true
      continue
    }
    if (tok === "--http-only") {
      continue
    }
    if (tok === "--host" && i + 1 < args.length) {
      hostId = args[++i]
      continue
    }
    if (tok === "--source" && i + 1 < args.length) {
      source = args[++i]
      continue
    }
    if (tok === "--limit" && i + 1 < args.length) {
      limit = Number(args[++i])
      continue
    }
    if (tok === "--tail" && i + 1 < args.length) {
      tail = Number(args[++i])
      continue
    }
    if ((tok === "--max-chars" || tok === "--maxChars") && i + 1 < args.length) {
      maxChars = Number(args[++i])
      continue
    }
    if (tok === "--timeout" && i + 1 < args.length) {
      timeoutMs = Number(args[++i])
      continue
    }
    positional.push(tok)
  }

  if (action === "list") {
    if (source && source !== "all" && source !== "antigravity" && source !== "openagents") {
      return {
        ok: false,
        error: `Invalid --source "${source}". Expected: all, antigravity, or openagents.`
      }
    }
    return {
      ok: true,
      hostId,
      asJson,
      timeoutMs,
      request: {
        action: "list",
        ...(source ? { source } : {}),
        ...(typeof limit === "number" && Number.isFinite(limit) ? { limit } : {})
      }
    }
  }

  if (action === "search") {
    const query = positional.join(" ").trim()
    if (!query) {
      return { ok: false, error: "oa-desktop chats search requires a <query> argument." }
    }
    if (source && source !== "all" && source !== "antigravity" && source !== "openagents") {
      return {
        ok: false,
        error: `Invalid --source "${source}". Expected: all, antigravity, or openagents.`
      }
    }
    return {
      ok: true,
      hostId,
      asJson,
      timeoutMs,
      request: {
        action: "search",
        query,
        ...(source ? { source } : {}),
        ...(typeof limit === "number" && Number.isFinite(limit) ? { limit } : {})
      }
    }
  }

  const chatId = positional[0] ? String(positional[0]).trim() : ""
  if (!chatId) {
    return { ok: false, error: "oa-desktop chats read requires a <chatId> argument." }
  }
  if (source && source !== "antigravity" && source !== "openagents") {
    return {
      ok: false,
      error: `Invalid --source "${source}" for read. Expected: antigravity or openagents.`
    }
  }
  return {
    ok: true,
    hostId,
    asJson,
    timeoutMs,
    request: {
      action: "read",
      chatId,
      ...(source ? { source } : {}),
      ...(typeof tail === "number" && Number.isFinite(tail) ? { tail } : {}),
      ...(typeof maxChars === "number" && Number.isFinite(maxChars) ? { maxChars } : {})
    }
  }
}

export interface SubcommandResult {
  readonly ok: boolean
  readonly status: number
  readonly host?: { readonly id: string; readonly label: string } | undefined
  readonly body: Record<string, unknown>
}

export const runChatsCommand = async (
  transport: DesktopTransport,
  parsedArgs: Extract<ParsedDesktopChatsArgs, { readonly ok: true }>,
  deps: ExecConvexDeps = {}
): Promise<SubcommandResult> => {
  const fetchImpl = deps.fetchImpl ?? fetch
  const hostsRes = await listHostsAnyTransport(transport, deps)
  if (!hostsRes.ok) {
    return hostsRes
  }
  const hosts = Array.isArray(hostsRes.body["hosts"])
    ? (hostsRes.body["hosts"] as ReadonlyArray<CliHostSummary>)
    : []
  const picked = selectChatsHost(hosts, parsedArgs.hostId)
  if (!picked.ok) {
    return {
      ok: false,
      status: picked.status,
      body: { code: picked.code, error: picked.error }
    }
  }

  const command = `${DESKTOP_CHATS_COMMAND_PREFIX}${JSON.stringify(parsedArgs.request)}`
  const payload = {
    hostId: picked.host.id,
    command,
    ...(typeof parsedArgs.timeoutMs === "number" && Number.isFinite(parsedArgs.timeoutMs)
      ? { timeoutMs: parsedArgs.timeoutMs }
      : {})
  }

  const execRes =
    transport.mode === "convex"
      ? await execConvex(transport, payload, deps)
      : await requestJson(
          transport,
          "POST",
          transport.execPath,
          transport.accountId ? { ...payload, accountId: transport.accountId } : payload,
          fetchImpl
        )

  if (!execRes.ok) {
    return execRes
  }

  const rawStdout = String(execRes.body["stdout"] ?? "").trim()
  const parsed = parseJsonSafe(rawStdout)
  if (!parsed.ok || !isRecord(parsed.value)) {
    return {
      ok: false,
      status: 502,
      body: {
        error: "Desktop host returned non-JSON chat history output.",
        stdout: String(execRes.body["stdout"] ?? ""),
        stderr: String(execRes.body["stderr"] ?? "")
      }
    }
  }

  const data = parsed.value
  return {
    ok: Boolean(data["ok"]),
    status: data["ok"] ? 200 : 400,
    host: {
      id: picked.host.id,
      label: picked.host.label || picked.host.hostname || picked.host.id
    },
    body: data
  }
}

const formatIsoShort = (ms: unknown): string => {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "unknown"
  try {
    return new Date(ms).toISOString().replace("T", " ").slice(0, 16) + "Z"
  } catch {
    return "unknown"
  }
}

export const formatChatsOutput = (data: unknown, hostLabel: string): string => {
  const rec = isRecord(data) ? data : {}
  const lines: Array<string> = []
  if (rec["action"] === "list") {
    const chats = Array.isArray(rec["chats"]) ? rec["chats"] : []
    if (chats.length === 0) {
      return `No local desktop chats found on ${hostLabel} (source=${String(rec["source"] ?? "")}).\n`
    }
    lines.push(
      `Local chats on ${hostLabel} (source=${String(rec["source"] ?? "")}, count=${chats.length}):`
    )
    for (const c of chats) {
      if (!isRecord(c)) continue
      const art = c["artifactCount"] ? ` artifacts=${String(c["artifactCount"])}` : ""
      lines.push(
        `  [${String(c["source"] ?? "")}] ${String(c["chatId"] ?? "")}  (${formatIsoShort(c["updatedAtMs"])}, msgs=${String(c["messageCount"] ?? 0)}${art})`
      )
      lines.push(`    title:   ${String(c["title"] ?? "")}`)
      if (c["preview"]) lines.push(`    preview: ${String(c["preview"])}`)
    }
    return `${lines.join("\n")}\n`
  }

  if (rec["action"] === "search") {
    const hits = Array.isArray(rec["hits"]) ? rec["hits"] : []
    if (hits.length === 0) {
      return `No matching local chats on ${hostLabel} for "${String(rec["query"] ?? "")}" (source=${String(rec["source"] ?? "")}).\n`
    }
    lines.push(
      `Matches on ${hostLabel} for "${String(rec["query"] ?? "")}" (source=${String(rec["source"] ?? "")}, count=${hits.length}):`
    )
    for (const h of hits) {
      if (!isRecord(h)) continue
      lines.push(
        `  [${String(h["source"] ?? "")}] ${String(h["chatId"] ?? "")}  (${formatIsoShort(h["updatedAtMs"])}, matches=${String(h["matchCount"] ?? 0)})`
      )
      lines.push(`    title:   ${String(h["title"] ?? "")}`)
      if (h["matchSnippet"]) lines.push(`    snippet: ${String(h["matchSnippet"])}`)
    }
    return `${lines.join("\n")}\n`
  }

  if (rec["action"] === "read" && isRecord(rec["chat"])) {
    const chat = rec["chat"]
    lines.push(
      `[${String(chat["source"] ?? "")}] ${String(chat["chatId"] ?? "")} — ${String(chat["title"] ?? "")}`
    )
    lines.push(
      `host=${hostLabel}  updated=${formatIsoShort(chat["updatedAtMs"])}  messages=${String(chat["returnedMessages"] ?? 0)}/${String(chat["totalMessages"] ?? 0)}${chat["truncated"] ? " (truncated)" : ""}`
    )
    if (chat["sessionName"]) lines.push(`session=${String(chat["sessionName"])}`)
    if (chat["cwd"]) lines.push(`cwd=${String(chat["cwd"])}`)
    const artifacts = Array.isArray(chat["artifacts"]) ? chat["artifacts"] : []
    if (artifacts.length > 0) {
      lines.push("artifacts:")
      for (const a of artifacts) {
        if (!isRecord(a)) continue
        lines.push(`  - ${String(a["filename"] ?? "")}: ${String(a["title"] ?? "")}`)
        if (a["excerpt"]) lines.push(`    ${String(a["excerpt"])}`)
      }
    }
    lines.push("")
    const messages = Array.isArray(chat["messages"]) ? chat["messages"] : []
    for (const m of messages) {
      if (!isRecord(m)) continue
      const ts = m["timestampMs"] ? ` (${formatIsoShort(m["timestampMs"])})` : ""
      lines.push(`[${String(m["role"] ?? "")}${ts}]`)
      lines.push(String(m["text"] ?? ""))
      lines.push("")
    }
    return `${lines.join("\n")}`
  }

  return `${JSON.stringify(data, null, 2)}\n`
}

export const hostHasWorktreeIso = (host: CliHostSummary | null | undefined): boolean =>
  Boolean(
    host &&
      Array.isArray(host.capabilities) &&
      host.capabilities.includes(DESKTOP_WORKTREE_CAPABILITY)
  )

export const selectWorktreeHost = (
  hosts: ReadonlyArray<CliHostSummary>,
  selectorRaw?: string | undefined
): SelectHostResult => {
  const list = Array.isArray(hosts) ? hosts : []
  const selector = String(selectorRaw ?? "").trim()
  if (!selector) {
    const preferred = list.find(
      (h) =>
        h.online &&
        hostHasWorktreeIso(h) &&
        Array.isArray(h.activeGrants) &&
        h.activeGrants.some((g: CliHostGrant) => g.rights.includes("terminal") || g.rights.includes("operate"))
    )
    if (preferred) return { ok: true, host: preferred }
    const anyOnlineCapable = list.find((h) => h.online && hostHasWorktreeIso(h))
    if (anyOnlineCapable) return { ok: true, host: anyOnlineCapable }
    const online = list.filter((h) => h.online)
    if (online.length === 0) {
      return { ok: false, status: 503, code: "offline", error: "No online desktop hosts found." }
    }
    const labels = online
      .map((h) => h.label || h.hostname || String(h.id || "").slice(0, 12))
      .join(", ")
    return {
      ok: false,
      status: 403,
      code: "worktree_iso_unavailable",
      error: `No online desktop host advertises isolated worktree support (${DESKTOP_WORKTREE_CAPABILITY}) (online: ${labels}). Update and restart desktop-host-bridge.mjs on that host.`
    }
  }

  const picked = selectHost(list, selector)
  if (!picked.ok) return picked
  const host = picked.host
  if (!host.online) {
    return {
      ok: false,
      status: 503,
      code: "offline",
      error: `Desktop host "${host.label || host.hostname || host.id}" is offline.`
    }
  }
  if (!hostHasWorktreeIso(host)) {
    return {
      ok: false,
      status: 403,
      code: "worktree_iso_unavailable",
      error: `Desktop host "${host.label || host.hostname || host.id}" does not advertise isolated worktree support (${DESKTOP_WORKTREE_CAPABILITY}). Update and restart desktop-host-bridge.mjs on that host.`
    }
  }
  return { ok: true, host }
}

export type ParsedDesktopWorktreeArgs =
  | { readonly ok: false; readonly error: string }
  | {
      readonly ok: true
      readonly hostId: string | undefined
      readonly asJson: boolean
      readonly timeoutMs: number | undefined
      readonly request: Record<string, unknown>
    }

export const parseWorktreeArgs = (args: ReadonlyArray<string>): ParsedDesktopWorktreeArgs => {
  const action = args[0]
  if (action !== "ensure" && action !== "list" && action !== "status" && action !== "remove") {
    return {
      ok: false,
      error: `Unknown worktree action "${String(action ?? "")}". Expected: ensure, list, status, or remove.`
    }
  }

  let hostId: string | undefined = undefined
  let repo: string | undefined = undefined
  let branch: string | undefined = undefined
  let threadId: string | undefined = undefined
  let baseRef: string | undefined = undefined
  let timeoutMs: number | undefined = undefined
  let asJson = false
  const positional: Array<string> = []

  for (let i = 1; i < args.length; i++) {
    const tok = args[i]
    if (tok === undefined) continue
    if (tok === "--json") {
      asJson = true
      continue
    }
    if (tok === "--http-only") {
      continue
    }
    if (tok === "--host" && i + 1 < args.length) {
      hostId = args[++i]
      continue
    }
    if (tok === "--repo" && i + 1 < args.length) {
      repo = args[++i]
      continue
    }
    if (tok === "--branch" && i + 1 < args.length) {
      branch = args[++i]
      continue
    }
    if ((tok === "--thread" || tok === "--thread-id") && i + 1 < args.length) {
      threadId = args[++i]
      continue
    }
    if ((tok === "--base-ref" || tok === "--baseRef" || tok === "--base") && i + 1 < args.length) {
      baseRef = args[++i]
      continue
    }
    if (tok === "--timeout" && i + 1 < args.length) {
      timeoutMs = Number(args[++i])
      continue
    }
    if (tok.startsWith("--")) {
      return {
        ok: false,
        error: `Unknown or incomplete flag "${tok}" for oa-desktop worktree ${action}.`
      }
    }
    positional.push(tok)
  }

  if (action === "ensure") {
    const cleanRepo = String(repo ?? "").trim()
    const cleanBranch = String(branch ?? "").trim()
    const cleanThread = String(threadId ?? "").trim()
    const cleanBaseRef = baseRef ? String(baseRef).trim() : undefined
    if (!cleanRepo) {
      return { ok: false, error: "oa-desktop worktree ensure requires --repo <owner/repo>." }
    }
    if (!cleanBranch) {
      return { ok: false, error: "oa-desktop worktree ensure requires --branch <branch>." }
    }
    if (!cleanThread) {
      return { ok: false, error: "oa-desktop worktree ensure requires --thread <id>." }
    }
    return {
      ok: true,
      hostId,
      asJson,
      timeoutMs,
      request: {
        action: "ensure",
        repo: cleanRepo,
        branch: cleanBranch,
        threadId: cleanThread,
        ...(cleanBaseRef ? { baseRef: cleanBaseRef } : {})
      }
    }
  }

  if (action === "list") {
    const cleanThread = String(threadId || positional[0] || "").trim() || undefined
    return {
      ok: true,
      hostId,
      asJson,
      timeoutMs,
      request: {
        action: "list",
        ...(cleanThread ? { threadId: cleanThread } : {})
      }
    }
  }

  const cleanThread = String(threadId || positional[0] || "").trim()
  if (!cleanThread) {
    return { ok: false, error: `oa-desktop worktree ${action} requires --thread <id>.` }
  }
  const cleanRepo = repo ? String(repo).trim() : undefined
  return {
    ok: true,
    hostId,
    asJson,
    timeoutMs,
    request: {
      action,
      threadId: cleanThread,
      ...(cleanRepo ? { repo: cleanRepo } : {})
    }
  }
}

export const runWorktreeCommand = async (
  transport: DesktopTransport,
  parsedArgs: Extract<ParsedDesktopWorktreeArgs, { readonly ok: true }>,
  deps: ExecConvexDeps = {}
): Promise<SubcommandResult> => {
  const fetchImpl = deps.fetchImpl ?? fetch
  const hostsRes = await listHostsAnyTransport(transport, deps)
  if (!hostsRes.ok) {
    return hostsRes
  }
  const hosts = Array.isArray(hostsRes.body["hosts"])
    ? (hostsRes.body["hosts"] as ReadonlyArray<CliHostSummary>)
    : []
  const picked = selectWorktreeHost(hosts, parsedArgs.hostId)
  if (!picked.ok) {
    return {
      ok: false,
      status: picked.status,
      body: { code: picked.code, error: picked.error }
    }
  }

  const command = `${DESKTOP_WORKTREE_COMMAND_PREFIX}${JSON.stringify(parsedArgs.request)}`
  const payload = {
    hostId: picked.host.id,
    command,
    ...(typeof parsedArgs.timeoutMs === "number" && Number.isFinite(parsedArgs.timeoutMs)
      ? { timeoutMs: parsedArgs.timeoutMs }
      : {})
  }

  const execRes =
    transport.mode === "convex"
      ? await execConvex(transport, payload, deps)
      : await requestJson(
          transport,
          "POST",
          transport.execPath,
          transport.accountId ? { ...payload, accountId: transport.accountId } : payload,
          fetchImpl
        )

  if (!execRes.ok) {
    return execRes
  }

  const rawStdout = String(execRes.body["stdout"] ?? "").trim()
  const parsed = parseJsonSafe(rawStdout)
  if (!parsed.ok || !isRecord(parsed.value)) {
    return {
      ok: false,
      status: 502,
      body: {
        error: "Desktop host returned non-JSON worktree output.",
        stdout: String(execRes.body["stdout"] ?? ""),
        stderr: String(execRes.body["stderr"] ?? "")
      }
    }
  }

  const data = parsed.value
  return {
    ok: Boolean(data["ok"]),
    status: data["ok"] ? 200 : 400,
    host: {
      id: picked.host.id,
      label: picked.host.label || picked.host.hostname || picked.host.id
    },
    body: data
  }
}

export const formatWorktreeOutput = (data: unknown, hostLabel: string): string => {
  const rec = isRecord(data) ? data : {}
  const lines: Array<string> = []
  if (rec["action"] === "ensure") {
    const mode = rec["created"] ? "created" : rec["reused"] ? "reused" : "ready"
    lines.push(`Worktree ${mode} on ${hostLabel}:`)
    lines.push(`  path:     ${String(rec["worktreePath"] ?? "")}`)
    lines.push(`  repo:     ${String(rec["repo"] ?? "")} (base: ${String(rec["baseRepo"] ?? "")})`)
    lines.push(
      `  branch:   ${String(rec["branch"] ?? "")} (head: ${String(rec["head"] ?? "").slice(0, 12)})`
    )
    lines.push(`  thread:   ${String(rec["threadId"] ?? "")}`)
    if (rec["coaxBinLinked"]) lines.push("  coax/bin: linked from base checkout")
    lines.push(
      `  next:     oa-desktop exec --host ${hostLabel} --cwd ${String(rec["worktreePath"] ?? "")} -- <command>`
    )
    return `${lines.join("\n")}\n`
  }

  if (rec["action"] === "list") {
    const worktrees = Array.isArray(rec["worktrees"]) ? rec["worktrees"] : []
    if (worktrees.length === 0) {
      return `No active managed worktrees on ${hostLabel}.\n`
    }
    lines.push(`Managed worktrees on ${hostLabel} (count=${worktrees.length}):`)
    for (const wt of worktrees) {
      if (!isRecord(wt)) continue
      const dirty = wt["dirty"] ? " [dirty]" : ""
      lines.push(
        `  ${String(wt["threadId"] ?? "")}/${String(wt["repoDir"] ?? "")}  branch=${String(wt["branch"] ?? "")}  head=${String(wt["head"] ?? "").slice(0, 12)}${dirty}`
      )
      lines.push(`    path: ${String(wt["worktreePath"] ?? "")}`)
    }
    return `${lines.join("\n")}\n`
  }

  if (rec["action"] === "status") {
    const state = rec["dirty"] ? "dirty" : "clean"
    lines.push(`Worktree status on ${hostLabel} (${state}):`)
    lines.push(`  thread: ${String(rec["threadId"] ?? "")}`)
    lines.push(`  repo:   ${String(rec["repo"] ?? "")}`)
    lines.push(`  branch: ${String(rec["branch"] ?? "")}`)
    lines.push(`  head:   ${String(rec["head"] ?? "")}`)
    lines.push(`  path:   ${String(rec["worktreePath"] ?? "")}`)
    if (rec["status"]) {
      lines.push("  changes:")
      for (const s of String(rec["status"]).split("\n")) {
        lines.push(`    ${s}`)
      }
    }
    return `${lines.join("\n")}\n`
  }

  if (rec["action"] === "remove") {
    const removed = Array.isArray(rec["removed"]) ? rec["removed"] : []
    lines.push(
      `Removed ${removed.length} worktree(s) for thread ${String(rec["threadId"] ?? "")} on ${hostLabel}:`
    )
    for (const item of removed) {
      if (!isRecord(item)) continue
      lines.push(`  - ${String(item["worktreePath"] ?? "")}`)
    }
    if (rec["removedThreadDir"]) {
      lines.push("  cleaned empty thread directory")
    }
    return `${lines.join("\n")}\n`
  }

  return `${JSON.stringify(data, null, 2)}\n`
}
