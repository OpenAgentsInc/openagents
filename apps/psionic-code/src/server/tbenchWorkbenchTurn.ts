/**
 * Chat-centric Terminal-Bench turn helpers for `sessionDriver.ts`, keeping `sessionDriver.ts`
 * well below the 2000-LOC thin-core ceiling while wiring `/tbench`, `/bench`, and bare `tbench`
 * directly into every daemon chat session.
 */
import * as Effect from "effect/Effect"
import { getLatestSessionZeratulTelemetry } from "@openagentsinc/agent/psionic-engine/zeratul/index.ts"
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

export interface DaemonTBenchTurnMetrics {
  readonly agentTurnStartMs: number
  dragoonCompactAccepted: number
  dragoonCompactFallback: number
  totalInputTokens: number
  totalCachedInputTokens: number
  sawCachedTokens: boolean
  readonly observe: (ev: ChatTurnEvent) => void
}

export function createDaemonTBenchTurnMetrics(): DaemonTBenchTurnMetrics {
  const m: DaemonTBenchTurnMetrics = {
    agentTurnStartMs: Date.now(),
    dragoonCompactAccepted: 0,
    dragoonCompactFallback: 0,
    totalInputTokens: 0,
    totalCachedInputTokens: 0,
    sawCachedTokens: false,
    observe(ev) {
      if (ChatTurnEvent.guards.SystemOneNotice(ev)) {
        if (ev.component.toLowerCase().includes("compact")) {
          if (ev.fallback) m.dragoonCompactFallback += 1
          else m.dragoonCompactAccepted += 1
        }
      } else if (ChatTurnEvent.guards.Done(ev) && ev.usage) {
        m.totalInputTokens += Math.max(0, ev.usage.inputTokens)
        if (ev.usage.cachedInputTokens !== undefined) {
          m.sawCachedTokens = true
          m.totalCachedInputTokens += Math.max(0, ev.usage.cachedInputTokens)
        }
      }
    }
  }
  return m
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
    input.binding.workbench.upsertSessionTelemetry(input.sessionId, {
      activeTaskSlug: active.task.slug,
      activeTaskSuite: active.task.suite,
      activeTaskDomain: active.task.category,
      ...(activeInstruction ? { activeTaskInstruction: activeInstruction } : {}),
      containerId: active.containerId,
      containerState: input.pendingBenchAutoVerify ? "verifying" : "running",
      s1Rounds: zFrame?.roundsExecuted ?? 0,
      s2Escalations: zFrame?.system2Escalations ?? 0,
      gaListCostUsd: zFrame?.cloudUsd ?? 0,
      dragoonCompactAccepted: input.metrics.dragoonCompactAccepted,
      dragoonCompactFallback: input.metrics.dragoonCompactFallback,
      duplicateProbesBlocked: zFrame?.duplicateProbesBlocked ?? 0,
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
