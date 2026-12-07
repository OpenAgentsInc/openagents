// Firm reason: 6 (Approved apps/web strict TypeScript source for standalone oa-desktop agent-q CLI subcommands, #14322).
/**
 * Local Programmatic Agent Q Control Subcommands for `oa-desktop` (`oa-desktop agent-q ...`).
 *
 * Zero cloud credentials required: auto-discovers the running OpenAgents Desktop
 * loopback control server via `~/.openagents/desktop-control.json` (or
 * `OPENAGENTS_DESKTOP_CONTROL_FILE` / `OA_USER_DATA_DIR` / `--control-file` / `--url` + `--token`).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { isRecord, parseJsonOrNull } from "../env-utils.ts"

export interface LocalDesktopControlEndpoint {
  readonly baseUrl: string
  readonly bearerToken: string
  readonly source: string
  readonly pid?: number | undefined
}

const isPidAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err: unknown) {
    return (
      typeof err === "object" &&
      err !== null &&
      (err as { code?: unknown }).code === "EPERM"
    )
  }
}

export const resolveLocalDesktopControlEndpoint = (opts?: {
  readonly url?: string | undefined
  readonly token?: string | undefined
  readonly controlFile?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly skipPidCheck?: boolean | undefined
}): LocalDesktopControlEndpoint | null => {
  const env = opts?.env ?? process.env
  const explicitUrl = (opts?.url ?? env["OA_AGENT_Q_URL"] ?? "").trim().replace(/\/+$/, "")
  const explicitToken = (opts?.token ?? env["OA_AGENT_Q_TOKEN"] ?? "").trim()
  if (explicitUrl && explicitToken) {
    return {
      baseUrl: explicitUrl,
      bearerToken: explicitToken,
      source: opts?.url ? "cli-flag" : "env"
    }
  }

  const candidates: Array<string> = []
  const push = (p: string | undefined) => {
    const clean = p?.trim()
    if (clean) candidates.push(path.resolve(clean))
  }
  push(opts?.controlFile)
  push(env["OPENAGENTS_DESKTOP_CONTROL_FILE"])
  if (env["OA_USER_DATA_DIR"]?.trim()) {
    push(path.join(env["OA_USER_DATA_DIR"]!.trim(), "desktop-control.json"))
  }
  const home = env["HOME"]?.trim() || os.homedir()
  if (home) {
    push(path.join(home, ".openagents", "desktop-control.json"))
  }

  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue
      const parsed = parseJsonOrNull(fs.readFileSync(filePath, "utf8"))
      if (!isRecord(parsed)) continue
      const baseUrl = typeof parsed["baseUrl"] === "string" ? parsed["baseUrl"].trim().replace(/\/+$/, "") : ""
      const bearerToken = typeof parsed["bearerToken"] === "string" ? parsed["bearerToken"].trim() : ""
      const pid = typeof parsed["pid"] === "number" ? parsed["pid"] : 0
      if (!baseUrl || !bearerToken) continue
      if (pid > 0 && !opts?.skipPidCheck && !isPidAlive(pid)) continue
      return {
        baseUrl,
        bearerToken,
        source: filePath,
        ...(pid > 0 ? { pid } : {})
      }
    } catch {
      continue
    }
  }
  return null
}

async function callControlJson(
  endpoint: LocalDesktopControlEndpoint,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  route: string,
  body?: Record<string, unknown>,
  timeoutMs = 180_000,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<{ readonly ok: boolean; readonly status: number; readonly body: Record<string, unknown> }> {
  const resp = await fetchImpl(`${endpoint.baseUrl}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${endpoint.bearerToken}`,
      "content-type": "application/json"
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(timeoutMs)
  })
  const raw = await resp.text()
  const parsed = parseJsonOrNull(raw)
  return {
    ok: resp.ok,
    status: resp.status,
    body: isRecord(parsed) ? parsed : { raw }
  }
}

export const agentQCliUsageText = (): string =>
  "  oa-desktop agent-q status [--control-file PATH] [--url URL --token TOK] [--json]\n" +
  "  oa-desktop agent-q hosts [--infer] [--refresh] [--qualify [HOST]] [--json]\n" +
  "  oa-desktop agent-q sessions [--control-file PATH] [--url URL --token TOK] [--json]\n" +
  "  oa-desktop agent-q run <prompt> [--session ID] [--cwd PATH] [--inference-host HOST] [--exec-host HOST] [--exec-cwd PATH] [--infer-invite-stdin] [--stream] [--headless|--sync-ui] [--timeout MS] [--json]\n" +
  "  oa-desktop agent-q infer <connect|disconnect|status> [--infer-invite-stdin] [--session ID] [--json]\n" +
  "  oa-desktop agent-q steer <message> [--session ID] [--headless|--sync-ui] [--json]\n" +
  "  oa-desktop agent-q interrupt [--session ID] [--json]\n" +
  "  oa-desktop agent-q ledger [--session ID] [--json]\n" +
  "  oa-desktop agent-q delegates [--json]\n" +
  "  oa-desktop agent-q delegate <antigravity|agy|claude> <prompt> [--session ID] [--mode read_only|worktree_patch|in_place] [--verify CMD] [--model ID] [--effort low|medium|high|max] [--cwd PATH] [--json]\n" +
  "  oa-desktop agent-q tbench [task|random|list|verify|status|reset|stop] [--session ID] [--stream] [--headless|--sync-ui] [--json]\n" +
  "  oa-desktop agent-q ui <select-model|select-conversation|set-cwd|set-routing|new-chat|focus> [VALUE] [--inference-host HOST] [--exec-host HOST] [--cwd PATH] [--json]\n"

export interface RunAgentQCliDeps {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly stdout?: ((chunk: string) => void) | undefined
  readonly stderr?: ((chunk: string) => void) | undefined
  readonly readStdin?: (() => Promise<string>) | undefined
  readonly skipPidCheck?: boolean | undefined
}

const readProcessStdin = async (): Promise<string> => {
  const chunks: Array<Buffer> = []
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk)
  }
  return Buffer.concat(chunks).toString("utf8")
}

export async function runAgentQSubcommand(
  argv: ReadonlyArray<string>,
  deps?: RunAgentQCliDeps
): Promise<number> {
  const writeOut = deps?.stdout ?? ((s: string) => process.stdout.write(s))
  const writeErr = deps?.stderr ?? ((s: string) => process.stderr.write(s))
  const fetchImpl = deps?.fetchImpl ?? globalThis.fetch

  const action = argv[0] ?? ""
  if (!action || action === "-h" || action === "--help") {
    writeErr(`Usage:\n${agentQCliUsageText()}`)
    return 0
  }

  let asJson = false
  let stream = false
  let inferInviteStdin = false
  let syncUi: boolean | undefined = undefined
  let sessionId: string | undefined = undefined
  let cwd: string | undefined = undefined
  let timeoutMs: number | undefined = undefined
  let controlFile: string | undefined = undefined
  let url: string | undefined = undefined
  let token: string | undefined = undefined
  let inferenceHost: string | undefined = undefined
  let execHost: string | undefined = undefined
  let execCwd: string | undefined = undefined
  let refreshHosts = false
  let qualifyFlag = false
  let inferOnlyFilter = false
  let delegateMode: string | undefined = undefined
  let verifyCommand: string | undefined = undefined
  let delegateModel: string | undefined = undefined
  let delegateEffort: string | undefined = undefined
  let fastPathRuleFile: string | undefined = undefined
  let fastPathShadowFlag = false
  let fastPathExpectFallthrough = false
  const positionals: Array<string> = []

  for (let i = 1; i < argv.length; i += 1) {
    const tok = argv[i]
    if (tok === undefined) continue
    if (tok === "--json") {
      asJson = true
      continue
    }
    if (tok === "--stream") {
      stream = true
      continue
    }
    if (tok === "--infer-invite-stdin") {
      inferInviteStdin = true
      continue
    }
    if (tok === "--headless" || tok === "--no-sync-ui") {
      syncUi = false
      continue
    }
    if (tok === "--sync-ui") {
      syncUi = true
      continue
    }
    if (tok === "--session" && i + 1 < argv.length) {
      sessionId = argv[++i]
      continue
    }
    if (tok === "--cwd" && i + 1 < argv.length) {
      cwd = argv[++i]
      continue
    }
    if (tok === "--timeout" && i + 1 < argv.length) {
      timeoutMs = Number(argv[++i])
      continue
    }
    if (tok === "--control-file" && i + 1 < argv.length) {
      controlFile = argv[++i]
      continue
    }
    if (tok === "--url" && i + 1 < argv.length) {
      url = argv[++i]
      continue
    }
    if (tok === "--token" && i + 1 < argv.length) {
      token = argv[++i]
      continue
    }
    if ((tok === "--inference-host" || tok === "--inference") && i + 1 < argv.length) {
      inferenceHost = argv[++i]
      continue
    }
    if ((tok === "--exec-host" || tok === "--exec") && i + 1 < argv.length) {
      execHost = argv[++i]
      continue
    }
    if (tok === "--exec-cwd" && i + 1 < argv.length) {
      execCwd = argv[++i]
      continue
    }
    if (tok === "--refresh") {
      refreshHosts = true
      continue
    }
    if (tok === "--qualify") {
      qualifyFlag = true
      continue
    }
    if (tok === "--infer") {
      inferOnlyFilter = true
      continue
    }
    if (tok === "--mode" && i + 1 < argv.length) {
      delegateMode = argv[++i]
      continue
    }
    if (tok === "--verify" && i + 1 < argv.length) {
      verifyCommand = argv[++i]
      continue
    }
    if (tok === "--model" && i + 1 < argv.length) {
      delegateModel = argv[++i]
      continue
    }
    if (tok === "--effort" && i + 1 < argv.length) {
      delegateEffort = argv[++i]
      continue
    }
    if (tok === "--file" && i + 1 < argv.length) {
      fastPathRuleFile = argv[++i]
      continue
    }
    if (tok === "--shadow") {
      fastPathShadowFlag = true
      continue
    }
    if (tok === "--expect-fallthrough") {
      fastPathExpectFallthrough = true
      continue
    }
    if (tok === "--") {
      positionals.push(...argv.slice(i + 1))
      break
    }
    positionals.push(tok)
  }

  const endpoint = resolveLocalDesktopControlEndpoint({
    url,
    token,
    controlFile,
    env: deps?.env,
    skipPidCheck: deps?.skipPidCheck
  })
  if (!endpoint) {
    const errMsg =
      "No running OpenAgents Desktop control endpoint found (~/.openagents/desktop-control.json). Launch OpenAgents Desktop or pass --url and --token."
    if (asJson) {
      writeOut(`${JSON.stringify({ ok: false, error: errMsg }, null, 2)}\n`)
    } else {
      writeErr(`oa-desktop agent-q error: ${errMsg}\n`)
    }
    return 1
  }

  if (action === "status") {
    const res = await callControlJson(endpoint, "GET", "/v1/status", undefined, 10_000, fetchImpl)
    if (asJson) {
      writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
      return res.ok ? 0 : 1
    }
    if (!res.ok) {
      writeErr(`oa-desktop agent-q status failed (${res.status}): ${JSON.stringify(res.body)}\n`)
      return 1
    }
    writeOut(
      `ONLINE  pid=${String(res.body["pid"] ?? "")}  mode=${String(res.body["hostMode"] ?? "")}  model=${String(res.body["selectedModel"] ?? "")}  sessions=${String(res.body["sessionCount"] ?? 0)}\n` +
        `  cwd:      ${String(res.body["activeCwd"] ?? "")}\n` +
        `  endpoint: ${endpoint.baseUrl} (${endpoint.source})\n`
    )
    return 0
  }

  if (action === "hosts") {
    if (qualifyFlag) {
      const target = positionals[0] ?? inferenceHost
      const res = await callControlJson(
        endpoint,
        "POST",
        "/v1/agent-q/hosts/qualify",
        target ? { host: target } : {},
        60_000,
        fetchImpl
      )
      writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
      return res.ok ? 0 : 1
    }
    const qs = refreshHosts ? "?refresh=1" : ""
    const res = await callControlJson(endpoint, "GET", `/v1/agent-q/hosts${qs}`, undefined, 15_000, fetchImpl)
    if (asJson) {
      writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
      return res.ok ? 0 : 1
    }
    if (!res.ok) {
      writeErr(`oa-desktop agent-q hosts failed (${res.status}): ${JSON.stringify(res.body)}\n`)
      return 1
    }
    const rawHosts = Array.isArray(res.body["hosts"]) ? res.body["hosts"] : []
    const hosts = inferOnlyFilter
      ? rawHosts.filter((h) => isRecord(h) && (h["backend"] === "cuda" || h["backend"] === "metal" || h["online"] === true))
      : rawHosts
    const routing = isRecord(res.body["routing"]) ? res.body["routing"] : null
    if (routing) {
      writeOut(
        `ROUTING  brain=${String(routing["inferenceTarget"] ?? "local")}  tools=${String(routing["executionTarget"] ?? "local")} (${String(routing["executionCwd"] ?? "")})  cost=$0.00\n`
      )
    }
    if (hosts.length === 0) {
      writeOut("No connected Tailscale inference hosts found.\n")
      return 0
    }
    for (const h of hosts) {
      if (!isRecord(h)) continue
      writeOut(
        `  ${String(h["hostLabel"] ?? h["hostId"] ?? "host")}  state=${String(h["state"] ?? "")}  backend=${String(h["backend"] ?? "")}  gpu=${String(h["gpuName"] ?? "-")}  rtt=${String(h["rttMs"] ?? "-")}ms  url=${String(h["baseUrl"] ?? "")}\n`
      )
    }
    return 0
  }

  if (action === "sessions") {
    const res = await callControlJson(
      endpoint,
      "GET",
      "/v1/agent-q/sessions",
      undefined,
      10_000,
      fetchImpl
    )
    if (asJson) {
      writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
      return res.ok ? 0 : 1
    }
    if (!res.ok) {
      writeErr(`oa-desktop agent-q sessions failed (${res.status}): ${JSON.stringify(res.body)}\n`)
      return 1
    }
    const list = Array.isArray(res.body["sessions"]) ? res.body["sessions"] : []
    if (list.length === 0) {
      writeOut("No Agent Q sessions recorded yet.\n")
      return 0
    }
    for (const s of list) {
      if (!isRecord(s)) continue
      writeOut(
        `${String(s["status"] ?? "idle").padEnd(9)} id=${String(s["id"] ?? "")}  origin=${String(s["origin"] ?? "")}  msgs=${String(s["messageCount"] ?? 0)}  title="${String(s["title"] ?? "")}"\n`
      )
    }
    return 0
  }

  if (action === "ledger") {
    const route = sessionId
      ? `/v1/agent-q/sessions/${encodeURIComponent(sessionId)}/ledger`
      : "/v1/agent-q/ledger"
    const res = await callControlJson(endpoint, "GET", route, undefined, 10_000, fetchImpl)
    if (asJson) {
      writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
      return res.ok ? 0 : 1
    }
    if (!res.ok) {
      writeErr(`oa-desktop agent-q ledger failed (${res.status}): ${JSON.stringify(res.body)}\n`)
      return 1
    }
    const xml = typeof res.body["epochLedgerXml"] === "string" ? res.body["epochLedgerXml"] : ""
    writeOut(xml ? `${xml}\n` : `${JSON.stringify(res.body, null, 2)}\n`)
    return 0
  }

  if (action === "infer") {
    const sub = (positionals[0] ?? "status").toLowerCase()
    if (sub === "status") {
      const route = sessionId
        ? `/v1/agent-q/infer/status?sessionId=${encodeURIComponent(sessionId)}`
        : "/v1/agent-q/infer/status"
      const res = await callControlJson(endpoint, "GET", route, undefined, 10_000, fetchImpl)
      if (asJson) {
        writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
        return res.ok ? 0 : 1
      }
      writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
      return res.ok ? 0 : 1
    }
    if (sub === "disconnect" || sub === "local") {
      const res = await callControlJson(
        endpoint,
        "POST",
        "/v1/agent-q/infer/disconnect",
        sessionId ? { sessionId } : {},
        10_000,
        fetchImpl
      )
      if (asJson) {
        writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
        return res.ok ? 0 : 1
      }
      writeOut(
        res.body["disconnected"] === true
          ? "Disconnected Cloud GPU E2EE tunnel.\n"
          : "No active Cloud GPU tunnel.\n"
      )
      return res.ok ? 0 : 1
    }
    if (sub === "connect") {
      const envInvite = (deps?.env ?? process.env)["OA_INFER_INVITE"]?.trim() ?? ""
      const invite = inferInviteStdin
        ? (await (deps?.readStdin ?? readProcessStdin)()).trim()
        : envInvite || positionals[1]?.trim() || ""
      if (!invite) {
        writeErr("oa-desktop agent-q infer connect requires --infer-invite-stdin or OA_INFER_INVITE.\n")
        return 2
      }
      const res = await callControlJson(
        endpoint,
        "POST",
        "/v1/agent-q/infer/connect",
        { invite, ...(sessionId ? { sessionId } : {}) },
        15_000,
        fetchImpl
      )
      if (asJson) {
        writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
        return res.ok ? 0 : 1
      }
      if (!res.ok) {
        writeErr(`oa-desktop agent-q infer connect failed: ${String(res.body["error"] ?? res.status)}\n`)
        return 1
      }
      writeOut("Connected Cloud GPU E2EE tunnel (invite burned & redacted).\n")
      return 0
    }
    writeErr(`Unknown infer subcommand: ${sub} (expected connect | disconnect | status)\n`)
    return 2
  }

  if (action === "run" || action === "tbench") {
    const rawPrompt = positionals.join(" ").trim()
    const prompt =
      action === "tbench"
        ? rawPrompt.length > 0
          ? `/tbench ${rawPrompt}`
          : "/tbench list"
        : rawPrompt
    if (!prompt) {
      writeErr("oa-desktop agent-q run requires a prompt.\n")
      return 2
    }
    const envInvite = (deps?.env ?? process.env)["OA_INFER_INVITE"]?.trim() ?? ""
    const cloudInvite = inferInviteStdin
      ? (await (deps?.readStdin ?? readProcessStdin)()).trim()
      : envInvite
    let targetSessionId = sessionId?.trim() ?? ""
    if (!targetSessionId) {
      const created = await callControlJson(
        endpoint,
        "POST",
        "/v1/agent-q/sessions",
        {
          model: "agent-q/agent-q",
          ...(cwd ? { cwd } : {}),
          ...(syncUi !== undefined ? { syncUi } : {})
        },
        15_000,
        fetchImpl
      )
      if (!created.ok || !isRecord(created.body["session"])) {
        writeErr(`oa-desktop agent-q run failed creating session (${created.status})\n`)
        return 1
      }
      targetSessionId = String(created.body["session"]["id"] ?? "")
    }
    if (cloudInvite.length > 0) {
      const connRes = await callControlJson(
        endpoint,
        "POST",
        "/v1/agent-q/infer/connect",
        { invite: cloudInvite, sessionId: targetSessionId },
        15_000,
        fetchImpl
      )
      if (!connRes.ok) {
        writeErr(
          `oa-desktop agent-q run failed claiming cloud GPU invite: ${String(connRes.body["error"] ?? connRes.status)}\n`
        )
        return 1
      }
    }

    if (stream) {
      const effectiveTimeout = timeoutMs ?? 180_000
      const resp = await fetchImpl(
        `${endpoint.baseUrl}/v1/agent-q/sessions/${encodeURIComponent(targetSessionId)}/turns`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${endpoint.bearerToken}`,
            "content-type": "application/json",
            accept: "text/event-stream"
          },
          body: JSON.stringify({
            prompt,
            model: "agent-q/agent-q",
            ...(cwd ? { cwd } : {}),
            ...(inferenceHost ? { inferenceHost } : {}),
            ...(execHost ? { executionHost: execHost } : {}),
            ...(execCwd ? { executionCwd: execCwd } : {}),
            ...(syncUi !== undefined ? { syncUi } : {}),
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
            stream: true
          }),
          signal: AbortSignal.timeout(effectiveTimeout + 5_000)
        }
      )
      if (!resp.ok || !resp.body) {
        writeErr(`oa-desktop agent-q run stream failed (${resp.status})\n`)
        return 1
      }
      const reader = resp.body.getReader()
      const decoder = new TextDecoder()
      let buf = ""
      let finalResult: Record<string, unknown> | null = null
      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buf += decoder.decode(value, { stream: true })
          while (true) {
            const idx = buf.indexOf("\n\n")
            if (idx < 0) break
            const frame = buf.slice(0, idx)
            buf = buf.slice(idx + 2)
            for (const line of frame.split(/\r?\n/)) {
              if (!line.startsWith("data:")) continue
              const data = line.slice(5).trim()
              if (!data || data === "[DONE]") continue
              const ev = parseJsonOrNull(data)
              if (!isRecord(ev)) continue
              if (asJson) {
                writeOut(`${JSON.stringify(ev)}\n`)
              } else if (ev["type"] === "engine_event" && isRecord(ev["event"])) {
                const inner = ev["event"]
                if (inner["kind"] === "reply" && typeof inner["text"] === "string") {
                  writeOut(inner["text"])
                } else if (inner["kind"] === "command" && typeof inner["command"] === "string") {
                  writeErr(`\n[tool:bash] ${inner["command"]} (exit ${String(inner["exit"] ?? 0)})\n`)
                } else if (inner["kind"] === "view" && typeof inner["path"] === "string") {
                  writeErr(`\n[tool:read] ${inner["path"]}\n`)
                }
              }
              if (ev["type"] === "turn_completed" && isRecord(ev["result"])) {
                finalResult = ev["result"]
              }
            }
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined)
      }
      if (!asJson) writeOut("\n")
      return finalResult && finalResult["ok"] === false ? 1 : 0
    }

    const res = await callControlJson(
      endpoint,
      "POST",
      `/v1/agent-q/sessions/${encodeURIComponent(targetSessionId)}/turns`,
      {
        prompt,
        model: "agent-q/agent-q",
        ...(cwd ? { cwd } : {}),
        ...(inferenceHost ? { inferenceHost } : {}),
        ...(execHost ? { executionHost: execHost } : {}),
        ...(execCwd ? { executionCwd: execCwd } : {}),
        ...(syncUi !== undefined ? { syncUi } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        stream: false
      },
      (timeoutMs ?? 180_000) + 5_000,
      fetchImpl
    )
    if (asJson) {
      writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
      return res.ok && res.body["ok"] !== false ? 0 : 1
    }
    if (!res.ok || res.body["ok"] === false) {
      writeErr(
        `oa-desktop agent-q run failed: ${String(res.body["errorText"] || res.body["error"] || res.status)}\n`
      )
      return 1
    }
    writeOut(`${String(res.body["reply"] ?? "")}\n`)
    return 0
  }

  if (action === "steer") {
    const message = positionals.join(" ").trim()
    if (!message) {
      writeErr("oa-desktop agent-q steer requires a message.\n")
      return 2
    }
    let targetSessionId = sessionId?.trim() ?? ""
    if (!targetSessionId) {
      const st = await callControlJson(endpoint, "GET", "/v1/status", undefined, 5_000, fetchImpl)
      targetSessionId = String(st.body["activeConversationId"] ?? "").trim()
    }
    if (!targetSessionId) {
      writeErr("oa-desktop agent-q steer requires --session ID when no active conversation is set.\n")
      return 2
    }
    const res = await callControlJson(
      endpoint,
      "POST",
      `/v1/agent-q/sessions/${encodeURIComponent(targetSessionId)}/steer`,
      {
        message,
        ...(syncUi !== undefined ? { syncUi } : {})
      },
      15_000,
      fetchImpl
    )
    if (asJson) {
      writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
    } else if (res.ok) {
      writeOut(`Steered session ${targetSessionId}.\n`)
    } else {
      writeErr(`oa-desktop agent-q steer failed (${res.status})\n`)
    }
    return res.ok ? 0 : 1
  }

  if (action === "interrupt") {
    let targetSessionId = sessionId?.trim() ?? ""
    if (!targetSessionId) {
      const st = await callControlJson(endpoint, "GET", "/v1/status", undefined, 5_000, fetchImpl)
      targetSessionId = String(st.body["activeConversationId"] ?? "").trim()
    }
    if (!targetSessionId) {
      writeErr("oa-desktop agent-q interrupt requires --session ID when no active conversation is set.\n")
      return 2
    }
    const res = await callControlJson(
      endpoint,
      "POST",
      `/v1/agent-q/sessions/${encodeURIComponent(targetSessionId)}/interrupt`,
      {},
      10_000,
      fetchImpl
    )
    if (asJson) {
      writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
    } else if (res.ok) {
      writeOut(`Interrupted session ${targetSessionId}.\n`)
    } else {
      writeErr(`oa-desktop agent-q interrupt failed (${res.status})\n`)
    }
    return res.ok ? 0 : 1
  }

  if (action === "delegates") {
    const res = await callControlJson(endpoint, "GET", "/v1/agent-q/delegates", undefined, 25_000, fetchImpl)
    if (asJson) {
      writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
    } else if (res.ok) {
      const enabled = Array.isArray(res.body["enabledTargets"]) ? res.body["enabledTargets"].join(", ") : "(none)"
      const agy = isRecord(res.body["antigravity"]) ? res.body["antigravity"] : null
      const claude = isRecord(res.body["claude"]) ? res.body["claude"] : null
      writeOut(
        [
          `Enabled targets: ${enabled || "(none)"}`,
          `Antigravity: ${agy ? `ready=${String(agy["ready"])} version=${String(agy["detectedVersion"] ?? "n/a")} auth=${String(agy["authMode"] ?? "n/a")}` : "unmounted"}`,
          `Claude SDK:  ${claude ? `ready=${String(claude["ready"])} version=${String(claude["detectedVersion"] ?? "n/a")} auth=${String(claude["authMode"] ?? "n/a")}` : "unmounted"}`
        ].join("\n") + "\n"
      )
    } else {
      writeErr(`oa-desktop agent-q delegates failed (${res.status})\n`)
    }
    return res.ok ? 0 : 1
  }

  if (action === "delegate") {
    const rawTarget = (positionals[0] ?? "").trim().toLowerCase()
    const target =
      rawTarget === "antigravity" || rawTarget === "agy"
        ? "antigravity"
        : rawTarget === "claude"
          ? "claude"
          : ""
    const promptText = positionals.slice(1).join(" ").trim()
    if (!target || !promptText) {
      writeErr(`oa-desktop agent-q delegate requires <antigravity|agy|claude> <prompt>.\n${agentQCliUsageText()}`)
      return 2
    }
    const route = sessionId
      ? `/v1/agent-q/sessions/${encodeURIComponent(sessionId)}/delegate`
      : "/v1/agent-q/delegate"
    const res = await callControlJson(
      endpoint,
      "POST",
      route,
      {
        target,
        prompt: promptText,
        ...(delegateMode ? { mode: delegateMode } : {}),
        ...(verifyCommand ? { verifyCommand } : {}),
        ...(delegateModel ? { model: delegateModel } : {}),
        ...(delegateEffort ? { effort: delegateEffort } : {}),
        ...(cwd ? { cwd } : {}),
        ...(syncUi !== undefined ? { syncUi } : {})
      },
      timeoutMs ?? 300_000,
      fetchImpl
    )
    if (asJson) {
      writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
    } else {
      const receipt = isRecord(res.body["receipt"]) ? res.body["receipt"] : {}
      const handle = String(receipt["handle"] ?? "sub-01")
      const landing = String(receipt["patchLandingStatus"] ?? "unknown")
      const costNum = typeof receipt["costUsd"] === "number" ? receipt["costUsd"] : 0
      const files = Array.isArray(receipt["changedFiles"]) ? receipt["changedFiles"].join(", ") : ""
      writeOut(
        [
          `[${handle} · ${target} · ${landing} · $${costNum.toFixed(2)}]`,
          ...(files ? [`Changed files: ${files}`] : []),
          String(res.body["summaryText"] ?? "")
        ].join("\n") + "\n"
      )
    }
    return res.ok && res.body["ok"] !== false ? 0 : 1
  }

  if (action === "fastpath") {
    const fpSub = (positionals[0] ?? "list").toLowerCase()
    const fpRest = positionals.slice(1)
    if (fpSub === "list") {
      const res = await callControlJson(endpoint, "GET", "/v1/agent-q/fastpath/rules", undefined, 15_000, fetchImpl)
      if (asJson) {
        writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
      } else if (res.ok) {
        const rules = Array.isArray(res.body["rules"]) ? (res.body["rules"] as Array<Record<string, unknown>>) : []
        writeOut(`Agent Q Fast-Path rules (${rules.length}, enabled=${String(res.body["enabled"])}):\n`)
        for (const r of rules) {
          writeOut(`  - ${String(r["id"])} [${String(r["tier"])} · ${String(r["mode"])} · p=${String(r["priority"])}]\n`)
        }
      } else {
        writeErr(`oa-desktop agent-q fastpath list failed (${res.status}): ${JSON.stringify(res.body)}\n`)
      }
      return res.ok ? 0 : 1
    }
    if (fpSub === "test") {
      const promptText = fpRest.join(" ").trim()
      if (!promptText) {
        writeErr("Usage: oa-desktop agent-q fastpath test <prompt> [--expect-fallthrough] [--json]\n")
        return 2
      }
      const res = await callControlJson(
        endpoint,
        "POST",
        "/v1/agent-q/fastpath/test",
        {
          prompt: promptText,
          ...(cwd ? { cwd } : {}),
          ...(sessionId ? { conversationId: sessionId } : {})
        },
        15_000,
        fetchImpl
      )
      if (asJson) {
        writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
      } else if (res.ok) {
        writeOut(
          `verdict=${String(res.body["verdict"])} rule=${String(res.body["ruleId"] ?? "none")} tier=${String(res.body["tier"] ?? "none")} elapsed=${String(res.body["elapsedMs"])}ms\n`
        )
        if (typeof res.body["predictedReply"] === "string") {
          writeOut(`reply: ${res.body["predictedReply"]}\n`)
        }
      } else {
        writeErr(`oa-desktop agent-q fastpath test failed (${res.status}): ${JSON.stringify(res.body)}\n`)
      }
      if (!res.ok) return 1
      if (fastPathExpectFallthrough && res.body["verdict"] !== "fallthrough") {
        writeErr(`Expected fallthrough, got verdict=${String(res.body["verdict"])} (${String(res.body["ruleId"])})\n`)
        return 1
      }
      return 0
    }
    if (fpSub === "add") {
      const filePath = (fastPathRuleFile ?? fpRest[0] ?? "").trim()
      if (!filePath) {
        writeErr("Usage: oa-desktop agent-q fastpath add --file <rule.json> [--shadow] [--json]\n")
        return 2
      }
      const parsed = JSON.parse(fs.readFileSync(path.resolve(filePath), "utf8")) as Record<string, unknown>
      if (fastPathShadowFlag) {
        parsed["mode"] = "shadow"
      }
      const res = await callControlJson(endpoint, "POST", "/v1/agent-q/fastpath/rules", { rule: parsed }, 15_000, fetchImpl)
      if (asJson) {
        writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
      } else if (res.ok) {
        writeOut(`registered fastpath rule\n`)
      } else {
        writeErr(`oa-desktop agent-q fastpath add failed (${res.status}): ${JSON.stringify(res.body)}\n`)
      }
      return res.ok ? 0 : 1
    }
    if (fpSub === "enable" || fpSub === "disable" || fpSub === "shadow") {
      const ruleId = (fpRest[0] ?? "").trim()
      if (!ruleId) {
        writeErr(`Usage: oa-desktop agent-q fastpath ${fpSub} <rule-id>\n`)
        return 2
      }
      const mode = fpSub === "enable" ? "active" : fpSub === "disable" ? "disabled" : "shadow"
      const res = await callControlJson(
        endpoint,
        "PATCH",
        `/v1/agent-q/fastpath/rules/${encodeURIComponent(ruleId)}`,
        { mode },
        15_000,
        fetchImpl
      )
      if (asJson) {
        writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
      } else if (res.ok) {
        writeOut(`ok (${ruleId} -> ${mode})\n`)
      } else {
        writeErr(`oa-desktop agent-q fastpath ${fpSub} failed (${res.status}): ${JSON.stringify(res.body)}\n`)
      }
      return res.ok ? 0 : 1
    }
    if (fpSub === "remove") {
      const ruleId = (fpRest[0] ?? "").trim()
      if (!ruleId) {
        writeErr("Usage: oa-desktop agent-q fastpath remove <rule-id>\n")
        return 2
      }
      const res = await callControlJson(
        endpoint,
        "DELETE",
        `/v1/agent-q/fastpath/rules/${encodeURIComponent(ruleId)}`,
        undefined,
        15_000,
        fetchImpl
      )
      if (asJson) {
        writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
      } else if (res.ok) {
        writeOut(`removed ${ruleId}: ${String(res.body["removed"])}\n`)
      } else {
        writeErr(`oa-desktop agent-q fastpath remove failed (${res.status}): ${JSON.stringify(res.body)}\n`)
      }
      return res.ok ? 0 : 1
    }
    if (fpSub === "stats") {
      const res = await callControlJson(endpoint, "GET", "/v1/agent-q/fastpath/telemetry", undefined, 15_000, fetchImpl)
      if (asJson) {
        writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
      } else if (res.ok) {
        writeOut(
          `Fast-Path telemetry: hits=${String(res.body["totalHits"])} shadow=${String(res.body["totalShadowHits"])} savedMs=${String(res.body["totalEstimatedSavedMs"])} escalations=${String(res.body["totalExplicitEscalations"])}\n`
        )
      } else {
        writeErr(`oa-desktop agent-q fastpath stats failed (${res.status}): ${JSON.stringify(res.body)}\n`)
      }
      return res.ok ? 0 : 1
    }
    if (fpSub === "verify") {
      const res = await callControlJson(endpoint, "POST", "/v1/agent-q/fastpath/verify", {}, 30_000, fetchImpl)
      if (asJson) {
        writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
      } else if (res.ok && res.body["ok"] === true) {
        writeOut(
          `Fast-Path anti-hijack verification PASSED (${String(res.body["checkedRules"])} rules, ${String(res.body["antiHijackCasesChecked"])} adversarial cases, 0 false positives)\n`
        )
      } else {
        writeErr(`Fast-Path verification FAILED: ${JSON.stringify(res.body)}\n`)
      }
      return res.ok && res.body["ok"] === true ? 0 : 1
    }
    if (fpSub === "mine") {
      const res = await callControlJson(endpoint, "POST", "/v1/agent-q/fastpath/mine", {}, 30_000, fetchImpl)
      if (asJson) {
        writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
      } else if (res.ok) {
        writeOut(`Mined ${String(res.body["count"] ?? 0)} fast-path candidates from ${String(res.body["scannedTurns"] ?? 0)} turns.\n`)
      } else {
        writeErr(`oa-desktop agent-q fastpath mine failed (${res.status}): ${JSON.stringify(res.body)}\n`)
      }
      return res.ok ? 0 : 1
    }
    writeErr(`Unknown fastpath subcommand: ${fpSub}\n`)
    return 2
  }

  if (action === "ui") {
    const uiVerb = positionals[0] ?? ""
    const uiVal = positionals.slice(1).join(" ").trim()
    let payload: Record<string, unknown> | null = null
    if (uiVerb === "select-model") {
      payload = { action: "select_model", model: uiVal || "agent-q/agent-q" }
    } else if (uiVerb === "select-conversation") {
      payload = { action: "select_conversation", conversationId: uiVal }
    } else if (uiVerb === "set-cwd") {
      payload = { action: "set_cwd", cwd: uiVal }
    } else if (uiVerb === "set-routing") {
      const results: Record<string, unknown> = { ok: true }
      if (inferenceHost) {
        const r1 = await callControlJson(
          endpoint,
          "POST",
          "/v1/ui/control",
          {
            action: "set_inference_target",
            target: inferenceHost,
            ...(sessionId ? { conversationId: sessionId } : {})
          },
          15_000,
          fetchImpl
        )
        results["inference"] = r1.body
        if (!r1.ok) results["ok"] = false
      }
      if (execHost) {
        const r2 = await callControlJson(
          endpoint,
          "POST",
          "/v1/ui/control",
          {
            action: "set_execution_target",
            target: execHost,
            ...(execCwd ?? cwd ? { cwd: execCwd ?? cwd } : {}),
            ...(sessionId ? { conversationId: sessionId } : {})
          },
          15_000,
          fetchImpl
        )
        results["execution"] = r2.body
        if (!r2.ok) results["ok"] = false
      }
      if (asJson) {
        writeOut(`${JSON.stringify(results, null, 2)}\n`)
      } else {
        writeOut(`ok (set-routing)\n`)
      }
      return results["ok"] === true ? 0 : 1
    } else if (uiVerb === "new-chat") {
      payload = { action: "new_chat" }
    } else if (uiVerb === "focus") {
      payload = { action: "focus_window" }
    }
    if (!payload) {
      writeErr(`Unknown ui command: ${uiVerb}\n${agentQCliUsageText()}`)
      return 2
    }
    const res = await callControlJson(endpoint, "POST", "/v1/ui/control", payload, 15_000, fetchImpl)
    if (asJson) {
      writeOut(`${JSON.stringify(res.body, null, 2)}\n`)
    } else if (res.ok) {
      writeOut(`ok (${uiVerb})\n`)
    } else {
      writeErr(`oa-desktop agent-q ui failed (${res.status}): ${JSON.stringify(res.body)}\n`)
    }
    return res.ok ? 0 : 1
  }

  writeErr(`Unknown agent-q subcommand: ${action}\n${agentQCliUsageText()}`)
  return 2
}
