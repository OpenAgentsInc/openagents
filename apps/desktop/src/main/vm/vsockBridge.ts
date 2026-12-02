// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Unprivileged User-Space `vsock` Network Egress Policy & Guest OpenCode Tool Router (#14270).
 *
 * Enforces SSRF/private-LAN egress blocking and configurable domain allowlists/denylists for
 * `gvisor-tap-vsock` host networking, and routes Cowork-mode OpenCode tool calls (`shell`,
 * `read`, `edit`, `write`, `glob`, `grep`) over NDJSON-framed `vsock` streams.
 */
import crypto from "node:crypto"
import net from "node:net"
import path from "node:path"
import type { Duplex } from "node:stream"

export type CoworkRoutedToolName = "shell" | "read" | "edit" | "write" | "glob" | "grep"

export const COWORK_ROUTED_TOOLS: ReadonlySet<string> = new Set<CoworkRoutedToolName>([
  "shell",
  "read",
  "edit",
  "write",
  "glob",
  "grep"
])

export interface VsockEgressPolicy {
  /** Optional explicit domain allowlist (e.g. `["registry.npmjs.org", "*.github.com"]`). Empty/omitted allows public internet except denylist & private/metadata IPs. */
  readonly allowedDomains?: ReadonlyArray<string> | undefined
  /** Explicit domain denylist (always wins over `allowedDomains`). */
  readonly deniedDomains?: ReadonlyArray<string> | undefined
  /** Allow loopback/RFC1918 LAN access only when explicitly enabled (default: `false`). */
  readonly allowPrivateNetwork?: boolean | undefined
}

export interface VsockEgressVerdict {
  readonly allowed: boolean
  readonly reason: string
}

const parseIpv4Octets = (host: string): ReadonlyArray<number> | null => {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null
  const parts = host.split(".").map((p) => Number.parseInt(p, 10))
  return parts.every((n) => Number.isFinite(n) && n >= 0 && n <= 255) ? parts : null
}

const isPrivateOrMetadataHost = (rawHost: string): { readonly blocked: boolean; readonly label: string } => {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "")
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return { blocked: true, label: "loopback_or_mdns_hostname" }
  }
  if (host === "metadata.google.internal" || host === "instance-data") {
    return { blocked: true, label: "cloud_metadata_hostname" }
  }

  const ipv4 = parseIpv4Octets(host)
  if (ipv4) {
    const [a, b] = [ipv4[0]!, ipv4[1]!]
    if (a === 169 && b === 254) {
      return { blocked: true, label: "link_local_or_cloud_metadata_ipv4" }
    }
    if (a === 127 || a === 0) {
      return { blocked: true, label: "loopback_ipv4" }
    }
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
      return { blocked: true, label: "rfc1918_private_ipv4" }
    }
    if (a === 100 && b >= 64 && b <= 127) {
      return { blocked: true, label: "cgnat_tailscale_ipv4" }
    }
    return { blocked: false, label: "" }
  }

  if (net.isIPv6(host)) {
    if (host === "::1" || host === "::" || host === "0:0:0:0:0:0:0:1") {
      return { blocked: true, label: "loopback_ipv6" }
    }
    if (host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
      return { blocked: true, label: "link_local_or_ula_ipv6" }
    }
    if (host.startsWith("::ffff:")) {
      return isPrivateOrMetadataHost(host.slice("::ffff:".length))
    }
  }

  return { blocked: false, label: "" }
}

const matchesDomainRule = (hostLower: string, rawRule: string): boolean => {
  const rule = rawRule.trim().toLowerCase().replace(/\.$/, "")
  if (!rule) return false
  if (rule === "*") return true
  if (rule.startsWith("*.")) {
    const suffix = rule.slice(2)
    return hostLower === suffix || hostLower.endsWith(`.${suffix}`)
  }
  return hostLower === rule
}

export const evaluateVsockEgressHost = (
  rawTargetHost: string,
  policy?: VsockEgressPolicy | undefined
): VsockEgressVerdict => {
  let cleaned = rawTargetHost
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/\/.*$/, "")

  if (cleaned.startsWith("[")) {
    // `[::1]:8080` or `[::1]` -> `::1`
    cleaned = cleaned.replace(/^\[([^\]]+)\](?::\d+)?$/, "$1")
  } else if ((cleaned.match(/:/g)?.length ?? 0) === 1) {
    cleaned = cleaned.replace(/:\d+$/, "")
  }
  cleaned = cleaned.replace(/\.$/, "")

  if (!cleaned) {
    return { allowed: false, reason: "empty_host" }
  }

  // Cloud metadata (`169.254.169.254` / `metadata.google.internal`) is ALWAYS denied even if private LAN is enabled.
  const priv = isPrivateOrMetadataHost(cleaned)
  if (
    priv.blocked &&
    (priv.label.includes("metadata") || !policy?.allowPrivateNetwork)
  ) {
    return { allowed: false, reason: `blocked_${priv.label}` }
  }

  for (const deny of policy?.deniedDomains ?? []) {
    if (matchesDomainRule(cleaned, deny)) {
      return { allowed: false, reason: `matched_denylist:${deny}` }
    }
  }

  const allowlist = (policy?.allowedDomains ?? []).map((d) => d.trim()).filter(Boolean)
  if (allowlist.length > 0) {
    const matched = allowlist.some((rule) => matchesDomainRule(cleaned, rule))
    if (!matched) {
      return { allowed: false, reason: "not_in_allowlist" }
    }
  }

  return { allowed: true, reason: "allowed" }
}

export interface VsockToolRequest {
  readonly id: string
  readonly type: "tool.invoke"
  readonly sessionId: string
  readonly tool: CoworkRoutedToolName
  readonly input: Readonly<Record<string, unknown>>
}

export interface VsockToolResponse {
  readonly id: string
  readonly type: "tool.result"
  readonly ok: boolean
  readonly output?: string | undefined
  readonly exitCode?: number | undefined
  readonly error?: string | undefined
}

export const translateHostPathToGuestMount = (
  rawPath: string,
  hostWorkspaceRoot: string,
  guestMountRoot = "/workspace"
): string => {
  const absHostRoot = path.resolve(hostWorkspaceRoot)
  const absCandidate = path.isAbsolute(rawPath)
    ? path.resolve(rawPath)
    : path.resolve(absHostRoot, rawPath)
  const rel = path.relative(absHostRoot, absCandidate).replace(/\\/g, "/")
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(
      `Refused: Cowork guest tool path "${rawPath}" escapes mounted workspace "${absHostRoot}".`
    )
  }
  return rel.length === 0 ? guestMountRoot : path.posix.join(guestMountRoot, rel)
}

/**
 * Host-side NDJSON `vsock` client multiplexing Cowork tool calls to the Linux micro-VM guest agent.
 */
export class VsockGuestToolRouter {
  private readonly stream: Duplex
  private readonly hostWorkspaceRoot: string
  private readonly guestMountRoot: string
  private readonly defaultTimeoutMs: number
  private readonly pending = new Map<
    string,
    {
      readonly resolve: (res: VsockToolResponse) => void
      readonly reject: (err: Error) => void
      readonly timer: ReturnType<typeof setTimeout>
    }
  >()
  private readBuffer = ""
  private closed = false

  constructor(options: {
    readonly stream: Duplex
    readonly hostWorkspaceRoot: string
    readonly guestMountRoot?: string | undefined
    readonly defaultTimeoutMs?: number | undefined
  }) {
    this.stream = options.stream
    this.hostWorkspaceRoot = path.resolve(options.hostWorkspaceRoot)
    this.guestMountRoot = options.guestMountRoot ?? "/workspace"
    this.defaultTimeoutMs = Math.max(250, options.defaultTimeoutMs ?? 60_000)

    this.stream.on("data", (chunk: Buffer | string) => {
      this.onData(typeof chunk === "string" ? chunk : chunk.toString("utf8"))
    })
    const onStreamEnd = (err?: Error): void => {
      if (this.closed) return
      this.closed = true
      const reason = err ?? new Error("Cowork vsock guest stream closed unexpectedly.")
      for (const [, entry] of this.pending.entries()) {
        clearTimeout(entry.timer)
        entry.reject(reason)
      }
      this.pending.clear()
    }
    this.stream.on("error", (err) => onStreamEnd(err))
    this.stream.on("close", () => onStreamEnd())
  }

  private onData(chunk: string): void {
    this.readBuffer += chunk
    let nlIdx = this.readBuffer.indexOf("\n")
    while (nlIdx >= 0) {
      const line = this.readBuffer.slice(0, nlIdx).trim()
      this.readBuffer = this.readBuffer.slice(nlIdx + 1)
      if (line.length > 0) {
        try {
          const parsed = JSON.parse(line) as VsockToolResponse
          if (parsed && parsed.type === "tool.result" && typeof parsed.id === "string") {
            const waiter = this.pending.get(parsed.id)
            if (waiter) {
              this.pending.delete(parsed.id)
              clearTimeout(waiter.timer)
              waiter.resolve(parsed)
            }
          }
        } catch {
          // ignore malformed guest frame
        }
      }
      nlIdx = this.readBuffer.indexOf("\n")
    }
  }

  private normalizeInputForGuest(
    tool: CoworkRoutedToolName,
    rawInput: Readonly<Record<string, unknown>>
  ): Record<string, unknown> {
    const cloned: Record<string, unknown> = { ...rawInput }
    if (tool === "read" || tool === "edit" || tool === "write" || tool === "glob" || tool === "grep") {
      const pathKey =
        typeof cloned["path"] === "string"
          ? "path"
          : typeof cloned["filePath"] === "string"
            ? "filePath"
            : typeof cloned["file_path"] === "string"
              ? "file_path"
              : null
      if (pathKey) {
        cloned[pathKey] = translateHostPathToGuestMount(
          String(cloned[pathKey]),
          this.hostWorkspaceRoot,
          this.guestMountRoot
        )
      } else if (tool === "glob" || tool === "grep") {
        cloned["path"] = this.guestMountRoot
      }
    } else if (tool === "shell") {
      const wdKey =
        typeof cloned["workdir"] === "string"
          ? "workdir"
          : typeof cloned["cwd"] === "string"
            ? "cwd"
            : null
      cloned[wdKey ?? "cwd"] = wdKey
        ? translateHostPathToGuestMount(
            String(cloned[wdKey]),
            this.hostWorkspaceRoot,
            this.guestMountRoot
          )
        : this.guestMountRoot
    }
    return cloned
  }

  async invokeTool(params: {
    readonly sessionId: string
    readonly tool: CoworkRoutedToolName
    readonly input: Readonly<Record<string, unknown>>
    readonly timeoutMs?: number | undefined
  }): Promise<VsockToolResponse> {
    if (this.closed) {
      throw new Error("Cowork vsock guest router is closed.")
    }
    const normalizedInput = this.normalizeInputForGuest(params.tool, params.input)
    const id = `vsock_${crypto.randomBytes(6).toString("hex")}`
    const req: VsockToolRequest = {
      id,
      type: "tool.invoke",
      sessionId: params.sessionId,
      tool: params.tool,
      input: normalizedInput
    }
    const timeoutMs = Math.max(100, params.timeoutMs ?? this.defaultTimeoutMs)

    return await new Promise<VsockToolResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Cowork vsock tool "${params.tool}" timed out after ${timeoutMs} ms.`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.stream.write(`${JSON.stringify(req)}\n`, (err) => {
        if (err) {
          this.pending.delete(id)
          clearTimeout(timer)
          reject(err)
        }
      })
    })
  }

  dispose(): void {
    this.closed = true
    for (const [, entry] of this.pending.entries()) {
      clearTimeout(entry.timer)
      entry.reject(new Error("Cowork vsock guest router disposed."))
    }
    this.pending.clear()
    this.stream.destroy()
  }
}
