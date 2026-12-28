/**
 * Chat-centric Terminal-Bench turn helpers for `sessionDriver.ts`, keeping `sessionDriver.ts`
 * well below the 2000-LOC thin-core ceiling while wiring `/tbench`, `/bench`, and bare `tbench`
 * directly into every daemon chat session.
 */
import * as Effect from "effect/Effect"
import { getLatestSessionZeratulTelemetry } from "@openagentsinc/agent/psionic-engine/zeratul/index.ts"
import { DEFAULT_TBENCH_TURN_TIMEOUT_SEC } from "@openagentsinc/agent/psionic-engine/turn/stallWatchdog.ts"
import { resolveTBenchModelPricing } from "@openagentsinc/agent/tbench/tbenchPareto.ts"
import {
  formatTBenchWorkbenchPickerMarkdown,
  parseTBenchWorkbenchChatCommand
} from "@openagentsinc/shared/tbench-workbench.ts"
import { tbenchCapabilities } from "#capabilities/tbench"
import type { TBenchControllerLike } from "../capabilities/tbench.types.ts"
import { ChatTurnEvent } from "../chat/provider.ts"
import type { ChatSession } from "../chat/session.ts"
import { TBenchWorkbenchService } from "./tbenchWorkbenchRoutes.ts"

export interface DaemonSessionTBenchBinding {
  readonly workbench: TBenchWorkbenchService
  readonly getOrCreateController: () => TBenchControllerLike | undefined
  readonly getLoadedController: () => TBenchControllerLike | undefined
  readonly disposeEffect: () => Effect.Effect<void>
}

export function createDaemonSessionTBenchBinding(input: {
  readonly sessionId: string
  readonly session: ChatSession
  readonly homeDir: string | undefined
  readonly tbenchWorkbench?: TBenchWorkbenchService | undefined
  readonly createTBenchController?: ((session: ChatSession) => TBenchControllerLike) | undefined
}): DaemonSessionTBenchBinding {
  const workbench =
    input.tbenchWorkbench ?? new TBenchWorkbenchService({ homeDir: input.homeDir })
  let controller: TBenchControllerLike | undefined
  return {
    workbench,
    getLoadedController: () => controller,
    getOrCreateController: () => {
      if (!tbenchCapabilities.tbenchEnabled && !input.createTBenchController) {
        return undefined
      }
      if (!controller) {
        controller = input.createTBenchController
          ? input.createTBenchController(input.session)
          : tbenchCapabilities.createTBenchController({
              onBindContainer: (binding) => input.session.bindContainer(binding),
              onUnbindContainer: () => input.session.unbindContainer(),
              catalogOptions: { homeDir: input.homeDir }
            })
      }
      return controller
    },
    disposeEffect: () =>
      (controller
        ? Effect.promise(() => controller!.stopActiveSession().catch(() => null)).pipe(
            Effect.ignore
          )
        : Effect.void
      ).pipe(Effect.andThen(Effect.sync(() => workbench.clearSessionTelemetry(input.sessionId))))
  }
}

export interface TBenchTurnDeadline {
  readonly signal: AbortSignal
  readonly timeoutMs: number
  readonly timedOut: () => boolean
  readonly dispose: () => void
}

/**
 * Enforces a hard wall-clock deadline (default 720s, clamped to [60s, 1800s]) for Terminal-Bench
 * Workbench turns so a single turn can never run unbounded for hours.
 */
export function createTBenchTurnDeadline(input: {
  readonly parentSignal: AbortSignal
  readonly timeoutSec?: number | undefined
}): TBenchTurnDeadline {
  const rawSec =
    input.timeoutSec !== undefined && Number.isFinite(input.timeoutSec) && input.timeoutSec > 0
      ? Math.floor(input.timeoutSec)
      : DEFAULT_TBENCH_TURN_TIMEOUT_SEC
  const clampedSec = Math.max(60, Math.min(1800, rawSec))
  const timeoutMs = clampedSec * 1000
  const ac = new AbortController()
  let didTimeout = false

  const onParentAbort = () => {
    if (!ac.signal.aborted) {
      ac.abort(input.parentSignal.reason ?? "parent_aborted")
    }
  }
  if (input.parentSignal.aborted) {
    onParentAbort()
  } else {
    input.parentSignal.addEventListener("abort", onParentAbort, { once: true })
  }

  const timer = setTimeout(() => {
    didTimeout = true
    if (!ac.signal.aborted) {
      ac.abort(`tbench_wall_clock_timeout_${clampedSec}s`)
    }
  }, timeoutMs)
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    ;(timer as { unref?: () => void }).unref?.()
  }

  return {
    signal: ac.signal,
    timeoutMs,
    timedOut: () => didTimeout,
    dispose: () => {
      clearTimeout(timer)
      input.parentSignal.removeEventListener("abort", onParentAbort)
    }
  }
}

export function resolveTBenchActiveBackend(
  provider: string | undefined,
  model: string | undefined
): "local" | "cloud-tee" {
  const p = (provider ?? "").trim().toLowerCase()
  const m = (model ?? "").trim().toLowerCase()
  if (p === "openagents" || m.startsWith("openagents/") || m.startsWith("google/")) {
    return "cloud-tee"
  }
  return "local"
}

export interface DaemonTBenchTurnMetrics {
  readonly agentTurnStartMs: number
  s1Rounds: number
  s2Escalations: number
  roundCount: number
  duplicateProbesBlocked: number
  activeBackend: "local" | "cloud-tee"
  gaListCostUsd: number
  dragoonCompactAccepted: number
  dragoonCompactFallback: number
  totalInputTokens: number
  totalOutputTokens: number
  totalCachedInputTokens: number
  sawCachedTokens: boolean
  readonly observe: (
    ev: ChatTurnEvent,
    endpoint?: { readonly provider: string; readonly model: string }
  ) => boolean
  readonly flushLiveTelemetry: (input: {
    readonly sessionId: string
    readonly binding: DaemonSessionTBenchBinding
    readonly provider?: string | undefined
    readonly model?: string | undefined
  }) => string | undefined
}

export function createDaemonTBenchTurnMetrics(initial?: {
  readonly provider?: string | undefined
  readonly model?: string | undefined
}): DaemonTBenchTurnMetrics {
  const m: DaemonTBenchTurnMetrics = {
    agentTurnStartMs: Date.now(),
    s1Rounds: 0,
    s2Escalations: 0,
    roundCount: 0,
    duplicateProbesBlocked: 0,
    activeBackend: resolveTBenchActiveBackend(initial?.provider, initial?.model),
    gaListCostUsd: 0,
    dragoonCompactAccepted: 0,
    dragoonCompactFallback: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCachedInputTokens: 0,
    sawCachedTokens: false,
    observe(ev, endpoint) {
      if (endpoint) {
        m.activeBackend = resolveTBenchActiveBackend(endpoint.provider, endpoint.model)
      }
      if (ChatTurnEvent.guards.SystemOneNotice(ev)) {
        const comp = ev.component.toLowerCase()
        if (comp.includes("compact")) {
          if (ev.fallback) m.dragoonCompactFallback += 1
          else m.dragoonCompactAccepted += 1
          return true
        }
        if (comp === "zeratul:status") {
          if (ev.summary.includes("Cloud PQ4A") || ev.summary.includes("openagents/pq4a")) {
            m.activeBackend = "cloud-tee"
          } else if (ev.summary.includes("S1") || ev.summary.includes("craft=")) {
            m.s1Rounds += 1
            m.roundCount = Math.max(m.roundCount, m.s1Rounds)
          }
          return true
        }
        if (comp === "zeratul:escalate") {
          m.s2Escalations += 1
          return true
        }
      } else if (ChatTurnEvent.guards.ToolCallStart(ev)) {
        if (ev.name.trim().toLowerCase() === "agent") {
          m.s2Escalations += 1
          return true
        }
      } else if (ChatTurnEvent.guards.ToolCallResult(ev)) {
        if (
          ev.preview.includes("DUPLICATE_PROBE_BLOCKED") ||
          ev.preview.toLowerCase().includes("duplicate") ||
          ev.summary.toLowerCase().includes("duplicate")
        ) {
          m.duplicateProbesBlocked += 1
        }
        if (m.s1Rounds === 0) {
          m.s1Rounds = 1
        }
        m.roundCount = Math.max(m.roundCount, m.s1Rounds)
        return true
      } else if (ChatTurnEvent.guards.Done(ev) && ev.usage) {
        const inTok = Math.max(0, ev.usage.inputTokens)
        const outTok = Math.max(0, ev.usage.outputTokens)
        const cachedTok = Math.max(0, ev.usage.cachedInputTokens ?? 0)
        m.totalInputTokens += inTok
        m.totalOutputTokens += outTok
        if (ev.usage.cachedInputTokens !== undefined) {
          m.sawCachedTokens = true
          m.totalCachedInputTokens += cachedTok
        }
        const modelId = endpoint?.model ?? (m.activeBackend === "cloud-tee" ? "openagents/pq4a" : "local/pq4a")
        const providerId = endpoint?.provider ?? (m.activeBackend === "cloud-tee" ? "openagents" : "psionic-local")
        const rates = resolveTBenchModelPricing({ model: modelId, provider: providerId })
        const uncachedIn = Math.max(0, inTok - cachedTok)
        const deltaUsd =
          (uncachedIn * rates.inputPerMillionUsd +
            cachedTok * rates.cachedInputPerMillionUsd +
            outTok * rates.outputPerMillionUsd) /
          1_000_000
        if (Number.isFinite(deltaUsd) && deltaUsd > 0) {
          m.gaListCostUsd = Number((m.gaListCostUsd + deltaUsd).toFixed(6))
        }
        return true
      }
      return false
    },
    flushLiveTelemetry(input) {
      const active = input.binding.getLoadedController()?.getActiveSession() ?? null
      if (!active) return undefined
      if (input.provider || input.model) {
        m.activeBackend = resolveTBenchActiveBackend(input.provider, input.model)
      }
      const zFrame = getLatestSessionZeratulTelemetry(input.sessionId)
      const s1Rounds = Math.max(m.s1Rounds, zFrame?.roundsExecuted ?? 0)
      const s2Escalations = Math.max(m.s2Escalations, zFrame?.system2Escalations ?? 0)
      const roundCount = Math.max(m.roundCount, s1Rounds)
      const gaListCostUsd = Math.max(m.gaListCostUsd, zFrame?.cloudUsd ?? 0)
      const duplicateProbesBlocked = Math.max(
        m.duplicateProbesBlocked,
        zFrame?.duplicateProbesBlocked ?? 0
      )
      const prefixCacheHitPct =
        m.sawCachedTokens && m.totalInputTokens > 0
          ? Number(((m.totalCachedInputTokens / m.totalInputTokens) * 100).toFixed(1))
          : undefined
      const tAgentSec = Number(((Date.now() - m.agentTurnStartMs) / 1000).toFixed(2))
      input.binding.workbench.upsertSessionTelemetry(input.sessionId, {
        activeTaskSlug: active.task.slug,
        activeTaskSuite: active.task.suite,
        activeTaskDomain: active.task.category,
        containerId: active.containerId,
        containerState: "running",
        s1Rounds,
        s2Escalations,
        roundCount,
        activeBackend: m.activeBackend,
        gaListCostUsd,
        dragoonCompactAccepted: m.dragoonCompactAccepted,
        dragoonCompactFallback: m.dragoonCompactFallback,
        duplicateProbesBlocked,
        ...(prefixCacheHitPct !== undefined ? { prefixCacheHitPct } : {}),
        tAgentSec
      })
      return `S1:${s1Rounds} S2:${s2Escalations} · R${roundCount} · ${m.activeBackend} · $${gaListCostUsd.toFixed(3)}`
    }
  }
  return m
}

export interface ActiveDaemonTBenchTurnState {
  readonly active: boolean
  readonly signal: AbortSignal
  readonly turnBudgetMs?: number | undefined
  readonly metrics: DaemonTBenchTurnMetrics
  readonly observeAndEmitLiveTelemetry: (
    ev: ChatTurnEvent,
    endpoint: { readonly provider: string; readonly model: string },
    emitTurnEvent: (event: unknown) => Effect.Effect<void>
  ) => Effect.Effect<void>
  readonly cleanup: (endpoint: { readonly provider: string; readonly model: string }) => void
}

export function beginDaemonTBenchTurnState(input: {
  readonly sessionId: string
  readonly binding: DaemonSessionTBenchBinding
  readonly parentSignal: AbortSignal
  readonly endpoint: { readonly provider: string; readonly model: string }
}): ActiveDaemonTBenchTurnState {
  const activeSession = input.binding.getLoadedController()?.getActiveSession() ?? null
  const deadline = activeSession
    ? createTBenchTurnDeadline({
        parentSignal: input.parentSignal,
        timeoutSec: activeSession.task.agentTimeoutSec
      })
    : undefined
  const metrics = createDaemonTBenchTurnMetrics({
    provider: input.endpoint.provider,
    model: input.endpoint.model
  })
  if (activeSession) {
    input.binding.workbench.upsertSessionTelemetry(input.sessionId, {
      activeBackend: resolveTBenchActiveBackend(input.endpoint.provider, input.endpoint.model)
    })
  }
  let lastLiveSummary: string | undefined
  return {
    active: activeSession !== null,
    signal: deadline?.signal ?? input.parentSignal,
    ...(deadline ? { turnBudgetMs: deadline.timeoutMs } : {}),
    metrics,
    observeAndEmitLiveTelemetry: (ev, endpoint, emitTurnEvent) =>
      Effect.gen(function* () {
        const changed = metrics.observe(ev, endpoint)
        if (!changed || !activeSession) return
        const liveSum = metrics.flushLiveTelemetry({
          sessionId: input.sessionId,
          binding: input.binding,
          provider: endpoint.provider,
          model: endpoint.model
        })
        if (liveSum && liveSum !== lastLiveSummary) {
          lastLiveSummary = liveSum
          yield* emitTurnEvent(
            ChatTurnEvent.cases.SystemOneNotice.make({
              component: "tbench:telemetry",
              summary: liveSum,
              latencyMs: 0,
              fallback: false
            })
          )
        }
      }),
    cleanup: (endpoint) => {
      deadline?.dispose()
      if (activeSession) {
        metrics.flushLiveTelemetry({
          sessionId: input.sessionId,
          binding: input.binding,
          provider: endpoint.provider,
          model: endpoint.model
        })
      }
    }
  }
}

export type DaemonTBenchPreTurnOutcome =
  | { readonly kind: "short-circuit"; readonly text: string }
  | {
      readonly kind: "continue"
      readonly prompt: string
      readonly pendingBenchAutoVerify: boolean
      readonly toolsNeedRefresh: boolean
    }

export function handleDaemonTBenchPreTurnEffect(input: {
  readonly sessionId: string
  readonly prompt: string
  readonly workbench: TBenchWorkbenchService
  readonly getOrCreateTBenchController: () => TBenchControllerLike | undefined
  readonly emitTurnEvent: (event: unknown) => Effect.Effect<void>
}): Effect.Effect<DaemonTBenchPreTurnOutcome> {
  return Effect.gen(function* () {
    const parsed = parseTBenchWorkbenchChatCommand(input.prompt)
    if (parsed === null) {
      return {
        kind: "continue" as const,
        prompt: input.prompt,
        pendingBenchAutoVerify: false,
        toolsNeedRefresh: false
      }
    }

    if (parsed.kind === "picker") {
      const catalog = yield* Effect.promise(() =>
        input.workbench.getCatalogSnapshot({ refresh: false })
      )
      const pickerMd = formatTBenchWorkbenchPickerMarkdown(catalog)
      yield* input.emitTurnEvent(
        ChatTurnEvent.cases.SystemOneNotice.make({
          component: "tbench:picker",
          summary: `Terminal-Bench Workbench · ${catalog.warmCount}/${catalog.totalCount} pre-warmed`,
          latencyMs: 0,
          fallback: !catalog.runtimeReady
        })
      )
      yield* input.emitTurnEvent(ChatTurnEvent.cases.Delta.make({ text: pickerMd }))
      yield* input.emitTurnEvent(ChatTurnEvent.cases.Done.make({ text: pickerMd, reasoning: "" }))
      return { kind: "short-circuit" as const, text: pickerMd }
    }

    if (parsed.kind === "prewarm") {
      const { job, done } = input.workbench.startPrewarm({
        preset: parsed.preset,
        slugs: parsed.slugs,
        includeVerifier: true
      })
      void done.catch(() => {})
      const taskList = job.tasks.map((t) => `\`${t.slug}\``).join(", ")
      const prewarmMd = [
        `## Terminal-Bench Pre-Warm Started (\`${job.jobId}\`)`,
        `Warming **${job.totalCount}** environment${job.totalCount === 1 ? "" : "s"} in the background (\`MAX_DOCKER_BUILDS = 2\`): ${taskList}.`,
        "",
        "Run `/tbench` to check `[WARM]` badges or `/tbench <slug>` to start immediately."
      ].join("\n")
      yield* input.emitTurnEvent(
        ChatTurnEvent.cases.SystemOneNotice.make({
          component: "tbench:prewarm",
          summary: `Pre-warming ${job.totalCount} Terminal-Bench container${job.totalCount === 1 ? "" : "s"}…`,
          latencyMs: 0,
          fallback: false
        })
      )
      yield* input.emitTurnEvent(ChatTurnEvent.cases.Delta.make({ text: prewarmMd }))
      yield* input.emitTurnEvent(ChatTurnEvent.cases.Done.make({ text: prewarmMd, reasoning: "" }))
      return { kind: "short-circuit" as const, text: prewarmMd }
    }

    const tbController = input.getOrCreateTBenchController()
    if (!tbController) {
      const disabledMd = "Terminal-Bench (`/tbench`) is disabled in this Psionic Code build."
      yield* input.emitTurnEvent(ChatTurnEvent.cases.Delta.make({ text: disabledMd }))
      yield* input.emitTurnEvent(ChatTurnEvent.cases.Done.make({ text: disabledMd, reasoning: "" }))
      return { kind: "short-circuit" as const, text: disabledMd }
    }

    const setupStartMs = Date.now()
    input.workbench.upsertSessionTelemetry(input.sessionId, {
      containerState: "starting"
    })
    yield* input.emitTurnEvent(
      ChatTurnEvent.cases.SystemOneNotice.make({
        component: "tbench:status",
        summary: `Executing ${parsed.normalizedCommand}…`,
        latencyMs: 0,
        fallback: false
      })
    )

    const benchRes = yield* Effect.promise(() =>
      tbController.executeSlashCommand(parsed.normalizedCommand, {
        conversationId: input.sessionId
      })
    )

    if (benchRes.kind === "error") {
      const activeAfter = tbController.getActiveSession()
      input.workbench.upsertSessionTelemetry(input.sessionId, {
        containerState: activeAfter ? "running" : "idle"
      })
      const errMd = `Terminal-Bench error: ${benchRes.error}`
      yield* input.emitTurnEvent(ChatTurnEvent.cases.Delta.make({ text: errMd }))
      yield* input.emitTurnEvent(ChatTurnEvent.cases.Done.make({ text: errMd, reasoning: "" }))
      return { kind: "short-circuit" as const, text: errMd }
    }

    if (benchRes.kind === "markdown") {
      if (benchRes.subcommand === "stop") {
        input.workbench.upsertSessionTelemetry(input.sessionId, {
          containerState: "stopped"
        })
      } else if (benchRes.verification) {
        const v = benchRes.verification
        input.workbench.upsertSessionTelemetry(input.sessionId, {
          containerState: "verified",
          passed: v.passed,
          reward: v.reward,
          criteriaPassed: v.testsPassed,
          criteriaTotal: v.testsTotal,
          lastVerifySummary: `${v.passed ? "PASS" : "FAIL"} (${v.testsPassed}/${v.testsTotal} criteria)`
        })
      }
      yield* input.emitTurnEvent(ChatTurnEvent.cases.Delta.make({ text: benchRes.markdown }))
      yield* input.emitTurnEvent(
        ChatTurnEvent.cases.Done.make({ text: benchRes.markdown, reasoning: "" })
      )
      return { kind: "short-circuit" as const, text: benchRes.markdown }
    }

    const activeBench = tbController.getActiveSession()
    const tSetupSec = Number(((Date.now() - setupStartMs) / 1000).toFixed(2))
    const instructionText = (activeBench?.task.instruction ?? benchRes.agentPrompt ?? "")
      .trim()
      .slice(0, 8000)
    input.workbench.upsertSessionTelemetry(input.sessionId, {
      ...(activeBench
        ? {
            activeTaskSlug: activeBench.task.slug,
            activeTaskSuite: activeBench.task.suite,
            activeTaskDomain: activeBench.task.category,
            ...(instructionText ? { activeTaskInstruction: instructionText } : {}),
            containerId: activeBench.containerId
          }
        : {}),
      containerState: "running",
      tSetupSec
    })
    yield* input.emitTurnEvent(
      ChatTurnEvent.cases.SystemOneNotice.make({
        component: "tbench:status",
        summary: activeBench
          ? `Container ready: ${activeBench.task.slug} (${activeBench.imageSource}, ${tSetupSec.toFixed(1)}s)`
          : `Terminal-Bench task started (${tSetupSec.toFixed(1)}s)`,
        latencyMs: Math.round(tSetupSec * 1000),
        fallback: false
      })
    )
    return {
      kind: "continue" as const,
      prompt: benchRes.agentPrompt,
      pendingBenchAutoVerify: benchRes.shouldAutoVerify === true,
      toolsNeedRefresh: true
    }
  })
}

export function finalizeDaemonTBenchTurnEffect(input: {
  readonly sessionId: string
  readonly binding: DaemonSessionTBenchBinding
  readonly pendingBenchAutoVerify: boolean
  readonly aborted: boolean
  readonly metrics: DaemonTBenchTurnMetrics
  readonly emitTurnEvent: (event: unknown) => Effect.Effect<void>
}): Effect.Effect<string> {
  return Effect.gen(function* () {
    const tbenchController = input.binding.getLoadedController()
    const active = tbenchController?.getActiveSession() ?? null
    if (!active) return ""

    const zFrame = getLatestSessionZeratulTelemetry(input.sessionId)
    const prefixCacheHitPct =
      input.metrics.sawCachedTokens && input.metrics.totalInputTokens > 0
        ? Number(((input.metrics.totalCachedInputTokens / input.metrics.totalInputTokens) * 100).toFixed(1))
        : undefined
    const tAgentSec = Number(((Date.now() - input.metrics.agentTurnStartMs) / 1000).toFixed(2))

    const activeInstruction = active.task.instruction.trim().slice(0, 8000)
    const finalS1Rounds = Math.max(input.metrics.s1Rounds, zFrame?.roundsExecuted ?? 0)
    const finalS2Escalations = Math.max(input.metrics.s2Escalations, zFrame?.system2Escalations ?? 0)
    const finalRoundCount = Math.max(input.metrics.roundCount, finalS1Rounds)
    const finalGaListCostUsd = Math.max(input.metrics.gaListCostUsd, zFrame?.cloudUsd ?? 0)
    const finalDuplicateProbesBlocked = Math.max(
      input.metrics.duplicateProbesBlocked,
      zFrame?.duplicateProbesBlocked ?? 0
    )
    input.binding.workbench.upsertSessionTelemetry(input.sessionId, {
      activeTaskSlug: active.task.slug,
      activeTaskSuite: active.task.suite,
      activeTaskDomain: active.task.category,
      ...(activeInstruction ? { activeTaskInstruction: activeInstruction } : {}),
      containerId: active.containerId,
      containerState: input.pendingBenchAutoVerify && !input.aborted ? "verifying" : "running",
      s1Rounds: finalS1Rounds,
      s2Escalations: finalS2Escalations,
      roundCount: finalRoundCount,
      activeBackend: input.metrics.activeBackend,
      gaListCostUsd: finalGaListCostUsd,
      dragoonCompactAccepted: input.metrics.dragoonCompactAccepted,
      dragoonCompactFallback: input.metrics.dragoonCompactFallback,
      duplicateProbesBlocked: finalDuplicateProbesBlocked,
      ...(prefixCacheHitPct !== undefined ? { prefixCacheHitPct } : {}),
      tAgentSec
    })

    if (!input.pendingBenchAutoVerify || input.aborted || !tbenchController) {
      return ""
    }

    yield* input.emitTurnEvent(
      ChatTurnEvent.cases.SystemOneNotice.make({
        component: "tbench:verify",
        summary: `Running Terminal-Bench verifier for ${active.task.slug}…`,
        latencyMs: 0,
        fallback: false
      })
    )
    const verified = yield* Effect.promise(() =>
      tbenchController.verifyActiveSession().catch(() => null)
    )
    if (!verified) return ""

    const v = verified.verification
    const summaryLine = `${v.passed ? "PASS" : "FAIL"} · ${v.testsPassed}/${v.testsTotal} criteria`
    const updated = input.binding.workbench.upsertSessionTelemetry(input.sessionId, {
      containerState: "verified",
      passed: v.passed,
      reward: v.reward,
      criteriaPassed: v.testsPassed,
      criteriaTotal: v.testsTotal,
      lastVerifySummary: summaryLine
    })
    const metricsLine = [
      `S1 rounds: ${updated.s1Rounds}`,
      `S2 escalations: ${updated.s2Escalations}`,
      `GA list: $${updated.gaListCostUsd.toFixed(4)}`,
      `Compact: ${updated.dragoonCompactAccepted}/${updated.dragoonCompactAccepted + updated.dragoonCompactFallback}`,
      `Dupes blocked: ${updated.duplicateProbesBlocked}`,
      ...(updated.prefixCacheHitPct !== undefined
        ? [`Prefix cache: ${updated.prefixCacheHitPct.toFixed(1)}%`]
        : [])
    ].join(" · ")
    const verifySuffix = `\n\n---\n${verified.markdown}\n\n*Workbench telemetry:* ${metricsLine}`

    yield* input.emitTurnEvent(
      ChatTurnEvent.cases.SystemOneNotice.make({
        component: "tbench:verify",
        summary: `${active.task.slug}: ${summaryLine}`,
        latencyMs: Math.round(v.durationMs),
        fallback: !v.passed
      })
    )
    yield* input.emitTurnEvent(ChatTurnEvent.cases.Delta.make({ text: verifySuffix }))
    return verifySuffix
  })
}
