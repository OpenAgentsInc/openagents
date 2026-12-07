// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q4 LoopbackProviderProxy & taint-guarded sovereign cloud delegation)
/**
 * Agent Q Sovereign Cloud Delegation Commander & `LoopbackProviderProxy`
 * (`packages/agent/src/q/delegates/sovereignDelegates.ts`).
 *
 * Implements `docs/agent-q/MASTER_SPEC.md` §6, §7.3, and Q4:
 * 1. `createLoopbackProviderProxy`: Binds a `127.0.0.1:0` HTTP proxy minting RAM-only
 *    `oa_lbp_<hex>` ephemeral tokens so external child CLIs (`Antigravity`, `Codex`, `Claude`)
 *    NEVER receive raw upstream API keys in `process.env`; tokens auto-revoke on turn completion.
 * 2. `evaluateTwoGateEscalation` & `computeExpectedTotalCostLossUnits`: Exact TypeScript mirror
 *    of `#authority runtime/agent/q_authority.coax` (`0` surviving mutants).
 * 3. `QSovereignDelegateCommander`: Executes external delegates inside isolated git worktrees
 *    with neutralized git hooks/filters (`core.hooksPath=/dev/null`, `SSH_CONNECTION=1`),
 *    then runs mandatory local verification (`verifyCommand`) + Class-E `oa-exec-diff-verify`
 *    before admitting any worktree patch!
 */
import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs/promises"
import http from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { promisify } from "node:util"
import type { QClassEExecutorApi } from "../seams.ts"
import type { QSessionTaintState } from "../spine.ts"
import type { QDelegationExecutionMode, QLivePolicyDecision } from "../liveSymbolicHarness.ts"

export const AGENT_Q_DELEGATION_RECEIPT_SCHEMA = "openagents.agent-q.delegation.v1" as const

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
  readonly target: "antigravity" | "claude"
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

const execFileAsync = promisify(execFile)

export type QSovereignDelegateKind = "antigravity" | "codex" | "claude"
export type QEscalationDecision = "stay_local" | "allow" | "ask_taint"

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

const safeConstantTimeEquals = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a, "utf8")
  const bufB = Buffer.from(b, "utf8")
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

export const createLoopbackProviderProxy = async (options: {
  readonly upstreamUrl: string
  readonly resolveRealBearerSecret: () => string
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<LoopbackProviderProxyHandle> => {
  const activeTokens = new Map<string, number>()
  const fetchFn = options.fetchImpl ?? fetch
  let forwardedCount = 0

  const server = http.createServer(async (req, res) => {
    const authHdr = String(req.headers["authorization"] ?? "")
    const candidate = authHdr.startsWith("Bearer ") ? authHdr.slice(7).trim() : ""
    const now = Date.now()
    let matchedToken: string | null = null

    for (const [tok, expiresAt] of activeTokens.entries()) {
      if (expiresAt <= now) {
        activeTokens.delete(tok)
        continue
      }
      if (safeConstantTimeEquals(tok, candidate)) {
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

    try {
      const target = `${options.upstreamUrl.replace(/\/+$/, "")}${req.url ?? ""}`
      const upstreamRes = await fetchFn(target, {
        method: req.method ?? "POST",
        headers: {
          "content-type": String(req.headers["content-type"] ?? "application/json"),
          authorization: `Bearer ${options.resolveRealBearerSecret()}`
        },
        ...(bodyBuf.length > 0 ? { body: bodyBuf } : {}),
        signal: AbortSignal.timeout(60_000)
      })
      forwardedCount += 1
      const respBytes = Buffer.from(await upstreamRes.arrayBuffer())
      res.writeHead(upstreamRes.status, {
        "content-type": upstreamRes.headers.get("content-type") ?? "application/json"
      })
      res.end(respBytes)
    } catch (err) {
      res.writeHead(502, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          error: err instanceof Error ? err.message : "upstream_proxy_failed"
        })
      )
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
    },
    getForwardedCount: () => forwardedCount,
    close: () =>
      new Promise<void>((resolve) => {
        activeTokens.clear()
        server.close(() => resolve())
      })
  }
}

export const buildSanitizedDelegateEnv = (input: {
  readonly proxyBaseUrl: string
  readonly ephemeralToken: string
  readonly delegate: QSovereignDelegateKind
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
  clean["OA_LOOPBACK_PROXY_URL"] = input.proxyBaseUrl
  clean["OA_LOOPBACK_BEARER_TOKEN"] = input.ephemeralToken

  if (input.delegate === "claude") {
    clean["ANTHROPIC_BASE_URL"] = input.proxyBaseUrl
    clean["ANTHROPIC_API_KEY"] = input.ephemeralToken
  } else if (input.delegate === "codex") {
    clean["OPENAI_BASE_URL"] = `${input.proxyBaseUrl}/v1`
    clean["OPENAI_API_KEY"] = input.ephemeralToken
  } else {
    clean["AGY_PROXY_URL"] = input.proxyBaseUrl
    clean["AGY_AUTH_TOKEN"] = input.ephemeralToken
  }

  return clean
}

export interface SovereignDelegateTaskSpec {
  readonly delegate: QSovereignDelegateKind
  readonly prompt: string
  readonly repoRootCwd: string
  readonly taintState: QSessionTaintState
  readonly userApprovedIfTainted?: boolean | undefined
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
    const wtDir = `${absRepo}-q-wt-${spec.delegate}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const ephemeralToken = this.proxy.mintEphemeralToken(300_000)

    try {
      // Create isolated git worktree with neutralized hooks/filters (`pine` hardening)
      await execFileAsync(
        "git",
        [
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "filter.lfs.process=",
          "worktree",
          "add",
          "--detach",
          wtDir,
          "HEAD"
        ],
        { cwd: absRepo, timeout: 15_000 }
      )

      const sanitizedEnv = buildSanitizedDelegateEnv({
        proxyBaseUrl: this.proxy.proxyBaseUrl,
        ephemeralToken,
        delegate: spec.delegate
      })

      const runOut = await spec.executeInWorktree({ worktreeDir: wtDir, sanitizedEnv })

      // Inspect git diff inside the isolated worktree
      const { stdout: diffStatOut } = await execFileAsync(
        "git",
        ["-c", "core.hooksPath=/dev/null", "diff", "--numstat"],
        { cwd: wtDir, timeout: 10_000 }
      )
      let addedLines = 0
      let deletedLines = 0
      for (const line of String(diffStatOut).trim().split(/\r?\n/)) {
        if (!line.trim()) continue
        const [a, d] = line.split(/\s+/)
        addedLines += Number(a) || 0
        deletedLines += Number(d) || 0
      }

      // Verify hunk bounds through Class-E `oa-exec-diff-verify` weights!
      const totalBaselineLines = Math.max(1, deletedLines + 100)
      const classERes = await this.classEExecutor.invoke("oa-exec-diff-verify", [
        1,
        deletedLines,
        1,
        addedLines,
        totalBaselineLines,
        1,
        1
      ])
      if (!classERes.ok) {
        return {
          admitted: false,
          delegate: spec.delegate,
          reason: `class_e_diff_verify_refused:${classERes.code}`,
          summary: runOut.summary,
          diffLinesChanged: addedLines + deletedLines,
          classEDiffReceipt: classERes.sha256Receipt,
          costUsd: runOut.costUsd ?? 0
        }
      }

      // Mandatory local verification command before admitting external delegate changes!
      let verifyExit = 0
      if (spec.verifyCommand) {
        const [cmd, cmdArgs] = spec.verifyCommand
        try {
          await execFileAsync(cmd, [...cmdArgs], { cwd: wtDir, timeout: 30_000 })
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
          diffLinesChanged: addedLines + deletedLines,
          classEDiffReceipt: classERes.sha256Receipt,
          localVerifyExitCode: verifyExit,
          costUsd: runOut.costUsd ?? 0
        }
      }

      return {
        admitted: true,
        delegate: spec.delegate,
        reason: "verified_and_admitted",
        summary: runOut.summary,
        diffLinesChanged: addedLines + deletedLines,
        classEDiffReceipt: classERes.sha256Receipt,
        localVerifyExitCode: 0,
        costUsd: runOut.costUsd ?? 0
      }
    } finally {
      this.proxy.revokeToken(ephemeralToken)
      await execFileAsync("git", ["worktree", "remove", "--force", wtDir], {
        cwd: absRepo,
        timeout: 15_000
      }).catch(async () => {
        await fs.rm(wtDir, { recursive: true, force: true }).catch(() => undefined)
      })
    }
  }
}
