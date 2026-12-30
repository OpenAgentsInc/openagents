/**
 * Tailnet Admission — Zero-Code Same-Owner Tailscale Pairing (ported from `coder-host/src/tailnet.rs`).
 *
 * When a caller connects directly over Tailscale (`100.64.0.0/10` or `fd7a:115c:a1e0::/48`),
 * the host asks the local `tailscale whois --json <ip>` and `tailscale status --json` who owns
 * the caller's Tailscale IP. Only a non-tagged device belonging to the exact same Tailscale user
 * (`UserID` or `LoginName`) is admitted to mint & redeem a single-use session token with ZERO
 * QR code and ZERO 6-character Verify code.
 *
 * Security: `x-psionic-remote-ip` is strictly trusted ONLY when accompanied by a live
 * per-gateway CSPRNG secret registered by `startPairedNetworkGateway` (`pairedGateway.ts`).
 */
import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

const MACOS_TAILSCALE_BIN = "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
const DEFAULT_CMD_TIMEOUT_MS = 3_000

const trustedGatewaySecrets = new Set<string>()

export function registerTrustedGatewaySecret(secret: string): () => void {
  trustedGatewaySecrets.add(secret)
  return () => {
    trustedGatewaySecrets.delete(secret)
  }
}

export function extractTrustedGatewayRemoteIp(
  headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
): string | undefined {
  const secretRaw = headers["x-psionic-gateway-secret"]
  const secret = Array.isArray(secretRaw) ? secretRaw[0] : secretRaw
  if (!secret || !trustedGatewaySecrets.has(secret)) {
    return undefined
  }
  const ipRaw = headers["x-psionic-remote-ip"]
  const ip = (Array.isArray(ipRaw) ? ipRaw[0] : ipRaw)?.trim()
  return ip || undefined
}

export function normalizeRemoteIp(rawIp: string | undefined): string | undefined {
  if (!rawIp) return undefined
  let ip = rawIp.trim()
  if (ip.startsWith("[") && ip.endsWith("]")) {
    ip = ip.slice(1, -1)
  }
  if (ip.toLowerCase().startsWith("::ffff:")) {
    ip = ip.slice(7)
  }
  const zoneIdx = ip.indexOf("%")
  if (zoneIdx >= 0) {
    ip = ip.slice(0, zoneIdx)
  }
  return ip || undefined
}

export function isTailscaleAddress(rawIp: string | undefined): boolean {
  const ip = normalizeRemoteIp(rawIp)
  if (!ip) return false
  if (ip.includes(".")) {
    const parts = ip.split(".")
    if (parts.length !== 4) return false
    const nums = parts.map((p) => (/^\d+$/.test(p) ? Number.parseInt(p, 10) : -1))
    if (nums.some((n) => n < 0 || n > 255)) return false
    return nums[0] === 100 && nums[1]! >= 64 && nums[1]! <= 127
  }
  // Tailscale ULA IPv6 prefix: fd7a:115c:a1e0::/48
  const lower = ip.toLowerCase()
  return lower.startsWith("fd7a:115c:a1e0:")
}

export type TailnetRefusalReason = "not_tailnet" | "not_owner" | "tagged" | "unavailable"

export type TailnetAdmissionDecision =
  | {
      readonly ok: true
      readonly callerIp: string
      readonly userId: string
      readonly loginName?: string | undefined
      readonly nodeName?: string | undefined
    }
  | {
      readonly ok: false
      readonly refused: TailnetRefusalReason
      readonly message: string
    }

export type TailscaleJsonRunner = (
  args: ReadonlyArray<string>,
  timeoutMs: number
) => Promise<Record<string, unknown>>

export interface TailnetVerifierOptions {
  readonly runTailscaleJson?: TailscaleJsonRunner | undefined
  readonly timeoutMs?: number | undefined
}

export function resolveTailscaleBinaryPath(): string {
  if (process.platform === "darwin" && fs.existsSync(MACOS_TAILSCALE_BIN)) {
    return MACOS_TAILSCALE_BIN
  }
  return "tailscale"
}

export const defaultTailscaleJsonRunner: TailscaleJsonRunner = async (args, timeoutMs) => {
  const bin = resolveTailscaleBinaryPath()
  const { stdout } = await execFileAsync(bin, [...args], {
    timeout: timeoutMs,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, TAILSCALE_BE_CLI: "1" }
  })
  return JSON.parse(stdout) as Record<string, unknown>
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function extractUserId(val: unknown): string | undefined {
  if (typeof val === "number" && Number.isFinite(val) && val > 0) return String(Math.trunc(val))
  if (typeof val === "bigint" && val > 0n) return String(val)
  if (typeof val === "string" && val.trim().length > 0 && val.trim() !== "0") return val.trim()
  return undefined
}

function extractNonEmptyString(val: unknown): string | undefined {
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined
}

export function createGatewayInternalSecret(): string {
  return crypto.randomBytes(24).toString("base64url")
}

/**
 * Verifies that `rawCallerIp` is on Tailscale (`100.64.0.0/10` or `fd7a:115c:a1e0::/48`),
 * is NOT a tagged node, and belongs to the exact same Tailscale user account as this host.
 */
export async function verifySameOwnerTailnetPeer(
  rawCallerIp: string | undefined,
  options: TailnetVerifierOptions = {}
): Promise<TailnetAdmissionDecision> {
  const callerIp = normalizeRemoteIp(rawCallerIp)
  if (!callerIp || !isTailscaleAddress(callerIp)) {
    return {
      ok: false,
      refused: "not_tailnet",
      message: "Caller is not connecting from a Tailscale address."
    }
  }

  const runJson = options.runTailscaleJson ?? defaultTailscaleJsonRunner
  const timeoutMs = Math.max(500, Math.min(8_000, options.timeoutMs ?? DEFAULT_CMD_TIMEOUT_MS))

  let statusDoc: Record<string, unknown>
  let whoisDoc: Record<string, unknown>
  try {
    ;[statusDoc, whoisDoc] = await Promise.all([
      runJson(["status", "--json"], timeoutMs),
      runJson(["whois", "--json", callerIp], timeoutMs)
    ])
  } catch {
    return {
      ok: false,
      refused: "unavailable",
      message: "Tailscale identity check is unavailable on this computer."
    }
  }

  const selfNode = asRecord(statusDoc["Self"])
  const selfUserId = extractUserId(selfNode?.["UserID"])
  const selfUserMap = asRecord(statusDoc["User"])
  const selfUserEntry = selfUserId ? asRecord(selfUserMap?.[selfUserId]) : undefined
  const selfLoginName = extractNonEmptyString(selfUserEntry?.["LoginName"])?.toLowerCase()

  if (!selfUserId && !selfLoginName) {
    return {
      ok: false,
      refused: "unavailable",
      message: "Could not determine this computer's Tailscale owner."
    }
  }

  const peerNode = asRecord(whoisDoc["Node"])
  const peerUserProfile = asRecord(whoisDoc["UserProfile"])
  const peerTags = peerNode?.["Tags"]
  if (Array.isArray(peerTags) && peerTags.length > 0) {
    return {
      ok: false,
      refused: "tagged",
      message: "Tagged Tailscale nodes cannot auto-pair."
    }
  }

  const peerUserId = extractUserId(peerNode?.["User"]) ?? extractUserId(peerUserProfile?.["ID"])
  const peerLoginName = extractNonEmptyString(peerUserProfile?.["LoginName"])?.toLowerCase()
  const peerNodeName =
    extractNonEmptyString(peerNode?.["ComputedName"]) ?? extractNonEmptyString(peerNode?.["Name"])

  const idMatches = Boolean(selfUserId && peerUserId && selfUserId === peerUserId)
  const loginMatches = Boolean(selfLoginName && peerLoginName && selfLoginName === peerLoginName)
  if (!idMatches && !loginMatches) {
    return {
      ok: false,
      refused: "not_owner",
      message: "Tailscale device belongs to a different account."
    }
  }

  return {
    ok: true,
    callerIp,
    userId: peerUserId ?? selfUserId ?? "",
    ...(peerLoginName ? { loginName: peerLoginName } : selfLoginName ? { loginName: selfLoginName } : {}),
    ...(peerNodeName ? { nodeName: peerNodeName } : {})
  }
}
