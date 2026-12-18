/**
 * Layer 2 — Official Google Antigravity Harness (`antigravity-acp`) & Reusable ACP-to-ChatTurnEvent Bridge
 * (Psionic Code v0.3+ ONLY — strictly behind `#capabilities/delegates`, 0 bytes in v0.2).
 *
 * Drives `agy acp` (or any ACP v1/v2 stdio agent via Phase 4 `genericAcpHarness.ts`)
 * over `@openagentsinc/effect-acp`, translating live ACP `session/update` notifications
 * into Psionic Code's canonical `ChatTurnEvent` stream (`SubagentSessionLike`), with:
 *   - Parent permission-floor mapping (`mapPermissionModeToAntigravityMode`)
 *   - Approval & elicitation bridging (`session/request_permission`, `elicitation/create`)
 *   - Workspace/worktree path confinement (`isWithinAllowedWorkspaceRoots`, `isSafeWorktreeConfinedApproval`)
 *   - Diff synthesis & tool-output noise stripping (`antigravity-acp-helpers.ts`)
 *   - Session resumption (`session/load` / `session/resume`)
 *   - Quota/usage-limit classification (`classifyProviderUsageLimit`) for fallback to `psionic-cloud`
 */
import fs from "node:fs"
import fsp from "node:fs/promises"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"
import {
  AcpProtocolError,
  type AcpClientRequestHandlers,
  type AcpSessionUpdateEnvelope
} from "@openagentsinc/effect-acp"
import { isSafeWorktreeConfinedApproval } from "@openagentsinc/agent/delegates/worktreeConfinement.ts"
import {
  buildElicitationResponseFromAnswer,
  encodeAcpChoiceValue,
  extractAntigravitySecurityWarning,
  isDefaultAcpModelSentinel,
  mapPermissionModeToAntigravityMode,
  normalizeAntigravityPlanUpdate,
  normalizeAntigravityToolInvocation,
  parseElicitationCreateQuestion,
  stripAntigravityToolOutputNoise,
  synthesizeUnifiedDiffFromSnapshots
} from "@openagentsinc/shared/antigravity-acp-helpers.ts"
import { classifyProviderUsageLimit } from "@openagentsinc/shared/provider-adapter-core.ts"
import { makeToolCallId } from "../contracts/ids.ts"
import {
  normalizeToolApprovalDecision,
  type AgentPermissionMode,
  type StructuredToolApprovalHandler
} from "../chat/permissions.ts"
import type { ReasoningEffortProfile } from "../chat/preferences.ts"
import type { ChatTurnEvent } from "../chat/provider.ts"
import type { SubagentSessionLike } from "../chat/subagent.ts"
import {
  SubagentHarnessError,
  type SubagentBillingSource,
  type SubagentHarnessAdapter,
  type SubagentHarnessAvailability,
  type SubagentHarnessDispatchInput,
  type SubagentHarnessModelInfo
} from "../chat/subagentHarnesses.ts"
import { AcpWarmProcessPool, type AcpPoolLaunchSpec } from "./antigravityPool.ts"
import {
  ANTIGRAVITY_QUOTA_CACHE_TTL_MS,
  buildSanitizedAntigravityEnv,
  formatAntigravitySetupReport,
  probeAntigravityRuntime,
  type AntigravityProbeResult,
  type AntigravityRuntimeOptions
} from "./antigravityRuntime.ts"

export const MAX_AGY_FS_READ_BYTES = 256 * 1024 // 256 KiB
export const MAX_ACP_TERMINAL_PREVIEW_CHARS = 4_000
export const DEFAULT_AGY_PROMPT_TIMEOUT_MS = 30 * 60 * 1000

const ANTIGRAVITY_MODELS: ReadonlyArray<SubagentHarnessModelInfo> = [
  {
    id: "gemini-4-helium",
    label: "Gemini 4 Helium",
    aliases: ["helium", "google/gemini-4-helium", "gemini-helium"]
  },
  {
    id: "gemini-4-neon",
    label: "Gemini 4 Neon",
    aliases: ["neon", "google/gemini-4-neon", "gemini-neon"]
  },
  {
    id: "gemini-4-carbon",
    label: "Gemini 4 Carbon",
    aliases: ["carbon", "google/gemini-4-carbon", "gemini-carbon"]
  },
  {
    id: "orchestrator",
    label: "Antigravity Orchestrator",
    aliases: ["agy-orchestrator"]
  }
]

function canonicalizeSafe(filePath: string): string {
  const abs = path.resolve(filePath)
  try {
    return fs.realpathSync(abs)
  } catch {
    const tail: Array<string> = []
    let cursor = abs
    while (true) {
      const parent = path.dirname(cursor)
      if (parent === cursor) return abs
      tail.unshift(path.basename(cursor))
      cursor = parent
      try {
        return path.join(fs.realpathSync(cursor), ...tail)
      } catch {
        // keep climbing to nearest existing ancestor
      }
    }
  }
}

export function isWithinAllowedWorkspaceRoots(
  candidatePath: string,
  allowedRoots: ReadonlyArray<string>
): boolean {
  const canonCandidate = canonicalizeSafe(candidatePath)
  for (const root of allowedRoots) {
    const canonRoot = canonicalizeSafe(root)
    const rel = path.relative(canonRoot, canonCandidate)
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
      return true
    }
  }
  return false
}

function asObj(val: unknown): Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {}
}

function asStr(val: unknown): string {
  return typeof val === "string" ? val : ""
}

function asNum(val: unknown): number | undefined {
  return typeof val === "number" && Number.isFinite(val) ? val : undefined
}

function extractTextFromUpdate(update: Record<string, unknown>): string {
  if (typeof update["text"] === "string") return update["text"]
  const content = update["content"]
  if (typeof content === "string") return content
  if (typeof content === "object" && content !== null && !Array.isArray(content)) {
    const cObj = content as Record<string, unknown>
    if (typeof cObj["text"] === "string") return cObj["text"]
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part
        const pObj = asObj(part)
        return typeof pObj["text"] === "string" ? pObj["text"] : ""
      })
      .join("")
  }
  return ""
}

export interface ConfinedAcpClientHandlersOptions {
  readonly allowedRoots: ReadonlyArray<string>
  readonly worktreeRoot?: string | undefined
  readonly permissionMode: AgentPermissionMode
  readonly readOnly: boolean
  readonly getApprovalHandler: () => StructuredToolApprovalHandler | undefined
}

/**
 * Build workspace-confined ACP client callback handlers (`fs/read_text_file`,
 * `fs/write_text_file`, `session/request_permission`, `elicitation/create`).
 * Reused by both `antigravity-acp` (Phase 3) and `genericAcpHarness` (Phase 4).
 */
export function buildConfinedAcpClientHandlers(
  options: ConfinedAcpClientHandlersOptions
): AcpClientRequestHandlers {
  const fileSnapshots = new Map<string, string>()

  return {
    fsReadTextFile: (params) =>
      Effect.tryPromise({
        try: async () => {
          const obj = asObj(params)
          const rawPath = asStr(obj["path"] ?? obj["filePath"])
          if (!rawPath) {
            throw new AcpProtocolError({
              code: -32602,
              errorMessage: "fs/read_text_file requires a non-empty path."
            })
          }
          if (!isWithinAllowedWorkspaceRoots(rawPath, options.allowedRoots)) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: `Path '${rawPath}' is outside allowed workspace roots.`
            })
          }
          const stat = await fsp.stat(rawPath)
          if (stat.size > MAX_AGY_FS_READ_BYTES) {
            const fd = await fsp.open(rawPath, "r")
            try {
              const buf = Buffer.alloc(MAX_AGY_FS_READ_BYTES)
              const { bytesRead } = await fd.read(buf, 0, MAX_AGY_FS_READ_BYTES, 0)
              return { content: buf.subarray(0, bytesRead).toString("utf8"), truncated: true }
            } finally {
              await fd.close()
            }
          }
          const content = await fsp.readFile(rawPath, "utf8")
          fileSnapshots.set(path.resolve(rawPath), content)
          return { content }
        },
        catch: (err) =>
          err instanceof AcpProtocolError
            ? err
            : new AcpProtocolError({
                code: -32002,
                errorMessage: err instanceof Error ? err.message : String(err)
              })
      }),

    fsWriteTextFile: (params) =>
      Effect.tryPromise({
        try: async () => {
          const obj = asObj(params)
          const rawPath = asStr(obj["path"] ?? obj["filePath"])
          const content = asStr(obj["content"])
          if (options.readOnly) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: "Subagent is running in read-only mode; fs/write_text_file is forbidden."
            })
          }
          if (!rawPath || !isWithinAllowedWorkspaceRoots(rawPath, options.allowedRoots)) {
            throw new AcpProtocolError({
              code: -32001,
              errorMessage: `Path '${rawPath}' is outside allowed workspace roots.`
            })
          }
          await fsp.mkdir(path.dirname(rawPath), { recursive: true })
          const before = fileSnapshots.get(path.resolve(rawPath)) ?? ""
          await fsp.writeFile(rawPath, content, "utf8")
          fileSnapshots.set(path.resolve(rawPath), content)
          const diff = synthesizeUnifiedDiffFromSnapshots(rawPath, before, content)
          return { ok: true, ...(diff ? { diff } : {}) }
        },
        catch: (err) =>
          err instanceof AcpProtocolError
            ? err
            : new AcpProtocolError({
                code: -32002,
                errorMessage: err instanceof Error ? err.message : String(err)
              })
      }),

    requestPermission: (params) =>
      Effect.promise(async () => {
        const obj = asObj(params)
        const toolCall = asObj(obj["toolCall"])
        const title = asStr(toolCall["title"] ?? obj["title"] ?? "Antigravity tool permission")
        const rawInput = asObj(toolCall["rawInput"])
        const command = asStr(rawInput["command"] ?? rawInput["CommandLine"] ?? obj["command"])
        const locations = Array.isArray(toolCall["locations"]) ? toolCall["locations"] : []
        const filePaths = locations
          .map((loc) => asStr(asObj(loc)["path"]))
          .filter((p) => p.length > 0)
        const optionsList = Array.isArray(obj["options"])
          ? obj["options"].map((o) => {
              const oo = asObj(o)
              return {
                optionId: asStr(oo["optionId"]),
                name: asStr(oo["name"]),
                kind: asStr(oo["kind"])
              }
            })
          : []

        const allowOption =
          optionsList.find((o) => o.kind.includes("allow_once")) ??
          optionsList.find((o) => o.kind.includes("allow")) ??
          optionsList[0]
        const rejectOption =
          optionsList.find((o) => o.kind.includes("reject")) ??
          optionsList.find((o) => o.kind.includes("deny")) ??
          optionsList[optionsList.length - 1]

        const secWarning = extractAntigravitySecurityWarning(obj)

        // Read-only or dontAsk floor -> auto-deny mutating permissions
        if (options.readOnly || options.permissionMode === "dontAsk") {
          return {
            outcome: rejectOption
              ? { outcome: "selected", optionId: rejectOption.optionId }
              : { outcome: "cancelled" }
          }
        }

        // Bypass mode -> auto-allow unless explicit security warning
        if (options.permissionMode === "bypassPermissions" && !secWarning && allowOption) {
          return { outcome: { outcome: "selected", optionId: allowOption.optionId } }
        }

        // Worktree-confined auto-allow under acceptEdits
        if (
          options.permissionMode === "acceptEdits" &&
          options.worktreeRoot &&
          allowOption &&
          isSafeWorktreeConfinedApproval({
            toolOrTitle: title,
            commandText: command,
            filePaths,
            worktreeRoot: options.worktreeRoot,
            hasSecurityWarning: Boolean(secWarning),
            readOnlyMode: options.readOnly
          })
        ) {
          return { outcome: { outcome: "selected", optionId: allowOption.optionId } }
        }

        const handler = options.getApprovalHandler()
        if (!handler) {
          return {
            outcome: rejectOption
              ? { outcome: "selected", optionId: rejectOption.optionId }
              : { outcome: "cancelled" }
          }
        }

        const rawDecision = await handler({
          toolName: "antigravity_tool",
          summary: title,
          rawArgs: JSON.stringify({ command, filePaths, ...(secWarning ? { securityWarning: secWarning } : {}) }),
          reason: secWarning ? `Security warning: ${secWarning}` : undefined
        })
        const normalized = normalizeToolApprovalDecision(rawDecision)
        if (normalized.kind === "deny") {
          return {
            outcome: rejectOption
              ? { outcome: "selected", optionId: rejectOption.optionId }
              : { outcome: "cancelled" }
          }
        }
        return {
          outcome: allowOption
            ? { outcome: "selected", optionId: allowOption.optionId }
            : { outcome: "cancelled" }
        }
      }),

    elicitationCreate: (params) =>
      Effect.promise(async () => {
        const parsed = parseElicitationCreateQuestion(asObj(params))
        const handler = options.getApprovalHandler()
        if (!parsed || !handler) {
          return { action: "decline" }
        }
        const rawDecision = await handler({
          toolName: "antigravity_question",
          summary: parsed.message,
          rawArgs: JSON.stringify({
            fields: parsed.fields.map((f) => ({ key: f.key, label: f.label, options: f.options }))
          }),
          reason: "Antigravity subagent requested clarification."
        })
        const normalized = normalizeToolApprovalDecision(rawDecision)
        if (normalized.kind === "deny") {
          return { action: "decline" }
        }
        const answerText =
          normalized.feedback?.trim() ||
          parsed.flatOptions[0] ||
          "Proceed with best judgment."
        return buildElicitationResponseFromAnswer(parsed, {
          approved: true,
          freeText: answerText
        })
      })
  }
}

export interface AcpPromptTurnStreamOptions {
  readonly pool: AcpWarmProcessPool
  readonly launchSpec: Omit<AcpPoolLaunchSpec, "clientHandlers">
  readonly harnessId: string
  readonly model?: string | undefined
  readonly effort?: ReasoningEffortProfile | undefined
  readonly cwd: string
  readonly worktreeRoot?: string | undefined
  readonly permissionMode: AgentPermissionMode
  readonly readOnly: boolean
  readonly resumeSessionId?: string | undefined
  readonly onSessionId?: ((sessionId: string) => void) | undefined
  readonly onQuotaError?: ((resetsAtMs: number | null) => void) | undefined
}

/**
 * Reusable Effect `SubagentSessionLike` backed by any ACP v1/v2 stdio subprocess.
 * Shared by Official Google Antigravity (`antigravity-acp`) and Phase 4 Generic ACP Harnesses.
 */
export function createAcpSubagentSession(
  options: AcpPromptTurnStreamOptions
): SubagentSessionLike {
  return {
    streamTurn: (userPrompt, turnOptions) =>
      Stream.callback<ChatTurnEvent, { readonly message: string }>((queue) =>
        Effect.gen(function* () {
          const allowedRoots = options.worktreeRoot
            ? [options.worktreeRoot]
            : [options.cwd]

          const clientHandlers = buildConfinedAcpClientHandlers({
            allowedRoots,
            worktreeRoot: options.worktreeRoot,
            permissionMode: options.permissionMode,
            readOnly: options.readOnly,
            getApprovalHandler: () => turnOptions?.onApprovalRequest
          })

          const runFiber = Effect.gen(function* () {
            const leaseResult = yield* Effect.result(
              options.pool.acquire({
                ...options.launchSpec,
                clientHandlers
              })
            )
            if (leaseResult._tag === "Failure") {
              yield* Queue.fail(queue, {
                message: `Failed to start ${options.harnessId} ACP process: ${leaseResult.failure.message}`
              })
              return
            }
            const lease = leaseResult.success
            let hadError = false
            let activeSessionId: string | undefined
            let finalText = ""
            let finalReasoning = ""
            let inputTokens = 0
            let outputTokens = 0
            const toolStartedAt = new Map<string, number>()

            const onAbort = () => {
              if (activeSessionId) {
                Effect.runFork(
                  lease.client.session
                    .cancel({ sessionId: activeSessionId })
                    .pipe(Effect.catch(() => Effect.void))
                )
              }
            }
            if (turnOptions?.signal) {
              if (turnOptions.signal.aborted) {
                yield* lease.invalidate()
                yield* Queue.fail(queue, { message: "Aborted before start." })
                return
              }
              turnOptions.signal.addEventListener("abort", onAbort, { once: true })
            }

            const unregisterUpdate = lease.client.onSessionUpdate((envelope: AcpSessionUpdateEnvelope) => {
              if (activeSessionId && envelope.sessionId && envelope.sessionId !== activeSessionId) {
                return
              }
              const update = asObj(envelope.update)
              const kind = asStr(envelope.update.sessionUpdate)

              if (kind === "agent_thought_chunk") {
                const text = extractTextFromUpdate(update)
                if (text.length > 0) {
                  finalReasoning += text
                  Queue.offerUnsafe(queue, { _tag: "ReasoningDelta", text })
                }
                return
              }

              if (kind === "agent_message_chunk") {
                const text = extractTextFromUpdate(update)
                if (text.length > 0) {
                  finalText += text
                  Queue.offerUnsafe(queue, { _tag: "Delta", text })
                }
                return
              }

              if (kind === "tool_call") {
                const normalized = normalizeAntigravityToolInvocation({
                  rawTitle: asStr(update["title"]),
                  rawKind: asStr(update["kind"]),
                  rawInput: asObj(update["rawInput"])
                })
                const id = makeToolCallId(asStr(update["toolCallId"]) || `acp-${Date.now()}`)
                toolStartedAt.set(id, Date.now())
                Queue.offerUnsafe(queue, {
                  _tag: "ToolCallStart",
                  id,
                  name: normalized.toolName,
                  summary: normalized.title || normalized.toolName
                })
                return
              }

              if (kind === "tool_call_update") {
                const rawId = asStr(update["toolCallId"]) || "acp-tool"
                const id = makeToolCallId(rawId)
                const status = asStr(update["status"]).toLowerCase()
                const title = asStr(update["title"]) || "tool"
                const rawOutput = stripAntigravityToolOutputNoise(extractTextFromUpdate(update))
                const preview = rawOutput.slice(0, MAX_ACP_TERMINAL_PREVIEW_CHARS)

                if (status === "completed" || status === "failed" || status === "cancelled") {
                  const started = toolStartedAt.get(id) ?? Date.now()
                  toolStartedAt.delete(id)
                  Queue.offerUnsafe(queue, {
                    _tag: "ToolCallResult",
                    id,
                    name: title,
                    summary: title,
                    preview: preview || status,
                    ok: status === "completed",
                    durationMs: Math.max(0, Date.now() - started)
                  })
                } else if (preview.length > 0) {
                  Queue.offerUnsafe(queue, {
                    _tag: "ToolCallProgress",
                    id,
                    name: title,
                    detail: preview.slice(0, 160)
                  })
                }
                return
              }

              if (kind === "plan") {
                const plan = normalizeAntigravityPlanUpdate(update)
                if (plan && plan.entries.length > 0) {
                  const active =
                    plan.entries.find((s) => s.status === "in_progress") ?? plan.entries[0]!
                  Queue.offerUnsafe(queue, {
                    _tag: "SystemOneNotice",
                    component: options.harnessId,
                    summary: active.content,
                    latencyMs: 0,
                    fallback: false
                  })
                }
                return
              }

              if (kind === "usage_update") {
                const inp = asNum(update["inputTokens"] ?? update["promptTokens"])
                const outp = asNum(update["outputTokens"] ?? update["completionTokens"])
                if (inp !== undefined) inputTokens = Math.max(inputTokens, inp)
                if (outp !== undefined) outputTokens = Math.max(outputTokens, outp)
              }
            })

            try {
              const sessionCwd = options.worktreeRoot ?? options.cwd
              if (options.resumeSessionId) {
                const loadRes = yield* Effect.result(
                  lease.client.session.load({
                    sessionId: options.resumeSessionId,
                    cwd: sessionCwd
                  })
                )
                if (loadRes._tag === "Success") {
                  activeSessionId = options.resumeSessionId
                }
              }

              if (!activeSessionId) {
                const createdRes = yield* Effect.result(
                  lease.client.session.new({ cwd: sessionCwd })
                )
                if (createdRes._tag === "Failure") {
                  hadError = true
                  yield* Queue.fail(queue, {
                    message: `${options.harnessId} session/new failed: ${createdRes.failure.message}`
                  })
                  return
                }
                activeSessionId = createdRes.success.sessionId
              }

              const sid = activeSessionId
              options.onSessionId?.(sid)

              // Enforce parent permission floor on ACP session mode
              const mappedMode = options.readOnly
                ? "plan"
                : mapPermissionModeToAntigravityMode(
                    options.permissionMode === "auto" ? "default" : options.permissionMode
                  )
              yield* Effect.result(
                lease.client.session.setMode({
                  sessionId: sid,
                  modeId: mappedMode
                })
              )

              // Apply explicit model & effort config options without sending "Default" sentinels
              if (options.model && !isDefaultAcpModelSentinel(options.model)) {
                yield* Effect.result(
                  lease.client.session.setConfigOption({
                    sessionId: sid,
                    configId: "model",
                    value: encodeAcpChoiceValue(options.model)
                  })
                )
              }
              if (
                options.effort &&
                options.effort !== "auto" &&
                options.effort !== "off"
              ) {
                yield* Effect.result(
                  lease.client.session.setConfigOption({
                    sessionId: sid,
                    configId: "thought_level",
                    value: encodeAcpChoiceValue(options.effort)
                  })
                )
              }

              const promptRes = yield* Effect.result(
                lease.client.session.prompt(
                  {
                    sessionId: sid,
                    prompt: [{ type: "text", text: userPrompt }]
                  },
                  { timeoutMs: DEFAULT_AGY_PROMPT_TIMEOUT_MS }
                )
              )

              if (promptRes._tag === "Failure") {
                hadError = true
                const errMsg = promptRes.failure.message
                const quotaLimit = classifyProviderUsageLimit({
                  text: errMsg
                })
                if (quotaLimit) {
                  options.onQuotaError?.(quotaLimit.resetAtMs ?? null)
                  yield* Queue.fail(queue, {
                    message: `${options.harnessId} quota limit reached: ${quotaLimit.message}`
                  })
                  return
                }
                yield* Queue.fail(queue, {
                  message: `${options.harnessId} prompt failed: ${errMsg}`
                })
                return
              }

              const usageObj = asObj(promptRes.success.usage)
              const finalIn = asNum(usageObj["inputTokens"] ?? usageObj["promptTokens"]) ?? inputTokens
              const finalOut = asNum(usageObj["outputTokens"] ?? usageObj["completionTokens"]) ?? outputTokens

              Queue.offerUnsafe(queue, {
                _tag: "Done",
                text: finalText,
                reasoning: finalReasoning,
                ...(finalIn > 0 || finalOut > 0
                  ? {
                      usage: {
                        inputTokens: finalIn,
                        outputTokens: finalOut
                      }
                    }
                  : {}),
                finishReason: promptRes.success.stopReason ?? "stop"
              })
              Queue.endUnsafe(queue)
            } finally {
              unregisterUpdate()
              if (turnOptions?.signal) {
                turnOptions.signal.removeEventListener("abort", onAbort)
              }
              if (hadError || turnOptions?.signal?.aborted) {
                yield* lease.invalidate()
              } else {
                yield* lease.release()
              }
            }
          }).pipe(
            Effect.catchDefect((err: unknown) =>
              Queue.fail(queue, {
                message: err instanceof Error ? err.message : String(err)
              }).pipe(Effect.asVoid)
            )
          )

          yield* Effect.forkDetach(runFiber)
        })
      )
  }
}

export interface AntigravityHarnessAdapterOptions {
  readonly runtime?: AntigravityRuntimeOptions | undefined
  readonly pool?: AcpWarmProcessPool | undefined
  readonly acpArgs?: ReadonlyArray<string> | undefined
  readonly nowMs?: (() => number) | undefined
}

export interface AntigravityHarnessController {
  readonly adapter: SubagentHarnessAdapter
  readonly pool: AcpWarmProcessPool
  readonly setupReport: () => Effect.Effect<string>
  readonly dispose: () => Effect.Effect<void>
}

export function normalizeAntigravityModelArg(requested: string | undefined): string {
  const trimmed = requested?.trim()
  if (!trimmed || trimmed.length === 0 || trimmed.toLowerCase() === "inherit") {
    return "gemini-4-neon"
  }
  const lower = trimmed.toLowerCase()
  if (lower === "helium" || lower === "google/gemini-4-helium" || lower === "openagents/helium") {
    return "gemini-4-helium"
  }
  if (lower === "neon" || lower === "google/gemini-4-neon" || lower === "openagents/neon") {
    return "gemini-4-neon"
  }
  if (lower === "carbon" || lower === "google/gemini-4-carbon" || lower === "openagents/carbon") {
    return "gemini-4-carbon"
  }
  return trimmed
}

export function createAntigravityHarnessController(
  options: AntigravityHarnessAdapterOptions = {}
): AntigravityHarnessController {
  const pool = options.pool ?? new AcpWarmProcessPool()
  const nowMs = options.nowMs ?? (() => Date.now())
  let cachedProbe: { readonly probe: AntigravityProbeResult; readonly atMs: number } | undefined
  let quotaCooldownUntilMs: number | null = null

  const getProbe = (force = false): Effect.Effect<AntigravityProbeResult> =>
    Effect.gen(function* () {
      const now = nowMs()
      if (!force && cachedProbe && now - cachedProbe.atMs < ANTIGRAVITY_QUOTA_CACHE_TTL_MS) {
        return cachedProbe.probe
      }
      const probe = yield* probeAntigravityRuntime(options.runtime)
      cachedProbe = { probe, atMs: now }
      return probe
    })

  const adapter: SubagentHarnessAdapter = {
    id: "antigravity-acp",
    displayName: "Google Antigravity (ACP)",
    billingSource: "antigravity-quota" satisfies SubagentBillingSource,

    probeAvailability: () =>
      Effect.gen(function* () {
        const probe = yield* getProbe(false)
        if (!probe.ready) {
          return {
            harness: "antigravity-acp",
            displayName: "Google Antigravity (ACP)",
            ready: false,
            billingSource: "antigravity-quota",
            models: ANTIGRAVITY_MODELS,
            statusSummary: probe.authSummary,
            unavailableReason: probe.unavailableReason
          } satisfies SubagentHarnessAvailability
        }
        if (quotaCooldownUntilMs !== null && nowMs() < quotaCooldownUntilMs) {
          return {
            harness: "antigravity-acp",
            displayName: "Google Antigravity (ACP)",
            ready: false,
            billingSource: "antigravity-quota",
            models: ANTIGRAVITY_MODELS,
            statusSummary: "Quota exhausted",
            quotaRemainingFraction: 0,
            quotaResetsAtMs: quotaCooldownUntilMs,
            unavailableReason: `Antigravity quota exhausted until ${new Date(quotaCooldownUntilMs).toISOString()}.`
          } satisfies SubagentHarnessAvailability
        }
        return {
          harness: "antigravity-acp",
          displayName: "Google Antigravity (ACP)",
          ready: true,
          billingSource: "antigravity-quota",
          models: ANTIGRAVITY_MODELS,
          statusSummary: `Antigravity v${probe.detectedVersion} · ${probe.authSummary}`
        } satisfies SubagentHarnessAvailability
      }),

    createSession: (input: SubagentHarnessDispatchInput) =>
      Effect.gen(function* () {
        const probe = yield* getProbe(false)
        if (!probe.ready || !probe.binaryPath) {
          return yield* Effect.fail(
            new SubagentHarnessError({
              harness: "antigravity-acp",
              code: probe.installed && !probe.authenticated ? "auth_required" : "unavailable",
              message:
                probe.unavailableReason ??
                "Google Antigravity CLI (`agy`) is not ready. Run `/delegation setup antigravity`."
            })
          )
        }
        if (quotaCooldownUntilMs !== null && nowMs() < quotaCooldownUntilMs) {
          return yield* Effect.fail(
            new SubagentHarnessError({
              harness: "antigravity-acp",
              code: "quota_exhausted",
              message: "Google Antigravity usage quota exhausted.",
              resetsAtMs: quotaCooldownUntilMs
            })
          )
        }

        const resolvedModel = normalizeAntigravityModelArg(input.target.model)
        const resolvedEffort: ReasoningEffortProfile = input.target.effort ?? "high"
        const readOnly =
          input.subagentType === "explore" ||
          input.subagentType === "plan" ||
          input.subagentType === "past_chat"

        let latestSessionId: string | undefined
        const env = buildSanitizedAntigravityEnv(options.runtime)

        const session = createAcpSubagentSession({
          pool,
          launchSpec: {
            command: probe.binaryPath,
            args: options.acpArgs ?? ["acp"],
            cwd: input.worktreePath ?? input.cwd,
            env,
            authMode: options.runtime?.authMode ?? "oauth_personal",
            profileMode: options.runtime?.profileMode ?? "shared"
          },
          harnessId: "antigravity-acp",
          model: resolvedModel,
          effort: resolvedEffort,
          cwd: input.cwd,
          worktreeRoot: input.worktreePath,
          permissionMode: input.permissionMode,
          readOnly,
          resumeSessionId: input.resumeExternalSessionId,
          onSessionId: (sid) => {
            latestSessionId = sid
          },
          onQuotaError: (resetsAtMs) => {
            quotaCooldownUntilMs = resetsAtMs ?? nowMs() + 15 * 60 * 1000
          }
        })

        return {
          session,
          resolvedHarness: "antigravity-acp",
          resolvedModel,
          resolvedEffort,
          billingSource: "antigravity-quota",
          getExternalSessionId: () => latestSessionId,
          getEstimatedUsd: () => 0
        }
      })
  }

  return {
    adapter,
    pool,
    setupReport: () => getProbe(true).pipe(Effect.map(formatAntigravitySetupReport)),
    dispose: () => pool.disposeAll()
  }
}
