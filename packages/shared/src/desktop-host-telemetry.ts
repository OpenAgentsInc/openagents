/**
 * Zero-dependency live host capacity, hardware, GPU, tool, and local repository
 * telemetry codec for NIP-HOST `capabilities` (#14169).
 *
 * Intentionally imports ZERO external packages (no `effect`) so it runs identically on:
 *   - Browser / Mobile / Desktop client (`EnvironmentsPage.ts`)
 *   - Vercel serverless (`SessionHub.ts`, `DesktopHostHub.ts`)
 *   - Cloud Run Node 24 `--experimental-strip-types` (`src/sandbox/bridge-server.ts`)
 */

export interface DesktopHostGpuInfo {
  readonly name: string
  readonly vramGb?: number | undefined
  readonly utilPct?: number | undefined
}

export interface DesktopHostLocalRepo {
  readonly slug: string
  readonly path: string
}

export interface DesktopHostTmuxPane {
  readonly target: string
  readonly command: string
  readonly cwd: string
  readonly active: boolean
}

export interface DesktopHostCliAuthInfo {
  readonly cli: string
  readonly provider: "anthropic" | "openai" | "google"
  readonly status: "connected" | "installed"
}

export type DesktopHostDrainState = "active" | "draining" | "drained"

export type DesktopHostUpdateStatus =
  | "idle"
  | "staged"
  | "draining"
  | "pending_health"
  | "rolled_back"

export interface DesktopHostFleetTelemetryFields {
  readonly daemonVersion?: string | undefined
  readonly workerVersion?: string | undefined
  readonly stagedVersion?: string | undefined
  readonly drainState?: DesktopHostDrainState | undefined
  readonly diskFreeGb?: number | undefined
  readonly uptimeMs?: number | undefined
  readonly lastCrashSummary?: string | undefined
  readonly updateStatus?: DesktopHostUpdateStatus | undefined
  readonly activeRuns?: number | undefined
  readonly maxRuns?: number | undefined
  readonly tailnetIpv4?: string | undefined
  readonly tailnetInferPort?: number | undefined
  readonly inferBackend?: "metal" | "cuda" | "none" | undefined
  readonly inferModel?: string | undefined
  readonly inferState?: string | undefined
  readonly inferCtx?: number | undefined
  readonly inferTokPerSec?: number | undefined
}

export interface DesktopHostTelemetry {
  readonly cpus?: number | undefined
  readonly load1m?: number | undefined
  readonly memFreeGb?: number | undefined
  readonly memTotalGb?: number | undefined
  readonly activeRuns: number
  readonly maxRuns: number
  readonly spareCapacity: number
  readonly gpu?: DesktopHostGpuInfo | undefined
  readonly tools: ReadonlyArray<string>
  readonly localRepos: ReadonlyArray<DesktopHostLocalRepo>
  readonly tmuxPanes: ReadonlyArray<DesktopHostTmuxPane>
  readonly cliAuth: ReadonlyArray<DesktopHostCliAuthInfo>
  readonly daemonVersion?: string | undefined
  readonly workerVersion?: string | undefined
  readonly stagedVersion?: string | undefined
  readonly drainState?: DesktopHostDrainState | undefined
  readonly diskFreeGb?: number | undefined
  readonly uptimeMs?: number | undefined
  readonly lastCrashSummary?: string | undefined
  readonly updateStatus?: DesktopHostUpdateStatus | undefined
  readonly tailnetIpv4?: string | undefined
  readonly tailnetInferPort?: number | undefined
  readonly inferBackend?: "metal" | "cuda" | "none" | undefined
  readonly inferModel?: string | undefined
  readonly inferState?: string | undefined
  readonly inferCtx?: number | undefined
  readonly inferTokPerSec?: number | undefined
  readonly hasTelemetry: boolean
}

export interface DesktopHostTelemetryInput {
  readonly baseCapabilities?: ReadonlyArray<string> | undefined
  readonly cpus?: number | undefined
  readonly load1m?: number | undefined
  readonly memFreeGb?: number | undefined
  readonly memTotalGb?: number | undefined
  readonly activeRuns?: number | undefined
  readonly maxRuns?: number | undefined
  readonly gpu?: DesktopHostGpuInfo | undefined
  readonly tools?: ReadonlyArray<string> | undefined
  readonly localRepos?: ReadonlyArray<DesktopHostLocalRepo> | undefined
  readonly tmuxPanes?: ReadonlyArray<DesktopHostTmuxPane> | undefined
  readonly cliAuth?: ReadonlyArray<DesktopHostCliAuthInfo> | undefined
  readonly daemonVersion?: string | undefined
  readonly workerVersion?: string | undefined
  readonly stagedVersion?: string | undefined
  readonly drainState?: DesktopHostDrainState | undefined
  readonly diskFreeGb?: number | undefined
  readonly uptimeMs?: number | undefined
  readonly lastCrashSummary?: string | undefined
  readonly updateStatus?: DesktopHostUpdateStatus | undefined
  readonly tailnetIpv4?: string | undefined
  readonly tailnetInferPort?: number | undefined
  readonly inferBackend?: "metal" | "cuda" | "none" | undefined
  readonly inferModel?: string | undefined
  readonly inferState?: string | undefined
  readonly inferCtx?: number | undefined
  readonly inferTokPerSec?: number | undefined
}

const DEFAULT_FALLBACK_MAX_RUNS = 2

const isDrainState = (raw: string): raw is DesktopHostDrainState =>
  raw === "active" || raw === "draining" || raw === "drained"

const isUpdateStatus = (raw: string): raw is DesktopHostUpdateStatus =>
  raw === "idle" ||
  raw === "staged" ||
  raw === "draining" ||
  raw === "pending_health" ||
  raw === "rolled_back"

const sanitizeFleetTokenValue = (raw: string): string =>
  raw.replace(/[\r\n,]+/g, " ").trim().slice(0, 64)

/**
 * Defensive secret redaction for daemon logs, crash summaries, and control-action outputs (#14174).
 * Zero external dependencies — safe across browser, Vercel, Convex, and Node strip-types runtimes.
 */
export const redactFleetSecrets = (input: string): string => {
  if (!input || input.length === 0) return input
  let out = input
  // 1. PEM private keys (complete multiline or JSON escaped-\n blocks, then truncated tails)
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:\\r?\\n|[\s\S])*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi,
    "[REDACTED_PEM_KEY]"
  )
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:\\r?\\n|[A-Za-z0-9+/=\s:-])*/gi,
    "[REDACTED_PEM_KEY]"
  )
  // 2. Database connection strings with embedded credentials
  out = out.replace(
    /\b((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?):\/\/)[^\s/@"'`]*:[^\s@"'`]+@/gi,
    "$1[REDACTED]@"
  )
  // 3. Authorization / Cookie / Set-Cookie headers
  out = out.replace(/(authorization\s*:\s*)[^\r\n",}]+/gi, "$1[REDACTED]")
  out = out.replace(/((?:set-)?cookie\s*:\s*)[^\r\n",}]+/gi, "$1[REDACTED]")
  // 4. Bearer tokens
  out = out.replace(/(bearer\s+)[A-Za-z0-9._~+/=-]{4,}/gi, "$1[REDACTED]")
  // 5. Direct prefixed provider, OpenAgents, 1Password, webhook, Google, Convex, HF, Groq, Resend & swarm passkey tokens
  out = out.replace(
    /(?<![A-Za-z0-9_])(?:sk-(?:live|proj|ant|or|test|svcacct)-|sk-[A-Za-z0-9]|sk_(?:live|test)_|github_pat_|gh[pousr]_|xox[bpoas]-|nsec1|oa_sess_|oa_at_|oa_rt_|oa_mcp1\.|oa_vault1\.|oa_vault2\.|oa_bap1\.|whsec_|ops_|gsk_)[A-Za-z0-9._~+/=-]{6,}/gi,
    "[REDACTED]"
  )
  out = out.replace(/(?<![A-Za-z0-9_])pfct_[A-Za-z0-9._~+=-]{4,}/gi, "[REDACTED]")
  out = out.replace(/(:6970\/)[^\s/?#"']+(\/announce)/gi, "$1[REDACTED]$2")
  out = out.replace(
    /(?<![A-Za-z0-9_])sp1\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{6,}/g,
    "[REDACTED]"
  )
  out = out.replace(
    /(?<![A-Za-z0-9_-])oa-sec-ref:[A-Za-z0-9._~+/=:-]{4,}/gi,
    "[REDACTED]"
  )
  out = out.replace(
    /(?<![A-Za-z0-9_])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/g,
    "[REDACTED]"
  )
  out = out.replace(
    /(?<![A-Za-z0-9_])prod:[A-Za-z0-9_-]+\|[A-Za-z0-9+/=_-]{4,}/g,
    "[REDACTED]"
  )
  out = out.replace(
    /(?<![A-Za-z0-9_])hf_(?:[A-Za-z0-9]{10,}|(?=[A-Za-z0-9_-]*[0-9A-Z])[A-Za-z0-9_-]{8,})/g,
    "[REDACTED]"
  )
  out = out.replace(
    /(?<![A-Za-z0-9_])re_(?=[A-Za-z0-9_-]*[0-9A-Z])[A-Za-z0-9_-]{10,}/g,
    "[REDACTED]"
  )
  // 6. Compact 3-segment JWTs (eyJ...)
  out = out.replace(
    /(?<![A-Za-z0-9_])eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g,
    "[REDACTED]"
  )
  // 7. Env / KV secret assignments
  out = out.replace(
    /(\b(?:[A-Z0-9_]*?(?:token|api_key|apikey|secret|password|cookie))\s*=\s*)[^\s&"';\r\n]+/gi,
    "$1[REDACTED]"
  )
  // 8. JSON secret fields
  out = out.replace(
    /("(?:token|secret|apiKey|api_key|password|cookie|authorization|accessToken|refreshToken)"\s*:\s*")((?:\\.|[^"\\])*)(")/gi,
    "$1[REDACTED]$3"
  )
  return out
}

const roundOneDecimal = (n: number): string => (Math.round(n * 10) / 10).toFixed(1)

const sanitizeTagField = (raw: string): string =>
  raw.replace(/[\r\n|]+/g, " ").trim().slice(0, 80)

const normalizePosixPathPure = (raw: string): string | null => {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.includes("\0") || !trimmed.startsWith("/")) {
    return null
  }
  const parts: Array<string> = []
  for (const seg of trimmed.split("/")) {
    if (seg === "" || seg === ".") continue
    if (seg === "..") {
      if (parts.length === 0) return null
      parts.pop()
      continue
    }
    parts.push(seg)
  }
  return "/" + parts.join("/")
}

/**
 * Encodes live desktop host hardware, spare capacity, tools, and local git repos
 * into backwards-compatible `capabilities` strings alongside `"terminal"`.
 */
export const encodeDesktopHostTelemetry = (
  input: DesktopHostTelemetryInput
): ReadonlyArray<string> => {
  const tags: Array<string> = []
  const base = input.baseCapabilities && input.baseCapabilities.length > 0
    ? input.baseCapabilities
    : ["terminal"]
  for (const cap of base) {
    const t = cap.trim()
    if (
      t.length > 0 &&
      !t.startsWith("sys:v1:") &&
      !t.startsWith("fleet:v1:") &&
      !t.startsWith("gpu:") &&
      !t.startsWith("tool:") &&
      !t.startsWith("repo:") &&
      !t.startsWith("tmux:") &&
      !t.startsWith("cli_auth:") &&
      !t.startsWith("harness:") &&
      !t.startsWith("llm:") &&
      !t.startsWith("tailnet:v1:") &&
      !t.startsWith("infer:v1:") &&
      !tags.includes(t)
    ) {
      tags.push(t)
    }
  }
  if (!tags.includes("terminal")) tags.unshift("terminal")

  const maxRuns =
    typeof input.maxRuns === "number" && Number.isFinite(input.maxRuns) && input.maxRuns >= 1
      ? Math.min(32, Math.floor(input.maxRuns))
      : DEFAULT_FALLBACK_MAX_RUNS
  const activeRuns =
    typeof input.activeRuns === "number" && Number.isFinite(input.activeRuns) && input.activeRuns >= 0
      ? Math.min(64, Math.floor(input.activeRuns))
      : 0

  const sysParts: Array<string> = []
  if (typeof input.cpus === "number" && Number.isFinite(input.cpus) && input.cpus > 0) {
    sysParts.push(`cpus=${Math.floor(input.cpus)}`)
  }
  if (typeof input.load1m === "number" && Number.isFinite(input.load1m) && input.load1m >= 0) {
    sysParts.push(`load1m=${roundOneDecimal(input.load1m)}`)
  }
  if (typeof input.memFreeGb === "number" && Number.isFinite(input.memFreeGb) && input.memFreeGb >= 0) {
    sysParts.push(`memFreeGb=${roundOneDecimal(input.memFreeGb)}`)
  }
  if (typeof input.memTotalGb === "number" && Number.isFinite(input.memTotalGb) && input.memTotalGb > 0) {
    sysParts.push(`memTotalGb=${roundOneDecimal(input.memTotalGb)}`)
  }
  sysParts.push(`activeRuns=${activeRuns}`)
  sysParts.push(`maxRuns=${maxRuns}`)
  tags.push(`sys:v1:${sysParts.join(",")}`)

  if (
    input.daemonVersion !== undefined ||
    input.workerVersion !== undefined ||
    input.stagedVersion !== undefined ||
    input.drainState !== undefined ||
    input.diskFreeGb !== undefined ||
    input.uptimeMs !== undefined ||
    input.updateStatus !== undefined
  ) {
    const fleetParts: Array<string> = [
      `daemon=${sanitizeFleetTokenValue(input.daemonVersion ?? "")}`,
      `worker=${sanitizeFleetTokenValue(input.workerVersion ?? "")}`,
      `staged=${sanitizeFleetTokenValue(input.stagedVersion ?? "")}`,
      `drain=${input.drainState && isDrainState(input.drainState) ? input.drainState : "active"}`
    ]
    if (typeof input.diskFreeGb === "number" && Number.isFinite(input.diskFreeGb) && input.diskFreeGb >= 0) {
      fleetParts.push(`diskFreeGb=${roundOneDecimal(input.diskFreeGb)}`)
    } else {
      fleetParts.push("diskFreeGb=0.0")
    }
    if (typeof input.uptimeMs === "number" && Number.isFinite(input.uptimeMs) && input.uptimeMs >= 0) {
      fleetParts.push(`uptimeMs=${Math.floor(input.uptimeMs)}`)
    } else {
      fleetParts.push("uptimeMs=0")
    }
    if (input.updateStatus !== undefined && isUpdateStatus(input.updateStatus)) {
      fleetParts.push(`updateStatus=${input.updateStatus}`)
    }
    tags.push(`fleet:v1:${fleetParts.join(",")}`)
  }

  if (input.gpu && input.gpu.name.trim().length > 0) {
    const name = sanitizeTagField(input.gpu.name)
    const vram =
      typeof input.gpu.vramGb === "number" && Number.isFinite(input.gpu.vramGb) && input.gpu.vramGb > 0
        ? String(Math.round(input.gpu.vramGb))
        : ""
    const util =
      typeof input.gpu.utilPct === "number" && Number.isFinite(input.gpu.utilPct) && input.gpu.utilPct >= 0
        ? String(Math.round(input.gpu.utilPct))
        : ""
    tags.push(`gpu:${name}|${vram}|${util}`)
  }

  const seenTools = new Set<string>()
  for (const rawTool of input.tools ?? []) {
    const clean = rawTool.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "")
    if (clean.length > 0 && !seenTools.has(clean)) {
      seenTools.add(clean)
      tags.push(`tool:${clean}`)
    }
    if (seenTools.size >= 16) break
  }

  const seenRepos = new Set<string>()
  for (const repo of input.localRepos ?? []) {
    const slug = repo.slug.trim().toLowerCase()
    const repoPath = normalizePosixPathPure(repo.path)
    if (!slug || !repoPath || seenRepos.has(`${slug}=${repoPath}`)) continue
    seenRepos.add(`${slug}=${repoPath}`)
    tags.push(`repo:${slug}=${repoPath}`)
    if (seenRepos.size >= 16) break
  }

  const seenTmux = new Set<string>()
  for (const pane of input.tmuxPanes ?? []) {
    const target = sanitizeTagField(pane.target)
    if (!target || seenTmux.has(target)) continue
    seenTmux.add(target)
    const cmd = sanitizeTagField(pane.command || "shell")
    const cwd = sanitizeTagField(pane.cwd || "")
    tags.push(`tmux:${target}|${cmd}|${cwd}|${pane.active ? "1" : "0"}`)
    if (seenTmux.size >= 12) break
  }

  const seenCliAuth = new Set<string>()
  for (const entry of input.cliAuth ?? []) {
    const cli = entry.cli.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "")
    const provider = entry.provider
    const status = entry.status === "connected" ? "connected" : "installed"
    if (
      !cli ||
      (provider !== "anthropic" && provider !== "openai" && provider !== "google")
    ) {
      continue
    }
    const key = `${cli}:${provider}`
    if (seenCliAuth.has(key)) continue
    seenCliAuth.add(key)
    tags.push(`cli_auth:v1:${cli}:${provider}:${status}`)
    if (seenCliAuth.size >= 12) break
  }

  const tailnetParts: Array<string> = []
  if (input.tailnetIpv4 && /^100\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(input.tailnetIpv4.trim())) {
    tailnetParts.push(`ipv4=${input.tailnetIpv4.trim()}`)
  }
  if (
    typeof input.tailnetInferPort === "number" &&
    Number.isInteger(input.tailnetInferPort) &&
    input.tailnetInferPort >= 1 &&
    input.tailnetInferPort <= 65535
  ) {
    tailnetParts.push(`inferPort=${input.tailnetInferPort}`)
  }
  if (tailnetParts.length > 0) {
    tags.push(`tailnet:v1:${tailnetParts.join(",")}`)
  }

  const inferParts: Array<string> = []
  if (input.inferBackend === "cuda" || input.inferBackend === "metal" || input.inferBackend === "none") {
    inferParts.push(`backend=${input.inferBackend}`)
  }
  if (input.inferModel && input.inferModel.trim().length > 0) {
    inferParts.push(`model=${sanitizeFleetTokenValue(input.inferModel)}`)
  }
  if (input.inferState && input.inferState.trim().length > 0) {
    inferParts.push(`state=${sanitizeFleetTokenValue(input.inferState)}`)
  }
  if (typeof input.inferCtx === "number" && Number.isFinite(input.inferCtx) && input.inferCtx > 0) {
    inferParts.push(`ctx=${Math.floor(input.inferCtx)}`)
  }
  if (
    typeof input.inferTokPerSec === "number" &&
    Number.isFinite(input.inferTokPerSec) &&
    input.inferTokPerSec > 0
  ) {
    inferParts.push(`tps=${roundOneDecimal(input.inferTokPerSec)}`)
  }
  if (inferParts.length > 0) {
    tags.push(`infer:v1:${inferParts.join(",")}`)
  }

  return tags
}

/**
 * Parses live capacity, GPU, tool, local repository, and Zero-VNC fleet daemon
 * telemetry from a host's `capabilities` array (`sys:v1:` and `fleet:v1:` tags),
 * with optional explicit top-level telemetry fields taking precedence.
 * Legacy hosts without telemetry tags default cleanly to
 * `activeRuns: 0, maxRuns: 2, spareCapacity: 2, hasTelemetry: false`.
 */
export const parseDesktopHostTelemetry = (
  capabilities: ReadonlyArray<string> | undefined,
  explicit?: DesktopHostFleetTelemetryFields | undefined
): DesktopHostTelemetry => {
  let cpus: number | undefined
  let load1m: number | undefined
  let memFreeGb: number | undefined
  let memTotalGb: number | undefined
  let activeRuns = 0
  let maxRuns = DEFAULT_FALLBACK_MAX_RUNS
  let gpu: DesktopHostGpuInfo | undefined
  let daemonVersion: string | undefined
  let workerVersion: string | undefined
  let stagedVersion: string | undefined
  let drainState: DesktopHostDrainState | undefined
  let diskFreeGb: number | undefined
  let uptimeMs: number | undefined
  let lastCrashSummary: string | undefined
  let updateStatus: DesktopHostUpdateStatus | undefined
  let tailnetIpv4: string | undefined
  let tailnetInferPort: number | undefined
  let inferBackend: "metal" | "cuda" | "none" | undefined
  let inferModel: string | undefined
  let inferState: string | undefined
  let inferCtx: number | undefined
  let inferTokPerSec: number | undefined
  let hasTelemetry = false
  const tools: Array<string> = []
  const localRepos: Array<DesktopHostLocalRepo> = []
  const tmuxPanes: Array<DesktopHostTmuxPane> = []
  const cliAuth: Array<DesktopHostCliAuthInfo> = []

  for (const raw of capabilities ?? []) {
    if (typeof raw !== "string") continue
    const tag = raw.trim()
    if (tag.startsWith("sys:v1:")) {
      hasTelemetry = true
      const body = tag.slice("sys:v1:".length)
      for (const pair of body.split(",")) {
        const eq = pair.indexOf("=")
        if (eq <= 0) continue
        const k = pair.slice(0, eq).trim()
        const v = Number(pair.slice(eq + 1).trim())
        if (!Number.isFinite(v)) continue
        if (k === "cpus" && v > 0) cpus = Math.floor(v)
        else if (k === "load1m" && v >= 0) load1m = v
        else if (k === "memFreeGb" && v >= 0) memFreeGb = v
        else if (k === "memTotalGb" && v > 0) memTotalGb = v
        else if (k === "activeRuns" && v >= 0) activeRuns = Math.floor(v)
        else if (k === "maxRuns" && v >= 1) maxRuns = Math.floor(v)
      }
    } else if (tag.startsWith("fleet:v1:")) {
      hasTelemetry = true
      const body = tag.slice("fleet:v1:".length)
      for (const pair of body.split(",")) {
        const eq = pair.indexOf("=")
        if (eq <= 0) continue
        const k = pair.slice(0, eq).trim()
        const val = pair.slice(eq + 1).trim()
        if (k === "daemon" && val.length > 0) daemonVersion = val
        else if (k === "worker" && val.length > 0) workerVersion = val
        else if (k === "staged" && val.length > 0) stagedVersion = val
        else if (k === "drain" && isDrainState(val)) drainState = val
        else if (k === "updateStatus" && isUpdateStatus(val)) updateStatus = val
        else if (k === "diskFreeGb" && val.length > 0) {
          const n = Number(val)
          if (Number.isFinite(n) && n >= 0) diskFreeGb = n
        } else if (k === "uptimeMs" && val.length > 0) {
          const n = Number(val)
          if (Number.isFinite(n) && n >= 0) uptimeMs = Math.floor(n)
        }
      }
    } else if (tag.startsWith("gpu:")) {
      const rest = tag.slice("gpu:".length)
      const [rawName, rawVram, rawUtil] = rest.split("|")
      const name = (rawName ?? "").trim()
      if (name.length > 0) {
        const vramNum = rawVram && rawVram.length > 0 ? Number(rawVram) : NaN
        const utilNum = rawUtil && rawUtil.length > 0 ? Number(rawUtil) : NaN
        gpu = {
          name,
          ...(Number.isFinite(vramNum) && vramNum > 0 ? { vramGb: vramNum } : {}),
          ...(Number.isFinite(utilNum) && utilNum >= 0 ? { utilPct: utilNum } : {})
        }
      }
    } else if (tag.startsWith("tool:")) {
      const tool = tag.slice("tool:".length).trim().toLowerCase()
      if (tool.length > 0 && !tools.includes(tool)) {
        tools.push(tool)
      }
    } else if (tag.startsWith("repo:")) {
      const rest = tag.slice("repo:".length)
      const eq = rest.indexOf("=")
      if (eq > 0) {
        const slug = rest.slice(0, eq).trim().toLowerCase()
        const repoPath = normalizePosixPathPure(rest.slice(eq + 1))
        if (slug.length > 0 && repoPath) {
          localRepos.push({ slug, path: repoPath })
        }
      }
    } else if (tag.startsWith("tmux:")) {
      const rest = tag.slice("tmux:".length)
      const [rawTarget, rawCmd, rawCwd, rawActive] = rest.split("|")
      const target = (rawTarget ?? "").trim()
      if (target.length > 0 && tmuxPanes.length < 12) {
        tmuxPanes.push({
          target,
          command: (rawCmd ?? "shell").trim() || "shell",
          cwd: (rawCwd ?? "").trim(),
          active: rawActive === "1"
        })
      }
    } else if (tag.startsWith("cli_auth:v1:")) {
      const rest = tag.slice("cli_auth:v1:".length)
      const [rawCli, rawProvider, rawStatus] = rest.split(":")
      const cli = (rawCli ?? "").trim().toLowerCase()
      const provider = (rawProvider ?? "").trim().toLowerCase()
      const status = rawStatus === "connected" ? "connected" : rawStatus === "installed" ? "installed" : null
      if (
        cli.length > 0 &&
        (provider === "anthropic" || provider === "openai" || provider === "google") &&
        status !== null &&
        cliAuth.length < 12 &&
        !cliAuth.some((c) => c.cli === cli && c.provider === provider)
      ) {
        cliAuth.push({ cli, provider, status })
      }
    } else if (tag.startsWith("tailnet:v1:")) {
      hasTelemetry = true
      const body = tag.slice("tailnet:v1:".length)
      for (const pair of body.split(",")) {
        const eq = pair.indexOf("=")
        if (eq <= 0) continue
        const k = pair.slice(0, eq).trim()
        const v = pair.slice(eq + 1).trim()
        if (k === "ipv4" && /^100\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v)) {
          tailnetIpv4 = v
        } else if (k === "inferPort") {
          const p = Number.parseInt(v, 10)
          if (Number.isInteger(p) && p >= 1 && p <= 65535) tailnetInferPort = p
        }
      }
    } else if (tag.startsWith("infer:v1:")) {
      hasTelemetry = true
      const body = tag.slice("infer:v1:".length)
      for (const pair of body.split(",")) {
        const eq = pair.indexOf("=")
        if (eq <= 0) continue
        const k = pair.slice(0, eq).trim()
        const v = pair.slice(eq + 1).trim()
        if (k === "backend" && (v === "cuda" || v === "metal" || v === "none")) {
          inferBackend = v
        } else if (k === "model" && v.length > 0) {
          inferModel = v
        } else if (k === "state" && v.length > 0) {
          inferState = v
        } else if (k === "ctx") {
          const n = Number.parseInt(v, 10)
          if (Number.isInteger(n) && n > 0) inferCtx = n
        } else if (k === "tps") {
          const n = Number(v)
          if (Number.isFinite(n) && n > 0) inferTokPerSec = n
        }
      }
    }
  }

  if (explicit !== undefined) {
    if (explicit.daemonVersion !== undefined) {
      hasTelemetry = true
      const v = explicit.daemonVersion.trim()
      daemonVersion = v.length > 0 ? v : undefined
    }
    if (explicit.workerVersion !== undefined) {
      hasTelemetry = true
      const v = explicit.workerVersion.trim()
      workerVersion = v.length > 0 ? v : undefined
    }
    if (explicit.stagedVersion !== undefined) {
      hasTelemetry = true
      const v = explicit.stagedVersion.trim()
      stagedVersion = v.length > 0 ? v : undefined
    }
    if (explicit.drainState !== undefined && isDrainState(explicit.drainState)) {
      hasTelemetry = true
      drainState = explicit.drainState
    }
    if (typeof explicit.diskFreeGb === "number" && Number.isFinite(explicit.diskFreeGb) && explicit.diskFreeGb >= 0) {
      hasTelemetry = true
      diskFreeGb = explicit.diskFreeGb
    }
    if (typeof explicit.uptimeMs === "number" && Number.isFinite(explicit.uptimeMs) && explicit.uptimeMs >= 0) {
      hasTelemetry = true
      uptimeMs = Math.floor(explicit.uptimeMs)
    }
    if (explicit.lastCrashSummary !== undefined) {
      hasTelemetry = true
      const v = explicit.lastCrashSummary.trim()
      lastCrashSummary = v.length > 0 ? v : undefined
    }
    if (explicit.updateStatus !== undefined && isUpdateStatus(explicit.updateStatus)) {
      hasTelemetry = true
      updateStatus = explicit.updateStatus
    }
    if (typeof explicit.activeRuns === "number" && Number.isFinite(explicit.activeRuns) && explicit.activeRuns >= 0) {
      hasTelemetry = true
      activeRuns = Math.floor(explicit.activeRuns)
    }
    if (typeof explicit.maxRuns === "number" && Number.isFinite(explicit.maxRuns) && explicit.maxRuns >= 1) {
      hasTelemetry = true
      maxRuns = Math.floor(explicit.maxRuns)
    }
  }

  return {
    ...(cpus !== undefined ? { cpus } : {}),
    ...(load1m !== undefined ? { load1m } : {}),
    ...(memFreeGb !== undefined ? { memFreeGb } : {}),
    ...(memTotalGb !== undefined ? { memTotalGb } : {}),
    activeRuns,
    maxRuns,
    spareCapacity: Math.max(0, maxRuns - activeRuns),
    ...(gpu ? { gpu } : {}),
    tools,
    localRepos,
    tmuxPanes,
    cliAuth,
    ...(daemonVersion !== undefined ? { daemonVersion } : {}),
    ...(workerVersion !== undefined ? { workerVersion } : {}),
    ...(stagedVersion !== undefined ? { stagedVersion } : {}),
    ...(drainState !== undefined ? { drainState } : {}),
    ...(diskFreeGb !== undefined ? { diskFreeGb } : {}),
    ...(uptimeMs !== undefined ? { uptimeMs } : {}),
    ...(lastCrashSummary !== undefined ? { lastCrashSummary } : {}),
    ...(updateStatus !== undefined ? { updateStatus } : {}),
    ...(tailnetIpv4 !== undefined ? { tailnetIpv4 } : {}),
    ...(tailnetInferPort !== undefined ? { tailnetInferPort } : {}),
    ...(inferBackend !== undefined ? { inferBackend } : {}),
    ...(inferModel !== undefined ? { inferModel } : {}),
    ...(inferState !== undefined ? { inferState } : {}),
    ...(inferCtx !== undefined ? { inferCtx } : {}),
    ...(inferTokPerSec !== undefined ? { inferTokPerSec } : {}),
    hasTelemetry
  }
}

/**
 * Formats a compact GPU string (e.g. `"NVIDIA GeForce RTX 4080 (16GB, 0% util)"`).
 */
export const formatDesktopGpuSummary = (gpu: DesktopHostGpuInfo | undefined): string | undefined => {
  if (!gpu || gpu.name.trim().length === 0) return undefined
  const extras: Array<string> = []
  if (gpu.vramGb !== undefined) extras.push(`${gpu.vramGb}GB`)
  if (gpu.utilPct !== undefined) extras.push(`${gpu.utilPct}% util`)
  return extras.length > 0 ? `${gpu.name} (${extras.join(", ")})` : gpu.name
}

/**
 * Matches requested environment repository slugs (e.g. `"OpenAgentsInc/openagents"`)
 * against a connected host's discovered `localRepos` (with safe basename fallback
 * against admitted `workspaceRoots` for legacy bridges).
 */
export const matchHostLocalRepos = (
  telemetry: DesktopHostTelemetry,
  workspaceRoots: ReadonlyArray<string>,
  envRepoSlugs: ReadonlyArray<string>
): ReadonlyArray<DesktopHostLocalRepo> => {
  const out: Array<DesktopHostLocalRepo> = []
  const seen = new Set<string>()

  const pushRepo = (slug: string, repoPath: string) => {
    const key = `${slug.toLowerCase()}=${repoPath}`
    if (!seen.has(key)) {
      seen.add(key)
      out.push({ slug, path: repoPath })
    }
  }

  const wantedLower = new Set(envRepoSlugs.map((s) => s.trim().toLowerCase()).filter(Boolean))
  for (const repo of telemetry.localRepos) {
    if (wantedLower.size === 0 || wantedLower.has(repo.slug.toLowerCase())) {
      pushRepo(repo.slug, repo.path)
    }
  }

  if (wantedLower.size > 0) {
    for (const rawSlug of envRepoSlugs) {
      const slug = rawSlug.trim()
      const slugLower = slug.toLowerCase()
      if (out.some((r) => r.slug.toLowerCase() === slugLower)) continue
      const slash = slug.indexOf("/")
      const repoName = (slash >= 0 ? slug.slice(slash + 1) : slug).toLowerCase()
      if (!repoName) continue
      for (const root of workspaceRoots) {
        const norm = normalizePosixPathPure(root)
        if (!norm) continue
        const base = norm.slice(norm.lastIndexOf("/") + 1).toLowerCase()
        if (base === repoName) {
          pushRepo(slugLower, norm)
          break
        }
      }
    }
  }

  return out
}
