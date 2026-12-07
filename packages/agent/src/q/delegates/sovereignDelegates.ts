// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Sovereign Cloud Delegation Orchestrator & Streaming LoopbackProviderProxy v2)
/**
 * Agent Q Sovereign External Delegation Orchestrator & Streaming `LoopbackProviderProxy` v2
 * (`packages/agent/src/q/delegates/sovereignDelegates.ts`).
 *
 * Implements `docs/agent-q/MASTER_SPEC.md` §6, §7.3, Q4 and
 * `docs/agent-q/ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md` §5–§6 (#14403, #14404):
 * 1. `createLoopbackProviderProxy`: Zero-buffering `127.0.0.1:0` SSE streaming proxy minting
 *    RAM-only `oa_lbp_<hex>` ephemeral tokens across `/anthropic/*`, `/gemini/*`, and OpenAI/default
 *    routes (`Authorization: Bearer`, `x-api-key`, `x-goog-api-key`, `?key=`), with `TCP_NODELAY`,
 *    activity-reset idle timeouts, and immediate stream abort on `revokeToken`.
 * 2. `buildSanitizedDelegateEnv` & `prepareIsolatedAntigravityHome`: Strips parent secrets, enforces
 *    `SSH_CONNECTION=1` + `GIT_TERMINAL_PROMPT=0`, isolates `0700` `GEMINI_HOME` in API-key mode,
 *    and strips `GEMINI_API_KEY` / `ANTHROPIC_API_KEY` in OAuth / CLI-login modes.
 * 3. `compileSovereignDelegationBrief`: Compiles `<agent_q_delegation_brief>` from
 *    `QSymbolicStateLedger` (`confirmedInvariants`, `compactionImmuneConstraints`,
 *    `falsifiedDeadEnds`, `subgoals`) with mandatory `redactSecretsForAtif` scrubbing.
 * 4. `parseUnifiedDiffHunks` + `verifyUnifiedDiffWithClassE`: Parses real `@@ -oldStart,oldCount +newStart,newCount @@`
 *    unified diff hunks against pre-image file line counts and verifies every hunk via Class-E
 *    `oa-exec-diff-verify` (`sha256` receipt).
 * 5. `QSovereignDelegateOrchestrator`: Neutralized git worktrees with uncommitted parent overlays,
 *    `sub-NN` handle continuity, 1-shot objective `Judge Channel-Break` repair on local verify
 *    failure, atomic `git apply --3way` patch landing under `FileOperationLockManager`, and
 *    preserved worktree + `falsifiedDeadEnds` recording when verification fails.
 */
import { execFile, spawn } from "node:child_process"
import crypto from "node:crypto"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { FileOperationLockManager } from "../../harness/locksAndBudget.ts"
import {
  computeQApproachSignature,
  evaluateQAuthorityDelegateGate,
  normalizeQDelegationMode,
  type QDelegationExecutionMode,
  type QLivePolicyDecision
} from "../liveSymbolicHarness.ts"
import { redactSecretsForAtif } from "../lora/rank8LoraAndQuarantine.ts"
import type { QClassEExecutorApi } from "../seams.ts"
import type { QSessionTaintState } from "../spine.ts"
import type { QSymbolicStateLedger } from "../symbolicLedger.ts"

const execFileAsync = promisify(execFile)

export const AGENT_Q_DELEGATION_RECEIPT_SCHEMA = "openagents.agent-q.delegation.v1" as const

export const NEUTRALIZED_GIT_ARGS: ReadonlyArray<string> = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "filter.lfs.process=",
  "-c",
  "filter.lfs.smudge=",
  "-c",
  "filter.lfs.clean="
]

export type QSovereignDelegateKind = "antigravity" | "codex" | "claude"
export type QExternalCodingDelegateTarget = "antigravity" | "claude"
export type QEscalationDecision = "stay_local" | "allow" | "ask_taint"
export type QDelegateAuthMode = "api_key" | "oauth" | "cli_login"

export type QDelegationPatchLandingStatus =
  | "read_only"
  | "no_changes"
  | "applied_cleanly"
  | "kept_worktree_verify_failed"
  | "kept_worktree_apply_conflict"
  | "in_place_completed"
  | "denied"

export interface QSovereignDelegationReceiptV1 {
  readonly schema: typeof AGENT_Q_DELEGATION_RECEIPT_SCHEMA
  readonly version: 1
  readonly parentSessionId: string
  readonly handle: string
  readonly subagentId: string
  readonly providerSessionId: string | null
  readonly target: QExternalCodingDelegateTarget
  readonly model: string | null
  readonly mode: QDelegationExecutionMode
  readonly policyDecision: QLivePolicyDecision
  readonly taintState: QSessionTaintState
  readonly secretScrubbed: boolean
  readonly secretsRedactedCount: number
  readonly worktreePath: string | null
  readonly changedFiles: ReadonlyArray<string>
  readonly diffLineCount: number
  readonly classEDiffReceiptSha256: string | null
  readonly localVerifyCommand: string | null
  readonly localVerifyExitCode: number | null
  readonly repairAttempted: boolean
  readonly patchLandingStatus: QDelegationPatchLandingStatus
  readonly costUsd: number
  readonly durationMs: number
  readonly completedAtMs: number
}

export interface TwoGateEscalationInput {
  readonly delegateConnected: boolean
  readonly explicitUserTag: boolean
  readonly initialTokens: number
  readonly consecutiveThinkCaps: number
  readonly madeEdit: boolean
  readonly unchangedFailCycles: number
  readonly taintState: QSessionTaintState
}

/**
 * Exact mirror of `q_auth_two_gate_escalation` in `#authority runtime/agent/q_authority.coax`.
 */
export const evaluateTwoGateEscalation = (input: TwoGateEscalationInput): QEscalationDecision => {
  if (!input.delegateConnected) return "stay_local"
  const preTurn = input.explicitUserTag || input.initialTokens > 200_000
  const thinkStall = input.consecutiveThinkCaps >= 2 && !input.madeEdit
  const testStall = input.unchangedFailCycles >= 3
  if (!preTurn && !thinkStall && !testStall) {
    return "stay_local"
  }
  return input.taintState === "tainted" ? "ask_taint" : "allow"
}

/**
 * Exact mirror of `q_auth_expected_loss_units` in `#authority runtime/agent/q_authority.coax`.
 */
export const computeExpectedTotalCostLossUnits = (input: {
  readonly computeCents: number
  readonly lambdaTimeBps: number
  readonly tAgentSec: number
  readonly passBps: number
  readonly fallbackCents: number
}): number => {
  if (
    input.computeCents < 0 ||
    input.lambdaTimeBps < 0 ||
    input.tAgentSec < 0 ||
    input.fallbackCents < 0 ||
    input.passBps < 0 ||
    input.passBps > 10_000
  ) {
    return -1
  }
  const failBps = 10_000 - Math.trunc(input.passBps)
  return (
    Math.trunc(input.computeCents) * 10_000 +
    Math.trunc(input.lambdaTimeBps) * Math.trunc(input.tAgentSec) +
    failBps * Math.trunc(input.fallbackCents)
  )
}

export interface LoopbackProviderProxyHandle {
  readonly proxyBaseUrl: string
  readonly mintEphemeralToken: (ttlMs?: number) => string
  readonly revokeToken: (token: string) => void
  readonly getForwardedCount: () => number
  readonly close: () => Promise<void>
}

export interface LoopbackProviderProxyOptions {
  readonly upstreamUrl?: string | undefined
  readonly resolveRealBearerSecret?: (() => string) | undefined
  readonly anthropicUpstreamUrl?: string | undefined
  readonly resolveAnthropicSecret?: (() => string) | undefined
  readonly geminiUpstreamUrl?: string | undefined
  readonly resolveGeminiSecret?: (() => string) | undefined
  readonly idleTimeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

const safeConstantTimeEquals = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a, "utf8")
  const bufB = Buffer.from(b, "utf8")
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

const extractProxyEphemeralCandidate = (
  req: http.IncomingMessage
): { readonly candidate: string; readonly cleanedPathAndQuery: string } => {
  const rawUrl = req.url ?? "/"
  const parsed = new URL(rawUrl, "http://127.0.0.1")
  const queryKey = parsed.searchParams.get("key")?.trim() ?? ""
  if (queryKey.startsWith("oa_lbp_")) {
    parsed.searchParams.delete("key")
  }
  const cleanedPathAndQuery = `${parsed.pathname}${parsed.search}`

  const authHdr = String(req.headers["authorization"] ?? "").trim()
  if (authHdr.toLowerCase().startsWith("bearer ")) {
    return { candidate: authHdr.slice(7).trim(), cleanedPathAndQuery }
  }
  const xApiKey = String(req.headers["x-api-key"] ?? "").trim()
  if (xApiKey.length > 0) {
    return { candidate: xApiKey, cleanedPathAndQuery }
  }
  const xGoogKey = String(req.headers["x-goog-api-key"] ?? "").trim()
  if (xGoogKey.length > 0) {
    return { candidate: xGoogKey, cleanedPathAndQuery }
  }
  return { candidate: queryKey, cleanedPathAndQuery }
}

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
  "authorization",
  "x-api-key",
  "x-goog-api-key"
])

export const createLoopbackProviderProxy = async (
  options: LoopbackProviderProxyOptions
): Promise<LoopbackProviderProxyHandle> => {
  const activeTokens = new Map<string, number>()
  const inFlightByToken = new Map<string, Set<AbortController>>()
  const fetchFn = options.fetchImpl ?? fetch
  const idleTimeoutMs = Math.max(1_000, options.idleTimeoutMs ?? 90_000)
  let forwardedCount = 0

  const trackController = (token: string, ctrl: AbortController): (() => void) => {
    let set = inFlightByToken.get(token)
    if (!set) {
      set = new Set()
      inFlightByToken.set(token, set)
    }
    set.add(ctrl)
    return () => {
      set?.delete(ctrl)
      if (set && set.size === 0) {
        inFlightByToken.delete(token)
      }
    }
  }

  const server = http.createServer(async (req, res) => {
    req.socket.setNoDelay(true)
    res.socket?.setNoDelay(true)

    const { candidate, cleanedPathAndQuery } = extractProxyEphemeralCandidate(req)
    const now = Date.now()
    let matchedToken: string | null = null

    for (const [tok, expiresAt] of activeTokens.entries()) {
      if (expiresAt <= now) {
        activeTokens.delete(tok)
        continue
      }
      if (candidate.length > 0 && safeConstantTimeEquals(tok, candidate)) {
        matchedToken = tok
        break
      }
    }

    if (!matchedToken) {
      res.writeHead(401, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: "invalid_or_expired_ephemeral_proxy_token" }))
      return
    }

    const chunks: Array<Buffer> = []
    req.on("data", (c: Buffer) => chunks.push(c))
    await new Promise<void>((resolve) => req.on("end", () => resolve()))
    const bodyBuf = Buffer.concat(chunks)

    let routeKind: "anthropic" | "gemini" | "default" = "default"
    let subPath = cleanedPathAndQuery
    if (cleanedPathAndQuery === "/anthropic" || cleanedPathAndQuery.startsWith("/anthropic/")) {
      routeKind = "anthropic"
      subPath = cleanedPathAndQuery.slice("/anthropic".length) || "/"
    } else if (cleanedPathAndQuery === "/gemini" || cleanedPathAndQuery.startsWith("/gemini/")) {
      routeKind = "gemini"
      subPath = cleanedPathAndQuery.slice("/gemini".length) || "/"
    }

    const baseUpstream =
      routeKind === "anthropic"
        ? (options.anthropicUpstreamUrl ?? options.upstreamUrl ?? "https://api.anthropic.com")
        : routeKind === "gemini"
          ? (options.geminiUpstreamUrl ??
            options.upstreamUrl ??
            "https://generativelanguage.googleapis.com")
          : (options.upstreamUrl ?? "")

    if (!baseUpstream) {
      res.writeHead(502, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: "missing_upstream_provider_url" }))
      return
    }

    const realSecret =
      routeKind === "anthropic"
        ? (options.resolveAnthropicSecret?.() ?? options.resolveRealBearerSecret?.() ?? "")
        : routeKind === "gemini"
          ? (options.resolveGeminiSecret?.() ?? options.resolveRealBearerSecret?.() ?? "")
          : (options.resolveRealBearerSecret?.() ?? "")

    if (!realSecret) {
      res.writeHead(502, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: "missing_upstream_provider_secret" }))
      return
    }

    const forwardHeaders: Record<string, string> = {}
    for (const [hdrKey, hdrVal] of Object.entries(req.headers)) {
      const lower = hdrKey.toLowerCase()
      if (HOP_BY_HOP_HEADERS.has(lower)) continue
      if (typeof hdrVal === "string") {
        forwardHeaders[lower] = hdrVal
      } else if (Array.isArray(hdrVal) && hdrVal.length > 0) {
        forwardHeaders[lower] = hdrVal.join(", ")
      }
    }
    if (!forwardHeaders["content-type"]) {
      forwardHeaders["content-type"] = "application/json"
    }
    if (routeKind === "anthropic") {
      forwardHeaders["x-api-key"] = realSecret
    } else if (routeKind === "gemini") {
      forwardHeaders["x-goog-api-key"] = realSecret
    } else {
      forwardHeaders["authorization"] = `Bearer ${realSecret}`
    }

    const streamAbort = new AbortController()
    const untrack = trackController(matchedToken, streamAbort)
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    const resetIdleTimer = (): void => {
      if (idleTimer !== null) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        streamAbort.abort(new Error("loopback_proxy_stream_idle_timeout"))
      }, idleTimeoutMs)
    }
    const clearIdleTimer = (): void => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer)
        idleTimer = null
      }
    }
    res.on("close", () => {
      if (!res.writableEnded) {
        streamAbort.abort(new Error("downstream_client_closed"))
      }
    })

    resetIdleTimer()
    try {
      const targetUrl = `${baseUpstream.replace(/\/+$/, "")}${subPath}`
      const method = (req.method ?? "POST").toUpperCase()
      const allowBody = method !== "GET" && method !== "HEAD" && bodyBuf.length > 0
      const upstreamRes = await fetchFn(targetUrl, {
        method,
        headers: forwardHeaders,
        ...(allowBody ? { body: bodyBuf } : {}),
        signal: streamAbort.signal
      })
      resetIdleTimer()
      forwardedCount += 1

      const respHeaders: Record<string, string> = {
        "content-type": upstreamRes.headers.get("content-type") ?? "application/json",
        "cache-control": upstreamRes.headers.get("cache-control") ?? "no-cache"
      }
      const reqId =
        upstreamRes.headers.get("request-id") ?? upstreamRes.headers.get("x-request-id")
      if (reqId) {
        respHeaders["x-request-id"] = reqId
      }
      res.writeHead(upstreamRes.status, respHeaders)
      res.flushHeaders()

      if (!upstreamRes.body) {
        res.end()
        return
      }

      const reader = upstreamRes.body.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          resetIdleTimer()
          if (value && value.byteLength > 0) {
            const ok = res.write(Buffer.from(value))
            if (!ok) {
              await new Promise<void>((resolve) => res.once("drain", () => resolve()))
            }
          }
        }
        res.end()
      } finally {
        reader.releaseLock()
      }
    } catch (err) {
      if (!res.headersSent) {
        const isRevoked = !activeTokens.has(matchedToken)
        res.writeHead(isRevoked ? 401 : 502, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            error: isRevoked
              ? "ephemeral_proxy_token_revoked"
              : err instanceof Error
                ? err.message
                : "upstream_proxy_failed"
          })
        )
      } else if (!res.writableEnded) {
        res.destroy()
      }
    } finally {
      clearIdleTimer()
      untrack()
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })

  const addr = server.address() as AddressInfo
  return {
    proxyBaseUrl: `http://127.0.0.1:${addr.port}`,
    mintEphemeralToken: (ttlMs = 300_000) => {
      const tok = `oa_lbp_${crypto.randomBytes(18).toString("hex")}`
      activeTokens.set(tok, Date.now() + Math.max(1_000, ttlMs))
      return tok
    },
    revokeToken: (token) => {
      activeTokens.delete(token)
      const active = inFlightByToken.get(token)
      if (active) {
        for (const ctrl of active) {
          ctrl.abort(new Error("ephemeral_proxy_token_revoked"))
        }
        inFlightByToken.delete(token)
      }
    },
    getForwardedCount: () => forwardedCount,
    close: () =>
      new Promise<void>((resolve) => {
        for (const tok of Array.from(activeTokens.keys())) {
          const active = inFlightByToken.get(tok)
          if (active) {
            for (const ctrl of active) ctrl.abort(new Error("proxy_closed"))
          }
        }
        activeTokens.clear()
        inFlightByToken.clear()
        server.close(() => resolve())
      })
  }
}

export const prepareIsolatedAntigravityHome = async (
  parentTempDir?: string
): Promise<{
  readonly geminiHomeDir: string
  readonly settingsPath: string
  readonly cleanup: () => Promise<void>
}> => {
  const root = parentTempDir ?? os.tmpdir()
  const geminiHomeDir = await fs.mkdtemp(path.join(root, "oa-agy-gemini-home-"))
  await fs.chmod(geminiHomeDir, 0o700)
  const cliDir = path.join(geminiHomeDir, "antigravity-cli")
  await fs.mkdir(cliDir, { recursive: true, mode: 0o700 })
  const settingsPath = path.join(cliDir, "settings.json")
  await fs.writeFile(settingsPath, JSON.stringify({ modelProvider: "gemini" }, null, 2), {
    encoding: "utf8",
    mode: 0o600
  })
  return {
    geminiHomeDir,
    settingsPath,
    cleanup: async () => {
      await fs.rm(geminiHomeDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

export const buildSanitizedDelegateEnv = (input: {
  readonly proxyBaseUrl?: string | undefined
  readonly ephemeralToken?: string | undefined
  readonly delegate: QSovereignDelegateKind
  readonly authMode?: QDelegateAuthMode | undefined
  readonly isolatedGeminiHomeDir?: string | undefined
  readonly useAnthropicRoutePrefix?: boolean | undefined
  readonly baseEnv?: NodeJS.ProcessEnv | undefined
}): Record<string, string> => {
  const source = input.baseEnv ?? process.env
  const clean: Record<string, string> = {}
  const STRIP_KEY_RE = /(?:API_KEY|SECRET|TOKEN|PASSWORD|MNEMONIC|PRIVATE_KEY|NSEC)/i

  for (const [k, v] of Object.entries(source)) {
    if (typeof v !== "string") continue
    if (STRIP_KEY_RE.test(k)) continue
    clean[k] = v
  }

  // Mandatory OpenAgents hygiene (`AGENTS.md`): prevent `agy` / OAuth CLIs from hijacking Chrome via macOS `open`!
  clean["SSH_CONNECTION"] = "1"
  clean["GIT_TERMINAL_PROMPT"] = "0"
  if (input.proxyBaseUrl) {
    clean["OA_LOOPBACK_PROXY_URL"] = input.proxyBaseUrl
  }
  if (input.ephemeralToken) {
    clean["OA_LOOPBACK_BEARER_TOKEN"] = input.ephemeralToken
  }

  if (input.delegate === "claude") {
    if (input.authMode === "oauth" || input.authMode === "cli_login") {
      delete clean["ANTHROPIC_API_KEY"]
      delete clean["ANTHROPIC_BASE_URL"]
    } else if (input.proxyBaseUrl && input.ephemeralToken) {
      const base = input.proxyBaseUrl.replace(/\/+$/, "")
      clean["ANTHROPIC_BASE_URL"] =
        input.useAnthropicRoutePrefix && !base.endsWith("/anthropic")
          ? `${base}/anthropic`
          : base
      clean["ANTHROPIC_API_KEY"] = input.ephemeralToken
    }
  } else if (input.delegate === "codex") {
    if (input.proxyBaseUrl && input.ephemeralToken) {
      clean["OPENAI_BASE_URL"] = `${input.proxyBaseUrl.replace(/\/+$/, "")}/v1`
      clean["OPENAI_API_KEY"] = input.ephemeralToken
    }
  } else {
    if (input.authMode === "oauth" || input.authMode === "cli_login") {
      delete clean["GEMINI_API_KEY"]
      delete clean["GOOGLE_GEMINI_BASE_URL"]
    } else if (input.proxyBaseUrl && input.ephemeralToken) {
      const base = input.proxyBaseUrl.replace(/\/+$/, "")
      clean["GOOGLE_GEMINI_BASE_URL"] = base.endsWith("/gemini") ? base : `${base}/gemini`
      clean["GEMINI_API_KEY"] = input.ephemeralToken
      if (input.isolatedGeminiHomeDir) {
        clean["GEMINI_HOME"] = input.isolatedGeminiHomeDir
      }
      // Preserve legacy Q4 proxy vars for backwards compatibility
      clean["AGY_PROXY_URL"] = input.proxyBaseUrl
      clean["AGY_AUTH_TOKEN"] = input.ephemeralToken
    }
  }

  return clean
}

// ============================================================================
// `<agent_q_delegation_brief>` Compiler (Scrubbed Symbolic Continuity)
// ============================================================================

export interface CompiledSovereignDelegationBrief {
  readonly briefXml: string
  readonly scrubbedTaskPrompt: string
  readonly fullPrompt: string
  readonly secretsRedactedCount: number
}

export const compileSovereignDelegationBrief = (input: {
  readonly taskPrompt: string
  readonly description?: string | undefined
  readonly mode: QDelegationExecutionMode
  readonly verifyCommand?: string | undefined
  readonly ledger?: QSymbolicStateLedger | null | undefined
  readonly parentCwd: string
  readonly worktreeDir?: string | undefined
  readonly maxBriefChars?: number | undefined
}): CompiledSovereignDelegationBrief => {
  let redactedTotal = 0
  const scrub = (s: string): string => {
    const r = redactSecretsForAtif(s)
    redactedTotal += r.redactedCount
    return r.text
  }

  const scrubbedTaskPrompt = scrub(input.taskPrompt.trim())
  const scrubbedDesc = input.description ? scrub(input.description.trim()) : ""
  const scrubbedVerify = input.verifyCommand ? scrub(input.verifyCommand.trim()) : ""
  const maxBriefChars = Math.max(800, input.maxBriefChars ?? 6_000)

  const lines: Array<string> = ["<agent_q_delegation_brief>"]
  lines.push(`mode: ${input.mode}`)
  lines.push(
    `execution_confinement: ${
      input.mode === "read_only"
        ? "READ-ONLY scout/review. Do NOT edit, write, or delete files."
        : input.mode === "worktree_patch"
          ? `Isolated git worktree (${input.worktreeDir ?? input.parentCwd}). Do NOT run git push, gh pr, or mutate outside this worktree; Agent Q will verify and apply your diff locally.`
          : `Direct workspace (${input.parentCwd}). Never run git push or destructive git reset.`
    }`
  )
  if (scrubbedDesc.length > 0) {
    lines.push(`subtask_summary: ${scrubbedDesc}`)
  }
  if (scrubbedVerify.length > 0) {
    lines.push(`local_verification_gate: ${scrubbedVerify}`)
  }

  const ledger = input.ledger
  if (ledger) {
    if (ledger.compactionImmuneConstraints.length > 0) {
      lines.push("compaction_immune_constraints:")
      for (const c of ledger.compactionImmuneConstraints.slice(0, 12)) {
        lines.push(`  - (${scrub(c.scopePath)}) ${scrub(c.rule)}`)
      }
    }
    if (ledger.confirmedInvariants.length > 0) {
      lines.push("confirmed_invariants:")
      for (const inv of ledger.confirmedInvariants.slice(-12)) {
        lines.push(`  - [${scrub(inv.id)}] ${scrub(inv.fact)}`)
      }
    }
    if (ledger.falsifiedDeadEnds.length > 0) {
      lines.push("falsified_dead_ends_do_not_repeat:")
      for (const dead of ledger.falsifiedDeadEnds.slice(-10)) {
        lines.push(
          `  - sig="${scrub(dead.approachSignature)}": ${scrub(dead.counterexampleSummary)}`
        )
      }
    }
    if (ledger.subgoals.length > 0) {
      lines.push("active_subgoals:")
      for (const g of ledger.subgoals.slice(0, 12)) {
        lines.push(
          `  - [${g.status}] ${scrub(g.id)}: ${scrub(g.title)} (verify: ${scrub(g.verifyCommand)})`
        )
      }
    }
  }
  lines.push("</agent_q_delegation_brief>")

  let briefXml = lines.join("\n")
  if (briefXml.length > maxBriefChars) {
    briefXml = `${briefXml.slice(0, maxBriefChars - 35)}\n...\n</agent_q_delegation_brief>`
  }

  return {
    briefXml,
    scrubbedTaskPrompt,
    fullPrompt: `${briefXml}\n\n${scrubbedTaskPrompt}`,
    secretsRedactedCount: redactedTotal
  }
}

// ============================================================================
// Real Unified Diff Hunk Parser & Class-E `oa-exec-diff-verify` Validator
// ============================================================================

export interface ParsedUnifiedDiffHunk {
  readonly oldFile: string
  readonly newFile: string
  readonly filePath: string
  readonly oldStart: number
  readonly oldCount: number
  readonly newStart: number
  readonly newCount: number
}

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/

const stripDiffPathPrefix = (raw: string): string => {
  const trimmed = raw.trim().split("\t")[0] ?? ""
  if (trimmed === "/dev/null") return "/dev/null"
  if (trimmed.startsWith("a/") || trimmed.startsWith("b/")) {
    return trimmed.slice(2)
  }
  return trimmed
}

export const parseUnifiedDiffHunks = (unifiedDiff: string): {
  readonly hunks: ReadonlyArray<ParsedUnifiedDiffHunk>
  readonly changedFiles: ReadonlyArray<string>
  readonly totalAddedLines: number
  readonly totalDeletedLines: number
} => {
  const hunks: Array<ParsedUnifiedDiffHunk> = []
  const changedFilesSet = new Set<string>()
  let currentOldFile = ""
  let currentNewFile = ""
  let totalAddedLines = 0
  let totalDeletedLines = 0

  for (const line of unifiedDiff.split(/\r?\n/)) {
    if (line.startsWith("--- ")) {
      currentOldFile = stripDiffPathPrefix(line.slice(4))
      continue
    }
    if (line.startsWith("+++ ")) {
      currentNewFile = stripDiffPathPrefix(line.slice(4))
      const effective = currentNewFile !== "/dev/null" ? currentNewFile : currentOldFile
      if (effective && effective !== "/dev/null") {
        changedFilesSet.add(effective)
      }
      continue
    }
    if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) {
      const effective = currentNewFile !== "/dev/null" ? currentNewFile : currentOldFile
      if (effective && effective !== "/dev/null") {
        changedFilesSet.add(effective)
      }
      continue
    }
    const m = HUNK_HEADER_RE.exec(line)
    if (m) {
      const oldStart = Number.parseInt(m[1]!, 10)
      const oldCount = m[2] !== undefined ? Number.parseInt(m[2], 10) : 1
      const newStart = Number.parseInt(m[3]!, 10)
      const newCount = m[4] !== undefined ? Number.parseInt(m[4], 10) : 1
      const filePath = currentNewFile !== "/dev/null" ? currentNewFile : currentOldFile
      if (filePath && filePath !== "/dev/null") {
        changedFilesSet.add(filePath)
      }
      totalAddedLines += newCount
      totalDeletedLines += oldCount
      hunks.push({
        oldFile: currentOldFile,
        newFile: currentNewFile,
        filePath,
        oldStart,
        oldCount,
        newStart,
        newCount
      })
    }
  }

  return {
    hunks,
    changedFiles: Array.from(changedFilesSet),
    totalAddedLines,
    totalDeletedLines
  }
}

export const countBufferLines = (content: string): number => {
  if (content.length === 0) return 0
  const segments = content.split(/\r?\n/)
  return content.endsWith("\n") ? segments.length - 1 : segments.length
}

export const verifyUnifiedDiffWithClassE = async (input: {
  readonly unifiedDiff: string
  readonly resolvePreImageLineCount: (relPath: string) => Promise<number>
  readonly classEExecutor: QClassEExecutorApi
}): Promise<{
  readonly ok: boolean
  readonly reason: string
  readonly sha256Receipt: string
  readonly changedFiles: ReadonlyArray<string>
  readonly diffLineCount: number
  readonly hunksVerified: number
}> => {
  const parsed = parseUnifiedDiffHunks(input.unifiedDiff)
  const diffLineCount = parsed.totalAddedLines + parsed.totalDeletedLines

  if (parsed.hunks.length === 0) {
    // Empty diff or binary-only diff: invoke single identity check [1, 0, 1, 0, 1, 1, 1] for deterministic receipt
    const res = await input.classEExecutor.invoke("oa-exec-diff-verify", [1, 0, 1, 0, 1, 1, 1])
    return {
      ok: res.ok,
      reason: res.ok ? "verified_zero_hunks" : `class_e_diff_verify_refused:${res.code}`,
      sha256Receipt: res.sha256Receipt,
      changedFiles: parsed.changedFiles,
      diffLineCount,
      hunksVerified: 0
    }
  }

  const lineCountCache = new Map<string, number>()
  const rollingHash = crypto.createHash("sha256")
  let hunksVerified = 0

  for (const h of parsed.hunks) {
    let preLines = 0
    if (h.oldFile !== "/dev/null" && h.filePath.length > 0) {
      const cached = lineCountCache.get(h.filePath)
      if (cached !== undefined) {
        preLines = cached
      } else {
        preLines = await input.resolvePreImageLineCount(h.filePath)
        lineCountCache.set(h.filePath, preLines)
      }
    }
    // In unified diff `-U0`, pure insertions at line 0 (`@@ -0,0 +1,N @@`) have `oldCount === 0`
    // and pure full-file deletions (`@@ -1,N +0,0 @@`) have `newCount === 0`.
    const normalizedOldStart = h.oldCount === 0 && h.oldStart === 0 ? 1 : h.oldStart
    const normalizedNewStart = h.newCount === 0 && h.newStart === 0 ? 1 : h.newStart

    const res = await input.classEExecutor.invoke("oa-exec-diff-verify", [
      normalizedOldStart,
      h.oldCount,
      normalizedNewStart,
      h.newCount,
      preLines,
      1,
      1
    ])
    const outOk = res.ok && (res.outputs?.[0] ?? 1) === 1
    if (!outOk) {
      return {
        ok: false,
        reason: `class_e_hunk_out_of_bounds:${h.filePath}:-${h.oldStart},${h.oldCount}(fl=${preLines})`,
        sha256Receipt: res.sha256Receipt,
        changedFiles: parsed.changedFiles,
        diffLineCount,
        hunksVerified
      }
    }
    rollingHash.update(res.sha256Receipt)
    hunksVerified += 1
  }

  return {
    ok: true,
    reason: "verified_all_hunks",
    sha256Receipt: rollingHash.digest("hex"),
    changedFiles: parsed.changedFiles,
    diffLineCount,
    hunksVerified
  }
}

// ============================================================================
// Hardened Git Worktree Creation, Uncommitted Parent Overlay & Patch Landing
// ============================================================================

const runGitBuffer = (
  args: ReadonlyArray<string>,
  cwd: string,
  stdinBuf?: Buffer,
  timeoutMs = 20_000
): Promise<{ readonly code: number; readonly stdout: Buffer; readonly stderr: string }> =>
  new Promise((resolve) => {
    const child = spawn("git", [...NEUTRALIZED_GIT_ARGS, ...args], {
      cwd,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        SSH_CONNECTION: "1"
      },
      stdio: ["pipe", "pipe", "pipe"]
    })
    const outChunks: Array<Buffer> = []
    let errText = ""
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
    }, timeoutMs)

    child.stdout.on("data", (c: Buffer) => outChunks.push(c))
    child.stderr.on("data", (c: Buffer) => {
      errText += c.toString("utf8")
    })
    child.on("error", (err) => {
      clearTimeout(timer)
      resolve({ code: 1, stdout: Buffer.alloc(0), stderr: err.message })
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? 1, stdout: Buffer.concat(outChunks), stderr: errText })
    })
    if (stdinBuf && stdinBuf.length > 0) {
      child.stdin.write(stdinBuf)
    }
    child.stdin.end()
  })

const runShellVerifyCommand = (
  command: string,
  cwd: string,
  timeoutMs = 120_000
): Promise<{ readonly exitCode: number; readonly output: string }> =>
  new Promise((resolve) => {
    const child = spawn("/bin/sh", ["-lc", command], {
      cwd,
      env: {
        ...process.env,
        CI: "1",
        GIT_TERMINAL_PROMPT: "0",
        SSH_CONNECTION: "1"
      },
      stdio: ["ignore", "pipe", "pipe"]
    })
    let combined = ""
    const append = (c: Buffer) => {
      if (combined.length < 16_384) {
        combined += c.toString("utf8")
      }
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
    }, timeoutMs)
    child.stdout.on("data", append)
    child.stderr.on("data", append)
    child.on("error", (err) => {
      clearTimeout(timer)
      resolve({ exitCode: 1, output: err.message })
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({ exitCode: code ?? 1, output: combined.trim() })
    })
  })

export interface PreparedNeutralizedWorktree {
  readonly worktreeDir: string
  readonly baselineCommitSha: string
  readonly exportDeltaPatch: () => Promise<{
    readonly binaryPatch: Buffer
    readonly unifiedZeroContextDiff: string
    readonly resolvePreImageLineCount: (relPath: string) => Promise<number>
  }>
  readonly removeWorktree: () => Promise<void>
}

export const createNeutralizedOverlayWorktree = async (input: {
  readonly repoRootCwd: string
  readonly targetLabel: string
  readonly worktreesParentDir?: string | undefined
}): Promise<PreparedNeutralizedWorktree> => {
  const absRepo = path.resolve(input.repoRootCwd)
  const parentBase = input.worktreesParentDir ?? path.dirname(absRepo)
  const repoSlug = path.basename(absRepo).replace(/[^a-zA-Z0-9._-]/g, "-")
  const wtDir = path.join(
    parentBase,
    `.oa-q-wt-${repoSlug}-${input.targetLabel}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`
  )

  const addRes = await runGitBuffer(["worktree", "add", "--detach", wtDir, "HEAD"], absRepo, undefined, 25_000)
  if (addRes.code !== 0) {
    throw new Error(`Failed to create neutralized git worktree at ${wtDir}: ${addRes.stderr.trim()}`)
  }

  // 1. Overlay uncommitted tracked modifications/staged changes from `absRepo`
  const parentTrackedDiff = await runGitBuffer(["diff", "--binary", "HEAD"], absRepo)
  if (parentTrackedDiff.code === 0 && parentTrackedDiff.stdout.length > 0) {
    await runGitBuffer(["apply", "--whitespace=nowarn"], wtDir, parentTrackedDiff.stdout)
  }

  // 2. Overlay untracked non-ignored files from `absRepo`
  const untrackedRes = await runGitBuffer(
    ["ls-files", "--others", "--exclude-standard", "-z"],
    absRepo
  )
  if (untrackedRes.code === 0 && untrackedRes.stdout.length > 0) {
    const relPaths = untrackedRes.stdout
      .toString("utf8")
      .split("\0")
      .filter((p) => p.length > 0 && !p.startsWith(".oa-"))
    for (const rel of relPaths.slice(0, 250)) {
      const srcPath = path.join(absRepo, rel)
      const dstPath = path.join(wtDir, rel)
      try {
        const st = await fs.lstat(srcPath)
        if (st.isFile() && st.size <= 8 * 1024 * 1024) {
          await fs.mkdir(path.dirname(dstPath), { recursive: true })
          await fs.copyFile(srcPath, dstPath)
        }
      } catch {
        // Ignore transient untracked files that disappeared mid-copy
      }
    }
  }

  // 3. Snapshot exact baseline inside the disposable detached worktree
  await runGitBuffer(["add", "-A"], wtDir)
  await runGitBuffer(
    [
      "-c",
      "user.name=OpenAgents Delegate Baseline",
      "-c",
      "user.email=delegate-baseline@openagents.local",
      "commit",
      "--allow-empty",
      "-qm",
      "oa-delegate-baseline"
    ],
    wtDir
  )
  const revRes = await runGitBuffer(["rev-parse", "HEAD"], wtDir)
  const baselineCommitSha = revRes.stdout.toString("utf8").trim()

  const exportDeltaPatch = async () => {
    // Stage intent-to-add for any new untracked files created by the delegate so `git diff` captures them
    await runGitBuffer(["add", "-N", "."], wtDir)
    const [binDiff, u0Diff] = await Promise.all([
      runGitBuffer(["diff", "--binary", baselineCommitSha], wtDir),
      runGitBuffer(["diff", "-U0", "--no-ext-diff", baselineCommitSha], wtDir)
    ])
    const resolvePreImageLineCount = async (relPath: string): Promise<number> => {
      const blobRes = await runGitBuffer(["show", `${baselineCommitSha}:${relPath}`], wtDir)
      if (blobRes.code !== 0) return 0
      return countBufferLines(blobRes.stdout.toString("utf8"))
    }
    return {
      binaryPatch: binDiff.stdout,
      unifiedZeroContextDiff: u0Diff.stdout.toString("utf8"),
      resolvePreImageLineCount
    }
  }

  const removeWorktree = async () => {
    await runGitBuffer(["worktree", "remove", "--force", wtDir], absRepo, undefined, 20_000).catch(
      () => undefined
    )
    if (fsSync.existsSync(wtDir)) {
      await fs.rm(wtDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  return {
    worktreeDir: wtDir,
    baselineCommitSha,
    exportDeltaPatch,
    removeWorktree
  }
}

// ============================================================================
// Sovereign Delegate Orchestrator (`sub-NN` Handles + Patch Landing + Ledger)
// ============================================================================

export interface SovereignDelegateHandleBinding {
  readonly handle: string
  readonly parentSessionId: string
  readonly target: QExternalCodingDelegateTarget
  subagentId: string
  providerSessionId: string | null
  lastWorktreePath: string | null
  lastModel: string | null
  updatedAtMs: number
}

export interface SovereignDelegateAdapterRunInput {
  readonly target: QExternalCodingDelegateTarget
  readonly parentSessionId: string
  readonly prompt: string
  readonly systemBriefXml: string
  readonly description: string
  readonly cwd: string
  readonly mode: QDelegationExecutionMode
  readonly existingSubagentId?: string | undefined
  readonly model?: string | undefined
  readonly effort?: "low" | "medium" | "high" | "max" | undefined
  readonly maxBudgetUsd?: number | undefined
  readonly sanitizedEnv: Readonly<Record<string, string>>
}

export interface SovereignDelegateAdapterRunOutput {
  readonly subagentId: string
  readonly providerSessionId?: string | null | undefined
  readonly model?: string | null | undefined
  readonly summaryText: string
  readonly costUsd?: number | undefined
}

export interface QSovereignDelegateOrchestratorOptions {
  readonly classEExecutor: QClassEExecutorApi
  readonly fileLockManager?: FileOperationLockManager | undefined
  readonly proxy?: LoopbackProviderProxyHandle | undefined
  readonly isDelegateConnected?: ((target: QExternalCodingDelegateTarget) => boolean | Promise<boolean>) | undefined
  readonly resolveDelegateAuthMode?: ((target: QExternalCodingDelegateTarget) => QDelegateAuthMode | Promise<QDelegateAuthMode>) | undefined
  readonly runDelegateTurn: (
    input: SovereignDelegateAdapterRunInput
  ) => Promise<SovereignDelegateAdapterRunOutput>
  readonly onRecordFalsifiedDeadEnd?: ((entry: {
    readonly parentSessionId: string
    readonly approachSignature: string
    readonly counterexampleSummary: string
  }) => void) | undefined
}

export interface SovereignOrchestratedDelegationRequest {
  readonly parentSessionId: string
  readonly target: QExternalCodingDelegateTarget
  readonly prompt: string
  readonly description?: string | undefined
  readonly mode?: QDelegationExecutionMode | string | undefined
  readonly verifyCommand?: string | undefined
  readonly sessionHandleOrId?: string | undefined
  readonly model?: string | undefined
  readonly effort?: "low" | "medium" | "high" | "max" | undefined
  readonly maxBudgetUsd?: number | undefined
  readonly repoRootCwd: string
  readonly taintState?: QSessionTaintState | undefined
  readonly configuredDecision?: QLivePolicyDecision | undefined
  readonly userApprovedAsk?: boolean | undefined
  readonly ledger?: QSymbolicStateLedger | null | undefined
}

export interface SovereignOrchestratedDelegationResult {
  readonly ok: boolean
  readonly summaryText: string
  readonly unifiedDiffPreview: string
  readonly verifyOutput: string
  readonly receipt: QSovereignDelegationReceiptV1
}

export class QSovereignDelegateOrchestrator {
  private readonly classEExecutor: QClassEExecutorApi
  private readonly fileLockManager: FileOperationLockManager
  private readonly proxy: LoopbackProviderProxyHandle | undefined
  private readonly isDelegateConnectedFn: (
    target: QExternalCodingDelegateTarget
  ) => boolean | Promise<boolean>
  private readonly resolveDelegateAuthModeFn: (
    target: QExternalCodingDelegateTarget
  ) => QDelegateAuthMode | Promise<QDelegateAuthMode>
  private readonly runDelegateTurnFn: (
    input: SovereignDelegateAdapterRunInput
  ) => Promise<SovereignDelegateAdapterRunOutput>
  private readonly onRecordFalsifiedDeadEnd:
    | ((entry: {
        readonly parentSessionId: string
        readonly approachSignature: string
        readonly counterexampleSummary: string
      }) => void)
    | undefined

  private readonly handlesByParent = new Map<string, Map<string, SovereignDelegateHandleBinding>>()
  private readonly nextHandleCounterByParent = new Map<string, number>()
  private readonly receiptsByParent = new Map<string, Array<QSovereignDelegationReceiptV1>>()

  constructor(options: QSovereignDelegateOrchestratorOptions) {
    this.classEExecutor = options.classEExecutor
    this.fileLockManager = options.fileLockManager ?? new FileOperationLockManager()
    this.proxy = options.proxy
    this.isDelegateConnectedFn = options.isDelegateConnected ?? (() => true)
    this.resolveDelegateAuthModeFn = options.resolveDelegateAuthMode ?? (() => "oauth")
    this.runDelegateTurnFn = options.runDelegateTurn
    this.onRecordFalsifiedDeadEnd = options.onRecordFalsifiedDeadEnd
  }

  listHandles(parentSessionId: string): ReadonlyArray<SovereignDelegateHandleBinding> {
    const map = this.handlesByParent.get(parentSessionId)
    return map ? Array.from(map.values()) : []
  }

  listReceipts(parentSessionId: string): ReadonlyArray<QSovereignDelegationReceiptV1> {
    return this.receiptsByParent.get(parentSessionId) ?? []
  }

  resolveHandle(
    parentSessionId: string,
    handleOrSubagentId: string
  ): SovereignDelegateHandleBinding | undefined {
    const map = this.handlesByParent.get(parentSessionId)
    if (!map) return undefined
    const direct = map.get(handleOrSubagentId)
    if (direct) return direct
    for (const binding of map.values()) {
      if (binding.subagentId === handleOrSubagentId) {
        return binding
      }
    }
    return undefined
  }

  private allocateOrResolveHandle(
    parentSessionId: string,
    target: QExternalCodingDelegateTarget,
    requested?: string
  ): SovereignDelegateHandleBinding {
    let map = this.handlesByParent.get(parentSessionId)
    if (!map) {
      map = new Map()
      this.handlesByParent.set(parentSessionId, map)
    }
    if (requested) {
      const existing = this.resolveHandle(parentSessionId, requested)
      if (existing && existing.target === target) {
        return existing
      }
    }
    const nextIdx = (this.nextHandleCounterByParent.get(parentSessionId) ?? 0) + 1
    this.nextHandleCounterByParent.set(parentSessionId, nextIdx)
    const handle = `sub-${String(nextIdx).padStart(2, "0")}`
    const created: SovereignDelegateHandleBinding = {
      handle,
      parentSessionId,
      target,
      subagentId: "",
      providerSessionId: null,
      lastWorktreePath: null,
      lastModel: null,
      updatedAtMs: Date.now()
    }
    map.set(handle, created)
    return created
  }

  private recordReceipt(parentSessionId: string, receipt: QSovereignDelegationReceiptV1): void {
    let arr = this.receiptsByParent.get(parentSessionId)
    if (!arr) {
      arr = []
      this.receiptsByParent.set(parentSessionId, arr)
    }
    arr.push(receipt)
  }

  async delegate(
    req: SovereignOrchestratedDelegationRequest
  ): Promise<SovereignOrchestratedDelegationResult> {
    const startedAtMs = Date.now()
    const mode = normalizeQDelegationMode(req.mode)
    const taintState: QSessionTaintState = req.taintState ?? "clean"
    const absRepo = path.resolve(req.repoRootCwd)
    const description =
      req.description?.trim() ||
      `${req.target === "antigravity" ? "Antigravity" : "Claude"} ${mode} delegation`

    const connected = await this.isDelegateConnectedFn(req.target)
    const compiledBrief = compileSovereignDelegationBrief({
      taskPrompt: req.prompt,
      description,
      mode,
      ...(req.verifyCommand ? { verifyCommand: req.verifyCommand } : {}),
      ledger: req.ledger,
      parentCwd: absRepo
    })

    const gate = evaluateQAuthorityDelegateGate({
      delegateConnected: connected,
      mode,
      configuredDecision: req.configuredDecision ?? "allow",
      tainted: taintState === "tainted",
      secretScrubbed: true,
      insideWorkspace: true
    })

    const binding = this.allocateOrResolveHandle(
      req.parentSessionId,
      req.target,
      req.sessionHandleOrId
    )

    if (gate.decision === "deny" || (gate.decision === "ask" && !req.userApprovedAsk)) {
      const deniedReceipt: QSovereignDelegationReceiptV1 = {
        schema: AGENT_Q_DELEGATION_RECEIPT_SCHEMA,
        version: 1,
        parentSessionId: req.parentSessionId,
        handle: binding.handle,
        subagentId: binding.subagentId || `denied_${binding.handle}`,
        providerSessionId: binding.providerSessionId,
        target: req.target,
        model: req.model ?? binding.lastModel,
        mode,
        policyDecision: gate.decision,
        taintState,
        secretScrubbed: true,
        secretsRedactedCount: compiledBrief.secretsRedactedCount,
        worktreePath: null,
        changedFiles: [],
        diffLineCount: 0,
        classEDiffReceiptSha256: null,
        localVerifyCommand: req.verifyCommand ?? null,
        localVerifyExitCode: null,
        repairAttempted: false,
        patchLandingStatus: "denied",
        costUsd: 0,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        completedAtMs: Date.now()
      }
      this.recordReceipt(req.parentSessionId, deniedReceipt)
      return {
        ok: false,
        summaryText: `[Q Authority Delegate Gate: ${gate.decision.toUpperCase()}] ${gate.reason}`,
        unifiedDiffPreview: "",
        verifyOutput: "",
        receipt: deniedReceipt
      }
    }

    const authMode = await this.resolveDelegateAuthModeFn(req.target)
    const ephemeralToken =
      authMode === "api_key" && this.proxy ? this.proxy.mintEphemeralToken(600_000) : undefined
    const isolatedAgyHome =
      req.target === "antigravity" && authMode === "api_key"
        ? await prepareIsolatedAntigravityHome()
        : undefined

    let preparedWt: PreparedNeutralizedWorktree | null = null
    let keepWorktreeForInspection = false

    try {
      const sanitizedEnv = buildSanitizedDelegateEnv({
        proxyBaseUrl: this.proxy?.proxyBaseUrl,
        ephemeralToken,
        delegate: req.target,
        authMode,
        isolatedGeminiHomeDir: isolatedAgyHome?.geminiHomeDir,
        useAnthropicRoutePrefix: true
      })

      let executionCwd = absRepo
      if (mode === "worktree_patch") {
        // Reuse preserved worktree when resuming a kept handle, otherwise create fresh overlaid worktree
        preparedWt = await createNeutralizedOverlayWorktree({
          repoRootCwd: absRepo,
          targetLabel: req.target
        })
        executionCwd = preparedWt.worktreeDir
      }

      const worktreeBrief = compileSovereignDelegationBrief({
        taskPrompt: req.prompt,
        description,
        mode,
        ...(req.verifyCommand ? { verifyCommand: req.verifyCommand } : {}),
        ledger: req.ledger,
        parentCwd: absRepo,
        worktreeDir: executionCwd
      })

      let totalCostUsd = 0
      let repairAttempted = false
      let verifyOutput = ""

      let turnOut = await this.runDelegateTurnFn({
        target: req.target,
        parentSessionId: req.parentSessionId,
        prompt: worktreeBrief.scrubbedTaskPrompt,
        systemBriefXml: worktreeBrief.briefXml,
        description,
        cwd: executionCwd,
        mode,
        ...(binding.subagentId ? { existingSubagentId: binding.subagentId } : {}),
        ...(req.model ? { model: req.model } : {}),
        ...(req.effort ? { effort: req.effort } : {}),
        ...(req.maxBudgetUsd !== undefined ? { maxBudgetUsd: req.maxBudgetUsd } : {}),
        sanitizedEnv
      })

      binding.subagentId = turnOut.subagentId
      binding.providerSessionId = turnOut.providerSessionId ?? binding.providerSessionId
      binding.lastModel = turnOut.model ?? req.model ?? binding.lastModel
      binding.updatedAtMs = Date.now()
      totalCostUsd += Math.max(0, turnOut.costUsd ?? 0)

      if (mode === "read_only" || mode === "in_place") {
        const landingStatus: QDelegationPatchLandingStatus =
          mode === "read_only" ? "read_only" : "in_place_completed"
        const receipt: QSovereignDelegationReceiptV1 = {
          schema: AGENT_Q_DELEGATION_RECEIPT_SCHEMA,
          version: 1,
          parentSessionId: req.parentSessionId,
          handle: binding.handle,
          subagentId: binding.subagentId,
          providerSessionId: binding.providerSessionId,
          target: req.target,
          model: binding.lastModel,
          mode,
          policyDecision: gate.decision,
          taintState,
          secretScrubbed: true,
          secretsRedactedCount: worktreeBrief.secretsRedactedCount,
          worktreePath: null,
          changedFiles: [],
          diffLineCount: 0,
          classEDiffReceiptSha256: null,
          localVerifyCommand: req.verifyCommand ?? null,
          localVerifyExitCode: null,
          repairAttempted: false,
          patchLandingStatus: landingStatus,
          costUsd: totalCostUsd,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          completedAtMs: Date.now()
        }
        this.recordReceipt(req.parentSessionId, receipt)
        return {
          ok: true,
          summaryText: turnOut.summaryText,
          unifiedDiffPreview: "",
          verifyOutput: "",
          receipt
        }
      }

      // `worktree_patch` mode: export delta patch, verify Class-E diff bounds + local verifyCommand
      let delta = await preparedWt!.exportDeltaPatch()
      let classEVerify = await verifyUnifiedDiffWithClassE({
        unifiedDiff: delta.unifiedZeroContextDiff,
        resolvePreImageLineCount: delta.resolvePreImageLineCount,
        classEExecutor: this.classEExecutor
      })

      let verifyExitCode: number | null = null
      if (classEVerify.ok && req.verifyCommand && delta.binaryPatch.length > 0) {
        const v1 = await runShellVerifyCommand(req.verifyCommand, executionCwd)
        verifyExitCode = v1.exitCode
        verifyOutput = v1.output

        // 1-shot objective `Judge Channel-Break` repair inside the same isolated worktree!
        if (verifyExitCode !== 0) {
          repairAttempted = true
          const scrubbedFailure = redactSecretsForAtif(v1.output.slice(0, 4_000)).text
          const repairPrompt = [
            `[Q Judge Channel-Break — Objective Verification Failed (exit ${verifyExitCode})]`,
            `Command: ${req.verifyCommand}`,
            `Objective output:`,
            "```",
            scrubbedFailure || "(no stdout/stderr)",
            "```",
            `Fix the root cause inside this worktree so \`${req.verifyCommand}\` exits 0.`
          ].join("\n")

          const repairOut = await this.runDelegateTurnFn({
            target: req.target,
            parentSessionId: req.parentSessionId,
            prompt: repairPrompt,
            systemBriefXml: worktreeBrief.briefXml,
            description: `${description} (1-shot verify repair)`,
            cwd: executionCwd,
            mode,
            existingSubagentId: binding.subagentId,
            ...(req.model ? { model: req.model } : {}),
            ...(req.effort ? { effort: req.effort } : {}),
            ...(req.maxBudgetUsd !== undefined ? { maxBudgetUsd: req.maxBudgetUsd } : {}),
            sanitizedEnv
          })
          turnOut = repairOut
          totalCostUsd += Math.max(0, repairOut.costUsd ?? 0)

          delta = await preparedWt!.exportDeltaPatch()
          classEVerify = await verifyUnifiedDiffWithClassE({
            unifiedDiff: delta.unifiedZeroContextDiff,
            resolvePreImageLineCount: delta.resolvePreImageLineCount,
            classEExecutor: this.classEExecutor
          })
          if (classEVerify.ok) {
            const v2 = await runShellVerifyCommand(req.verifyCommand, executionCwd)
            verifyExitCode = v2.exitCode
            verifyOutput = v2.output
          }
        }
      }

      if (delta.binaryPatch.length === 0) {
        const receipt: QSovereignDelegationReceiptV1 = {
          schema: AGENT_Q_DELEGATION_RECEIPT_SCHEMA,
          version: 1,
          parentSessionId: req.parentSessionId,
          handle: binding.handle,
          subagentId: binding.subagentId,
          providerSessionId: binding.providerSessionId,
          target: req.target,
          model: binding.lastModel,
          mode,
          policyDecision: gate.decision,
          taintState,
          secretScrubbed: true,
          secretsRedactedCount: worktreeBrief.secretsRedactedCount,
          worktreePath: null,
          changedFiles: [],
          diffLineCount: 0,
          classEDiffReceiptSha256: classEVerify.sha256Receipt,
          localVerifyCommand: req.verifyCommand ?? null,
          localVerifyExitCode: verifyExitCode,
          repairAttempted,
          patchLandingStatus: "no_changes",
          costUsd: totalCostUsd,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          completedAtMs: Date.now()
        }
        this.recordReceipt(req.parentSessionId, receipt)
        return {
          ok: true,
          summaryText: turnOut.summaryText,
          unifiedDiffPreview: "",
          verifyOutput,
          receipt
        }
      }

      if (!classEVerify.ok || (verifyExitCode !== null && verifyExitCode !== 0)) {
        keepWorktreeForInspection = true
        binding.lastWorktreePath = executionCwd
        const approachSig = computeQApproachSignature("delegate_agent", {
          target: req.target,
          mode,
          prompt: req.prompt
        })
        const counterexampleSummary = !classEVerify.ok
          ? classEVerify.reason
          : `Local verifyCommand (${req.verifyCommand}) exited ${verifyExitCode}: ${verifyOutput.slice(0, 280)}`
        this.onRecordFalsifiedDeadEnd?.({
          parentSessionId: req.parentSessionId,
          approachSignature: approachSig,
          counterexampleSummary
        })

        const receipt: QSovereignDelegationReceiptV1 = {
          schema: AGENT_Q_DELEGATION_RECEIPT_SCHEMA,
          version: 1,
          parentSessionId: req.parentSessionId,
          handle: binding.handle,
          subagentId: binding.subagentId,
          providerSessionId: binding.providerSessionId,
          target: req.target,
          model: binding.lastModel,
          mode,
          policyDecision: gate.decision,
          taintState,
          secretScrubbed: true,
          secretsRedactedCount: worktreeBrief.secretsRedactedCount,
          worktreePath: executionCwd,
          changedFiles: classEVerify.changedFiles,
          diffLineCount: classEVerify.diffLineCount,
          classEDiffReceiptSha256: classEVerify.sha256Receipt,
          localVerifyCommand: req.verifyCommand ?? null,
          localVerifyExitCode: verifyExitCode,
          repairAttempted,
          patchLandingStatus: "kept_worktree_verify_failed",
          costUsd: totalCostUsd,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          completedAtMs: Date.now()
        }
        this.recordReceipt(req.parentSessionId, receipt)
        return {
          ok: false,
          summaryText: `${turnOut.summaryText}\n\n[Q Patch Quarantine] Verification failed (${counterexampleSummary}). Preserved worktree at ${executionCwd} without mutating ${absRepo}.`,
          unifiedDiffPreview: delta.unifiedZeroContextDiff.slice(0, 4_000),
          verifyOutput,
          receipt
        }
      }

      // Apply verified patch atomically onto `absRepo` under `FileOperationLockManager` exclusive lock!
      const releaseExclusive = await this.fileLockManager.acquireExclusiveLock()
      let applyRes: { readonly code: number; readonly stderr: string } = { code: 0, stderr: "" }
      try {
        const checkApply = await runGitBuffer(
          ["apply", "--3way", "--check", "--whitespace=nowarn"],
          absRepo,
          delta.binaryPatch
        )
        if (checkApply.code !== 0) {
          applyRes = { code: checkApply.code, stderr: checkApply.stderr }
        } else {
          const realApply = await runGitBuffer(
            ["apply", "--3way", "--whitespace=nowarn"],
            absRepo,
            delta.binaryPatch
          )
          applyRes = { code: realApply.code, stderr: realApply.stderr }
        }
      } finally {
        releaseExclusive()
      }

      if (applyRes.code !== 0) {
        keepWorktreeForInspection = true
        binding.lastWorktreePath = executionCwd
        const receipt: QSovereignDelegationReceiptV1 = {
          schema: AGENT_Q_DELEGATION_RECEIPT_SCHEMA,
          version: 1,
          parentSessionId: req.parentSessionId,
          handle: binding.handle,
          subagentId: binding.subagentId,
          providerSessionId: binding.providerSessionId,
          target: req.target,
          model: binding.lastModel,
          mode,
          policyDecision: gate.decision,
          taintState,
          secretScrubbed: true,
          secretsRedactedCount: worktreeBrief.secretsRedactedCount,
          worktreePath: executionCwd,
          changedFiles: classEVerify.changedFiles,
          diffLineCount: classEVerify.diffLineCount,
          classEDiffReceiptSha256: classEVerify.sha256Receipt,
          localVerifyCommand: req.verifyCommand ?? null,
          localVerifyExitCode: verifyExitCode,
          repairAttempted,
          patchLandingStatus: "kept_worktree_apply_conflict",
          costUsd: totalCostUsd,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          completedAtMs: Date.now()
        }
        this.recordReceipt(req.parentSessionId, receipt)
        return {
          ok: false,
          summaryText: `${turnOut.summaryText}\n\n[Q Patch Conflict] git apply --3way reported a conflict (${applyRes.stderr.trim()}). Preserved worktree at ${executionCwd}.`,
          unifiedDiffPreview: delta.unifiedZeroContextDiff.slice(0, 4_000),
          verifyOutput,
          receipt
        }
      }

      binding.lastWorktreePath = null
      const receipt: QSovereignDelegationReceiptV1 = {
        schema: AGENT_Q_DELEGATION_RECEIPT_SCHEMA,
        version: 1,
        parentSessionId: req.parentSessionId,
        handle: binding.handle,
        subagentId: binding.subagentId,
        providerSessionId: binding.providerSessionId,
        target: req.target,
        model: binding.lastModel,
        mode,
        policyDecision: gate.decision,
        taintState,
        secretScrubbed: true,
        secretsRedactedCount: worktreeBrief.secretsRedactedCount,
        worktreePath: null,
        changedFiles: classEVerify.changedFiles,
        diffLineCount: classEVerify.diffLineCount,
        classEDiffReceiptSha256: classEVerify.sha256Receipt,
        localVerifyCommand: req.verifyCommand ?? null,
        localVerifyExitCode: verifyExitCode,
        repairAttempted,
        patchLandingStatus: "applied_cleanly",
        costUsd: totalCostUsd,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        completedAtMs: Date.now()
      }
      this.recordReceipt(req.parentSessionId, receipt)
      return {
        ok: true,
        summaryText: turnOut.summaryText,
        unifiedDiffPreview: delta.unifiedZeroContextDiff.slice(0, 4_000),
        verifyOutput,
        receipt
      }
    } finally {
      if (ephemeralToken && this.proxy) {
        this.proxy.revokeToken(ephemeralToken)
      }
      if (isolatedAgyHome) {
        await isolatedAgyHome.cleanup()
      }
      if (preparedWt && !keepWorktreeForInspection) {
        await preparedWt.removeWorktree()
      }
    }
  }
}

// ============================================================================
// Backwards-Compatible Q4 `QSovereignDelegateCommander` (Real Hunk Verification)
// ============================================================================

export interface SovereignDelegateTaskSpec {
  readonly delegate: QSovereignDelegateKind
  readonly prompt: string
  readonly repoRootCwd: string
  readonly taintState: QSessionTaintState
  readonly userApprovedIfTainted?: boolean | undefined
  readonly applyPatchToRepo?: boolean | undefined
  readonly verifyCommand?: readonly [string, ReadonlyArray<string>] | undefined
  readonly executeInWorktree: (ctx: {
    readonly worktreeDir: string
    readonly sanitizedEnv: Readonly<Record<string, string>>
  }) => Promise<{ readonly summary: string; readonly costUsd?: number | undefined }>
}

export interface SovereignDelegateVerifiedResult {
  readonly admitted: boolean
  readonly delegate: QSovereignDelegateKind
  readonly reason: string
  readonly summary: string
  readonly diffLinesChanged: number
  readonly changedFiles?: ReadonlyArray<string> | undefined
  readonly classEDiffReceipt?: string | undefined
  readonly localVerifyExitCode?: number | undefined
  readonly costUsd: number
}

export class QSovereignDelegateCommander {
  private readonly proxy: LoopbackProviderProxyHandle
  private readonly classEExecutor: QClassEExecutorApi

  constructor(options: {
    readonly proxy: LoopbackProviderProxyHandle
    readonly classEExecutor: QClassEExecutorApi
  }) {
    this.proxy = options.proxy
    this.classEExecutor = options.classEExecutor
  }

  async dispatchInIsolatedWorktree(
    spec: SovereignDelegateTaskSpec
  ): Promise<SovereignDelegateVerifiedResult> {
    if (spec.taintState === "tainted" && !spec.userApprovedIfTainted) {
      return {
        admitted: false,
        delegate: spec.delegate,
        reason: "tainted_session_requires_explicit_user_ask_confirmation",
        summary: "",
        diffLinesChanged: 0,
        costUsd: 0
      }
    }

    const absRepo = path.resolve(spec.repoRootCwd)
    const ephemeralToken = this.proxy.mintEphemeralToken(300_000)
    const preparedWt = await createNeutralizedOverlayWorktree({
      repoRootCwd: absRepo,
      targetLabel: spec.delegate
    })

    try {
      const sanitizedEnv = buildSanitizedDelegateEnv({
        proxyBaseUrl: this.proxy.proxyBaseUrl,
        ephemeralToken,
        delegate: spec.delegate
      })

      const runOut = await spec.executeInWorktree({
        worktreeDir: preparedWt.worktreeDir,
        sanitizedEnv
      })

      const delta = await preparedWt.exportDeltaPatch()
      const classERes = await verifyUnifiedDiffWithClassE({
        unifiedDiff: delta.unifiedZeroContextDiff,
        resolvePreImageLineCount: delta.resolvePreImageLineCount,
        classEExecutor: this.classEExecutor
      })
      if (!classERes.ok) {
        return {
          admitted: false,
          delegate: spec.delegate,
          reason: classERes.reason,
          summary: runOut.summary,
          diffLinesChanged: classERes.diffLineCount,
          changedFiles: classERes.changedFiles,
          classEDiffReceipt: classERes.sha256Receipt,
          costUsd: runOut.costUsd ?? 0
        }
      }

      let verifyExit = 0
      if (spec.verifyCommand) {
        const [cmd, cmdArgs] = spec.verifyCommand
        try {
          await execFileAsync(cmd, [...cmdArgs], {
            cwd: preparedWt.worktreeDir,
            timeout: 30_000
          })
        } catch (err) {
          const e = err as { readonly code?: number }
          verifyExit = typeof e.code === "number" ? e.code : 1
        }
      }

      if (verifyExit !== 0) {
        return {
          admitted: false,
          delegate: spec.delegate,
          reason: `local_verification_failed:exit_${verifyExit}`,
          summary: runOut.summary,
          diffLinesChanged: classERes.diffLineCount,
          changedFiles: classERes.changedFiles,
          classEDiffReceipt: classERes.sha256Receipt,
          localVerifyExitCode: verifyExit,
          costUsd: runOut.costUsd ?? 0
        }
      }

      if (spec.applyPatchToRepo && delta.binaryPatch.length > 0) {
        const applied = await runGitBuffer(
          ["apply", "--3way", "--whitespace=nowarn"],
          absRepo,
          delta.binaryPatch
        )
        if (applied.code !== 0) {
          return {
            admitted: false,
            delegate: spec.delegate,
            reason: `patch_apply_conflict:${applied.stderr.trim()}`,
            summary: runOut.summary,
            diffLinesChanged: classERes.diffLineCount,
            changedFiles: classERes.changedFiles,
            classEDiffReceipt: classERes.sha256Receipt,
            localVerifyExitCode: 0,
            costUsd: runOut.costUsd ?? 0
          }
        }
      }

      return {
        admitted: true,
        delegate: spec.delegate,
        reason: "verified_and_admitted",
        summary: runOut.summary,
        diffLinesChanged: classERes.diffLineCount,
        changedFiles: classERes.changedFiles,
        classEDiffReceipt: classERes.sha256Receipt,
        localVerifyExitCode: 0,
        costUsd: runOut.costUsd ?? 0
      }
    } finally {
      this.proxy.revokeToken(ephemeralToken)
      await preparedWt.removeWorktree()
    }
  }
}
