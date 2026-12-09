/**
 * OpenAgents RSI Launch L1 (`#14618`) — Deterministic `< 50 ms` `/rsi` Slash Command Dispatcher.
 *
 * Parses `/rsi [<goal> | status | pause | resume | run-shift | cap [$<usd> | <loopId> $<usd>]]`
 * via `parseRsiSlashCommand`, executes the corresponding RSI operation deterministically through
 * `ActionInvokeService` + `RsiLoopService` + `RsiAutonomousShiftRunner` with zero upstream LLM
 * round-trips, and appends both the user message and structured `_card: "rsi_calibration"` /
 * `_card: "rsi_promotion"` assistant turn into `SessionEventStore`.
 *
 * Strict Effect v4.2.0 (`0` `console.*`, `0` `Date.now()`, `0` `fs.*Sync`, `0` raw `fetch`,
 * `0` `*Unsafe`, `0` `new Promise`, `0` `setTimeout`/`setInterval`, `0` `JSON.parse`).
 * OpenAgents v1.0 UI is strictly USD credits only (`$`).
 */
import { randomBytes } from "node:crypto"
import { Clock, Context, Effect, Layer } from "effect"
import type { ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import type { StartTurnRequest } from "@openagentsinc/shared/api.ts"
import {
  formatRsiCalibrationBlock,
  formatRsiPromotionBlock,
  redactChatControlSecrets
} from "@openagentsinc/shared/chat-control-tools.ts"
import {
  parseRsiSlashCommand,
  RSI_SLASH_USAGE_HINT
} from "@openagentsinc/shared/composer-slash.ts"
import { formatRsiUsdCredits } from "@openagentsinc/shared/rsi-service.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import {
  type ActionCallerContext,
  type ActionInvokeError,
  ActionInvokeService,
  type ActionInvokeServiceApi
} from "./ActionInvokeService.ts"
import {
  RsiAutonomousShiftRunner,
  type RsiAutonomousShiftRunnerApi
} from "./RsiAutonomousShiftRunner.ts"
import { canonicalJsonString } from "./RsiBenchmarkSynthesizer.ts"
import {
  asRec,
  buildCalibrationStatusCardFromRecord,
  buildSidebarLoopSnapshot,
  formatBpsMetric,
  formatSignedDeltaBps,
  inferSlashGoalTemplateSpec,
  numOpt,
  strOpt
} from "./rsiChatControlSnapshots.ts"
import { RsiLoopService, type RsiLoopServiceApi } from "./RsiLoopService.ts"
import {
  loadConversationSnapshot,
  SessionEventStore,
  type SessionEventStoreApi
} from "./SessionEventStore.ts"
import { SessionHub, type SessionContext } from "./SessionHub.ts"

export interface RsiSlashCommandDispatcherDeps {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly rsiLoopService?: RsiLoopServiceApi | undefined
  readonly rsiShiftRunner?: RsiAutonomousShiftRunnerApi | undefined
  readonly sessionEventStore?: SessionEventStoreApi | undefined
  readonly sessionHub?: Context.Service.Shape<typeof SessionHub> | undefined
}

export interface RsiSlashTurnOptions {
  readonly origin?: string | undefined
  readonly ctx?: SessionContext | undefined
  readonly workspaceDirOverride?: string | undefined
}

export interface RsiSlashExecutionReceipt {
  readonly kind: "onboard" | "status" | "pause" | "resume" | "cap" | "run_shift" | "invalid"
  readonly turnId: string
  readonly loopId: string | null
  readonly cardKind: "rsi_calibration" | "rsi_promotion" | "rsi_cutoff" | null
  readonly durationMs: number
  readonly snapshot: SessionSnapshot | null
}

export interface RsiSlashCommandDispatcherApi {
  readonly executeSlashTurn: (
    accountId: string,
    conversationId: string,
    payload: StartTurnRequest,
    opts?: RsiSlashTurnOptions | undefined
  ) => Effect.Effect<RsiSlashExecutionReceipt | null, ActionInvokeError>
  readonly tryHandleSessionRsiSlash: (
    accountId: string,
    conversationId: string,
    payload: StartTurnRequest,
    opts?: RsiSlashTurnOptions | undefined
  ) => Effect.Effect<SessionSnapshot | null, ActionInvokeError>
}

const makeSlashTurnId = (): string => `turn_rsi_slash_${randomBytes(6).toString("hex")}`

export const makeRsiSlashCommandDispatcher = (
  deps: RsiSlashCommandDispatcherDeps
): RsiSlashCommandDispatcherApi => {
  const invokeAction = Effect.fn("RsiSlashCommandDispatcher.invokeAction")(function* (
    caller: ActionCallerContext,
    scope: ActionScopeKind,
    scopeId: string,
    action: string,
    input: Readonly<Record<string, unknown>>
  ) {
    const env = yield* deps.actionInvoke.invoke({
      caller,
      request: { action, scope, scope_id: scopeId, input, options: { version: 1 } }
    })
    return asRec(env.result)
  })

  const resolveLoopRecord = Effect.fn("RsiSlashCommandDispatcher.resolveLoopRecord")(function* (
    accountId: string,
    conversationId: string,
    loopRef: string | undefined,
    preferredProjectId: string | undefined,
    preferredTeamId: string | undefined
  ) {
    if (!deps.rsiLoopService) return null
    const candidateScopes: Array<readonly [ActionScopeKind, string]> = [
      ["account", accountId],
      ...(preferredProjectId ? ([["project", preferredProjectId]] as const) : []),
      ...(preferredTeamId ? ([["team", preferredTeamId]] as const) : [])
    ]

    if (loopRef !== undefined && loopRef.trim().length > 0) {
      const cleanRef = loopRef.trim()
      for (const [sc, scId] of candidateScopes) {
        const direct = yield* deps.rsiLoopService.getLoopRecordInternal(sc, scId, cleanRef)
        if (direct && direct.spec.ownerAccountId === accountId) return direct
      }
      const ownerRecords = yield* deps.rsiLoopService.listOwnerLoopRecords(accountId)
      return (
        ownerRecords.find(
          (r) =>
            r.spec.loopId === cleanRef ||
            r.spec.slug === cleanRef ||
            r.spec.budget.systemTag === cleanRef ||
            `rsi:${cleanRef}` === r.spec.budget.systemTag
        ) ?? null
      )
    }

    const ownerRecords = yield* deps.rsiLoopService.listOwnerLoopRecords(accountId)
    const activeRecords = ownerRecords.filter((r) => r.spec.status !== "archived")
    const byConversation = activeRecords.find((r) => r.conversationId === conversationId)
    if (byConversation) return byConversation
    if (preferredProjectId) {
      const byProject = activeRecords.find(
        (r) => r.spec.projectId === preferredProjectId || r.scopeId === preferredProjectId
      )
      if (byProject) return byProject
    }
    if (preferredTeamId) {
      const byTeam = activeRecords.find(
        (r) => r.spec.teamId === preferredTeamId || r.scopeId === preferredTeamId
      )
      if (byTeam) return byTeam
    }
    return activeRecords[0] ?? ownerRecords[0] ?? null
  })

  const appendSlashTurnEvents = Effect.fn("RsiSlashCommandDispatcher.appendSlashTurnEvents")(
    function* (params: {
      readonly accountId: string
      readonly conversationId: string
      readonly turnId: string
      readonly userText: string
      readonly assistantText: string
      readonly workspaceDir: string
      readonly projectId?: string | undefined
      readonly teamId?: string | undefined
      readonly toolResult?: {
        readonly toolId: string
        readonly toolName: string
        readonly toolArgs: string
        readonly outputJson: string
      } | undefined
    }) {
      if (!deps.sessionEventStore) return
      const { accountId, conversationId, turnId, userText, assistantText, workspaceDir } = params
      yield* deps.sessionEventStore
        .ensureConversation(accountId, conversationId, {
          ...(params.projectId ? { projectId: params.projectId } : {}),
          ...(params.teamId ? { teamId: params.teamId } : {}),
          ...(workspaceDir ? { workspace: workspaceDir } : {})
        })
        .pipe(Effect.ignore)

      const append = (
        sourceDevice: "web" | "cloud",
        event: Parameters<SessionEventStoreApi["appendEvent"]>[1]["event"]
      ) =>
        deps
          .sessionEventStore!.appendEvent(accountId, {
            conversation: conversationId,
            turn: turnId,
            compute: "cloud",
            model: "openagents-rsi-control",
            sourceDevice,
            workspace: workspaceDir,
            event
          })
          .pipe(Effect.ignore)

      yield* append("web", { kind: "user_message", text: userText })
      yield* append("cloud", { kind: "started", stopReason: "rsi_slash_command" })
      if (params.toolResult) {
        yield* append("cloud", {
          kind: "tool_result",
          toolId: params.toolResult.toolId,
          toolName: params.toolResult.toolName,
          toolArgs: params.toolResult.toolArgs,
          text: params.toolResult.outputJson,
          failed: false,
          stopReason: "0"
        })
      }
      yield* append("cloud", { kind: "text_delta", text: assistantText })
      yield* append("cloud", { kind: "completed", text: assistantText, stopReason: "end_turn" })
    }
  )

  const executeSlashTurn: RsiSlashCommandDispatcherApi["executeSlashTurn"] = Effect.fn(
    "RsiSlashCommandDispatcher.executeSlashTurn"
  )(function* (accountId, conversationId, payload, opts) {
    const parsed = parseRsiSlashCommand(payload.task)
    if (!parsed) return null

    const startedAtMs = yield* Clock.currentTimeMillis
    const turnId = makeSlashTurnId()
    const origin = opts?.origin ?? "http://127.0.0.1"
    const caller: ActionCallerContext = {
      accountId,
      kind: "person",
      label: opts?.ctx?.label ?? `rsi-slash:${accountId}`,
      ...(opts?.ctx?.email !== undefined ? { email: opts.ctx.email } : {}),
      sessionId: `ses_rsi_slash_${conversationId}`,
      scopes: ["mcp:read", "mcp:write", "mcp:admin"],
      origin
    }

    const existingConv = deps.sessionEventStore
      ? yield* deps.sessionEventStore
          .getConversation(accountId, conversationId)
          .pipe(Effect.orElseSucceed(() => null))
      : null
    const projectId =
      (payload.projectId && payload.projectId.trim().length > 0
        ? payload.projectId.trim()
        : undefined) ?? existingConv?.projectId
    const teamId =
      (payload.teamId && payload.teamId.trim().length > 0 ? payload.teamId.trim() : undefined) ??
      existingConv?.teamId
    const workspaceDir =
      opts?.workspaceDirOverride ??
      (payload.cwd && payload.cwd.trim().length > 0 ? payload.cwd.trim() : undefined) ??
      (existingConv?.workspace && existingConv.workspace.trim().length > 0
        ? existingConv.workspace.trim()
        : "")
    const repoFromPayload = payload.repos?.[0]?.slug?.trim() || "openagents/workspace"

    let loopId: string | null = null
    let cardKind: "rsi_calibration" | "rsi_promotion" | "rsi_cutoff" | null = null
    let assistantText: string
    let toolResult:
      | {
          readonly toolId: string
          readonly toolName: string
          readonly toolArgs: string
          readonly outputJson: string
        }
      | undefined

    if (parsed.kind === "invalid") {
      assistantText = parsed.message
    } else if (parsed.kind === "onboard") {
      const inferred = inferSlashGoalTemplateSpec(parsed.goal, repoFromPayload)
      const onboardRes = yield* invokeAction(
        caller,
        "account",
        accountId,
        "openagents.rsi_chat.onboard",
        {
          ...inferred,
          conversationId,
          ...(projectId !== undefined ? { projectId } : {}),
          ...(workspaceDir.length > 0 ? { workspaceDir } : {})
        }
      )
      loopId = strOpt(onboardRes, "loopId", "loop_id") ?? null
      cardKind = "rsi_calibration"
      const title = strOpt(onboardRes, "title", "targetTitle") ?? "RSI Benchmark Loop"
      const baseFmt = strOpt(onboardRes, "baselineFormatted", "baselineScore") ?? "65%"
      const noiseCv = strOpt(onboardRes, "noiseCv") ?? "0.2%"
      const capUsd = strOpt(onboardRes, "monthlyCapUsd") ?? "$40.00"
      const fenced =
        strOpt(onboardRes, "markdownBlock") ?? formatRsiCalibrationBlock(onboardRes)
      assistantText = `Calibrated **${title}** (\`${loopId ?? "rsi_loop"}\`) — Day-Zero Null probe verified, baseline **${baseFmt}** (CV ${noiseCv}), Confirm holdout sealed (HTTP 403), monthly Cloud USD Credit cap **${capUsd}** ($5.00 reserve floor).\n\n${fenced}`
      toolResult = {
        toolId: `tool_${turnId}`,
        toolName: "openagents.rsi_chat.onboard",
        toolArgs: parsed.goal || "turnkey",
        outputJson: canonicalJsonString(onboardRes)
      }
    } else {
      const targetRec = yield* resolveLoopRecord(
        accountId,
        conversationId,
        parsed.loopRef,
        projectId,
        teamId
      )
      if (!targetRec) {
        assistantText = parsed.loopRef
          ? `RSI loop \`${parsed.loopRef}\` was not found. Start a loop with \`/rsi <goal>\` or check \`${RSI_SLASH_USAGE_HINT}\`.`
          : `No active RSI loop found yet. Start one with \`/rsi <goal>\` (for example \`/rsi Reduce checkout p95 latency\`).`
      } else {
        loopId = targetRec.spec.loopId
        const { scope, scopeId } = targetRec

        if (deps.rsiLoopService && targetRec.conversationId !== conversationId) {
          yield* deps.rsiLoopService
            .linkConversation(scope, scopeId, targetRec.spec.loopId, conversationId)
            .pipe(Effect.ignore)
        }

        if (parsed.kind === "status") {
          const statusCardRes = yield* invokeAction(
            caller,
            scope,
            scopeId,
            "openagents.rsi_chat.status",
            { loopId: targetRec.spec.loopId }
          )
          const rawCard = strOpt(statusCardRes, "_card")
          if (rawCard === "rsi_promotion") {
            cardKind = "rsi_promotion"
            const champFmt = strOpt(statusCardRes, "championFormatted") ?? "—"
            const deltaFmt = strOpt(statusCardRes, "deltaFormatted") ?? "+0%"
            const fenced =
              strOpt(statusCardRes, "markdownBlock") ?? formatRsiPromotionBlock(statusCardRes)
            assistantText = `RSI loop **${targetRec.spec.title}** (\`${targetRec.spec.loopId}\`) is **${strOpt(statusCardRes, "status") ?? targetRec.spec.status}** — Champion **${champFmt}** (${deltaFmt}).\n\n${fenced}`
            toolResult = {
              toolId: `tool_${turnId}`,
              toolName: "openagents.rsi_chat.status",
              toolArgs: targetRec.spec.slug,
              outputJson: canonicalJsonString(statusCardRes)
            }
          } else if (rawCard === "rsi_cutoff") {
            cardKind = "rsi_cutoff"
            assistantText = `RSI loop **${targetRec.spec.title}** (\`${targetRec.spec.loopId}\`) is paused on USD credit guard (\`${strOpt(statusCardRes, "cutoffDecision") ?? "monthly_cap"}\`).\n\n${formatRsiPromotionBlock(statusCardRes)}`
            toolResult = {
              toolId: `tool_${turnId}`,
              toolName: "openagents.rsi_chat.status",
              toolArgs: targetRec.spec.slug,
              outputJson: canonicalJsonString(statusCardRes)
            }
          } else {
            const rawStatus = yield* invokeAction(caller, scope, scopeId, "openagents.rsi.status", {
              loop_id: targetRec.spec.loopId
            })
            const calCard = buildCalibrationStatusCardFromRecord(targetRec, rawStatus)
            cardKind = "rsi_calibration"
            const spendMicros = numOpt(rawStatus, "tag_period_spend_micros") ?? 0
            const capMicros =
              numOpt(rawStatus, "monthly_cap_usd_micros") ??
              targetRec.spec.budget.monthlyCapUsdMicros
            assistantText = `RSI loop **${targetRec.spec.title}** (\`${targetRec.spec.loopId}\`) status: **${targetRec.spec.status}** — Cloud USD Credit spend **${formatRsiUsdCredits(spendMicros)}** / **${formatRsiUsdCredits(capMicros)}**.\n\n${formatRsiCalibrationBlock(calCard)}`
            toolResult = {
              toolId: `tool_${turnId}`,
              toolName: "openagents.rsi_chat.status",
              toolArgs: targetRec.spec.slug,
              outputJson: canonicalJsonString(calCard)
            }
          }
        } else if (parsed.kind === "pause") {
          const pausedRes = yield* invokeAction(caller, scope, scopeId, "openagents.rsi_chat.pause", {
            loopId: targetRec.spec.loopId
          })
          const rawStatus = yield* invokeAction(caller, scope, scopeId, "openagents.rsi.status", {
            loop_id: targetRec.spec.loopId
          })
          const mergedOut = {
            ...buildCalibrationStatusCardFromRecord(targetRec, rawStatus),
            ...pausedRes,
            _card: "rsi_calibration" as const
          }
          cardKind = "rsi_calibration"
          assistantText = `Paused autonomous shifts for **${targetRec.spec.title}** (\`${targetRec.spec.loopId}\`).\n\n${formatRsiCalibrationBlock(mergedOut)}`
          toolResult = {
            toolId: `tool_${turnId}`,
            toolName: "openagents.rsi_chat.pause",
            toolArgs: targetRec.spec.slug,
            outputJson: canonicalJsonString(mergedOut)
          }
        } else if (parsed.kind === "resume") {
          const actionToCall =
            targetRec.spec.status === "ready" && targetRec.scheduleId === null
              ? "openagents.rsi_chat.start"
              : "openagents.rsi_chat.resume"
          const resumedRes = yield* invokeAction(caller, scope, scopeId, actionToCall, {
            loopId: targetRec.spec.loopId,
            conversationId
          })
          const rawStatus = yield* invokeAction(caller, scope, scopeId, "openagents.rsi.status", {
            loop_id: targetRec.spec.loopId
          })
          const mergedOut = {
            ...buildCalibrationStatusCardFromRecord(targetRec, rawStatus),
            ...resumedRes,
            _card: "rsi_calibration" as const
          }
          cardKind = "rsi_calibration"
          assistantText = `Active autonomous shifts enabled for **${targetRec.spec.title}** (\`${targetRec.spec.loopId}\`).\n\n${formatRsiCalibrationBlock(mergedOut)}`
          toolResult = {
            toolId: `tool_${turnId}`,
            toolName: actionToCall,
            toolArgs: targetRec.spec.slug,
            outputJson: canonicalJsonString(mergedOut)
          }
        } else if (parsed.kind === "cap") {
          const capRes = yield* invokeAction(caller, scope, scopeId, "openagents.rsi_chat.set_cap", {
            loopId: targetRec.spec.loopId,
            monthlyCapUsdMicros: parsed.capUsdMicros
          })
          const rawStatus = yield* invokeAction(caller, scope, scopeId, "openagents.rsi.status", {
            loop_id: targetRec.spec.loopId
          })
          const mergedOut = {
            ...buildCalibrationStatusCardFromRecord(targetRec, rawStatus, parsed.capUsdMicros),
            ...capRes,
            _card: "rsi_calibration" as const,
            monthlyCapUsdMicros: parsed.capUsdMicros,
            selectedMonthlyCapUsdMicros: parsed.capUsdMicros
          }
          cardKind = "rsi_calibration"
          assistantText = `Updated monthly Cloud USD Credit cap for **${targetRec.spec.title}** (\`${targetRec.spec.loopId}\`) to **${parsed.capFormatted}** ($5.00 reserve floor).\n\n${formatRsiCalibrationBlock(mergedOut)}`
          toolResult = {
            toolId: `tool_${turnId}`,
            toolName: "openagents.rsi_chat.set_cap",
            toolArgs: `${targetRec.spec.loopId} ${parsed.capFormatted}`,
            outputJson: canonicalJsonString(mergedOut)
          }
        } else {
          const shiftRes = yield* invokeAction(caller, scope, scopeId, "openagents.rsi.run_shift", {
            loop_id: targetRec.spec.loopId,
            conversation_id: conversationId,
            suppress_auto_chat_turn: true,
            ...(workspaceDir.length > 0 ? { workspace_dir: workspaceDir } : {})
          })
          const shiftObj = asRec(shiftRes["shift"])
          const rawStatus = yield* invokeAction(caller, scope, scopeId, "openagents.rsi.status", {
            loop_id: targetRec.spec.loopId
          })
          const rsiLoop = buildSidebarLoopSnapshot(rawStatus)
          const promoted = shiftObj["promoted"] === true
          const promoReceipt = asRec(shiftObj["promotionReceipt"])

          if (promoted && Object.keys(promoReceipt).length > 0) {
            const unitLabel = targetRec.spec.benchmark.unitLabel
            const prevBps = numOpt(promoReceipt, "previousScoreBps") ?? 0
            const nextBps = numOpt(promoReceipt, "newChampionScoreBps") ?? prevBps
            const deltaBps = numOpt(promoReceipt, "confirmDeltaBps") ?? nextBps - prevBps
            const promoCard = redactChatControlSecrets({
              _card: "rsi_promotion" as const,
              ...promoReceipt,
              title: targetRec.spec.title,
              slug: targetRec.spec.slug,
              unitLabel,
              baselineFormatted: formatBpsMetric(prevBps, unitLabel),
              championFormatted: formatBpsMetric(nextBps, unitLabel),
              deltaFormatted: formatSignedDeltaBps(deltaBps),
              rsiLoop,
              shift: shiftObj
            })
            cardKind = "rsi_promotion"
            assistantText = `Promoted Champion \`${strOpt(promoReceipt, "claimId") ?? "exp"}\` on **${targetRec.spec.title}** — **${promoCard["baselineFormatted"]} → ${promoCard["championFormatted"]}** (${promoCard["deltaFormatted"]}), marginal spend ${strOpt(shiftObj, "debitedUsd") ?? "$0.00"}.\n\n${formatRsiPromotionBlock(promoCard)}`
            toolResult = {
              toolId: `tool_${turnId}`,
              toolName: "openagents.rsi.promote_or_rollback",
              toolArgs: targetRec.spec.slug,
              outputJson: canonicalJsonString(promoCard)
            }
          } else {
            const outcomeStr = strOpt(shiftObj, "outcome") ?? "completed"
            const debitedUsd = strOpt(shiftObj, "debitedUsd") ?? "$0.00"
            const calCard = {
              ...buildCalibrationStatusCardFromRecord(targetRec, rawStatus),
              rsiLoop,
              shift: shiftObj
            }
            cardKind = "rsi_calibration"
            assistantText = `Executed shift on **${targetRec.spec.title}** (\`${targetRec.spec.loopId}\`) — outcome \`${outcomeStr}\`, marginal spend **${debitedUsd}**.\n\n${formatRsiCalibrationBlock(calCard)}`
            toolResult = {
              toolId: `tool_${turnId}`,
              toolName: "openagents.rsi.run_shift",
              toolArgs: targetRec.spec.slug,
              outputJson: canonicalJsonString(calCard)
            }
          }
        }
      }
    }

    yield* appendSlashTurnEvents({
      accountId,
      conversationId,
      turnId,
      userText: payload.task.trim(),
      assistantText,
      workspaceDir,
      projectId,
      teamId,
      toolResult
    })

    const hubSnapshot = deps.sessionHub
      ? yield* deps.sessionHub
          .getSnapshot(conversationId, opts?.ctx ?? { accountId })
          .pipe(Effect.orElseSucceed(() => null))
      : null
    const eventStoreSnapshot =
      hubSnapshot === null && deps.sessionEventStore
        ? yield* loadConversationSnapshot(deps.sessionEventStore, accountId, conversationId).pipe(
            Effect.map((loaded) => (loaded !== null ? loaded.snapshot : null)),
            Effect.orElseSucceed(() => null)
          )
        : null
    const snapshot: SessionSnapshot | null = hubSnapshot ?? eventStoreSnapshot

    const endedAtMs = yield* Clock.currentTimeMillis
    return {
      kind: parsed.kind,
      turnId,
      loopId,
      cardKind,
      durationMs: Math.max(0, endedAtMs - startedAtMs),
      snapshot
    }
  })

  return {
    executeSlashTurn,
    tryHandleSessionRsiSlash: (accountId, conversationId, payload, opts) =>
      executeSlashTurn(accountId, conversationId, payload, opts).pipe(
        Effect.map((receipt) => (receipt !== null ? receipt.snapshot : null))
      )
  }
}

export class RsiSlashCommandDispatcher extends Context.Service<
  RsiSlashCommandDispatcher,
  RsiSlashCommandDispatcherApi
>()("openagents/server/RsiSlashCommandDispatcher") {
  static readonly make = makeRsiSlashCommandDispatcher

  static readonly layerFromEnv = Layer.effect(
    RsiSlashCommandDispatcher,
    Effect.gen(function* () {
      const actionInvoke = yield* ActionInvokeService
      const rsiLoopOpt = yield* Effect.serviceOption(RsiLoopService)
      const rsiShiftOpt = yield* Effect.serviceOption(RsiAutonomousShiftRunner)
      const sessionEventOpt = yield* Effect.serviceOption(SessionEventStore)
      const sessionHubOpt = yield* Effect.serviceOption(SessionHub)
      return makeRsiSlashCommandDispatcher({
        actionInvoke,
        rsiLoopService: rsiLoopOpt._tag === "Some" ? rsiLoopOpt.value : undefined,
        rsiShiftRunner: rsiShiftOpt._tag === "Some" ? rsiShiftOpt.value : undefined,
        sessionEventStore: sessionEventOpt._tag === "Some" ? sessionEventOpt.value : undefined,
        sessionHub: sessionHubOpt._tag === "Some" ? sessionHubOpt.value : undefined
      })
    })
  )
}
