/**
 * Managed Tool Gateway Execution, Mount Hardening, Bounded Caches & Real Cron Gate Runner (`#15124`).
 */
import { execFile } from "node:child_process"
import { createHash, createHmac, randomBytes } from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { Effect } from "effect"

export const MAX_MANAGED_GATEWAY_CACHE_ENTRIES = 512

export function boundedMapSet<K, V>(map: Map<K, V>, key: K, value: V, maxEntries = MAX_MANAGED_GATEWAY_CACHE_ENTRIES): void {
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

const FORBIDDEN_NORMALIZED_MOUNT_SEGMENT_RE =
  /(?:^|\/)(?:\.ssh|\.aws|\.kube|\.gnupg|\.netrc|\.npmrc|\.pypirc|\.docker|\.config\/gcloud|\.openagents|openagents|etc\/openagents|library\/application support\/openagents|proc|sys|dev|var\/run\/docker\.sock)(?:\/|$)/i

const FORBIDDEN_HOST_ROOT_RE = /^(?:\/root|\/users|\/home|\/etc|\/private\/etc)(?:\/|$)/i

const normalizeMountCandidate = (rawSegment: string): string => {
  let decoded = rawSegment.trim()
  try {
    decoded = decodeURIComponent(decoded)
  } catch (err) {
    recordNonFatalError("managedToolGatewayExec", err, "decodeURIComponent")
  }
  const forwardSlashed = decoded.replace(/\\+/g, "/").replace(/\/{2,}/g, "/")
  return path.posix.normalize(forwardSlashed)
}

/**
 * Splits standard `host:guest[:mode]` bind-mount specs, normalizes `.`/`..`/`//` & percent-encoding,
 * and rejects all host credential trees, `.openagents` vaults/dirs, `/etc/openagents`, `~`, and
 * non-`/workspace` guest targets (`Chal2 P2-F4`).
 */
export function validateZeroHostCredentialMounts(
  mounts: ReadonlyArray<string> | undefined
): { readonly ok: true } | { readonly ok: false; readonly offendingMount: string } {
  for (const rawMount of mounts ?? []) {
    const clean = rawMount.trim()
    if (clean.length === 0) continue
    if (clean.includes("~") || clean.includes("$HOME") || clean.includes("\0") || clean.includes("\r") || clean.includes("\n")) {
      return { ok: false, offendingMount: clean }
    }
    const parts = clean.split(":")
    // Check every colon-separated path segment (`host` and optional `guest`)
    const pathSegments = parts.length >= 2 ? [parts[0]!, parts[1]!] : [parts[0]!]
    for (let idx = 0; idx < pathSegments.length; idx += 1) {
      const seg = pathSegments[idx]!.trim()
      if (seg.length === 0 || seg.startsWith("~")) {
        return { ok: false, offendingMount: clean }
      }
      const norm = normalizeMountCandidate(seg)
      const lower = norm.toLowerCase()
      if (
        norm.includes("..") ||
        FORBIDDEN_NORMALIZED_MOUNT_SEGMENT_RE.test(lower) ||
        FORBIDDEN_HOST_ROOT_RE.test(lower)
      ) {
        return { ok: false, offendingMount: clean }
      }
      // Every mount target (single virtual path or `:guest` target) must stay inside `/workspace`
      if (idx === pathSegments.length - 1 && norm !== "/workspace" && !norm.startsWith("/workspace/")) {
        return { ok: false, offendingMount: clean }
      }
    }
  }
  return { ok: true }
}

const sandboxRootBySession = new Map<string, string>()

const resolveSessionTempWorkspaceDir = async (
  sessionId: string,
  virtualCwd: string
): Promise<{ readonly rootDir: string; readonly targetDir: string }> => {
  let rootDir = sandboxRootBySession.get(sessionId)
  if (!rootDir) {
    const safeSlug = sessionId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48)
    rootDir = path.join(os.tmpdir(), "oa-mgw-sbx", `${safeSlug}_${randomBytes(4).toString("hex")}`)
    boundedMapSet(sandboxRootBySession, sessionId, rootDir, 256)
  }
  const relFromWorkspace =
    virtualCwd === "/workspace"
      ? ""
      : virtualCwd.startsWith("/workspace/")
        ? virtualCwd.slice("/workspace/".length)
        : ""
  const targetDir = path.resolve(rootDir, relFromWorkspace)
  if (targetDir !== rootDir && !targetDir.startsWith(`${rootDir}${path.sep}`)) {
    throw new Error("Sandbox CWD escaped virtual /workspace root")
  }
  await fs.mkdir(targetDir, { recursive: true, mode: 0o700 })
  return { rootDir, targetDir }
}

export const cleanupSessionTempWorkspace = (sessionId: string): Effect.Effect<void> =>
  Effect.promise(async () => {
    const rootDir = sandboxRootBySession.get(sessionId)
    sandboxRootBySession.delete(sessionId)
    if (rootDir) {
      await fs.rm(rootDir, { recursive: true, force: true }).catch((err) => {
        recordNonFatalError("managedToolGatewayExec", err, "cleanupSessionTempWorkspace")
      })
    }
  })

export const executeConfinedShellCommand = (input: {
  readonly sessionId: string
  readonly command: string
  readonly virtualCwd: string
  readonly sanitizedEnv: Readonly<Record<string, string>>
  readonly timeoutMs?: number | undefined
}): Effect.Effect<{
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly nextVirtualCwd: string
}> =>
  Effect.gen(function* () {
    const { rootDir, targetDir } = yield* Effect.promise(async () => {
      const resolved = await resolveSessionTempWorkspaceDir(input.sessionId, input.virtualCwd)
      const cdMatch = /^(?:.*\s*(?:&&|;)\s*)?cd\s+([^\s;&|]+)\s*$/.exec(input.command.trim())
      if (cdMatch?.[1] && !cdMatch[1].startsWith("/") && !cdMatch[1].includes("..")) {
        const candidate = path.resolve(resolved.targetDir, cdMatch[1].replace(/^['"]|['"]$/g, ""))
        if (candidate.startsWith(`${resolved.rootDir}${path.sep}`)) {
          await fs.mkdir(candidate, { recursive: true, mode: 0o700 }).catch((err) => {
            recordNonFatalError("managedToolGatewayExec", err, "mkdirCdTarget")
          })
        }
      }
      return resolved
    })
    const cwdMarker = `__OA_CWD_${randomBytes(6).toString("hex")}__`
    const wrappedScript = `${input.command}\n__oa_ec=$?\nprintf "\\n${cwdMarker}:%s\\n" "$(pwd -P)"\nexit $__oa_ec`
    return yield* Effect.callback<{
      readonly exitCode: number
      readonly stdout: string
      readonly stderr: string
      readonly nextVirtualCwd: string
    }>((resume) => {
      const child = execFile(
        "/bin/sh",
        ["-c", wrappedScript],
        {
          cwd: targetDir,
          timeout: input.timeoutMs ?? 8_000,
          maxBuffer: 512 * 1024,
          env: {
            PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin",
            HOME: rootDir,
            TMPDIR: rootDir,
            LANG: "C.UTF-8",
            ...input.sanitizedEnv
          }
        },
        (err, rawStdout, rawStderr) => {
          void fs
            .realpath(rootDir)
            .catch(() => rootDir)
            .then((realRoot) => {
              let stdoutStr = String(rawStdout ?? "")
              let nextVirtualCwd = input.virtualCwd
              const markerRe = new RegExp(`\\n?${cwdMarker}:([^\\n]+)\\n?$`)
              const m = markerRe.exec(stdoutStr)
              if (m?.[1]) {
                stdoutStr = stdoutStr.slice(0, m.index)
                const observed = m[1].trim()
                if (observed === realRoot || observed === rootDir) {
                  nextVirtualCwd = "/workspace"
                } else if (observed.startsWith(`${realRoot}${path.sep}`)) {
                  nextVirtualCwd = `/workspace/${observed.slice(realRoot.length + 1).split(path.sep).join("/")}`
                } else if (observed.startsWith(`${rootDir}${path.sep}`)) {
                  nextVirtualCwd = `/workspace/${observed.slice(rootDir.length + 1).split(path.sep).join("/")}`
                }
              }
              stdoutStr = stdoutStr.split(realRoot).join("/workspace").split(rootDir).join("/workspace")
              const stderrStr = String(rawStderr ?? "")
                .split(realRoot)
                .join("/workspace")
                .split(rootDir)
                .join("/workspace")
              const exitCode =
                err === null
                  ? 0
                  : typeof (err as { readonly code?: unknown }).code === "number"
                    ? ((err as { readonly code: number }).code || 1)
                    : 1
              resume(
                Effect.succeed({
                  exitCode,
                  stdout: stdoutStr,
                  stderr: stderrStr,
                  nextVirtualCwd
                })
              )
            })
        }
      )
      return Effect.sync(() => {
        child.kill("SIGKILL")
      })
    })
  })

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
    JSON.stringify({ sub: accountId, iat: Math.floor(nowMs / 1000), exp: Math.floor(nowMs / 1000) + 300, nonce: randomBytes(6).toString("hex") }),
    "utf8"
  ).toString("base64url")
  const sig = createHmac("sha256", secret).update(`oavoice.v1:${payload}`).digest("base64url")
  return `oavoice1.${payload}.${sig}`
}
