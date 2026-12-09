// Firm reason: 6 (Approved apps/web strict TypeScript source for standalone oa-desktop doctor CLI subcommand, #14423).
/**
 * Single-shot read-only health & topology probe (`oa-desktop doctor --json`).
 *
 * Designed for external agents following `https://openagents.com/AGENTS.md`:
 *  - Discovers `~/.openagents/desktop-control.json` (or `--control-file` / `--url` + `--token`).
 *  - Probes `/v1/status`, `/v1/agent-q/infer/status`, `/v1/agent-q/hosts`, and `/v1/agent-q/delegates`.
 *  - NEVER prints or serializes `bearerToken` or any `oat1_` invite secret.
 *  - Returns deterministic JSON even when OpenAgents Desktop is not running.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { isRecord, parseJsonOrNull } from "../env-utils.ts"
import {
  resolveLocalDesktopControlEndpoint,
  type LocalDesktopControlEndpoint,
  type RunAgentQCliDeps
} from "./agent-q.ts"

export interface DesktopDoctorNextStep {
  readonly code: string
  readonly command?: string | undefined
  readonly summary: string
}

export interface DesktopDoctorReport {
  readonly ok: boolean
  readonly desktopRunning: boolean
  readonly platform: string
  readonly mode: "local" | "cloud"
  readonly modeDetails: {
    readonly track: "local" | "pro"
    readonly egressPolicy: "strict_local" | "local_with_byo" | "pro_cloud"
    readonly localReady: boolean
    readonly cloudReady: boolean
    readonly proReady: boolean
  }
  readonly control: {
    readonly found: boolean
    readonly source: string | null
    readonly baseUrl: string | null
    readonly mcpUrl: string | null
    readonly openAiBaseUrl: string | null
    readonly pid: number | null
    readonly tokenPresent: boolean
  }
  readonly agentQ: {
    readonly reachable: boolean
    readonly selectedModel: string | null
    readonly activeCwd: string | null
    readonly appVersion: string | null
    readonly sidecarReady: boolean | null
    readonly maxSlots: number | null
    readonly mtpReady: boolean | null
  }
  readonly routing: {
    readonly inferenceTarget: string | null
    readonly executionTarget: string | null
    readonly executionCwd: string | null
    readonly remoteInferenceActive: boolean
    readonly tailnetHostsCount: number
  }
  readonly delegates: {
    readonly antigravity: { readonly available: boolean; readonly version: string | null }
    readonly claude: { readonly available: boolean; readonly version: string | null }
  }
  readonly nextSteps: ReadonlyArray<DesktopDoctorNextStep>
}

const strOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null

const numOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null

const boolOrNull = (value: unknown): boolean | null =>
  typeof value === "boolean" ? value : null

async function probeGetJson(
  endpoint: LocalDesktopControlEndpoint,
  route: string,
  fetchImpl: typeof fetch,
  timeoutMs = 5_000
): Promise<{ readonly ok: boolean; readonly body: Record<string, unknown> | null }> {
  try {
    const resp = await fetchImpl(`${endpoint.baseUrl}${route}`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${endpoint.bearerToken}`,
        accept: "application/json"
      },
      signal: AbortSignal.timeout(timeoutMs)
    })
    const raw = await resp.text()
    const parsed = parseJsonOrNull(raw)
    return {
      ok: resp.ok,
      body: isRecord(parsed) ? parsed : null
    }
  } catch {
    return { ok: false, body: null }
  }
}

const readControlMetadataUrls = (
  endpoint: LocalDesktopControlEndpoint
): { readonly mcpUrl: string; readonly openAiBaseUrl: string } => {
  const fallback = {
    mcpUrl: `${endpoint.baseUrl}/mcp/openagents`,
    openAiBaseUrl: `${endpoint.baseUrl}/v1`
  }
  if (!endpoint.source.endsWith(".json")) return fallback
  try {
    const parsed = parseJsonOrNull(fs.readFileSync(endpoint.source, "utf8"))
    if (!isRecord(parsed)) return fallback
    return {
      mcpUrl: strOrNull(parsed["mcpUrl"]) ?? fallback.mcpUrl,
      openAiBaseUrl: strOrNull(parsed["openAiBaseUrl"]) ?? fallback.openAiBaseUrl
    }
  } catch {
    return fallback
  }
}

const parseDelegateAvailability = (
  body: Record<string, unknown> | null,
  keys: ReadonlyArray<string>
): { readonly available: boolean; readonly version: string | null } => {
  if (!body) return { available: false, version: null }
  const list = Array.isArray(body["delegates"])
    ? body["delegates"]
    : Array.isArray(body["providers"])
      ? body["providers"]
      : []
  for (const entry of list) {
    if (!isRecord(entry)) continue
    const id = (strOrNull(entry["id"]) ?? strOrNull(entry["provider"]) ?? "").toLowerCase()
    if (!keys.includes(id)) continue
    const available =
      entry["available"] === true ||
      entry["installed"] === true ||
      entry["ready"] === true ||
      entry["status"] === "ready" ||
      entry["status"] === "available"
    return {
      available,
      version: strOrNull(entry["version"])
    }
  }
  for (const key of keys) {
    const direct = body[key]
    if (isRecord(direct)) {
      const available =
        direct["available"] === true || direct["installed"] === true || direct["ready"] === true
      return { available, version: strOrNull(direct["version"]) }
    }
  }
  return { available: false, version: null }
}

export const collectDesktopDoctorReport = async (
  opts: {
    readonly controlFile?: string | undefined
    readonly url?: string | undefined
    readonly token?: string | undefined
  },
  deps?: RunAgentQCliDeps
): Promise<DesktopDoctorReport> => {
  const env = deps?.env ?? process.env
  const fetchImpl = deps?.fetchImpl ?? globalThis.fetch
  const endpoint = resolveLocalDesktopControlEndpoint({
    controlFile: opts.controlFile,
    url: opts.url,
    token: opts.token,
    env,
    skipPidCheck: Boolean(opts.url)
  })

  if (!endpoint) {
    const macHint =
      os.platform() === "darwin"
        ? "open -a OpenAgents"
        : "Launch OpenAgents Desktop, then re-run `oa-desktop doctor --json`"
    const defaultControlPath = path.join(
      env["HOME"]?.trim() || os.homedir(),
      ".openagents",
      "desktop-control.json"
    )
    return {
      ok: false,
      desktopRunning: false,
      platform: `${os.platform()}/${os.arch()}`,
      mode: "local",
      modeDetails: {
        track: "local",
        egressPolicy: "local_with_byo",
        localReady: false,
        cloudReady: false,
        proReady: false
      },
      control: {
        found: false,
        source: fs.existsSync(defaultControlPath) ? defaultControlPath : null,
        baseUrl: null,
        mcpUrl: null,
        openAiBaseUrl: null,
        pid: null,
        tokenPresent: false
      },
      agentQ: {
        reachable: false,
        selectedModel: null,
        activeCwd: null,
        appVersion: null,
        sidecarReady: null,
        maxSlots: null,
        mtpReady: null
      },
      routing: {
        inferenceTarget: null,
        executionTarget: null,
        executionCwd: null,
        remoteInferenceActive: false,
        tailnetHostsCount: 0
      },
      delegates: {
        antigravity: { available: false, version: null },
        claude: { available: false, version: null }
      },
      nextSteps: [
        {
          code: "launch_desktop",
          command: macHint,
          summary: "OpenAgents Desktop loopback control manifest not active; start OpenAgents Desktop."
        }
      ]
    }
  }

  const urls = readControlMetadataUrls(endpoint)
  const [statusRes, inferRes, hostsRes, delegatesRes] = await Promise.all([
    probeGetJson(endpoint, "/v1/status", fetchImpl),
    probeGetJson(endpoint, "/v1/agent-q/infer/status", fetchImpl),
    probeGetJson(endpoint, "/v1/agent-q/hosts", fetchImpl),
    probeGetJson(endpoint, "/v1/agent-q/delegates", fetchImpl)
  ])

  const statusBody = statusRes.body
  const sidecar = isRecord(statusBody?.["sidecar"])
    ? statusBody!["sidecar"]
    : isRecord(statusBody?.["qwen4"])
      ? statusBody!["qwen4"]
      : null
  const routingFromStatus = isRecord(statusBody?.["routing"]) ? statusBody!["routing"] : null
  const routingFromInfer = isRecord(inferRes.body?.["routing"])
    ? inferRes.body!["routing"]
    : inferRes.body
  const hostsList = Array.isArray(hostsRes.body?.["hosts"]) ? hostsRes.body!["hosts"] : []

  const inferenceTarget =
    strOrNull(routingFromInfer?.["inferenceTarget"]) ??
    strOrNull(routingFromStatus?.["inferenceTarget"]) ??
    "local"
  const executionTarget =
    strOrNull(routingFromInfer?.["executionTarget"]) ??
    strOrNull(routingFromStatus?.["executionTarget"]) ??
    "local"
  const executionCwd =
    strOrNull(routingFromInfer?.["executionCwd"]) ??
    strOrNull(routingFromStatus?.["executionCwd"]) ??
    strOrNull(statusBody?.["activeCwd"])

  const sidecarReady =
    boolOrNull(sidecar?.["ready"]) ??
    boolOrNull(sidecar?.["running"]) ??
    boolOrNull(statusBody?.["sidecarReady"])

  const nextSteps: Array<DesktopDoctorNextStep> = []
  if (!statusRes.ok) {
    nextSteps.push({
      code: "desktop_unreachable",
      command: "oa-desktop doctor --json",
      summary: "Found control manifest but GET /v1/status failed; verify OpenAgents Desktop is responsive."
    })
  } else if (sidecarReady === false && inferenceTarget === "local") {
    nextSteps.push({
      code: "local_sidecar_not_ready",
      command: "oa-desktop agent-q infer status --json",
      summary: "Local psionic-qwen4-serve is not ready yet; wait for warmup or connect a remote GPU."
    })
  }

  const extraStatus = isRecord(statusBody?.["extra"]) ? statusBody!["extra"] : null
  const rawMode = strOrNull(statusBody?.["mode"] ?? extraStatus?.["mode"])
  const rawTrack = strOrNull(
    statusBody?.["runtimeTrack"] ?? statusBody?.["track"] ?? extraStatus?.["runtimeTrack"]
  )
  const isCloud =
    rawMode === "cloud" ||
    rawTrack === "pro" ||
    (rawMode === null && rawTrack === null && extraStatus?.["localOnlyMode"] === false)
  const mode: "local" | "cloud" = isCloud ? "cloud" : "local"
  const track: "local" | "pro" = isCloud ? "pro" : "local"
  const rawEgress = strOrNull(statusBody?.["egressPolicy"] ?? extraStatus?.["egressPolicy"])
  const egressPolicy: "strict_local" | "local_with_byo" | "pro_cloud" =
    rawEgress === "strict_local"
      ? "strict_local"
      : rawEgress === "pro_cloud" && track === "pro"
        ? "pro_cloud"
        : track === "pro"
          ? "pro_cloud"
          : "local_with_byo"

  return {
    ok: statusRes.ok,
    desktopRunning: statusRes.ok,
    platform: `${os.platform()}/${os.arch()}`,
    mode,
    modeDetails: {
      track,
      egressPolicy,
      localReady: statusRes.ok,
      cloudReady: statusRes.ok && mode === "cloud",
      proReady: statusRes.ok && track === "pro"
    },
    control: {
      found: true,
      source: endpoint.source,
      baseUrl: endpoint.baseUrl,
      mcpUrl: urls.mcpUrl,
      openAiBaseUrl: urls.openAiBaseUrl,
      pid: endpoint.pid ?? null,
      tokenPresent: endpoint.bearerToken.length > 0
    },
    agentQ: {
      reachable: statusRes.ok,
      selectedModel: strOrNull(statusBody?.["selectedModel"]),
      activeCwd: strOrNull(statusBody?.["activeCwd"]),
      appVersion: strOrNull(statusBody?.["appVersion"]),
      sidecarReady,
      maxSlots: numOrNull(sidecar?.["maxSlots"] ?? sidecar?.["max_slots"]),
      mtpReady: boolOrNull(sidecar?.["mtpReady"] ?? sidecar?.["mtp_ready"])
    },
    routing: {
      inferenceTarget,
      executionTarget,
      executionCwd,
      remoteInferenceActive: inferenceTarget !== "local",
      tailnetHostsCount: hostsList.length
    },
    delegates: {
      antigravity: parseDelegateAvailability(delegatesRes.body, ["antigravity", "agy"]),
      claude: parseDelegateAvailability(delegatesRes.body, ["claude", "claude-sdk"])
    },
    nextSteps
  }
}

export const doctorCliUsageText = (): string =>
  "  oa-desktop doctor [--control-file PATH] [--url URL --token TOK] [--json]\n"

export const runDoctorSubcommand = async (
  argv: ReadonlyArray<string>,
  deps?: RunAgentQCliDeps
): Promise<number> => {
  const writeOut = deps?.stdout ?? ((s: string) => process.stdout.write(s))
  const writeErr = deps?.stderr ?? ((s: string) => process.stderr.write(s))
  let controlFile: string | undefined = undefined
  let url: string | undefined = undefined
  let token: string | undefined = undefined
  let asJson = false

  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i] ?? ""
    if (tok === "-h" || tok === "--help") {
      writeErr(`Usage:\n${doctorCliUsageText()}`)
      return 0
    }
    if (tok === "--json") {
      asJson = true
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
  }

  const report = await collectDesktopDoctorReport({ controlFile, url, token }, deps)
  if (asJson) {
    writeOut(`${JSON.stringify(report, null, 2)}\n`)
    return 0
  }

  writeOut(
    `DESKTOP   running=${report.desktopRunning}  mode=${report.mode}  platform=${report.platform}  control=${report.control.baseUrl ?? "none"}\n` +
      `AGENT-Q   model=${report.agentQ.selectedModel ?? "n/a"}  cwd=${report.agentQ.activeCwd ?? "n/a"}  sidecar=${String(report.agentQ.sidecarReady ?? "n/a")}\n` +
      `ROUTING   brain=${report.routing.inferenceTarget ?? "n/a"}  tools=${report.routing.executionTarget ?? "n/a"}  tailnet_hosts=${report.routing.tailnetHostsCount}\n` +
      `DELEGATES agy=${report.delegates.antigravity.available}${report.delegates.antigravity.version ? `(${report.delegates.antigravity.version})` : ""}  claude=${report.delegates.claude.available}${report.delegates.claude.version ? `(${report.delegates.claude.version})` : ""}\n`
  )
  for (const step of report.nextSteps) {
    writeOut(`NEXT      [${step.code}] ${step.summary}${step.command ? ` -> ${step.command}` : ""}\n`)
  }
  return report.ok ? 0 : 1
}
