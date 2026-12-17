/**
 * `makeChatSessionDriver` — Adapts `ChatSession` to `@openagentsinc/agent/server`'s
 * `PsionicSessionDriver` so `ServerFetch`, `ServerProcess`, `daemon`, `acp`, and
 * `headless` all share one `HttpApi` + `StreamSse` engine spine (`Wave 4A` / `#14808`).
 */
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { InvalidRequestError } from "@openagentsinc/agent/protocol/index.ts"
import type {
  ApprovalSettlementResult,
  CreateSessionDriverContext,
  PsionicSessionDriver,
  PsionicSessionInstance,
  SessionDriverTurnContext
} from "@openagentsinc/agent/server/index.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import { resolveModelContextWindowTokens } from "../chat/compaction.ts"
import type { DecisionGateSettings } from "../chat/decisionGate.ts"
import {
  parseAgentPermissionMode,
  type AgentPermissionMode,
  type ToolApprovalDecision,
  type ToolApprovalRequest
} from "../chat/permissions.ts"
import {
  DEFAULT_REASONING_EFFORT,
  readStoredPreferences,
  type ReasoningEffortProfile
} from "../chat/preferences.ts"
import {
  ChatTurnEvent,
  resolveChatSelection,
  type ChatEndpoint,
  type ChatImageAttachment,
  type ExecutionMode
} from "../chat/provider.ts"
import { ChatSession, type ChatSessionOptions } from "../chat/session.ts"
import { resolveWorkspaceTrustGate } from "../runtime/trust.ts"
import type {
  PlanApprovalDecision,
  PlanApprovalHandler,
  PlanApprovalRequest
} from "../tools/planTools.ts"
import { createDefaultWorkspaceTools, type WorkspaceTool } from "../tools/workspaceTools.ts"
import type { CreateManagedSessionInput } from "./types.ts"

export interface DaemonSessionFactoryContext {
  readonly sessionId: string
  readonly cwd: string
  readonly input: CreateManagedSessionInput
  readonly respawnCount: number
}

export type DaemonSessionFactory = (
  ctx: DaemonSessionFactoryContext
) => Promise<ChatSession> | ChatSession

export interface ChatSessionDriverOptions {
  readonly homeDir?: string | undefined
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
  readonly apiKey?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly trustWorkspace?: boolean | undefined
  readonly enforceWorkspaceTrust?: boolean | undefined
  readonly decisionSettings?: Partial<DecisionGateSettings> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly defaultEndpoint?: ChatEndpoint | undefined
  readonly defaultSessionOptions?: ChatSessionOptions | undefined
  readonly defaultTools?: ReadonlyArray<WorkspaceTool> | undefined
  readonly sessionFactory?: DaemonSessionFactory | undefined
  readonly onPlanApprovalOverride?: PlanApprovalHandler | undefined
}

function settlementToPlanDecision(settlement: ApprovalSettlementResult): PlanApprovalDecision {
  const feedback = settlement.feedback?.trim() || undefined
  if (settlement.decision === "allow-session") {
    return {
      approved: true,
      option: "keep-context-auto-accept",
      clearContext: false,
      nextPermissionMode: "acceptEdits",
      ...(feedback ? { feedback } : {})
    }
  }
  if (settlement.decision === "allow") {
    return {
      approved: true,
      option: "manual-approve",
      clearContext: false,
      nextPermissionMode: "ask",
      ...(feedback ? { feedback } : {})
    }
  }
  return {
    approved: false,
    option: "feedback",
    clearContext: false,
    feedback: feedback ?? "Plan approval requires interactive confirmation."
  }
}

export function makeChatSessionDriver(options: ChatSessionDriverOptions = {}): PsionicSessionDriver {
  return {
    createSession: (ctx: CreateSessionDriverContext) =>
      Effect.tryPromise({
        try: async (): Promise<PsionicSessionInstance> => {
          const cwd = path.resolve(ctx.cwd)
          let title = ctx.request.title?.trim() || "Psionic Code Session"
          let activeTurnCtx: SessionDriverTurnContext | undefined

          const planApprovalBridge: PlanApprovalHandler = async (
            req: PlanApprovalRequest
          ): Promise<PlanApprovalDecision> => {
            if (activeTurnCtx?.signal.aborted) {
              return {
                approved: false,
                option: "cancel",
                clearContext: false,
                feedback: "Plan approval requires interactive confirmation."
              }
            }
            if (options.onPlanApprovalOverride) {
              return options.onPlanApprovalOverride(req)
            }
            if (!activeTurnCtx) {
              return {
                approved: false,
                option: "feedback",
                clearContext: false,
                feedback: "Plan approval requires interactive confirmation."
              }
            }
            const settlement = await Effect.runPromise(
              activeTurnCtx.requestApproval({
                toolName: "exit_plan_mode",
                summary: req.title ? `exit_plan_mode(${req.title})` : "exit_plan_mode(submit plan)",
                rawArgs: JSON.stringify({
                  planPath: req.planPath,
                  ...(req.title ? { title: req.title } : {}),
                  allowedPrompts: req.allowedPrompts
                }),
                reason: req.planContent,
                kind: "plan"
              })
            )
            return settlementToPlanDecision(settlement)
          }

          const requestedPerm =
            (ctx.request.permissionMode
              ? parseAgentPermissionMode(ctx.request.permissionMode)
              : undefined) ?? options.permissionMode

          let session: ChatSession
          if (options.sessionFactory) {
            session = await options.sessionFactory({
              sessionId: ctx.sessionID,
              cwd,
              input: {
                sessionId: ctx.sessionID,
                cwd,
                model: ctx.request.model ?? options.model,
                baseUrl: ctx.request.baseUrl ?? options.baseUrl,
                systemPrompt: ctx.request.systemPrompt ?? options.systemPrompt,
                permissionMode: requestedPerm,
                maxEventBufferSize: ctx.request.maxEventBufferSize
              },
              respawnCount: ctx.respawnCount
            })
            if (
              (session as unknown as { readonly planApprovalHandler?: unknown })
                .planApprovalHandler === undefined
            ) {
              session.setPlanApprovalHandler(planApprovalBridge)
            }
          } else {
            let endpoint: ChatEndpoint
            let catalog: ReadonlyArray<{ readonly id: string }> = []
            let mode: ExecutionMode = cloudCapabilities.cloudEnabled
              ? (options.mode ?? "auto")
              : "local"
            let cloudAuth: ConstructorParameters<typeof ChatSession>[4] = undefined

            if (options.defaultEndpoint) {
              endpoint = {
                ...options.defaultEndpoint,
                ...(ctx.request.model ? { model: ctx.request.model } : {}),
                ...(ctx.request.baseUrl ? { baseUrl: ctx.request.baseUrl } : {})
              }
            } else {
              const selection = await Effect.runPromise(
                resolveChatSelection({
                  mode,
                  model: ctx.request.model ?? options.model,
                  baseUrl: ctx.request.baseUrl ?? options.baseUrl,
                  apiKey: options.apiKey,
                  homeDir: options.homeDir,
                  fetchImpl: options.fetchImpl
                })
              )
              endpoint = selection.endpoint
              catalog = selection.catalog
              mode = cloudCapabilities.cloudEnabled ? selection.mode : "local"
              cloudAuth = cloudCapabilities.cloudEnabled ? selection.cloudAuth : undefined
            }

            const storedPrefs = readStoredPreferences(options.homeDir)
            const effort =
              (ctx.request.reasoningEffort as ReasoningEffortProfile | undefined) ??
              options.reasoningEffort ??
              storedPrefs?.reasoningEffort ??
              DEFAULT_REASONING_EFFORT

            const trustGate =
              options.enforceWorkspaceTrust === false
                ? { trusted: true }
                : await resolveWorkspaceTrustGate(cwd, {
                    homeDir: options.homeDir,
                    trustWorkspaceFlag: options.trustWorkspace,
                    headless: true
                  })

            const tools = options.defaultTools
              ? [...options.defaultTools]
              : createDefaultWorkspaceTools()

            const mergedOpts: ChatSessionOptions = {
              reasoningEffort: effort,
              homeDir: options.homeDir,
              decisionSettings: options.decisionSettings,
              trustedWorkspace: trustGate.trusted,
              onPlanApprovalRequest: planApprovalBridge,
              headless: true,
              ...options.defaultSessionOptions,
              ...(requestedPerm !== undefined ? { permissionMode: requestedPerm } : {})
            }

            session = new ChatSession(
              endpoint,
              ctx.request.systemPrompt ?? options.systemPrompt,
              catalog as never,
              mode,
              cloudAuth,
              tools,
              cwd,
              undefined,
              mergedOpts
            )
          }

          if (requestedPerm !== undefined) {
            session.setPermissionMode(requestedPerm)
          }
          if (ctx.request.model && ctx.request.model.trim().length > 0) {
            session.setModel(ctx.request.model.trim())
          }

          return {
            getTitle: () => title,
            setTitle: (next) => {
              title = next
            },
            getModel: () => session.getEndpoint().model,
            setModel: (next) => session.setModel(next),
            getProvider: () => session.getEndpoint().provider,
            getBaseUrl: () => session.getEndpoint().baseUrl,
            getPermissionMode: () => session.getPermissionMode(),
            setPermissionMode: (next) => {
              const parsed = parseAgentPermissionMode(next)
              if (parsed) session.setPermissionMode(parsed)
            },
            getReasoningEffort: () => session.getReasoningEffort(),
            setReasoningEffort: (next) => {
              session.setReasoningEffort(next as ReasoningEffortProfile)
            },
            getContextWindowTokens: () => resolveModelContextWindowTokens(session.getEndpoint()),
            getAvailableModels: () => {
              const ids = new Set<string>([session.getEndpoint().model])
              for (const item of session.getCatalog()) {
                ids.add(item.id)
              }
              return [...ids]
            },
            runTurn: (turnCtx) =>
              Effect.gen(function* () {
                activeTurnCtx = turnCtx
                let finalText = ""
                let usage: { readonly inputTokens: number; readonly outputTokens: number } | undefined

                const onApprovalRequest = async (
                  req: ToolApprovalRequest
                ): Promise<ToolApprovalDecision> => {
                  if (turnCtx.signal.aborted) return "deny"
                  const settled = await Effect.runPromise(
                    turnCtx.requestApproval({
                      toolName: req.toolName,
                      summary: req.summary,
                      rawArgs: req.rawArgs,
                      reason: req.reason,
                      kind: "permission"
                    })
                  )
                  return settled.decision
                }

                const stream = session.streamTurn(turnCtx.prompt, {
                  signal: turnCtx.signal,
                  fetchImpl: options.fetchImpl,
                  onApprovalRequest,
                  ...(turnCtx.images && turnCtx.images.length > 0
                    ? { images: turnCtx.images as ReadonlyArray<ChatImageAttachment> }
                    : {})
                })

                yield* Stream.runForEach(stream, (ev) =>
                  Effect.gen(function* () {
                    if (ChatTurnEvent.guards.Delta(ev)) {
                      finalText += ev.text
                    } else if (ChatTurnEvent.guards.Done(ev)) {
                      finalText = ev.text
                      if (ev.usage) {
                        usage = {
                          inputTokens: ev.usage.inputTokens,
                          outputTokens: ev.usage.outputTokens
                        }
                      }
                    }
                    yield* turnCtx.emitTurnEvent(ev)
                  })
                ).pipe(
                  Effect.ensuring(
                    Effect.sync(() => {
                      if (activeTurnCtx === turnCtx) {
                        activeTurnCtx = undefined
                      }
                    })
                  )
                )

                return {
                  text: finalText,
                  ...(usage ? { usage } : {})
                }
              }),
            rewind: (req) =>
              Effect.sync(() => {
                const count = req.turns ?? 1
                const res = session.handleInput(`/rewind ${count}`)
                return {
                  ok: res.kind === "rewind" ? res.ok : false,
                  rewoundTurns: res.kind === "rewind" && res.ok ? count : 0,
                  message: "text" in res ? res.text : "Rewind executed"
                }
              }),
            dispose: () =>
              Effect.sync(() => {
                try {
                  session.disposeLsp()
                } catch {
                  // Best-effort cleanup
                }
              }),
            raw: session
          }
        },
        catch: (err) =>
          new InvalidRequestError({
            message: err instanceof Error ? err.message : String(err)
          })
      })
  }
}
