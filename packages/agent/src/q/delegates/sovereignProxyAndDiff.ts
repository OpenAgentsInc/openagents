// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Streaming LoopbackProviderProxy v2, Brief Compiler & Class-E Diff Verification)
import crypto from "node:crypto"
import fs from "node:fs/promises"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { Data, Duration, Effect, Fiber } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { QDelegationExecutionMode } from "../liveSymbolicHarness.ts"
import { redactSecretsForAtif } from "../lora/rank8LoraAndQuarantine.ts"
import type { QClassEExecutorApi } from "../seams.ts"
import type { QSessionTaintState } from "../spine.ts"
import type { QSymbolicStateLedger } from "../symbolicLedger.ts"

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

export class LoopbackProxyError extends Data.TaggedError("LoopbackProxyError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const readIncomingBodyEffect = (
  req: http.IncomingMessage
): Effect.Effect<Buffer<ArrayBuffer>, LoopbackProxyError> =>
  Effect.callback<Buffer<ArrayBuffer>, LoopbackProxyError>((resume) => {
    const chunks: Array<Buffer> = []
    let settled = false
    const cleanup = (): void => {
      req.off("data", onData)
      req.off("end", onEnd)
      req.off("error", onError)
      req.off("aborted", onAborted)
    }
    const onData = (c: Buffer): void => {
      chunks.push(c)
    }
    const onEnd = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.succeed(Buffer.concat(chunks)))
    }
    const onError = (err: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.fail(new LoopbackProxyError({ message: err.message, cause: err })))
    }
    const onAborted = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.fail(new LoopbackProxyError({ message: "downstream_request_aborted" })))
    }
    req.on("data", onData)
    req.once("end", onEnd)
    req.once("error", onError)
    req.once("aborted", onAborted)
    return Effect.sync(() => {
      settled = true
      cleanup()
    })
  })

const waitForResponseDrainEffect = (res: http.ServerResponse): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    let settled = false
    const cleanup = (): void => {
      res.off("drain", onDone)
      res.off("close", onDone)
      res.off("error", onDone)
    }
    const onDone = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.void)
    }
    res.once("drain", onDone)
    res.once("close", onDone)
    res.once("error", onDone)
    return Effect.sync(() => {
      settled = true
      cleanup()
    })
  })

const listenLoopbackServerEffect = (
  server: http.Server
): Effect.Effect<void, LoopbackProxyError> =>
  Effect.callback<void, LoopbackProxyError>((resume) => {
    let settled = false
    const cleanup = (): void => {
      server.off("error", onError)
      server.off("listening", onListening)
    }
    const onError = (err: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.fail(new LoopbackProxyError({ message: err.message, cause: err })))
    }
    const onListening = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.void)
    }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(0, "127.0.0.1")
    return Effect.sync(() => {
      settled = true
      cleanup()
      try {
        server.close()
      } catch (err) {
        recordNonFatalError("sovereignProxyAndDiff.listenInterruptClose", err)
      }
    })
  })

const closeLoopbackServerEffect = (server: http.Server): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    let settled = false
    const done = (): void => {
      if (settled) return
      settled = true
      resume(Effect.void)
    }
    server.close(done)
    return Effect.sync(() => {
      settled = true
    })
  })

export const createLoopbackProviderProxyEffect = (
  options: LoopbackProviderProxyOptions
): Effect.Effect<LoopbackProviderProxyHandle, LoopbackProxyError> =>
  Effect.gen(function* () {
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

    const handleRequestEffect = (req: http.IncomingMessage, res: http.ServerResponse): Effect.Effect<void> =>
      Effect.gen(function* () {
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

        const bodyResult = yield* Effect.result(readIncomingBodyEffect(req))
        if (bodyResult._tag === "Failure") {
          if (!res.headersSent) {
            res.writeHead(400, { "content-type": "application/json" })
            res.end(JSON.stringify({ error: bodyResult.failure.message }))
          }
          return
        }
        const bodyBuf = bodyResult.success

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
        let idleFiber: Fiber.Fiber<void, never> | null = null
        const cancelIdleFiber = (): Effect.Effect<void> =>
          Effect.gen(function* () {
            if (idleFiber !== null) {
              const prev = idleFiber
              idleFiber = null
              yield* Fiber.interrupt(prev)
            }
          })
        const resetIdleTimer = (): Effect.Effect<void> =>
          Effect.gen(function* () {
            yield* cancelIdleFiber()
            idleFiber = yield* Effect.forkChild(
              Effect.sleep(Duration.millis(idleTimeoutMs)).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    streamAbort.abort(new Error("loopback_proxy_stream_idle_timeout"))
                  })
                )
              )
            )
          })

        const onResClose = (): void => {
          if (!res.writableEnded) {
            streamAbort.abort(new Error("downstream_client_closed"))
          }
        }
        res.on("close", onResClose)

        const proxyWork = Effect.gen(function* () {
          yield* resetIdleTimer()
          const targetUrl = `${baseUpstream.replace(/\/+$/, "")}${subPath}`
          const method = (req.method ?? "POST").toUpperCase()
          const allowBody = method !== "GET" && method !== "HEAD" && bodyBuf.length > 0
          const upstreamRes = yield* Effect.tryPromise({
            try: () =>
              fetchFn(targetUrl, {
                method,
                headers: forwardHeaders,
                ...(allowBody ? { body: bodyBuf } : {}),
                signal: streamAbort.signal
              }),
            catch: (err) =>
              new LoopbackProxyError({
                message: err instanceof Error ? err.message : "upstream_proxy_failed",
                cause: err
              })
          })
          yield* resetIdleTimer()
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
          yield* Effect.gen(function* () {
            while (true) {
              const chunk = yield* Effect.tryPromise({
                try: () => reader.read(),
                catch: (err) =>
                  new LoopbackProxyError({
                    message: err instanceof Error ? err.message : "upstream_stream_read_failed",
                    cause: err
                  })
              })
              if (chunk.done) break
              yield* resetIdleTimer()
              if (chunk.value && chunk.value.byteLength > 0) {
                const ok = res.write(Buffer.from(chunk.value))
                if (!ok) {
                  yield* waitForResponseDrainEffect(res)
                }
              }
            }
            res.end()
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                reader.releaseLock()
              })
            )
          )
        }).pipe(
          Effect.catch((err) =>
            Effect.sync(() => {
              if (!res.headersSent) {
                const isRevoked = !activeTokens.has(matchedToken)
                res.writeHead(isRevoked ? 401 : 502, { "content-type": "application/json" })
                res.end(
                  JSON.stringify({
                    error: isRevoked ? "ephemeral_proxy_token_revoked" : err.message
                  })
                )
              } else if (!res.writableEnded) {
                res.destroy()
              }
            })
          ),
          Effect.ensuring(
            cancelIdleFiber().pipe(
              Effect.andThen(
                Effect.sync(() => {
                  res.off("close", onResClose)
                  untrack()
                })
              )
            )
          )
        )

        yield* proxyWork
      })

    const server = http.createServer((req, res) => {
      Effect.runFork(handleRequestEffect(req, res))
    })

    yield* listenLoopbackServerEffect(server)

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
        Effect.runPromise(
          Effect.sync(() => {
            for (const tok of Array.from(activeTokens.keys())) {
              const active = inFlightByToken.get(tok)
              if (active) {
                for (const ctrl of active) ctrl.abort(new Error("proxy_closed"))
              }
            }
            activeTokens.clear()
            inFlightByToken.clear()
          }).pipe(Effect.andThen(closeLoopbackServerEffect(server)))
        )
    }
  })

export const createLoopbackProviderProxy = (
  options: LoopbackProviderProxyOptions
): Promise<LoopbackProviderProxyHandle> =>
  Effect.runPromise(createLoopbackProviderProxyEffect(options))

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
      await fs.rm(geminiHomeDir, { recursive: true, force: true }).catch((err) => {
        recordNonFatalError("sovereignProxyAndDiff.cleanupIsolatedAntigravityHome", err)
      })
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
