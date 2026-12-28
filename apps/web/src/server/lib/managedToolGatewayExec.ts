/**
 * Managed Tool Gateway Isolated Container Dispatch, Mount Hardening & Bounded Caches (`#15124`).
 *
 * Security invariant (`Rev4 R2-1`): ZERO host-OS `child_process` execution. All tenant shell and
 * cron gate commands run strictly inside an attached isolated `WorkerBackend` (`SandboxBridge`
 * container) or an explicitly injected unit-test runner; unattached control planes fail closed (`503`).
 */
import { createHash, createHmac, randomBytes } from "node:crypto"
import path from "node:path"
import type { Context } from "effect"
import type {
  SandboxBridgeError,
  SandboxContainerExecRequest,
  SandboxContainerExecResult,
  WorkerBackend
} from "../SandboxBridge.ts"
import type { Effect } from "effect"

export const MAX_MANAGED_GATEWAY_CACHE_ENTRIES = 512

export function boundedMapSet<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxEntries = MAX_MANAGED_GATEWAY_CACHE_ENTRIES
): void {
  if (map.has(key)) {
    map.delete(key)
  } else if (map.size >= maxEntries) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) {
      map.delete(oldest)
    }
  }
  map.set(key, value)
}

export type IsolatedContainerExecFn = (
  req: SandboxContainerExecRequest
) => Effect.Effect<SandboxContainerExecResult, SandboxBridgeError>

/**
 * Resolves the isolated `SandboxBridge` container execution function when `WorkerBackend` is
 * attached (`mode !== "unattached"`). Returns `undefined` when missing or unattached so callers
 * fail closed (`503`) before billing.
 */
export function resolveIsolatedContainerExec(
  workerBackend: Context.Service.Shape<typeof WorkerBackend> | undefined
): IsolatedContainerExecFn | undefined {
  if (!workerBackend || workerBackend.mode === "unattached") {
    return undefined
  }
  return workerBackend.execContainerCommand ?? workerBackend.direct?.execCommand
}

const FORBIDDEN_NORMALIZED_MOUNT_SEGMENT_RE =
  /(?:^|\/)(?:\.ssh|\.aws|\.kube|\.gnupg|\.netrc|\.npmrc|\.pypirc|\.docker|\.config\/gcloud|\.openagents|openagents|etc\/openagents|library\/application support\/openagents|proc|sys|dev|var\/run\/docker\.sock)(?:\/|$)/i

const FORBIDDEN_HOST_ROOT_RE = /^(?:\/root|\/users|\/home|\/etc|\/private\/etc)(?:\/|$)/i

const normalizeMountCandidate = (
  rawSegment: string
): { readonly ok: true; readonly normalized: string } | { readonly ok: false } => {
  const trimmed = rawSegment.trim()
  if (trimmed.length === 0) return { ok: false }
  let decoded: string
  try {
    decoded = decodeURIComponent(trimmed)
  } catch {
    return { ok: false }
  }
  // Reject double-encoded / residual `%` sequences, home shortcuts, and control characters
  if (
    decoded.includes("%") ||
    decoded.includes("~") ||
    decoded.includes("$HOME") ||
    decoded.includes("\0") ||
    decoded.includes("\r") ||
    decoded.includes("\n")
  ) {
    return { ok: false }
  }
  const forwardSlashed = decoded.replace(/\\+/g, "/").replace(/\/{2,}/g, "/")
  return { ok: true, normalized: path.posix.normalize(forwardSlashed) }
}

/**
 * Splits standard `host:guest[:mode]` bind-mount specs, normalizes `.`/`..`/`//` & percent-encoding,
 * rejects residual `%` double-encoding, and requires EVERY path segment (`host` AND `guest`) to
 * remain strictly inside `/workspace` (`Chal2 P2-F4` + `Rev4 R2-1b`).
 */
export function validateZeroHostCredentialMounts(
  mounts: ReadonlyArray<string> | undefined
): { readonly ok: true } | { readonly ok: false; readonly offendingMount: string } {
  for (const rawMount of mounts ?? []) {
    const clean = rawMount.trim()
    if (clean.length === 0) continue
    if (
      clean.includes("~") ||
      clean.includes("$HOME") ||
      clean.includes("\0") ||
      clean.includes("\r") ||
      clean.includes("\n")
    ) {
      return { ok: false, offendingMount: clean }
    }
    const parts = clean.split(":")
    if (parts.length > 3) {
      return { ok: false, offendingMount: clean }
    }
    if (parts.length === 3) {
      const mode = parts[2]!.trim().toLowerCase()
      if (mode !== "ro" && mode !== "rw") {
        return { ok: false, offendingMount: clean }
      }
    }
    const pathSegments = parts.length >= 2 ? [parts[0]!, parts[1]!] : [parts[0]!]
    for (let idx = 0; idx < pathSegments.length; idx += 1) {
      const seg = pathSegments[idx]!.trim()
      if (seg.length === 0 || seg.startsWith("~")) {
        return { ok: false, offendingMount: clean }
      }
      const parsed = normalizeMountCandidate(seg)
      if (!parsed.ok) {
        return { ok: false, offendingMount: clean }
      }
      const norm = parsed.normalized
      const lower = norm.toLowerCase()
      if (
        norm.includes("..") ||
        FORBIDDEN_NORMALIZED_MOUNT_SEGMENT_RE.test(lower) ||
        FORBIDDEN_HOST_ROOT_RE.test(lower)
      ) {
        return { ok: false, offendingMount: clean }
      }
      // Every mount segment (`host` AND `guest`) must stay strictly inside `/workspace`
      if (norm !== "/workspace" && !norm.startsWith("/workspace/")) {
        return { ok: false, offendingMount: clean }
      }
    }
  }
  return { ok: true }
}

export const synthesizeDeterministicTtsWavBase64 = (text: string, voice: string): string => {
  const digest = createHash("sha256").update(`${voice}:${text}`).digest()
  const sampleCount = 32
  const dataBytes = sampleCount * 2
  const buf = Buffer.alloc(44 + dataBytes)
  buf.write("RIFF", 0, "ascii")
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write("WAVE", 8, "ascii")
  buf.write("fmt ", 12, "ascii")
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(24_000, 24)
  buf.writeUInt32LE(48_000, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write("data", 36, "ascii")
  buf.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < sampleCount; i += 1) {
    buf.writeInt16LE(((digest[i % digest.length]! - 128) * 64) | 0, 44 + i * 2)
  }
  return buf.toString("base64")
}

export const mintSignedVoiceGatewayToken = (accountId: string, secret: string, nowMs: number): string => {
  const payload = Buffer.from(
    JSON.stringify({
      sub: accountId,
      iat: Math.floor(nowMs / 1000),
      exp: Math.floor(nowMs / 1000) + 300,
      nonce: randomBytes(6).toString("hex")
    }),
    "utf8"
  ).toString("base64url")
  const sig = createHmac("sha256", secret).update(`oavoice.v1:${payload}`).digest("base64url")
  return `oavoice1.${payload}.${sig}`
}
