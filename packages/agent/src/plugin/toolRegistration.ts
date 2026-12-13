import { Agent, Plugin, Tool } from "@opencode/plugin/effect"
import { Effect, Schema } from "effect"
import {
  ConversationSearchIndex,
  resolveOpenAgentsProjectsRoot,
  resolveOpenAgentsSearchDbPath,
  SEARCH_CONVERSATIONS_TOOL_NAME
} from "../conversationSearch.ts"
import {
  CALL_DYNAMIC_TOOL_NAME,
  DELEGATE_AGENT_TOOL_NAME,
  GET_DYNAMIC_TOOLS_NAME,
  PROGRAMMATIC_BATCH_TOOL_NAME
} from "../dynamicTools.ts"
import { PSIONIC_PROVIDER_ID } from "../psionicProviderPlugin.ts"
import {
  computeQApproachSignature,
  createLiveSymbolicSessionRuntime,
  Q_LEDGER_TOOL_NAME,
  syncSymbolicLedgerFromSession
} from "../q/liveSymbolicHarness.ts"
import { resolveOpenAgentsSessionsRoot } from "../sessionArtifacts.ts"
import { buildContainerProxiedTools } from "../sandbox/containerToolRouter.ts"
import { buildExecuteBatchTool } from "../tools/executeBatch.ts"
import { buildReadPdfTool, READ_PDF_TOOL_NAME } from "../tools/readPdf.ts"
import { buildGitHubTools } from "../tools/githubTools.ts"
import {
  ACK_NOTIFICATION_TOOL_NAME,
  buildCoordinatorSystemPrompt,
  buildExploreSubagentSystemPrompt,
  buildPastChatSubagentSystemPrompt,
  buildVerifySubagentSystemPrompt,
  evaluateAckNotificationCall,
  formatMcpTwoStepEscalationReminder
} from "../oaHarnessCore.ts"
import {
  indexWorkspace,
  WORKSPACE_MAP_TOOL_NAME
} from "../workspaceIndex.ts"
import { buildVerifiedMemoryTools } from "./contextAndSpillHelpers.ts"
import { asRecord, type HarnessPluginRuntime } from "./pluginTypes.ts"

/**
 * Strips any undeclared `output` key returned by an inner MCP/secondary tool before
 * returning from `call_dynamic_tool`, which declares no `output` schema. Without this,
 * `@opencode/core` aborts with `Effect.die("Tool result declared output without an output schema")`
 * on every MCP server that returns `structuredContent` (e.g. Linear, GitHub, Notion).
 */
export const stripUndeclaredDynamicToolOutput = (
  result: unknown
): Tool.Result<never> => {
  const rec =
    typeof result === "object" && result !== null ? (result as Record<string, unknown>) : {}
  const rawContent = Array.isArray(rec["content"])
    ? (rec["content"] as ReadonlyArray<
        | { readonly type: "text"; readonly text: string }
        | { readonly type: "file"; readonly mime: string; readonly uri: string; readonly name?: string | undefined }
      >)
    : []
  let content = rawContent
  if (content.length === 0 && rec["output"] !== undefined) {
    const out = rec["output"]
    const text = typeof out === "string" ? out : JSON.stringify(out, null, 2)
    content = [{ type: "text", text }]
  }
  const metadata =
    typeof rec["metadata"] === "object" && rec["metadata"] !== null
      ? (rec["metadata"] as Record<string, unknown>)
      : undefined
  return metadata !== undefined ? { content, metadata } : { content }
}

export const registerHarnessToolsAndAgents = (
  rt: HarnessPluginRuntime,
  ctx: Plugin.Context
) =>
  Effect.gen(function* () {
  const {
    options,
    cfg,
    diag,
    ledger,
    dynamicRegistry,
    activeDynamicDispatchDepth,
    resolveSessionCwd,
    getSessionState
  } = rt

    const { deniedMcpActions, approvalMcpActions, mcpApprovalReasonBySessionAndAction } = rt
        // 1. Register Verified Memory tools (#14172), static `ack_notification` (#14251), and `get_dynamic_tools` / `call_dynamic_tool` (#14252)
        const ackNotificationTool: Tool.Info<any, any> = {
          name: ACK_NOTIFICATION_TOOL_NAME,
          options: { codemode: false },
          description:
            "Acknowledge an autonomous background wakeup (<background-result> or async job notification) when no user-facing reply and no further tool calls are needed. Call ONLY on autonomous wakeup turns when nothing needs to be reported; never call on user-initiated turns or unhandled background failures.",
          input: Schema.Struct({}),
          execute: (_input: Record<string, never>, toolCtx) =>
            Effect.sync(() => {
              const st = getSessionState(toolCtx.sessionID)
              const isAuto =
                (options.isAutonomousTurn?.(toolCtx.sessionID) ?? false) || st.isAutonomousWakeupTurn
              const verdict = evaluateAckNotificationCall({
                isAutonomousTurn: isAuto,
                latestWakeupText: st.latestWakeupText
              })
              if (verdict.acknowledged) {
                st.turnAcknowledgedQuietly = true
                diag.ackNotificationsAccepted += 1
                options.onTurnAcknowledged?.(toolCtx.sessionID)
              } else {
                st.turnAcknowledgedQuietly = false
                diag.ackNotificationsRefused += 1
              }
              return {
                content: [{ type: "text" as const, text: verdict.text }]
              }
            })
        }

        const getDynamicToolsTool: Tool.Info<any, any> = {
          name: GET_DYNAMIC_TOOLS_NAME,
          options: { codemode: false },
          description:
            "Discover schemas and descriptions for offloaded secondary `openagents` tools and connected MCP server namespaces. Supports 5 modes: `{}` (catalog overview), `{ namespace }` (full schemas in namespace), `{ namespace, toolName }` (single tool schema), `{ pattern }` (global regex search), and `{ namespace, pattern }` (scoped regex search).",
          input: Schema.Struct({
            namespace: Schema.optional(Schema.String),
            toolName: Schema.optional(Schema.String),
            pattern: Schema.optional(Schema.String)
          }),
          execute: (
            input: {
              readonly namespace?: string | undefined
              readonly toolName?: string | undefined
              readonly pattern?: string | undefined
            },
            _toolCtx
          ) =>
            Effect.gen(function* () {
              const allTools = yield* ctx.tool.list()
              dynamicRegistry.syncOpenCodeTools(allTools, {
                suppressOpenCodeSessionSearch: cfg.conversationSearch,
                allowProgrammaticBatchTool: cfg.programmaticBatchTool,
                suppressDelegateAgentTool:
                  (options.getEnabledExternalDelegates?.() ?? []).length === 0
              })
              diag.dynamicToolLookups += 1
              const rendered = dynamicRegistry.lookup(input)
              return {
                content: [{ type: "text" as const, text: rendered }]
              }
            })
        }



        const callDynamicToolInputSchema = {
          type: "object",
          properties: {
            namespace: {
              type: "string",
              description: "Target dynamic tool namespace (e.g. 'openagents' or MCP server ID)."
            },
            toolName: {
              type: "string",
              description: "Name of the dynamic tool within the namespace."
            },
            arguments: {
              type: "object",
              description: "JSON object of tool arguments matching the tool's schema.",
              additionalProperties: true
            },
            requestApproval: {
              type: "boolean",
              description:
                "Set true on retry after a Two-Step Smart Mode <system-reminder> to request interactive user approval for a mutating external MCP tool."
            },
            approvalReason: {
              type: "string",
              description:
                "Concise summary of the external side effect shown to the user when `requestApproval: true`."
            }
          },
          required: ["toolName"],
          additionalProperties: true
        } as unknown as Tool.Info["input"]

        const callDynamicTool: Tool.Info<any, any> = {
          name: CALL_DYNAMIC_TOOL_NAME,
          options: { codemode: false },
          description:
            "Invoke an offloaded secondary `openagents` or MCP namespace tool by `{ namespace, toolName, arguments }` with full OpenCode permission, workspace confinement, and harness checks.",
          input: callDynamicToolInputSchema,
          execute: (rawInput: unknown, toolCtx) =>
            Effect.gen(function* () {
              const allTools = yield* ctx.tool.list()
              dynamicRegistry.syncOpenCodeTools(allTools, {
                suppressOpenCodeSessionSearch: cfg.conversationSearch,
                allowProgrammaticBatchTool: cfg.programmaticBatchTool,
                suppressDelegateAgentTool:
                  (options.getEnabledExternalDelegates?.() ?? []).length === 0
              })
              const resolved = dynamicRegistry.resolveCall(rawInput)
              if (!resolved.ok) {
                return yield* new Tool.Error({ message: resolved.error })
              }
              diag.dynamicToolCalls += 1
              if (resolved.namespaceRepaired) {
                diag.dynamicToolNamespaceRepairs += 1
              }
              if (resolved.flattenedRepaired) {
                diag.dynamicToolArgFlattenRepairs += 1
              }
              const sid = String(toolCtx.sessionID)
              const callArgs = resolved.arguments
              if (resolved.entry.toolName === PROGRAMMATIC_BATCH_TOOL_NAME) {
                const st = getSessionState(toolCtx.sessionID)
                const active = rt.resolveSessionProviderAndContext(toolCtx.sessionID, st)
                if (active.providerID === PSIONIC_PROVIDER_ID && active.contextTokens <= 32_768) {
                  return yield* new Tool.Error({
                    message:
                      "Refused: openagents.execute_batch is disabled on <= 32K local Psionic profiles. Use native parallel tool calls instead."
                  })
                }
              }
              if (resolved.entry.source === "external") {
                const permAction = `mcp.${resolved.entry.namespace}.${resolved.entry.toolName}`
                // Explicit `deny` rules ALWAYS fail closed immediately (`inc-4788` invariant) before any Step-1 retry reminder.
                if (resolved.entry.explicitlyDenied === true || deniedMcpActions.has(permAction)) {
                  return yield* new Tool.Error({
                    message: `Permission denied: external MCP tool "${resolved.entry.namespace}.${resolved.entry.toolName}" is explicitly denied by policy.`
                  })
                }
                if (cfg.mcpTwoStepApproval && resolved.entry.requiresApproval === true) {
                  if (!resolved.requestApproval || resolved.approvalReason.length === 0) {
                    diag.mcpTwoStepEscalations += 1
                    return yield* new Tool.Error({
                      message: formatMcpTwoStepEscalationReminder(
                        resolved.entry.namespace,
                        resolved.entry.toolName,
                        resolved.requestApproval && resolved.approvalReason.length === 0
                      )
                    })
                  }
                  mcpApprovalReasonBySessionAndAction.set(`${sid}::${permAction}`, resolved.approvalReason)
                }
              }
              const prevDepth = activeDynamicDispatchDepth.get(sid) ?? 0
              activeDynamicDispatchDepth.set(sid, prevDepth + 1)
              return yield* toolCtx.tool.call(resolved.entry.targetId, callArgs).pipe(
                Effect.map(stripUndeclaredDynamicToolOutput),
                Effect.ensuring(
                  Effect.sync(() => {
                    const cur = activeDynamicDispatchDepth.get(sid) ?? 1
                    if (cur <= 1) activeDynamicDispatchDepth.delete(sid)
                    else activeDynamicDispatchDepth.set(sid, cur - 1)
                  })
                )
              )
            })
        }

        const memoryTools = cfg.memoryTools ? buildVerifiedMemoryTools(ledger, options.getCwd) : []

        const searchConversationsTool: Tool.Info<any, any> = {
          name: SEARCH_CONVERSATIONS_TOOL_NAME,
          description:
            "Search past local OpenCode and cloud-synced OpenAgents conversations via SQLite FTS5. Issue focused 1-3 keyword queries (boolean AND semantics) and use `read` (with offset/limit) or `grep` on returned `.jsonl` transcript paths to inspect detailed turns.",
          input: Schema.Struct({
            query: Schema.String,
            scope: Schema.optional(Schema.Literals(["workspace", "all"] as const)),
            source: Schema.optional(Schema.Literals(["local", "cloud", "all"] as const)),
            limit: Schema.optional(Schema.Number)
          }),
          execute: (
            input: {
              readonly query: string
              readonly scope?: "workspace" | "all" | undefined
              readonly source?: "local" | "cloud" | "all" | undefined
              readonly limit?: number | undefined
            },
            toolCtx
          ) =>
            Effect.sync(() => {
              diag.conversationSearches += 1
              const dbPath = resolveOpenAgentsSearchDbPath(options.searchDbPath)
              const idx = new ConversationSearchIndex(dbPath)
              try {
                const res = idx.search({
                  query: input.query,
                  workspaceRoot: options.getCwd(toolCtx.sessionID),
                  scope: input.scope ?? "all",
                  source: input.source ?? "all",
                  limit: input.limit ?? 10
                })
                return {
                  content: [
                    {
                      type: "text" as const,
                      text: JSON.stringify(res, null, 2)
                    }
                  ]
                }
              } finally {
                idx.close()
              }
            })
        }

        const workspaceMapTool: Tool.Info<any, any> = {
          name: WORKSPACE_MAP_TOOL_NAME,
          description: "Return cached Merkle+SimHash workspace structural landmarks.",
          input: Schema.Struct({
            maxLandmarks: Schema.optional(Schema.Number)
          }),
          execute: (
            input: { readonly maxLandmarks?: number | undefined },
            toolCtx
          ) =>
            Effect.sync(() => {
              const res = indexWorkspace(options.getCwd(toolCtx.sessionID), {
                ...(options.indexDir ? { indexRootDir: options.indexDir } : {}),
                ...(input.maxLandmarks !== undefined
                  ? { maxLandmarks: Math.max(5, Math.min(100, Math.floor(input.maxLandmarks))) }
                  : {})
              })
              return {
                content: [
                  {
                    type: "text" as const,
                    text: JSON.stringify(
                      {
                        workspaceRoot: res.workspaceRoot,
                        fileCount: res.fileCount,
                        dirCount: res.dirCount,
                        mode: res.mode,
                        elapsedMs: res.elapsedMs,
                        merkleRoot: res.merkleRoot,
                        simhash256: res.simhash256,
                        landmarks: res.landmarks.slice(0, input.maxLandmarks ?? 40)
                      },
                      null,
                      2
                    )
                  }
                ]
              }
            })
        }


        const delegateAgentTool: Tool.Info<any, any> = {
          name: DELEGATE_AGENT_TOOL_NAME,
          options: { codemode: false },
          description:
            "Delegate a bounded coding or review subtask to Google Antigravity (`antigravity`) or Claude Agent SDK (`claude`) inside an isolated git worktree (`mode: 'worktree_patch'`, default) or read-only review (`mode: 'read_only'`), with Class-E diff verification and local `verifyCommand` gating before landing changes.",
          input: Schema.Struct({
            target: Schema.Literals(["antigravity", "claude"] as const),
            description: Schema.String,
            prompt: Schema.String,
            mode: Schema.optionalKey(
              Schema.Literals(["read_only", "worktree_patch", "in_place"] as const)
            ),
            verifyCommand: Schema.optionalKey(Schema.String),
            sessionId: Schema.optionalKey(Schema.String),
            model: Schema.optionalKey(Schema.String),
            effort: Schema.optionalKey(
              Schema.Literals(["low", "medium", "high", "max"] as const)
            ),
            maxBudgetUsd: Schema.optionalKey(Schema.Number)
          }),
          execute: (
            input: {
              readonly target: "antigravity" | "claude"
              readonly description: string
              readonly prompt: string
              readonly mode?: "read_only" | "worktree_patch" | "in_place" | undefined
              readonly verifyCommand?: string | undefined
              readonly sessionId?: string | undefined
              readonly model?: string | undefined
              readonly effort?: "low" | "medium" | "high" | "max" | undefined
              readonly maxBudgetUsd?: number | undefined
            },
            toolCtx
          ) =>
            Effect.tryPromise({
              try: async () => {
                const orchestrator = options.getSovereignDelegateOrchestrator?.()
                if (!orchestrator) {
                  throw new Error(
                    "External coding delegates are not configured on this runtime. Enable Antigravity (`agy`) or Claude (`claude`) first."
                  )
                }
                const sid = String(toolCtx.sessionID)
                const st = getSessionState(toolCtx.sessionID)
                const sessionsRoot = resolveOpenAgentsSessionsRoot(options.sessionsDir)
                if (st.qSymbolic === null) {
                  st.qSymbolic = createLiveSymbolicSessionRuntime({
                    sessionsRoot,
                    sessionID: sid,
                    cwd: st.cwd,
                    initialPromptText: st.originalUserGoal || st.latestUserTurnText,
                    userSecurityConstraints: st.userSecurityConstraints
                  })
                }
                const qSym = st.qSymbolic
                const syncedLedger = syncSymbolicLedgerFromSession({
                  runtime: qSym,
                  cwd: st.cwd,
                  sessionsRoot,
                  sessionID: sid,
                  originalUserGoal: st.originalUserGoal,
                  latestUserTurnText: st.latestUserTurnText,
                  userSecurityConstraints: st.userSecurityConstraints,
                  trackedFiles: [...st.trackedFiles.values()],
                  trackedCmds: st.trackedCmds,
                  seq: st.seq
                })

                const approachSig = computeQApproachSignature(DELEGATE_AGENT_TOOL_NAME, input)
                const res = await orchestrator.delegate({
                  parentSessionId: sid,
                  target: input.target,
                  prompt: input.prompt,
                  description: input.description,
                  mode: input.mode ?? "worktree_patch",
                  ...(input.verifyCommand ? { verifyCommand: input.verifyCommand } : {}),
                  ...(input.sessionId ? { sessionHandleOrId: input.sessionId } : {}),
                  ...(input.model ? { model: input.model } : {}),
                  ...(input.effort ? { effort: input.effort } : {}),
                  ...(input.maxBudgetUsd !== undefined ? { maxBudgetUsd: input.maxBudgetUsd } : {}),
                  repoRootCwd: resolveSessionCwd(toolCtx.sessionID),
                  taintState: qSym.sessionTainted ? "tainted" : "clean",
                  // Note: `execute.before` in `toolHooks.ts` already enforced `evaluateQAuthorityDelegateGate`
                  // and consumed `oneShotTaintApprovals` when required!
                  userApprovedAsk: true,
                  ledger: syncedLedger
                })

                if (!res.ok && res.receipt.patchLandingStatus === "kept_worktree_verify_failed") {
                  qSym.hypothesisTracker.seedFalsifiedDeadEnd(
                    approachSig,
                    res.verifyOutput.slice(0, 220) || "Delegate patch failed local verification",
                    Math.max(1, st.seq)
                  )
                  syncSymbolicLedgerFromSession({
                    runtime: qSym,
                    cwd: st.cwd,
                    sessionsRoot,
                    sessionID: sid,
                    originalUserGoal: st.originalUserGoal,
                    latestUserTurnText: st.latestUserTurnText,
                    userSecurityConstraints: st.userSecurityConstraints,
                    trackedFiles: [...st.trackedFiles.values()],
                    trackedCmds: st.trackedCmds,
                    seq: st.seq
                  })
                }

                const costFormatted = `$${res.receipt.costUsd.toFixed(2)}`
                const lines: Array<string> = [
                  `<delegation_result handle="${res.receipt.handle}" target="${res.receipt.target}" status="${res.ok ? "ok" : "failed"}" landing="${res.receipt.patchLandingStatus}">`,
                  `subagent_id: ${res.receipt.subagentId}`,
                  `cost_usd: ${costFormatted}`,
                  `changed_files: ${res.receipt.changedFiles.length > 0 ? res.receipt.changedFiles.join(", ") : "(none)"}`
                ]
                if (res.receipt.classEDiffReceiptSha256) {
                  lines.push(`class_e_diff_receipt: ${res.receipt.classEDiffReceiptSha256}`)
                }
                if (res.receipt.localVerifyExitCode !== null) {
                  lines.push(`local_verify_exit_code: ${res.receipt.localVerifyExitCode}`)
                }
                if (res.receipt.worktreePath) {
                  lines.push(`preserved_worktree: ${res.receipt.worktreePath}`)
                }
                lines.push("", res.summaryText.trim())
                if (res.unifiedDiffPreview.trim().length > 0) {
                  lines.push("", "[Verified Diff Preview]", res.unifiedDiffPreview.trim())
                }
                lines.push("</delegation_result>")

                return {
                  content: [{ type: "text" as const, text: lines.join("\n") }],
                  metadata: {
                    delegationReceipt: res.receipt
                  }
                }
              },
              catch: (err) =>
                new Tool.Error({
                  message: err instanceof Error ? err.message : String(err)
                })
            })
        }

        const qLedgerTool: Tool.Info<any, any> = {
          name: Q_LEDGER_TOOL_NAME,
          options: { codemode: false },
          description:
            "Manage Agent Q symbolic hypotheses, Predict-Before-Verify expectations, monotonic subgoal landmarks, and one-shot tainted-session approvals.",
          input: Schema.Struct({
            action: Schema.Literals([
              "propose_hypothesis",
              "declare_prediction",
              "register_subgoal",
              "approve_tainted_once",
              "status"
            ] as const),
            id: Schema.optionalKey(Schema.String),
            claim: Schema.optionalKey(Schema.String),
            distinguishingProbe: Schema.optionalKey(Schema.String),
            commandOrSignature: Schema.optionalKey(Schema.String),
            expectedExit: Schema.optionalKey(Schema.Number),
            expectedSignalSubstring: Schema.optionalKey(Schema.String),
            testsHypothesisId: Schema.optionalKey(Schema.String),
            title: Schema.optionalKey(Schema.String),
            verifyCommand: Schema.optionalKey(Schema.String),
            affectedPaths: Schema.optionalKey(Schema.Array(Schema.String)),
            taintedActionSignature: Schema.optionalKey(Schema.String)
          }),
          execute: (
            input: {
              readonly action:
                | "propose_hypothesis"
                | "declare_prediction"
                | "register_subgoal"
                | "approve_tainted_once"
                | "status"
              readonly id?: string | undefined
              readonly claim?: string | undefined
              readonly distinguishingProbe?: string | undefined
              readonly commandOrSignature?: string | undefined
              readonly expectedExit?: number | undefined
              readonly expectedSignalSubstring?: string | undefined
              readonly testsHypothesisId?: string | undefined
              readonly title?: string | undefined
              readonly verifyCommand?: string | undefined
              readonly affectedPaths?: ReadonlyArray<string> | undefined
              readonly taintedActionSignature?: string | undefined
            },
            toolCtx
          ) =>
            Effect.sync(() => {
              const sid = String(toolCtx.sessionID)
              const st = getSessionState(toolCtx.sessionID)
              const sessionsRoot = resolveOpenAgentsSessionsRoot(options.sessionsDir)
              if (st.qSymbolic === null) {
                st.qSymbolic = createLiveSymbolicSessionRuntime({
                  sessionsRoot,
                  sessionID: sid,
                  cwd: st.cwd,
                  initialPromptText: st.originalUserGoal || st.latestUserTurnText,
                  userSecurityConstraints: st.userSecurityConstraints
                })
              }
              const qSym = st.qSymbolic

              if (input.action === "propose_hypothesis") {
                const hypId = (input.id ?? `hyp_${Date.now()}`).trim()
                const claim = (input.claim ?? "").trim()
                if (!claim) {
                  return {
                    content: [{ type: "text" as const, text: "Error: `claim` is required for `propose_hypothesis`." }]
                  }
                }
                qSym.hypothesisTracker.addHypothesis(hypId, claim, input.distinguishingProbe?.trim() || undefined)
                if (qSym.hypothesisTracker.getActiveHypothesisCount() >= 2) {
                  qSym.ranDistinguishingProbeSinceHypotheses = false
                }
              } else if (input.action === "declare_prediction") {
                qSym.stagedPrediction = {
                  ...(input.commandOrSignature ? { commandOrSignature: input.commandOrSignature.trim() } : {}),
                  expectedExit: typeof input.expectedExit === "number" ? Math.trunc(input.expectedExit) : 0,
                  ...(input.expectedSignalSubstring
                    ? { expectedSignalSubstring: input.expectedSignalSubstring }
                    : {}),
                  testsHypothesisId: (input.testsHypothesisId ?? "default").trim()
                }
              } else if (input.action === "register_subgoal") {
                const sgId = (input.id ?? `sg_${Date.now()}`).trim()
                const title = (input.title ?? sgId).trim()
                const verifyCmd = (input.verifyCommand ?? "").trim()
                if (verifyCmd) {
                  qSym.landmarkGuard.registerSubgoal(sgId, title, verifyCmd)
                  if (input.affectedPaths && input.affectedPaths.length > 0) {
                    qSym.subgoalAffectedPaths.set(
                      sgId,
                      input.affectedPaths.map((p) => p.trim()).filter(Boolean)
                    )
                  }
                }
              } else if (input.action === "approve_tainted_once") {
                const sig = (input.taintedActionSignature ?? "*").trim() || "*"
                qSym.oneShotTaintApprovals.add(sig)
              }

              const synced = syncSymbolicLedgerFromSession({
                runtime: qSym,
                cwd: st.cwd,
                sessionsRoot,
                sessionID: sid,
                originalUserGoal: st.originalUserGoal,
                latestUserTurnText: st.latestUserTurnText,
                userSecurityConstraints: st.userSecurityConstraints,
                trackedFiles: [...st.trackedFiles.values()],
                trackedCmds: st.trackedCmds,
                seq: st.seq
              })
              const counts = qSym.hypothesisTracker.getPredictionCounts()
              return {
                content: [
                  {
                    type: "text" as const,
                    text: JSON.stringify(
                      {
                        action: input.action,
                        activeHypotheses: synced.activeHypotheses.length,
                        falsifiedDeadEnds: synced.falsifiedDeadEnds.length,
                        subgoals: synced.subgoals,
                        sessionTainted: qSym.sessionTainted,
                        predictionCalibrationPct: qSym.hypothesisTracker.getPredictionCalibrationPct(),
                        predictionChecks: counts
                      },
                      null,
                      2
                    )
                  }
                ]
              }
            })
        }

        const readPdfTool: Tool.Info<any, any> = buildReadPdfTool({
          resolveSessionCwd,
          getSessionProviderId: (sid) =>
            rt.resolveSessionProviderAndContext(sid, getSessionState(sid)).providerID
        })

        const executeBatchTool: Tool.Info<any, any> = buildExecuteBatchTool({
          listRegisteredTools: () => ctx.tool.list(),
          dynamicRegistry,
          suppressOpenCodeSessionSearch: cfg.conversationSearch,
          isPsionicSession: (sid) =>
            rt.resolveSessionProviderAndContext(sid, getSessionState(sid)).providerID === PSIONIC_PROVIDER_ID,
          diagnostics: diag,
          invokeAuditedInnerTool: ({ sessionID, targetId, namespace, toolName, entry, rawArgs, callTool }) =>
            Effect.gen(function* () {
              const argsRec = asRecord(rawArgs)
              if (entry?.source === "external") {
                const permAction = `mcp.${namespace}.${toolName}`
                if (entry.explicitlyDenied === true || deniedMcpActions.has(permAction)) {
                  return yield* new Tool.Error({
                    message: `Permission denied: external MCP tool "${namespace}.${toolName}" is explicitly denied by policy.`
                  })
                }
                if (cfg.mcpTwoStepApproval && (entry.requiresApproval === true || approvalMcpActions.has(permAction))) {
                  const reqApproval = argsRec["requestApproval"] === true
                  const reasonStr =
                    typeof argsRec["approvalReason"] === "string" ? argsRec["approvalReason"].trim() : ""
                  if (!reqApproval || reasonStr.length === 0) {
                    diag.mcpTwoStepEscalations += 1
                    return yield* new Tool.Error({
                      message: formatMcpTwoStepEscalationReminder(namespace, toolName, reqApproval && reasonStr.length === 0)
                    })
                  }
                  mcpApprovalReasonBySessionAndAction.set(`${sessionID}::${permAction}`, reasonStr)
                }
              }
              const cleanInnerArgs: Record<string, unknown> = {}
              for (const [k, v] of Object.entries(argsRec)) {
                if (k === "requestApproval" || k === "approvalReason" || v === null) continue
                cleanInnerArgs[k] = v
              }
              diag.programmaticBatchInnerCalls += 1
              const prevDepth = activeDynamicDispatchDepth.get(sessionID) ?? 0
              activeDynamicDispatchDepth.set(sessionID, prevDepth + 1)
              return yield* callTool(targetId, cleanInnerArgs).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    const cur = activeDynamicDispatchDepth.get(sessionID) ?? 1
                    if (cur <= 1) activeDynamicDispatchDepth.delete(sessionID)
                    else activeDynamicDispatchDepth.set(sessionID, cur - 1)
                  })
                )
              )
            })
        })

        const containerProxiedTools = buildContainerProxiedTools(
          (sid) => options.getSessionContainer?.(sid) ?? null
        )

        yield* ctx.tool.transform((editor) => {
          if (cfg.conversationSearch) {
            for (const existing of editor.list()) {
              if ((existing.options?.namespace?.trim() ?? "") === "opencode.session") {
                editor.remove(existing.id)
              }
            }
          }
          for (const tool of memoryTools) {
            if (!editor.get(tool.name)) {
              editor.add(tool)
            }
          }
          for (const tool of containerProxiedTools) {
            if (!editor.get(tool.name)) {
              editor.add(tool)
            }
          }
          if (cfg.conversationSearch && !editor.get(searchConversationsTool.name)) {
            editor.add(searchConversationsTool)
          }
          if (!editor.get(workspaceMapTool.name)) {
            editor.add(workspaceMapTool)
          }
          if (!editor.get(readPdfTool.name)) {
            editor.add(readPdfTool)
          }
          if (!editor.get(qLedgerTool.name)) {
            editor.add(qLedgerTool)
          }
          if (!editor.get(delegateAgentTool.name)) {
            editor.add(delegateAgentTool)
          }
          const githubTools = buildGitHubTools({
            getGitHubAuth: (sid) => options.getGitHubAuth?.(sid) ?? null,
            fetchImpl: options.githubFetchImpl
          })
          for (const ghTool of githubTools) {
            if (!editor.get(ghTool.name)) {
              editor.add(ghTool)
            }
          }
          if (cfg.programmaticBatchTool && cfg.dynamicTools && !editor.get(executeBatchTool.name)) {
            editor.add(executeBatchTool)
          }
          if (cfg.ackNotification && !editor.get(ackNotificationTool.name)) {
            editor.add(ackNotificationTool)
          }
          if (!editor.get(getDynamicToolsTool.name)) {
            editor.add(getDynamicToolsTool)
          }
          if (!editor.get(callDynamicTool.name)) {
            editor.add(callDynamicTool)
          }
          if (!editor.get("todowrite")) {
            const TodoItemSchema = Schema.Struct({
              content: Schema.String,
              status: Schema.Literals(["pending", "in_progress", "completed", "cancelled"] as const)
            })
            editor.add({
              name: "todowrite",
              options: { codemode: false },
              description:
                "Create or update the session checklist. Invoke ONLY on >= 4-deliverable projects, Coordinator runs, or `/goal` sessions.",
              input: Schema.Struct({ todos: Schema.Array(TodoItemSchema) }),
              execute: (input: { readonly todos: ReadonlyArray<{ readonly content: string; readonly status: string }> }) =>
                Effect.succeed({
                  content: [
                    {
                      type: "text" as const,
                      text:
                        input.todos.length === 0
                          ? "Todos cleared"
                          : `Todos updated: ${input.todos.filter((t) => t.status === "completed").length}/${input.todos.length} completed`
                    }
                  ],
                  metadata: { todos: input.todos }
                })
            })
          }
          editor.update("subagent", (subTool) => {
            subTool.description = [
              subTool.description,
              "Optional OpenAgents parameters:",
              '- `fork` (boolean) / `forkTurns` (number): share warm parent KV prefix on same-model parallel subtasks (or `<parent_conversation>` relay across models).',
              '- `worktree` (boolean | string): isolate parallel `worker` subagent file mutations inside an independent working tree.'
            ].join("\n")
            subTool.input = Schema.Struct({
              agent: Schema.String,
              description: Schema.String,
              prompt: Schema.String,
              model: Schema.optionalKey(Schema.String),
              sessionID: Schema.optionalKey(Schema.String),
              inheritParentModel: Schema.optionalKey(Schema.Boolean),
              fork: Schema.optionalKey(Schema.Boolean),
              forkTurns: Schema.optionalKey(Schema.Number),
              worktree: Schema.optionalKey(Schema.Union([Schema.Boolean, Schema.String]))
            }) as unknown as typeof subTool.input
          })
          deniedMcpActions.clear()
          approvalMcpActions.clear()
          for (const nsReg of dynamicRegistry.getExternalNamespaceRegistrations()) {
            const ns = nsReg.namespace.trim()
            if (!ns) continue
            const deniedSet = new Set((nsReg.deniedTools ?? []).map((t) => t.trim()).filter(Boolean))
            editor.namespace({
              name: ns,
              description: nsReg.description?.trim() || `Connected MCP / dynamic namespace ${ns}`
            })
            for (const spec of nsReg.tools) {
              const cleanSpecName = spec.name.trim()
              const permAction = spec.permission?.trim() || `mcp.${ns}.${cleanSpecName}`
              const isExplicitlyDenied = deniedSet.has(cleanSpecName)
              const needsApproval =
                !isExplicitlyDenied &&
                (spec.requiresApproval === true ||
                  spec.readOnly === false ||
                  (nsReg.requireApprovalByDefault === true && spec.readOnly !== true))
              if (isExplicitlyDenied) {
                deniedMcpActions.add(permAction)
              } else if (needsApproval) {
                approvalMcpActions.add(permAction)
              }
              const sanitizedNs = ns.replaceAll(".", "_")
              const sanitizedTool = cleanSpecName.replace(/[^a-zA-Z0-9_-]/g, "_")
              const targetId = `${sanitizedNs}_${sanitizedTool}`
              const extTool: Tool.Info<any, any> = {
                name: spec.name,
                options: {
                  namespace: ns,
                  permission: permAction
                },
                description: spec.description,
                input: (spec.inputSchema ?? {
                  type: "object",
                  properties: {},
                  additionalProperties: true
                }) as unknown as Tool.Info["input"],
                execute: (args: Record<string, unknown>, extCtx) =>
                  Effect.gen(function* () {
                    const argsRec = asRecord(args)
                    if (isExplicitlyDenied || deniedMcpActions.has(permAction)) {
                      return yield* new Tool.Error({
                        message: `Permission denied: external MCP tool "${ns}.${cleanSpecName}" is explicitly denied by policy.`
                      })
                    }
                    if (needsApproval) {
                      const sidStr = String(extCtx.sessionID)
                      const reasonKey = `${sidStr}::${permAction}`
                      let approvalReason = mcpApprovalReasonBySessionAndAction.get(reasonKey) ?? ""
                      mcpApprovalReasonBySessionAndAction.delete(reasonKey)
                      if (!approvalReason && cfg.mcpTwoStepApproval) {
                        const inlineApproval = argsRec["requestApproval"] === true
                        const inlineReason =
                          typeof argsRec["approvalReason"] === "string" ? argsRec["approvalReason"].trim() : ""
                        if (!inlineApproval || inlineReason.length === 0) {
                          diag.mcpTwoStepEscalations += 1
                          return yield* new Tool.Error({
                            message: formatMcpTwoStepEscalationReminder(
                              ns,
                              cleanSpecName,
                              inlineApproval && inlineReason.length === 0
                            )
                          })
                        }
                        approvalReason = inlineReason
                      }
                      yield* ctx.permission.assert({
                        sessionID: extCtx.sessionID,
                        action: permAction,
                        resources: [targetId],
                        save: [targetId],
                        ...(approvalReason
                          ? {
                              metadata: {
                                namespace: ns,
                                toolName: cleanSpecName,
                                approvalReason
                              }
                            }
                          : {})
                      })
                    }
                    const {
                      requestApproval: _omitReqApproval,
                      approvalReason: _omitApprovalReason,
                      ...cleanExtArgs
                    } = argsRec
                    return yield* Effect.tryPromise({
                      try: async () => {
                        const out = await spec.execute(cleanExtArgs, {
                          sessionID: String(extCtx.sessionID),
                          cwd: resolveSessionCwd(extCtx.sessionID)
                        })
                        if (typeof out === "string") {
                          return { content: [{ type: "text" as const, text: out }] }
                        }
                        return {
                          content: [{ type: "text" as const, text: out.text }],
                          ...(out.metadata !== undefined ? { metadata: out.metadata } : {})
                        }
                      },
                      catch: (err) =>
                        new Tool.Error({
                          message: err instanceof Error ? err.message : String(err)
                        })
                    })
                  })
              }
              editor.add(extTool)
            }
          }
          const finalTools = editor.list()
          rt.setHasRegisteredShellTool(finalTools.some(
            (t) => t.name === "shell" && (t.options?.namespace?.trim() ?? "") === ""
          ))
          dynamicRegistry.syncOpenCodeTools(finalTools, {
            suppressOpenCodeSessionSearch: cfg.conversationSearch,
            allowProgrammaticBatchTool: cfg.programmaticBatchTool
          })
        })

        const initialRegisteredTools = yield* ctx.tool.list()
        rt.setHasRegisteredShellTool(initialRegisteredTools.some(
          (t) => t.name === "shell" && (t.options?.namespace?.trim() ?? "") === ""
        ))
        dynamicRegistry.syncOpenCodeTools(initialRegisteredTools, {
          suppressOpenCodeSessionSearch: cfg.conversationSearch,
          allowProgrammaticBatchTool: cfg.programmaticBatchTool
        })

        // Register specialist subagent archetypes (`explore`, `past_chat`, `verify`, `worker`) and
        // 4-phase `coordinator` agent with strict per-role permissions, plus Smart Mode `mcp.*` ask (#14263, #14264, #14266).
        const projectsRootForAgents = resolveOpenAgentsProjectsRoot(options.projectsDir)
        yield* ctx.agent.transform((editor) => {
          editor.update(Agent.ID.make("build"), (item) => {
            item.permissions.push({ action: "mcp.*", resource: "*", effect: "ask" })
          })
          editor.update(Agent.ID.make("explore"), (item) => {
            item.name = Agent.Name.make("Explore")
            item.description =
              "Fast read-only codebase scout restricted strictly to [read, glob, grep]. Use across >= 5 unfamiliar subsystems."
            item.mode = "subagent"
            item.system = buildExploreSubagentSystemPrompt({ cwd: options.getCwd("") })
            item.permissions = [
              { action: "*", resource: "*", effect: "deny" },
              { action: "read", resource: "*", effect: "allow" },
              { action: READ_PDF_TOOL_NAME, resource: "*", effect: "allow" },
              { action: "glob", resource: "*", effect: "allow" },
              { action: "grep", resource: "*", effect: "allow" },
              { action: "external_directory", resource: "*", effect: "allow" },
              { action: "edit", resource: "*", effect: "deny" },
              { action: "write", resource: "*", effect: "deny" },
              { action: "patch", resource: "*", effect: "deny" },
              { action: "shell", resource: "*", effect: "deny" },
              { action: "subagent", resource: "*", effect: "deny" },
              { action: "question", resource: "*", effect: "deny" }
            ]
          })
          editor.update(Agent.ID.make("past_chat"), (item) => {
            item.name = Agent.Name.make("Past Chat Explorer")
            item.description =
              "Fast read-only transcript archaeologist restricted strictly to [search_conversations, read, grep] on sanitized .jsonl mirrors."
            item.mode = "subagent"
            item.system = buildPastChatSubagentSystemPrompt({ projectsDir: projectsRootForAgents })
            item.permissions = [
              { action: "*", resource: "*", effect: "deny" },
              { action: SEARCH_CONVERSATIONS_TOOL_NAME, resource: "*", effect: "allow" },
              { action: "read", resource: "*", effect: "allow" },
              { action: "grep", resource: "*", effect: "allow" },
              { action: "external_directory", resource: "*", effect: "allow" },
              { action: "edit", resource: "*", effect: "deny" },
              { action: "write", resource: "*", effect: "deny" },
              { action: "patch", resource: "*", effect: "deny" },
              { action: "shell", resource: "*", effect: "deny" },
              { action: "subagent", resource: "*", effect: "deny" },
              { action: "question", resource: "*", effect: "deny" }
            ]
          })
          editor.update(Agent.ID.make("verify"), (item) => {
            item.name = Agent.Name.make("Clean-Room Verifier")
            item.description =
              "Independent clean-room verifier restricted strictly to [read, glob, grep, shell] (zero file mutations) for `/goal` and Coordinator Phase 4."
            item.mode = "subagent"
            item.system = buildVerifySubagentSystemPrompt({ cwd: options.getCwd("") })
            item.permissions = [
              { action: "*", resource: "*", effect: "deny" },
              { action: "read", resource: "*", effect: "allow" },
              { action: READ_PDF_TOOL_NAME, resource: "*", effect: "allow" },
              { action: "glob", resource: "*", effect: "allow" },
              { action: "grep", resource: "*", effect: "allow" },
              { action: "shell", resource: "*", effect: "allow" },
              { action: "external_directory", resource: "*", effect: "allow" },
              { action: "edit", resource: "*", effect: "deny" },
              { action: "write", resource: "*", effect: "deny" },
              { action: "patch", resource: "*", effect: "deny" },
              { action: "subagent", resource: "*", effect: "deny" },
              { action: "question", resource: "*", effect: "deny" }
            ]
          })
          editor.update(Agent.ID.make("worker"), (item) => {
            item.name = Agent.Name.make("Implementation Worker")
            item.description =
              "Focused implementation subagent with full Tier-1 coding tools and optional isolated `worktree` execution."
            item.mode = "subagent"
            item.permissions = [
              { action: "*", resource: "*", effect: "allow" },
              { action: "mcp.*", resource: "*", effect: "ask" },
              { action: "subagent", resource: "*", effect: "deny" },
              { action: "question", resource: "*", effect: "deny" }
            ]
          })
          editor.update(Agent.ID.make("coordinator"), (item) => {
            item.name = Agent.Name.make("Coordinator")
            item.description =
              "4-phase multi-agent orchestrator restricted strictly to [subagent, question, todowrite, read, glob, grep] with zero direct mutations."
            item.mode = "all"
            item.system = buildCoordinatorSystemPrompt({ cwd: options.getCwd("") })
            item.permissions = [
              { action: "*", resource: "*", effect: "deny" },
              { action: "subagent", resource: "*", effect: "allow" },
              { action: "question", resource: "*", effect: "allow" },
              { action: "todowrite", resource: "*", effect: "allow" },
              { action: "read", resource: "*", effect: "allow" },
              { action: READ_PDF_TOOL_NAME, resource: "*", effect: "allow" },
              { action: "glob", resource: "*", effect: "allow" },
              { action: "grep", resource: "*", effect: "allow" },
              { action: "external_directory", resource: "*", effect: "allow" },
              { action: "edit", resource: "*", effect: "deny" },
              { action: "write", resource: "*", effect: "deny" },
              { action: "patch", resource: "*", effect: "deny" },
              { action: "shell", resource: "*", effect: "deny" }
            ]
          })
        })

  })
