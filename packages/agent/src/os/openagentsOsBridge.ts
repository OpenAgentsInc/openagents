// Firm reason: 6 (Approved packages/ TypeScript host bridge for OpenAgents OS grants, oa-signer, oa-compositor desk-control-v2, oa-vmm, and oa-update).
import { execFile } from "node:child_process"
import fs from "node:fs"
import fsp from "node:fs/promises"
import net from "node:net"
import path from "node:path"

export const OPENAGENTS_OS_ETC_DIR = "/etc/openagents-os" as const
export const OPENAGENTS_OS_DEFAULT_SIGNER_SOCKET = "/run/openagents-os/signer.sock" as const
export const OPENAGENTS_OS_DEFAULT_DESK_SOCKET_NAME = "oa-desk-control.sock" as const
export const OPENAGENTS_OS_DEFAULT_UPDATE_STATE_DIR = "/var/lib/openagents-os/update" as const
export const OPENAGENTS_OS_DEFAULT_TIMEOUT_MS = 3_000 as const
export const OPENAGENTS_OS_DEFAULT_VMM_TIMEOUT_MS = 15_000 as const
const MAX_UNIX_REPLY_BYTES = 512 * 1024
const MAX_GRANT_FILE_BYTES = 256 * 1024

// ── /etc/openagents-os/*.json Capability Grants ─────────────────────────────

export interface OpenAgentsOsHostSecurityGrant {
  readonly wheel_needs_password: boolean
  readonly git_safe_wildcard: boolean
  readonly control_port: number
  readonly control_bind: string
  readonly unprivileged_userns_clone: boolean
  readonly dmesg_console_off: boolean
  readonly allowed_tcp_ports: ReadonlyArray<number>
}

export interface OpenAgentsOsHostGrant {
  readonly schema: string
  readonly hostname: string
  readonly profile: "workstation" | "build-host" | string
  readonly primary_user: string
  readonly state_version: string
  readonly security: OpenAgentsOsHostSecurityGrant
}

export interface OpenAgentsOsPowerGrant {
  readonly schema: string
  readonly hostname: string
  readonly cpu_rapl_watts: number
  readonly cpu_max_perf_pct: number
  readonly gpu_serving_pct: number
  readonly pylon_enabled: boolean
  readonly pylon_idle_s: number
  readonly pylon_rest_s: number
}

export interface OpenAgentsOsIsolationGrant {
  readonly schema: string
  readonly hostname: string
  readonly disk_floor_gb: number
  readonly vm_ram_gb: number
  readonly vm_cpus: number
  readonly max_vms: number
  readonly tasks_max: number
  readonly memory_max_gb: number
  readonly vsock_rpc_port: number
  readonly vsock_egress_port: number
}

export interface OpenAgentsOsScreenSpec {
  readonly name: string
  readonly width: number
  readonly height: number
  readonly refresh_hz: number
  readonly rotation: number
}

export interface OpenAgentsOsScreensGrant {
  readonly schema: string
  readonly hostname: string
  readonly profile: string
  readonly screens: ReadonlyArray<OpenAgentsOsScreenSpec>
}

export interface OpenAgentsOsUpdatesGrant {
  readonly schema: string
  readonly hostname: string
  readonly channel: string
  readonly boot_tries: number
  readonly auto_reboot: boolean
  readonly dual_boot_specialisation: boolean
}

export interface OpenAgentsOsSocketProbe {
  readonly path: string | null
  readonly exists: boolean
}

export interface OpenAgentsOsBinaryProbe {
  readonly name: string
  readonly path: string | null
  readonly exists: boolean
}

export interface OpenAgentsOsDetectPaths {
  readonly etcDir?: string | undefined
  readonly signerSocketPath?: string | undefined
  readonly compositorSocketPath?: string | undefined
  readonly vmmBinaryPath?: string | undefined
  readonly updateBinaryPath?: string | undefined
  readonly updateStateDir?: string | undefined
  readonly binarySearchDirs?: ReadonlyArray<string> | undefined
}

export interface OpenAgentsOsDetectionSnapshot {
  readonly detected: boolean
  readonly host: OpenAgentsOsHostGrant | null
  readonly power: OpenAgentsOsPowerGrant | null
  readonly isolation: OpenAgentsOsIsolationGrant | null
  readonly screens: OpenAgentsOsScreensGrant | null
  readonly updates: OpenAgentsOsUpdatesGrant | null
  readonly sockets: {
    readonly signer: OpenAgentsOsSocketProbe
    readonly compositor: OpenAgentsOsSocketProbe
  }
  readonly binaries: {
    readonly oaVmm: OpenAgentsOsBinaryProbe
    readonly oaUpdate: OpenAgentsOsBinaryProbe
  }
}

// ── oa-signer Wire Contracts ────────────────────────────────────────────────

export type OpenAgentsOsSignerDomain =
  | "host_session"
  | "agent_vm"
  | "pylon_vm"
  | "untrusted_app"

export type OpenAgentsOsSignerVerdict =
  | "allow"
  | "require_human_approval"
  | "deny"

export type OpenAgentsOsSignerBackend =
  | "tpm2_hw"
  | "tpm2_tools"
  | "test_soft_seal"
  | "none"

export interface OpenAgentsOsSignerBaseReply {
  readonly ok: boolean
  readonly verdict: OpenAgentsOsSignerVerdict
  readonly current_epoch?: number | undefined
  readonly reason?: string | undefined
}

export interface OpenAgentsOsSignerStatusReply extends OpenAgentsOsSignerBaseReply {
  readonly proto_version?: number | undefined
  readonly backend?: OpenAgentsOsSignerBackend | string | undefined
  readonly tpm_present?: boolean | undefined
  readonly sealed?: boolean | undefined
  readonly pubkey?: string | undefined
  readonly spent_today_cents?: number | undefined
  readonly per_tx_cap_cents?: number | undefined
  readonly daily_cap_cents?: number | undefined
  readonly pending_approvals?: number | undefined
  readonly host_uid?: number | undefined
  readonly peer_uid?: number | undefined
  readonly peer_pid?: number | undefined
}

export interface OpenAgentsOsSignerPubkeyReply extends OpenAgentsOsSignerBaseReply {
  readonly pubkey?: string | undefined
}

export interface OpenAgentsOsSignerSignNostrRequest {
  readonly domain: OpenAgentsOsSignerDomain
  readonly kind: number
  readonly content: string
  readonly tags?: string | ReadonlyArray<ReadonlyArray<string>> | undefined
  readonly grantEpoch?: number | undefined
  readonly createdAt?: number | undefined
}

export interface OpenAgentsOsSignerSignNostrReply extends OpenAgentsOsSignerBaseReply {
  readonly id?: string | undefined
  readonly pubkey?: string | undefined
  readonly sig?: string | undefined
  readonly event?: Record<string, unknown> | undefined
}

export interface OpenAgentsOsSignerSpendRequest {
  readonly domain: OpenAgentsOsSignerDomain
  readonly amountCents: number
  readonly grantEpoch?: number | undefined
  readonly memo?: string | undefined
}

export interface OpenAgentsOsSignerSpendReply extends OpenAgentsOsSignerBaseReply {
  readonly approval_id?: string | undefined
  readonly amount_cents?: number | undefined
  readonly spent_today_cents?: number | undefined
  readonly remaining_daily_cents?: number | undefined
}

export interface OpenAgentsOsSignerMintTokenRequest {
  readonly domain: OpenAgentsOsSignerDomain
  readonly scope: string
  readonly ttlSeconds: number
  readonly grantEpoch?: number | undefined
}

export interface OpenAgentsOsSignerMintTokenReply extends OpenAgentsOsSignerBaseReply {
  readonly token?: string | undefined
  readonly granted_ttl_s?: number | undefined
  readonly expires_at?: number | undefined
}

export interface OpenAgentsOsSignerApproveReply extends OpenAgentsOsSignerBaseReply {
  readonly approval_id?: string | undefined
  readonly amount_cents?: number | undefined
  readonly spent_today_cents?: number | undefined
  readonly remaining_daily_cents?: number | undefined
}

export interface OpenAgentsOsSignerRevokeEpochReply extends OpenAgentsOsSignerBaseReply {}

// ── oa-compositor desk-control-v2 Wire Contracts ────────────────────────────

export interface OpenAgentsOsCompositorHeadDetail {
  readonly card: number
  readonly conn: number
  readonly name: string
  readonly panel_w: number
  readonly panel_h: number
  readonly stood_w: number
  readonly stood_h: number
  readonly transform: number
  readonly x: number
  readonly y: number
  readonly refresh_mhz: number
  readonly crtc?: number | undefined
  readonly fb_id?: number | undefined
}

export interface OpenAgentsOsCompositorInfoReply {
  readonly generation: number
  readonly type: "info" | "refused" | string
  readonly session: number
  readonly code?: string | undefined
  readonly heads: number
  readonly bbox_w: number
  readonly bbox_h: number
  readonly active: boolean
  readonly cpu_readbacks: number
  readonly stuck_keys: number
  readonly drm_cards: number
  readonly drm_master: boolean
  readonly drm_setcrtcs: number
  readonly drm_pageflips: number
  readonly drm_master_drops: number
  readonly drm_master_reacquires: number
  readonly vt_active_num: number
  readonly vt_sigusr1?: number | undefined
  readonly vt_sigusr2?: number | undefined
  readonly vt_switches: number
  readonly wl_clients: number
  readonly wl_commits: number
  readonly shm_commits: number
  readonly dmabuf_commits: number
  readonly dmabuf_imports: number
  readonly dmabuf_presents: number
  readonly prime_imports: number
  readonly fb2_imports: number
  readonly direct_scanouts: number
  readonly virtio_gpu_imports: number
  readonly xwayland_display: number
  readonly xwayland_ready: boolean
  readonly xwayland_windows: number
  readonly head_details: ReadonlyArray<OpenAgentsOsCompositorHeadDetail>
}

export interface OpenAgentsOsCompositorWindowEntry {
  readonly handle: number
  readonly revision: number
  readonly width: number
  readonly height: number
  readonly focused: boolean
}

export interface OpenAgentsOsCompositorListReply {
  readonly generation: number
  readonly type: "windows" | "refused" | string
  readonly session: number
  readonly code?: string | undefined
  readonly windows: ReadonlyArray<OpenAgentsOsCompositorWindowEntry>
}

// ── oa-vmm CLI/IPC Wire Contracts ───────────────────────────────────────────

export interface OpenAgentsOsVmmRunSummary {
  readonly run_id: string
  readonly events: number
  readonly terminal: string
  readonly action: string
}

export interface OpenAgentsOsVmmListRunsReply {
  readonly ok: boolean
  readonly runs: ReadonlyArray<OpenAgentsOsVmmRunSummary>
  readonly error?: string | undefined
}

export interface OpenAgentsOsVmmOrderRunRequest {
  readonly runId: string
  readonly vmId?: string | undefined
  readonly stateDir?: string | undefined
  readonly cid?: number | undefined
  readonly unixSock?: string | undefined
  readonly tool: "exec" | "read_file" | "write_file" | "git_commit" | "egress_check" | string
  readonly cmd?: string | undefined
  readonly path?: string | undefined
  readonly content?: string | undefined
  readonly host?: string | undefined
  readonly port?: number | undefined
  readonly egressPort?: number | undefined
  readonly message?: string | undefined
  readonly idempotent?: boolean | undefined
  readonly vmRamGb?: number | undefined
  readonly vmCpus?: number | undefined
}

export interface OpenAgentsOsVmmLimitError {
  readonly ok: false
  readonly error: "VmLimitError"
  readonly verdict: string
  readonly limit_name: string
  readonly current_value: number
  readonly limit_value: number
  readonly knob: string
}

export interface OpenAgentsOsVmmOrderRunReply {
  readonly ok: boolean
  readonly run_id?: string | undefined
  readonly vm_id?: string | undefined
  readonly terminal?: string | undefined
  readonly events?: number | undefined
  readonly reply_raw?: string | undefined
  readonly error?: string | undefined
  readonly verdict?: string | undefined
  readonly limit_name?: string | undefined
  readonly current_value?: number | undefined
  readonly limit_value?: number | undefined
  readonly knob?: string | undefined
}

export interface OpenAgentsOsVmmReadRunEventsReply {
  readonly ok: boolean
  readonly run_id?: string | undefined
  readonly event_count?: number | undefined
  readonly action?: string | undefined
  readonly terminal?: string | undefined
  readonly log_checksum?: number | undefined
  readonly jsonl?: string | undefined
  readonly error?: string | undefined
}

export interface OpenAgentsOsVmmStopRunReply {
  readonly ok: boolean
  readonly run_id?: string | undefined
  readonly action?: string | undefined
  readonly terminal?: string | undefined
  readonly unknown_outcome?: boolean | undefined
  readonly unknown_outcome_tool_id?: number | undefined
  readonly may_auto_retry?: boolean | undefined
  readonly retry_tool_id?: number | undefined
  readonly re_executed?: boolean | undefined
  readonly appended_terminal?: boolean | undefined
  readonly used_checkpoint?: boolean | undefined
  readonly fell_back_to_replay?: boolean | undefined
  readonly event_count?: number | undefined
  readonly error?: string | undefined
}

export interface OpenAgentsOsVmmAdmitCheckReply {
  readonly ok: boolean
  readonly verdict?: string | undefined
  readonly max_vms?: number | undefined
  readonly active_vms?: number | undefined
  readonly error?: string | undefined
  readonly limit_name?: string | undefined
  readonly current_value?: number | undefined
  readonly limit_value?: number | undefined
  readonly knob?: string | undefined
}

// ── oa-update & Aggregate Status Snapshot ───────────────────────────────────

export interface OpenAgentsOsUpdateStateSnapshot {
  readonly stateDir: string
  readonly installedCommit: string | null
  readonly rejectedCommits: ReadonlyArray<string>
  readonly pinnedCommits: ReadonlyArray<string>
  readonly lockActive: boolean
}

export interface OpenAgentsOsStatusSnapshot {
  readonly detected: boolean
  readonly checkedAtMs: number
  readonly detection: OpenAgentsOsDetectionSnapshot
  readonly signer: {
    readonly reachable: boolean
    readonly socketPath: string | null
    readonly status: OpenAgentsOsSignerStatusReply | null
    readonly error: string | null
  }
  readonly compositor: {
    readonly reachable: boolean
    readonly socketPath: string | null
    readonly info: OpenAgentsOsCompositorInfoReply | null
    readonly windows: ReadonlyArray<OpenAgentsOsCompositorWindowEntry>
    readonly error: string | null
  }
  readonly vmm: {
    readonly available: boolean
    readonly binaryPath: string | null
    readonly runs: ReadonlyArray<OpenAgentsOsVmmRunSummary>
    readonly error: string | null
  }
  readonly updates: {
    readonly available: boolean
    readonly binaryPath: string | null
    readonly grant: OpenAgentsOsUpdatesGrant | null
    readonly state: OpenAgentsOsUpdateStateSnapshot | null
  }
}

export interface OpenAgentsOsBridgeOptions {
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly paths?: OpenAgentsOsDetectPaths | undefined
  readonly timeoutMs?: number | undefined
  readonly vmmTimeoutMs?: number | undefined
  readonly vmmStateDir?: string | undefined
  readonly updateStateDir?: string | undefined
}

// ── Internal Parsing & I/O Helpers ──────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback
}

function asFiniteNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback
}

async function readJsonObjectFile(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    const stat = await fsp.stat(filePath)
    if (!stat.isFile() || stat.size > MAX_GRANT_FILE_BYTES) return null
    const raw = await fsp.readFile(filePath, "utf8")
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function parseHostGrant(raw: Record<string, unknown> | null): OpenAgentsOsHostGrant | null {
  if (!raw || typeof raw["hostname"] !== "string" || typeof raw["schema"] !== "string") {
    return null
  }
  const sec = isRecord(raw["security"]) ? raw["security"] : {}
  const portsRaw = Array.isArray(sec["allowed_tcp_ports"]) ? sec["allowed_tcp_ports"] : []
  const allowedPorts = portsRaw.filter(
    (p): p is number => typeof p === "number" && Number.isInteger(p) && p >= 1 && p <= 65535
  )
  return {
    schema: asString(raw["schema"]),
    hostname: asString(raw["hostname"]),
    profile: asString(raw["profile"]),
    primary_user: asString(raw["primary_user"]),
    state_version: asString(raw["state_version"]),
    security: {
      wheel_needs_password: asBoolean(sec["wheel_needs_password"], true),
      git_safe_wildcard: asBoolean(sec["git_safe_wildcard"], false),
      control_port: asFiniteNumber(sec["control_port"], 0),
      control_bind: asString(sec["control_bind"], "127.0.0.1"),
      unprivileged_userns_clone: asBoolean(sec["unprivileged_userns_clone"], false),
      dmesg_console_off: asBoolean(sec["dmesg_console_off"], true),
      allowed_tcp_ports: allowedPorts
    }
  }
}

function parsePowerGrant(raw: Record<string, unknown> | null): OpenAgentsOsPowerGrant | null {
  if (!raw || typeof raw["schema"] !== "string") return null
  return {
    schema: asString(raw["schema"]),
    hostname: asString(raw["hostname"]),
    cpu_rapl_watts: asFiniteNumber(raw["cpu_rapl_watts"]),
    cpu_max_perf_pct: asFiniteNumber(raw["cpu_max_perf_pct"]),
    gpu_serving_pct: asFiniteNumber(raw["gpu_serving_pct"]),
    pylon_enabled: asBoolean(raw["pylon_enabled"]),
    pylon_idle_s: asFiniteNumber(raw["pylon_idle_s"], 600),
    pylon_rest_s: asFiniteNumber(raw["pylon_rest_s"], 300)
  }
}

function parseIsolationGrant(raw: Record<string, unknown> | null): OpenAgentsOsIsolationGrant | null {
  if (!raw || typeof raw["schema"] !== "string") return null
  return {
    schema: asString(raw["schema"]),
    hostname: asString(raw["hostname"]),
    disk_floor_gb: asFiniteNumber(raw["disk_floor_gb"]),
    vm_ram_gb: asFiniteNumber(raw["vm_ram_gb"]),
    vm_cpus: asFiniteNumber(raw["vm_cpus"]),
    max_vms: asFiniteNumber(raw["max_vms"]),
    tasks_max: asFiniteNumber(raw["tasks_max"]),
    memory_max_gb: asFiniteNumber(raw["memory_max_gb"]),
    vsock_rpc_port: asFiniteNumber(raw["vsock_rpc_port"], 10420),
    vsock_egress_port: asFiniteNumber(raw["vsock_egress_port"], 10421)
  }
}

function parseScreensGrant(raw: Record<string, unknown> | null): OpenAgentsOsScreensGrant | null {
  if (!raw || typeof raw["schema"] !== "string") return null
  const rawScreens = Array.isArray(raw["screens"]) ? raw["screens"] : []
  const screens: Array<OpenAgentsOsScreenSpec> = []
  for (const item of rawScreens) {
    if (!isRecord(item)) continue
    screens.push({
      name: asString(item["name"]),
      width: asFiniteNumber(item["width"]),
      height: asFiniteNumber(item["height"]),
      refresh_hz: asFiniteNumber(item["refresh_hz"]),
      rotation: asFiniteNumber(item["rotation"])
    })
  }
  return {
    schema: asString(raw["schema"]),
    hostname: asString(raw["hostname"]),
    profile: asString(raw["profile"]),
    screens
  }
}

function parseUpdatesGrant(raw: Record<string, unknown> | null): OpenAgentsOsUpdatesGrant | null {
  if (!raw || typeof raw["schema"] !== "string") return null
  return {
    schema: asString(raw["schema"]),
    hostname: asString(raw["hostname"]),
    channel: asString(raw["channel"], "stable"),
    boot_tries: asFiniteNumber(raw["boot_tries"]),
    auto_reboot: asBoolean(raw["auto_reboot"]),
    dual_boot_specialisation: asBoolean(raw["dual_boot_specialisation"])
  }
}

async function probeUnixSocket(socketPath: string | null): Promise<OpenAgentsOsSocketProbe> {
  if (!socketPath) {
    return { path: null, exists: false }
  }
  try {
    const st = await fsp.lstat(socketPath)
    return { path: socketPath, exists: st.isSocket() }
  } catch {
    return { path: socketPath, exists: false }
  }
}

async function isExecutableFile(candidate: string): Promise<boolean> {
  try {
    const st = await fsp.stat(candidate)
    if (!st.isFile()) return false
    await fsp.access(candidate, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

async function probeBinary(
  name: string,
  explicitPath: string | undefined,
  envVarPath: string | undefined,
  env: NodeJS.ProcessEnv,
  overrideSearchDirs?: ReadonlyArray<string> | undefined
): Promise<OpenAgentsOsBinaryProbe> {
  const direct = explicitPath?.trim() || envVarPath?.trim()
  if (direct) {
    const ok = await isExecutableFile(direct)
    return { name, path: ok ? direct : null, exists: ok }
  }

  const dirs: Array<string> = []
  if (overrideSearchDirs) {
    dirs.push(...overrideSearchDirs)
  } else {
    dirs.push("/run/current-system/sw/bin")
    const pathEnv = env["PATH"] ?? ""
    for (const part of pathEnv.split(path.delimiter)) {
      const trimmed = part.trim()
      if (trimmed && !dirs.includes(trimmed)) {
        dirs.push(trimmed)
      }
    }
  }

  for (const dir of dirs) {
    const candidate = path.join(dir, name)
    if (await isExecutableFile(candidate)) {
      return { name, path: candidate, exists: true }
    }
  }
  return { name, path: null, exists: false }
}

// ── Path Resolution & OS Detection ──────────────────────────────────────────

export function resolveOpenAgentsOsSignerSocketPath(
  env: NodeJS.ProcessEnv = process.env,
  explicitPath?: string | undefined
): string {
  const custom = explicitPath?.trim()
  if (custom) return custom
  const fromEnv = env["OA_SIGNER_SOCKET"]?.trim()
  if (fromEnv) return fromEnv
  return OPENAGENTS_OS_DEFAULT_SIGNER_SOCKET
}

export function resolveOpenAgentsOsCompositorSocketPath(
  env: NodeJS.ProcessEnv = process.env,
  explicitPath?: string | undefined
): string | null {
  const custom = explicitPath?.trim()
  if (custom) return custom
  const fromEnv = env["OA_DESK_SOCKET"]?.trim()
  if (fromEnv) return fromEnv
  const xdg = env["XDG_RUNTIME_DIR"]?.trim()
  if (xdg) return path.join(xdg, OPENAGENTS_OS_DEFAULT_DESK_SOCKET_NAME)
  return null
}

export async function detectOpenAgentsOs(
  env: NodeJS.ProcessEnv = process.env,
  paths?: OpenAgentsOsDetectPaths | undefined
): Promise<OpenAgentsOsDetectionSnapshot> {
  const etcDir = paths?.etcDir ?? OPENAGENTS_OS_ETC_DIR
  const signerSockPath = resolveOpenAgentsOsSignerSocketPath(env, paths?.signerSocketPath)
  const compositorSockPath = resolveOpenAgentsOsCompositorSocketPath(
    env,
    paths?.compositorSocketPath
  )

  const [hostRaw, powerRaw, isolationRaw, screensRaw, updatesRaw, signerSock, compSock, vmmBin, updBin] =
    await Promise.all([
      readJsonObjectFile(path.join(etcDir, "host.json")),
      readJsonObjectFile(path.join(etcDir, "power.json")),
      readJsonObjectFile(path.join(etcDir, "isolation.json")),
      readJsonObjectFile(path.join(etcDir, "screens.json")),
      readJsonObjectFile(path.join(etcDir, "updates.json")),
      probeUnixSocket(signerSockPath),
      probeUnixSocket(compositorSockPath),
      probeBinary("oa-vmm", paths?.vmmBinaryPath, env["OA_VMM_BIN"], env, paths?.binarySearchDirs),
      probeBinary(
        "oa-update",
        paths?.updateBinaryPath,
        env["OA_UPDATE_BIN"],
        env,
        paths?.binarySearchDirs
      )
    ])

  const host = parseHostGrant(hostRaw)
  const power = parsePowerGrant(powerRaw)
  const isolation = parseIsolationGrant(isolationRaw)
  const screens = parseScreensGrant(screensRaw)
  const updates = parseUpdatesGrant(updatesRaw)

  const detected =
    host !== null ||
    power !== null ||
    isolation !== null ||
    screens !== null ||
    updates !== null ||
    signerSock.exists ||
    compSock.exists

  return {
    detected,
    host,
    power,
    isolation,
    screens,
    updates,
    sockets: {
      signer: signerSock,
      compositor: compSock
    },
    binaries: {
      oaVmm: vmmBin,
      oaUpdate: updBin
    }
  }
}

// ── Bounded AF_UNIX JSONL Exchange Helper ───────────────────────────────────

async function exchangeUnixJsonLine(
  socketPath: string,
  payload: Record<string, unknown>,
  timeoutMs: number
): Promise<Record<string, unknown>> {
  const boundedTimeoutMs = Math.max(50, Math.min(60_000, Math.floor(timeoutMs)))
  const serialized = `${JSON.stringify(payload)}\n`

  return await new Promise<Record<string, unknown>>((resolve, reject) => {
    let settled = false
    let buf = ""
    let totalBytes = 0

    const socket = net.createConnection({ path: socketPath })

    const finish = (err: Error | null, value?: Record<string, unknown>) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.removeAllListeners()
      socket.destroy()
      if (err) {
        reject(err)
      } else {
        resolve(value!)
      }
    }

    const timer = setTimeout(() => {
      finish(new Error(`Unix socket request to ${socketPath} timed out after ${boundedTimeoutMs}ms`))
    }, boundedTimeoutMs)
    timer.unref?.()

    socket.on("error", (err) => {
      finish(new Error(`Unix socket error on ${socketPath}: ${err.message}`))
    })

    socket.on("connect", () => {
      socket.write(serialized, "utf8")
    })

    socket.on("data", (chunk: Buffer) => {
      totalBytes += chunk.byteLength
      if (totalBytes > MAX_UNIX_REPLY_BYTES) {
        finish(new Error(`Unix socket reply from ${socketPath} exceeded ${MAX_UNIX_REPLY_BYTES} bytes`))
        return
      }
      buf += chunk.toString("utf8")
      const nl = buf.indexOf("\n")
      if (nl !== -1) {
        const line = buf.slice(0, nl).trim()
        try {
          const parsed: unknown = JSON.parse(line)
          if (!isRecord(parsed)) {
            finish(new Error(`Unix socket reply from ${socketPath} was not a JSON object`))
            return
          }
          finish(null, parsed)
        } catch (err) {
          finish(
            new Error(
              `Invalid JSON reply from ${socketPath}: ${err instanceof Error ? err.message : String(err)}`
            )
          )
        }
      }
    })

    socket.on("end", () => {
      if (settled) return
      const trimmed = buf.trim()
      if (trimmed.length > 0) {
        try {
          const parsed: unknown = JSON.parse(trimmed)
          if (isRecord(parsed)) {
            finish(null, parsed)
            return
          }
        } catch {
          // fall through to EOF error
        }
      }
      finish(new Error(`Unix socket ${socketPath} closed before sending a complete JSON line`))
    })
  })
}

// ── OpenAgentsOsSignerClient ────────────────────────────────────────────────

export interface OpenAgentsOsSignerClientOptions {
  readonly socketPath?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
}

function normalizeVerdict(raw: unknown): OpenAgentsOsSignerVerdict {
  if (raw === "allow" || raw === "require_human_approval" || raw === "deny") {
    return raw
  }
  return "deny"
}

export class OpenAgentsOsSignerClient {
  readonly socketPath: string
  readonly timeoutMs: number

  constructor(options?: OpenAgentsOsSignerClientOptions) {
    this.socketPath = resolveOpenAgentsOsSignerSocketPath(options?.env, options?.socketPath)
    this.timeoutMs = options?.timeoutMs ?? OPENAGENTS_OS_DEFAULT_TIMEOUT_MS
  }

  private async request(
    payload: Record<string, unknown>,
    timeoutMs?: number
  ): Promise<Record<string, unknown>> {
    return await exchangeUnixJsonLine(this.socketPath, payload, timeoutMs ?? this.timeoutMs)
  }

  async status(timeoutMs?: number): Promise<OpenAgentsOsSignerStatusReply> {
    const raw = await this.request({ op: "status" }, timeoutMs)
    return {
      ok: raw["ok"] === true,
      verdict: normalizeVerdict(raw["verdict"]),
      ...(typeof raw["proto_version"] === "number" ? { proto_version: raw["proto_version"] } : {}),
      ...(typeof raw["backend"] === "string" ? { backend: raw["backend"] } : {}),
      ...(typeof raw["tpm_present"] === "boolean" ? { tpm_present: raw["tpm_present"] } : {}),
      ...(typeof raw["sealed"] === "boolean" ? { sealed: raw["sealed"] } : {}),
      ...(typeof raw["pubkey"] === "string" ? { pubkey: raw["pubkey"] } : {}),
      ...(typeof raw["current_epoch"] === "number" ? { current_epoch: raw["current_epoch"] } : {}),
      ...(typeof raw["spent_today_cents"] === "number"
        ? { spent_today_cents: raw["spent_today_cents"] }
        : {}),
      ...(typeof raw["per_tx_cap_cents"] === "number"
        ? { per_tx_cap_cents: raw["per_tx_cap_cents"] }
        : {}),
      ...(typeof raw["daily_cap_cents"] === "number"
        ? { daily_cap_cents: raw["daily_cap_cents"] }
        : {}),
      ...(typeof raw["pending_approvals"] === "number"
        ? { pending_approvals: raw["pending_approvals"] }
        : {}),
      ...(typeof raw["host_uid"] === "number" ? { host_uid: raw["host_uid"] } : {}),
      ...(typeof raw["peer_uid"] === "number" ? { peer_uid: raw["peer_uid"] } : {}),
      ...(typeof raw["peer_pid"] === "number" ? { peer_pid: raw["peer_pid"] } : {}),
      ...(typeof raw["reason"] === "string" ? { reason: raw["reason"] } : {})
    }
  }

  async pubkey(timeoutMs?: number): Promise<OpenAgentsOsSignerPubkeyReply> {
    const raw = await this.request({ op: "pubkey" }, timeoutMs)
    return {
      ok: raw["ok"] === true,
      verdict: normalizeVerdict(raw["verdict"]),
      ...(typeof raw["pubkey"] === "string" ? { pubkey: raw["pubkey"] } : {}),
      ...(typeof raw["current_epoch"] === "number" ? { current_epoch: raw["current_epoch"] } : {}),
      ...(typeof raw["reason"] === "string" ? { reason: raw["reason"] } : {})
    }
  }

  async signNostr(
    req: OpenAgentsOsSignerSignNostrRequest,
    timeoutMs?: number
  ): Promise<OpenAgentsOsSignerSignNostrReply> {
    const tagsField =
      typeof req.tags === "string"
        ? req.tags
        : Array.isArray(req.tags)
          ? JSON.stringify(req.tags)
          : "[]"
    const raw = await this.request(
      {
        op: "sign_nostr",
        domain: req.domain,
        kind: Math.trunc(req.kind),
        content: req.content,
        tags: tagsField,
        grant_epoch: req.grantEpoch ?? 1,
        created_at: req.createdAt ?? 0
      },
      timeoutMs
    )
    return {
      ok: raw["ok"] === true,
      verdict: normalizeVerdict(raw["verdict"]),
      ...(typeof raw["current_epoch"] === "number" ? { current_epoch: raw["current_epoch"] } : {}),
      ...(typeof raw["id"] === "string" ? { id: raw["id"] } : {}),
      ...(typeof raw["pubkey"] === "string" ? { pubkey: raw["pubkey"] } : {}),
      ...(typeof raw["sig"] === "string" ? { sig: raw["sig"] } : {}),
      ...(isRecord(raw["event"]) ? { event: raw["event"] } : {}),
      ...(typeof raw["reason"] === "string" ? { reason: raw["reason"] } : {})
    }
  }

  async authorizeSpend(
    req: OpenAgentsOsSignerSpendRequest,
    timeoutMs?: number
  ): Promise<OpenAgentsOsSignerSpendReply> {
    const payload: Record<string, unknown> = {
      op: "spend",
      domain: req.domain,
      amount_cents: Math.trunc(req.amountCents),
      grant_epoch: req.grantEpoch ?? 1
    }
    if (req.memo && req.memo.length > 0) {
      payload["memo"] = req.memo
    }
    const raw = await this.request(payload, timeoutMs)
    return {
      ok: raw["ok"] === true,
      verdict: normalizeVerdict(raw["verdict"]),
      ...(typeof raw["approval_id"] === "string" ? { approval_id: raw["approval_id"] } : {}),
      ...(typeof raw["amount_cents"] === "number" ? { amount_cents: raw["amount_cents"] } : {}),
      ...(typeof raw["spent_today_cents"] === "number"
        ? { spent_today_cents: raw["spent_today_cents"] }
        : {}),
      ...(typeof raw["remaining_daily_cents"] === "number"
        ? { remaining_daily_cents: raw["remaining_daily_cents"] }
        : {}),
      ...(typeof raw["current_epoch"] === "number" ? { current_epoch: raw["current_epoch"] } : {}),
      ...(typeof raw["reason"] === "string" ? { reason: raw["reason"] } : {})
    }
  }

  async mintSessionToken(
    req: OpenAgentsOsSignerMintTokenRequest,
    timeoutMs?: number
  ): Promise<OpenAgentsOsSignerMintTokenReply> {
    const raw = await this.request(
      {
        op: "mint_token",
        domain: req.domain,
        scope: req.scope || "default",
        ttl_s: Math.trunc(req.ttlSeconds),
        grant_epoch: req.grantEpoch ?? 1
      },
      timeoutMs
    )
    return {
      ok: raw["ok"] === true,
      verdict: normalizeVerdict(raw["verdict"]),
      ...(typeof raw["token"] === "string" ? { token: raw["token"] } : {}),
      ...(typeof raw["granted_ttl_s"] === "number" ? { granted_ttl_s: raw["granted_ttl_s"] } : {}),
      ...(typeof raw["expires_at"] === "number" ? { expires_at: raw["expires_at"] } : {}),
      ...(typeof raw["current_epoch"] === "number" ? { current_epoch: raw["current_epoch"] } : {}),
      ...(typeof raw["reason"] === "string" ? { reason: raw["reason"] } : {})
    }
  }

  async approve(approvalId: string, timeoutMs?: number): Promise<OpenAgentsOsSignerApproveReply> {
    const raw = await this.request(
      {
        op: "approve",
        approval_id: approvalId
      },
      timeoutMs
    )
    return {
      ok: raw["ok"] === true,
      verdict: normalizeVerdict(raw["verdict"]),
      ...(typeof raw["approval_id"] === "string" ? { approval_id: raw["approval_id"] } : {}),
      ...(typeof raw["amount_cents"] === "number" ? { amount_cents: raw["amount_cents"] } : {}),
      ...(typeof raw["spent_today_cents"] === "number"
        ? { spent_today_cents: raw["spent_today_cents"] }
        : {}),
      ...(typeof raw["remaining_daily_cents"] === "number"
        ? { remaining_daily_cents: raw["remaining_daily_cents"] }
        : {}),
      ...(typeof raw["current_epoch"] === "number" ? { current_epoch: raw["current_epoch"] } : {}),
      ...(typeof raw["reason"] === "string" ? { reason: raw["reason"] } : {})
    }
  }

  async revokeEpoch(timeoutMs?: number): Promise<OpenAgentsOsSignerRevokeEpochReply> {
    const raw = await this.request({ op: "revoke_epoch" }, timeoutMs)
    return {
      ok: raw["ok"] === true,
      verdict: normalizeVerdict(raw["verdict"]),
      ...(typeof raw["current_epoch"] === "number" ? { current_epoch: raw["current_epoch"] } : {}),
      ...(typeof raw["reason"] === "string" ? { reason: raw["reason"] } : {})
    }
  }
}

// ── OpenAgentsOsCompositorClient (desk-control-v2) ──────────────────────────

export interface OpenAgentsOsCompositorClientOptions {
  readonly socketPath?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
}

export class OpenAgentsOsCompositorClient {
  readonly socketPath: string | null
  readonly timeoutMs: number

  constructor(options?: OpenAgentsOsCompositorClientOptions) {
    this.socketPath = resolveOpenAgentsOsCompositorSocketPath(options?.env, options?.socketPath)
    this.timeoutMs = options?.timeoutMs ?? OPENAGENTS_OS_DEFAULT_TIMEOUT_MS
  }

  private requireSocketPath(): string {
    if (!this.socketPath) {
      throw new Error(
        "OpenAgents OS compositor socket path not configured (set OA_DESK_SOCKET or XDG_RUNTIME_DIR)."
      )
    }
    return this.socketPath
  }

  async info(timeoutMs?: number): Promise<OpenAgentsOsCompositorInfoReply> {
    const raw = await exchangeUnixJsonLine(
      this.requireSocketPath(),
      { generation: 2, type: "info" },
      timeoutMs ?? this.timeoutMs
    )
    const rawHeads = Array.isArray(raw["head_details"]) ? raw["head_details"] : []
    const headDetails: Array<OpenAgentsOsCompositorHeadDetail> = []
    for (const h of rawHeads) {
      if (!isRecord(h)) continue
      headDetails.push({
        card: asFiniteNumber(h["card"]),
        conn: asFiniteNumber(h["conn"]),
        name: asString(h["name"]),
        panel_w: asFiniteNumber(h["panel_w"]),
        panel_h: asFiniteNumber(h["panel_h"]),
        stood_w: asFiniteNumber(h["stood_w"]),
        stood_h: asFiniteNumber(h["stood_h"]),
        transform: asFiniteNumber(h["transform"]),
        x: asFiniteNumber(h["x"]),
        y: asFiniteNumber(h["y"]),
        refresh_mhz: asFiniteNumber(h["refresh_mhz"]),
        ...(typeof h["crtc"] === "number" ? { crtc: h["crtc"] } : {}),
        ...(typeof h["fb_id"] === "number" ? { fb_id: h["fb_id"] } : {})
      })
    }

    return {
      generation: asFiniteNumber(raw["generation"], 2),
      type: asString(raw["type"], "info"),
      session: asFiniteNumber(raw["session"]),
      ...(typeof raw["code"] === "string" ? { code: raw["code"] } : {}),
      heads: asFiniteNumber(raw["heads"], headDetails.length),
      bbox_w: asFiniteNumber(raw["bbox_w"]),
      bbox_h: asFiniteNumber(raw["bbox_h"]),
      active: asBoolean(raw["active"]),
      cpu_readbacks: asFiniteNumber(raw["cpu_readbacks"]),
      stuck_keys: asFiniteNumber(raw["stuck_keys"]),
      drm_cards: asFiniteNumber(raw["drm_cards"]),
      drm_master: asBoolean(raw["drm_master"]),
      drm_setcrtcs: asFiniteNumber(raw["drm_setcrtcs"]),
      drm_pageflips: asFiniteNumber(raw["drm_pageflips"]),
      drm_master_drops: asFiniteNumber(raw["drm_master_drops"]),
      drm_master_reacquires: asFiniteNumber(raw["drm_master_reacquires"]),
      vt_active_num: asFiniteNumber(raw["vt_active_num"]),
      ...(typeof raw["vt_sigusr1"] === "number" ? { vt_sigusr1: raw["vt_sigusr1"] } : {}),
      ...(typeof raw["vt_sigusr2"] === "number" ? { vt_sigusr2: raw["vt_sigusr2"] } : {}),
      vt_switches: asFiniteNumber(raw["vt_switches"]),
      wl_clients: asFiniteNumber(raw["wl_clients"]),
      wl_commits: asFiniteNumber(raw["wl_commits"]),
      shm_commits: asFiniteNumber(raw["shm_commits"]),
      dmabuf_commits: asFiniteNumber(raw["dmabuf_commits"]),
      dmabuf_imports: asFiniteNumber(raw["dmabuf_imports"]),
      dmabuf_presents: asFiniteNumber(raw["dmabuf_presents"]),
      prime_imports: asFiniteNumber(raw["prime_imports"]),
      fb2_imports: asFiniteNumber(raw["fb2_imports"]),
      direct_scanouts: asFiniteNumber(raw["direct_scanouts"]),
      virtio_gpu_imports: asFiniteNumber(raw["virtio_gpu_imports"]),
      xwayland_display: asFiniteNumber(raw["xwayland_display"], -1),
      xwayland_ready: asBoolean(raw["xwayland_ready"]),
      xwayland_windows: asFiniteNumber(raw["xwayland_windows"]),
      head_details: headDetails
    }
  }

  async list(timeoutMs?: number): Promise<OpenAgentsOsCompositorListReply> {
    const raw = await exchangeUnixJsonLine(
      this.requireSocketPath(),
      { generation: 2, type: "list" },
      timeoutMs ?? this.timeoutMs
    )
    const rawWindows = Array.isArray(raw["windows"]) ? raw["windows"] : []
    const windows: Array<OpenAgentsOsCompositorWindowEntry> = []
    for (const w of rawWindows) {
      if (!isRecord(w)) continue
      windows.push({
        handle: asFiniteNumber(w["handle"]),
        revision: asFiniteNumber(w["revision"]),
        width: asFiniteNumber(w["width"]),
        height: asFiniteNumber(w["height"]),
        focused: asBoolean(w["focused"])
      })
    }
    return {
      generation: asFiniteNumber(raw["generation"], 2),
      type: asString(raw["type"], "windows"),
      session: asFiniteNumber(raw["session"]),
      ...(typeof raw["code"] === "string" ? { code: raw["code"] } : {}),
      windows
    }
  }
}

// ── OpenAgentsOsVmmClient ───────────────────────────────────────────────────

export interface OpenAgentsOsVmmClientOptions {
  readonly binaryPath?: string | undefined
  readonly stateDir?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
}

function parseLastJsonObjectLine(stdout: string): Record<string, unknown> | null {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const parsed: unknown = JSON.parse(lines[i]!)
      if (isRecord(parsed)) {
        return parsed
      }
    } catch {
      // keep scanning upward for structured JSON reply
    }
  }
  return null
}

export class OpenAgentsOsVmmClient {
  readonly binaryPath: string
  readonly stateDir?: string | undefined
  readonly timeoutMs: number
  readonly env: NodeJS.ProcessEnv

  constructor(options?: OpenAgentsOsVmmClientOptions) {
    this.env = options?.env ?? process.env
    this.binaryPath = options?.binaryPath?.trim() || this.env["OA_VMM_BIN"]?.trim() || "oa-vmm"
    this.stateDir = options?.stateDir?.trim() || this.env["OA_VMM_STATE_DIR"]?.trim() || undefined
    this.timeoutMs = options?.timeoutMs ?? OPENAGENTS_OS_DEFAULT_VMM_TIMEOUT_MS
  }

  private async invokeJson(
    args: ReadonlyArray<string>,
    timeoutMs?: number
  ): Promise<Record<string, unknown>> {
    const boundedTimeout = Math.max(200, Math.min(120_000, Math.floor(timeoutMs ?? this.timeoutMs)))
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      execFile(
        this.binaryPath,
        [...args],
        {
          timeout: boundedTimeout,
          killSignal: "SIGKILL",
          maxBuffer: 4 * 1024 * 1024,
          env: this.env
        },
        (err, stdout, stderr) => {
          const parsed = parseLastJsonObjectLine(stdout ?? "")
          if (parsed) {
            resolve(parsed)
            return
          }
          if (err) {
            const detail = (stderr ?? "").trim() || err.message
            reject(new Error(`oa-vmm ${args[0] ?? ""} failed: ${detail}`))
            return
          }
          reject(new Error(`oa-vmm ${args[0] ?? ""} returned non-JSON output`))
        }
      )
    })
  }

  async listRuns(opts?: {
    readonly stateDir?: string | undefined
    readonly timeoutMs?: number | undefined
  }): Promise<OpenAgentsOsVmmListRunsReply> {
    const args: Array<string> = ["list-runs"]
    const dir = opts?.stateDir?.trim() || this.stateDir
    if (dir) args.push("--state-dir", dir)

    const raw = await this.invokeJson(args, opts?.timeoutMs)
    const rawRuns = Array.isArray(raw["runs"]) ? raw["runs"] : []
    const runs: Array<OpenAgentsOsVmmRunSummary> = []
    for (const item of rawRuns) {
      if (!isRecord(item)) continue
      runs.push({
        run_id: asString(item["run_id"]),
        events: asFiniteNumber(item["events"]),
        terminal: asString(item["terminal"], "none"),
        action: asString(item["action"], "invalid_log")
      })
    }
    return {
      ok: raw["ok"] === true,
      runs,
      ...(typeof raw["error"] === "string" ? { error: raw["error"] } : {})
    }
  }

  async orderRun(
    req: OpenAgentsOsVmmOrderRunRequest,
    timeoutMs?: number
  ): Promise<OpenAgentsOsVmmOrderRunReply> {
    const args: Array<string> = ["order-run"]
    const dir = req.stateDir?.trim() || this.stateDir
    if (dir) args.push("--state-dir", dir)
    args.push("--run-id", req.runId)
    if (req.vmId) args.push("--vm-id", req.vmId)
    if (req.cid !== undefined) args.push("--cid", String(Math.trunc(req.cid)))
    if (req.unixSock) args.push("--unix-sock", req.unixSock)
    args.push("--tool", req.tool)
    if (req.cmd !== undefined) args.push("--cmd", req.cmd)
    if (req.path !== undefined) args.push("--path", req.path)
    if (req.content !== undefined) args.push("--content", req.content)
    if (req.host !== undefined) args.push("--host", req.host)
    if (req.port !== undefined) args.push("--port", String(Math.trunc(req.port)))
    if (req.egressPort !== undefined) args.push("--egress-port", String(Math.trunc(req.egressPort)))
    if (req.message !== undefined) args.push("--message", req.message)
    if (req.idempotent === true) args.push("--idempotent")
    if (req.vmRamGb !== undefined) args.push("--vm-ram-gb", String(Math.trunc(req.vmRamGb)))
    if (req.vmCpus !== undefined) args.push("--vm-cpus", String(Math.trunc(req.vmCpus)))

    const raw = await this.invokeJson(args, timeoutMs)
    return {
      ok: raw["ok"] === true,
      ...(typeof raw["run_id"] === "string" ? { run_id: raw["run_id"] } : {}),
      ...(typeof raw["vm_id"] === "string" ? { vm_id: raw["vm_id"] } : {}),
      ...(typeof raw["terminal"] === "string" ? { terminal: raw["terminal"] } : {}),
      ...(typeof raw["events"] === "number" ? { events: raw["events"] } : {}),
      ...(typeof raw["reply_raw"] === "string" ? { reply_raw: raw["reply_raw"] } : {}),
      ...(typeof raw["error"] === "string" ? { error: raw["error"] } : {}),
      ...(typeof raw["verdict"] === "string" ? { verdict: raw["verdict"] } : {}),
      ...(typeof raw["limit_name"] === "string" ? { limit_name: raw["limit_name"] } : {}),
      ...(typeof raw["current_value"] === "number" ? { current_value: raw["current_value"] } : {}),
      ...(typeof raw["limit_value"] === "number" ? { limit_value: raw["limit_value"] } : {}),
      ...(typeof raw["knob"] === "string" ? { knob: raw["knob"] } : {})
    }
  }

  async readRunEvents(
    req: { readonly runId: string; readonly stateDir?: string | undefined },
    timeoutMs?: number
  ): Promise<OpenAgentsOsVmmReadRunEventsReply> {
    const args: Array<string> = ["read-run-events"]
    const dir = req.stateDir?.trim() || this.stateDir
    if (dir) args.push("--state-dir", dir)
    args.push("--run-id", req.runId)

    const raw = await this.invokeJson(args, timeoutMs)
    return {
      ok: raw["ok"] === true,
      ...(typeof raw["run_id"] === "string" ? { run_id: raw["run_id"] } : {}),
      ...(typeof raw["event_count"] === "number" ? { event_count: raw["event_count"] } : {}),
      ...(typeof raw["action"] === "string" ? { action: raw["action"] } : {}),
      ...(typeof raw["terminal"] === "string" ? { terminal: raw["terminal"] } : {}),
      ...(typeof raw["log_checksum"] === "number" ? { log_checksum: raw["log_checksum"] } : {}),
      ...(typeof raw["jsonl"] === "string" ? { jsonl: raw["jsonl"] } : {}),
      ...(typeof raw["error"] === "string" ? { error: raw["error"] } : {})
    }
  }

  async stopRun(
    req: { readonly runId: string; readonly stateDir?: string | undefined },
    timeoutMs?: number
  ): Promise<OpenAgentsOsVmmStopRunReply> {
    const args: Array<string> = ["stop-run"]
    const dir = req.stateDir?.trim() || this.stateDir
    if (dir) args.push("--state-dir", dir)
    args.push("--run-id", req.runId)

    const raw = await this.invokeJson(args, timeoutMs)
    return {
      ok: raw["ok"] === true,
      ...(typeof raw["run_id"] === "string" ? { run_id: raw["run_id"] } : {}),
      ...(typeof raw["action"] === "string" ? { action: raw["action"] } : {}),
      ...(typeof raw["terminal"] === "string" ? { terminal: raw["terminal"] } : {}),
      ...(typeof raw["unknown_outcome"] === "boolean"
        ? { unknown_outcome: raw["unknown_outcome"] }
        : {}),
      ...(typeof raw["unknown_outcome_tool_id"] === "number"
        ? { unknown_outcome_tool_id: raw["unknown_outcome_tool_id"] }
        : {}),
      ...(typeof raw["may_auto_retry"] === "boolean"
        ? { may_auto_retry: raw["may_auto_retry"] }
        : {}),
      ...(typeof raw["retry_tool_id"] === "number" ? { retry_tool_id: raw["retry_tool_id"] } : {}),
      ...(typeof raw["re_executed"] === "boolean" ? { re_executed: raw["re_executed"] } : {}),
      ...(typeof raw["appended_terminal"] === "boolean"
        ? { appended_terminal: raw["appended_terminal"] }
        : {}),
      ...(typeof raw["used_checkpoint"] === "boolean"
        ? { used_checkpoint: raw["used_checkpoint"] }
        : {}),
      ...(typeof raw["fell_back_to_replay"] === "boolean"
        ? { fell_back_to_replay: raw["fell_back_to_replay"] }
        : {}),
      ...(typeof raw["event_count"] === "number" ? { event_count: raw["event_count"] } : {}),
      ...(typeof raw["error"] === "string" ? { error: raw["error"] } : {})
    }
  }

  async admitCheck(
    opts?: {
      readonly vmRamGb?: number | undefined
      readonly vmCpus?: number | undefined
      readonly activeVms?: number | undefined
      readonly freeRamGb?: number | undefined
      readonly totalCores?: number | undefined
      readonly freeDiskGb?: number | undefined
      readonly timeoutMs?: number | undefined
    }
  ): Promise<OpenAgentsOsVmmAdmitCheckReply> {
    const args: Array<string> = ["admit-check"]
    if (opts?.vmRamGb !== undefined) args.push("--vm-ram-gb", String(Math.trunc(opts.vmRamGb)))
    if (opts?.vmCpus !== undefined) args.push("--vm-cpus", String(Math.trunc(opts.vmCpus)))
    if (opts?.activeVms !== undefined) args.push("--active-vms", String(Math.trunc(opts.activeVms)))
    if (opts?.freeRamGb !== undefined) args.push("--free-ram-gb", String(Math.trunc(opts.freeRamGb)))
    if (opts?.totalCores !== undefined)
      args.push("--total-cores", String(Math.trunc(opts.totalCores)))
    if (opts?.freeDiskGb !== undefined)
      args.push("--free-disk-gb", String(Math.trunc(opts.freeDiskGb)))

    const raw = await this.invokeJson(args, opts?.timeoutMs)
    return {
      ok: raw["ok"] === true,
      ...(typeof raw["verdict"] === "string" ? { verdict: raw["verdict"] } : {}),
      ...(typeof raw["max_vms"] === "number" ? { max_vms: raw["max_vms"] } : {}),
      ...(typeof raw["active_vms"] === "number" ? { active_vms: raw["active_vms"] } : {}),
      ...(typeof raw["error"] === "string" ? { error: raw["error"] } : {}),
      ...(typeof raw["limit_name"] === "string" ? { limit_name: raw["limit_name"] } : {}),
      ...(typeof raw["current_value"] === "number" ? { current_value: raw["current_value"] } : {}),
      ...(typeof raw["limit_value"] === "number" ? { limit_value: raw["limit_value"] } : {}),
      ...(typeof raw["knob"] === "string" ? { knob: raw["knob"] } : {})
    }
  }
}

// ── oa-update State Reader & Aggregate Status Query ─────────────────────────

async function readTextLines(filePath: string): Promise<ReadonlyArray<string>> {
  try {
    const raw = await fsp.readFile(filePath, "utf8")
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
  } catch {
    return []
  }
}

export async function readOpenAgentsOsUpdateState(options?: {
  readonly stateDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
}): Promise<OpenAgentsOsUpdateStateSnapshot | null> {
  const env = options?.env ?? process.env
  const stateDir =
    options?.stateDir?.trim() ||
    env["OA_UPDATE_STATE_DIR"]?.trim() ||
    OPENAGENTS_OS_DEFAULT_UPDATE_STATE_DIR

  try {
    const st = await fsp.stat(stateDir)
    if (!st.isDirectory()) return null
  } catch {
    return null
  }

  const [installedLines, rejectedCommits, pinnedCommits, lockActive] = await Promise.all([
    readTextLines(path.join(stateDir, "installed")),
    readTextLines(path.join(stateDir, "rejected")),
    readTextLines(path.join(stateDir, "pinned")),
    fsp
      .stat(path.join(stateDir, "lock"))
      .then(() => true)
      .catch(() => false)
  ])

  return {
    stateDir,
    installedCommit: installedLines[0] ?? null,
    rejectedCommits,
    pinnedCommits,
    lockActive
  }
}

export async function queryOpenAgentsOsStatus(
  options?: OpenAgentsOsBridgeOptions
): Promise<OpenAgentsOsStatusSnapshot> {
  const env = options?.env ?? process.env
  const timeoutMs = options?.timeoutMs ?? OPENAGENTS_OS_DEFAULT_TIMEOUT_MS
  const detection = await detectOpenAgentsOs(env, options?.paths)

  const signerPromise = detection.sockets.signer.exists && detection.sockets.signer.path
    ? new OpenAgentsOsSignerClient({
        socketPath: detection.sockets.signer.path,
        timeoutMs,
        env
      })
        .status()
        .then((status) => ({ reachable: true, status, error: null as string | null }))
        .catch((err: unknown) => ({
          reachable: false,
          status: null as OpenAgentsOsSignerStatusReply | null,
          error: err instanceof Error ? err.message : String(err)
        }))
    : Promise.resolve({
        reachable: false,
        status: null as OpenAgentsOsSignerStatusReply | null,
        error: null as string | null
      })

  const compositorPromise =
    detection.sockets.compositor.exists && detection.sockets.compositor.path
      ? (async () => {
          const client = new OpenAgentsOsCompositorClient({
            socketPath: detection.sockets.compositor.path!,
            timeoutMs,
            env
          })
          const [info, list] = await Promise.all([client.info(), client.list()])
          return {
            reachable: info.type === "info",
            info,
            windows: list.windows,
            error: info.type === "refused" ? info.code ?? "refused" : (null as string | null)
          }
        })().catch((err: unknown) => ({
          reachable: false,
          info: null as OpenAgentsOsCompositorInfoReply | null,
          windows: [] as ReadonlyArray<OpenAgentsOsCompositorWindowEntry>,
          error: err instanceof Error ? err.message : String(err)
        }))
      : Promise.resolve({
          reachable: false,
          info: null as OpenAgentsOsCompositorInfoReply | null,
          windows: [] as ReadonlyArray<OpenAgentsOsCompositorWindowEntry>,
          error: null as string | null
        })

  const vmmPromise =
    detection.binaries.oaVmm.exists && detection.binaries.oaVmm.path
      ? new OpenAgentsOsVmmClient({
          binaryPath: detection.binaries.oaVmm.path,
          stateDir: options?.vmmStateDir,
          timeoutMs: options?.vmmTimeoutMs ?? timeoutMs,
          env
        })
          .listRuns()
          .then((res) => ({
            available: true,
            runs: res.runs,
            error: res.ok ? (null as string | null) : (res.error ?? "list_runs_failed")
          }))
          .catch((err: unknown) => ({
            available: true,
            runs: [] as ReadonlyArray<OpenAgentsOsVmmRunSummary>,
            error: err instanceof Error ? err.message : String(err)
          }))
      : Promise.resolve({
          available: false,
          runs: [] as ReadonlyArray<OpenAgentsOsVmmRunSummary>,
          error: null as string | null
        })

  const updateStatePromise = readOpenAgentsOsUpdateState({
    stateDir: options?.updateStateDir ?? options?.paths?.updateStateDir,
    env
  })

  const [signerRes, compositorRes, vmmRes, updateState] = await Promise.all([
    signerPromise,
    compositorPromise,
    vmmPromise,
    updateStatePromise
  ])

  return {
    detected: detection.detected,
    checkedAtMs: Date.now(),
    detection,
    signer: {
      reachable: signerRes.reachable,
      socketPath: detection.sockets.signer.path,
      status: signerRes.status,
      error: signerRes.error
    },
    compositor: {
      reachable: compositorRes.reachable,
      socketPath: detection.sockets.compositor.path,
      info: compositorRes.info,
      windows: compositorRes.windows,
      error: compositorRes.error
    },
    vmm: {
      available: vmmRes.available,
      binaryPath: detection.binaries.oaVmm.path,
      runs: vmmRes.runs,
      error: vmmRes.error
    },
    updates: {
      available: detection.binaries.oaUpdate.exists,
      binaryPath: detection.binaries.oaUpdate.path,
      grant: detection.updates,
      state: updateState
    }
  }
}
