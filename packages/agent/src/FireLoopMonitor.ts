import { Context, Effect, Layer } from "effect"
import type { CloudChatEvent } from "@openagentsinc/shared/cloud-wire.ts"
import {
  DEFAULT_FIRE_LOOP_CONFIG,
  formatCompactTokens,
  formatUsdMicros,
  normalizeFireLoopConfig,
  type FireLoopConfig,
  type FireLoopTriggerKind,
  type FireLoopVerdict
} from "@openagentsinc/shared/hybrid-offload.ts"
import type { WorkerEvent } from "@openagentsinc/shared/wire.ts"

/**
 * `Fire Loop` Early Failure-Stopping Monitor (`FireLoopMonitor`) — ADE-6 (#54).
 *
 * Deterministically inspects canonical agent/workflow event streams to catch:
 *   (a) repeated identical tool failures (`repeated_tool_failure`)
 *   (b) circular action cycles (`A -> B -> A -> B`, `circular_actions`)
 *   (c) zero-progress edit/test loops (`zero_progress`)
 *   (d) token-burn velocity spikes without tool progress (`token_burn_spike`)
 *
 * Returns a structured `FireLoopVerdict` with human-readable root cause, concise
 * evidence snippets, actionable next step, and token/cost receipt.
 */

export interface FireLoopEvent {
  readonly kind:
    | "tool_call"
    | "tool_result"
    | "text_delta"
    | "thinking_delta"
    | "usage"
    | "step_failed"
    | "step_completed"
    | "started"
    | "completed"
    | "failed"
    | "cancelled"
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly output?: string | undefined
  readonly failed?: boolean | undefined
  readonly exitCode?: number | null | undefined
  readonly tokens?: number | undefined
  readonly inputTokens?: number | undefined
  readonly outputTokens?: number | undefined
  readonly createdAtMs: number
  readonly turnIndex?: number | undefined
  readonly progressMade?: boolean | undefined
}

const MAX_BUFFER_EVENTS = 250

const normalizeSignatureText = (raw: string): string =>
  raw
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, "<ts>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, 200)

const extractErrorDigest = (output: string): string => {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  if (lines.length === 0) return "exit_nonzero"
  const priorityLine =
    lines.find((l) =>
      /\b(?:error|fail(?:ed|ure)?|exception|assertionerror|typeerror|syntaxerror|referenceerror|cannot find|enoent|econnrefused|ts\d{4}|panic)\b/i.test(
        l
      )
    ) ?? lines[0]!
  return normalizeSignatureText(priorityLine).slice(0, 140) || "exit_nonzero"
}

const isTestOrVerifyCommand = (toolName: string, toolArgs: string): boolean => {
  const combined = `${toolName} ${toolArgs}`.toLowerCase()
  return /\b(?:vitest|jest|pytest|mocha|cargo\s+test|go\s+test|pnpm\s+(?:test|check|verify|lint|typecheck)|npm\s+(?:test|run\s+test)|yarn\s+test|bun\s+test|tsc\b|eslint\b|make\s+test|rspec|phpunit)\b/.test(
    combined
  )
}

const isEditOrWriteAction = (toolName: string, toolArgs: string): boolean => {
  const lowerTool = toolName.trim().toLowerCase()
  if (
    lowerTool === "edit" ||
    lowerTool === "write" ||
    lowerTool === "write_file" ||
    lowerTool === "edit_file" ||
    lowerTool === "patch" ||
    lowerTool === "apply_patch" ||
    lowerTool === "str_replace" ||
    lowerTool === "replace_file_content" ||
    lowerTool === "create_file"
  ) {
    return true
  }
  const lowerArgs = toolArgs.trim().toLowerCase()
  return (
    /^(?:write|edit|patch|create_file|write_file|edit_file)\s+\S/.test(lowerArgs) ||
    /\b(?:sed\s+-i|apply_patch|git\s+apply|tee\s+)\b/.test(lowerArgs)
  )
}

const isEventFailure = (ev: FireLoopEvent): boolean =>
  ev.kind === "step_failed" ||
  ev.kind === "failed" ||
  ev.failed === true ||
  (typeof ev.exitCode === "number" && ev.exitCode !== 0)

const eventTokenCount = (ev: FireLoopEvent): number => {
  if (typeof ev.tokens === "number" && Number.isFinite(ev.tokens) && ev.tokens > 0) {
    return Math.round(ev.tokens)
  }
  const sum =
    (typeof ev.inputTokens === "number" && Number.isFinite(ev.inputTokens) ? ev.inputTokens : 0) +
    (typeof ev.outputTokens === "number" && Number.isFinite(ev.outputTokens) ? ev.outputTokens : 0)
  if (sum > 0) return Math.round(sum)
  if (
    (ev.kind === "text_delta" || ev.kind === "thinking_delta") &&
    typeof ev.output === "string" &&
    ev.output.length > 0
  ) {
    return Math.ceil(ev.output.length / 4)
  }
  return 0
}

const computeCostMicros = (tokens: number, costPer1kMicros: number): number =>
  Math.round((Math.max(0, tokens) / 1000) * Math.max(0, costPer1kMicros))

const makeCleanVerdict = (
  tokensBurned: number,
  costPer1kMicros: number
): FireLoopVerdict => ({
  shouldHalt: false,
  triggerKind: null,
  summary: "Run is making productive progress.",
  rootCause: "",
  suggestedNextStep: "",
  evidence: [],
  tokensBurned,
  estimatedCostUsdMicros: computeCostMicros(tokensBurned, costPer1kMicros),
  estimatedSavedUsdMicros: 0
})

const makeHaltVerdict = (input: {
  readonly triggerKind: FireLoopTriggerKind
  readonly summary: string
  readonly rootCause: string
  readonly suggestedNextStep: string
  readonly evidence: ReadonlyArray<string>
  readonly tokensBurned: number
  readonly costPer1kMicros: number
}): FireLoopVerdict => {
  const cost = computeCostMicros(input.tokensBurned, input.costPer1kMicros)
  // Conservative estimate of runaway continuation cost prevented by halting early.
  const estimatedSavedUsdMicros = Math.max(cost, Math.round(input.costPer1kMicros * 2))
  return {
    shouldHalt: true,
    triggerKind: input.triggerKind,
    summary: input.summary,
    rootCause: input.rootCause,
    suggestedNextStep: input.suggestedNextStep,
    evidence: input.evidence.slice(0, 6),
    tokensBurned: input.tokensBurned,
    estimatedCostUsdMicros: cost,
    estimatedSavedUsdMicros
  }
}

/**
 * Maps an `oa-worker` / runtime `WorkerEvent` into a normalized `FireLoopEvent`.
 */
export const workerEventToFireLoopEvent = (
  ev: WorkerEvent,
  nowMs = Date.now()
): FireLoopEvent | null => {
  switch (ev.kind) {
    case "turn":
      return { kind: "started", createdAtMs: nowMs }
    case "thought":
      return { kind: "thinking_delta", output: ev.text, createdAtMs: nowMs }
    case "reply":
      return { kind: "text_delta", output: ev.text, createdAtMs: nowMs }
    case "command":
      return {
        kind: "tool_result",
        toolName: "Bash",
        toolArgs: ev.command,
        output: ev.output,
        failed: ev.exit !== 0 || ev.timedOut,
        exitCode: ev.timedOut ? -1 : ev.exit,
        createdAtMs: nowMs
      }
    case "view":
      return {
        kind: "tool_result",
        toolName: "Read",
        toolArgs: ev.path,
        output: ev.found ? "" : `File not found: ${ev.path}`,
        failed: !ev.found,
        createdAtMs: nowMs
      }
    case "stats":
      return {
        kind: "usage",
        outputTokens: ev.outputTokens,
        createdAtMs: nowMs
      }
    case "ended":
      return {
        kind:
          ev.ending === "failed" || ev.ending === "bad_replies"
            ? "failed"
            : ev.ending === "cancelled" || ev.ending === "stopped"
              ? "cancelled"
              : "completed",
        output: ev.text,
        failed: ev.ending === "failed" || ev.ending === "bad_replies",
        createdAtMs: nowMs
      }
    default:
      return null
  }
}

/**
 * Maps a canonical persisted `CloudChatEvent` into a normalized `FireLoopEvent`.
 */
export const cloudEventToFireLoopEvent = (ev: CloudChatEvent): FireLoopEvent | null => {
  switch (ev.kind) {
    case "started":
      return { kind: "started", createdAtMs: ev.createdAtMs }
    case "text_delta":
      return { kind: "text_delta", output: ev.text, createdAtMs: ev.createdAtMs }
    case "thinking_delta":
      return { kind: "thinking_delta", output: ev.text, createdAtMs: ev.createdAtMs }
    case "tool_call":
      return {
        kind: "tool_call",
        toolName: ev.toolName,
        toolArgs: ev.toolArgs,
        createdAtMs: ev.createdAtMs
      }
    case "tool_result":
      return {
        kind: "tool_result",
        toolName: ev.toolName,
        toolArgs: ev.toolArgs,
        output: ev.text || ev.diff,
        failed: ev.failed,
        createdAtMs: ev.createdAtMs
      }
    case "usage":
      return ev.usage
        ? {
            kind: "usage",
            inputTokens: ev.usage.input,
            outputTokens: ev.usage.output + ev.usage.reasoning,
            createdAtMs: ev.createdAtMs
          }
        : null
    case "completed":
      return { kind: "completed", output: ev.text, createdAtMs: ev.createdAtMs }
    case "failed":
      return { kind: "failed", output: ev.text, failed: true, createdAtMs: ev.createdAtMs }
    case "cancelled":
      return { kind: "cancelled", output: ev.text, createdAtMs: ev.createdAtMs }
    default:
      return null
  }
}

/**
 * Pure deterministic Fire Loop state-machine evaluator.
 * Evaluates a chronological event stream and returns a structured `FireLoopVerdict`.
 */
export const evaluateFireLoopEvents = (
  events: ReadonlyArray<FireLoopEvent>,
  rawConfig?: Partial<FireLoopConfig> | undefined
): FireLoopVerdict => {
  const config = normalizeFireLoopConfig(DEFAULT_FIRE_LOOP_CONFIG, rawConfig)
  const costPer1k = config.tokenCostPer1kMicros ?? 15_000

  let totalTokens = 0
  let explicitUsageTokens = 0
  let estimatedTextTokens = 0
  for (const ev of events) {
    if (
      ev.kind === "usage" ||
      (typeof ev.tokens === "number" && ev.tokens > 0) ||
      (typeof ev.inputTokens === "number" && ev.inputTokens > 0) ||
      (typeof ev.outputTokens === "number" && ev.outputTokens > 0)
    ) {
      explicitUsageTokens += eventTokenCount(ev)
    } else if (ev.kind === "text_delta" || ev.kind === "thinking_delta") {
      estimatedTextTokens += eventTokenCount(ev)
    }
  }
  totalTokens = explicitUsageTokens > 0 ? explicitUsageTokens : estimatedTextTokens

  if (!config.enabled || events.length === 0) {
    return makeCleanVerdict(totalTokens, costPer1k)
  }

  // Trackers across the chronological scan
  let lastFailSig = ""
  let consecutiveFailCount = 0
  let consecutiveFailEvidence: Array<string> = []
  let consecutiveFailToolLabel = ""
  let consecutiveFailDigest = ""

  // Zero-progress edit/test loop tracker
  let sawEditSinceLastTest = false
  let lastTestDigest = ""
  let zeroProgressTestCount = 0
  let zeroProgressEvidence: Array<string> = []
  let zeroProgressToolLabel = ""
  let consecutiveNoProgressTurns = 0
  let lastSeenTurnIndex: number | undefined = undefined
  let turnHadProductiveProgress = false

  // Circular action cycle tracker (`A -> B -> A -> B...`)
  const actionSeq: Array<{
    readonly sig: string
    readonly label: string
    readonly isEdit: boolean
    readonly isFailingTest: boolean
  }> = []

  // Token-burn velocity without tool progress
  let tokensSinceProgress = 0
  let unproductiveTokenEvents = 0
  let sawProductiveToolSinceLastUsage = false
  let windowStartMs: number | null = null
  let latestMs = events[0]!.createdAtMs
  const recentActionSigs = new Set<string>()

  for (const ev of events) {
    if (ev.createdAtMs > latestMs) latestMs = ev.createdAtMs

    // Anchor the start of the current unproductive window as soon as a turn or model
    // reasoning/text stream begins so real step duration is measured accurately rather
    // than collapsing elapsed time to 0ms when the step's trailing `usage` event arrives.
    if (
      windowStartMs === null &&
      (ev.kind === "started" || ev.kind === "thinking_delta" || ev.kind === "text_delta")
    ) {
      windowStartMs = ev.createdAtMs
    }

    if (ev.turnIndex !== undefined && ev.turnIndex !== lastSeenTurnIndex) {
      if (lastSeenTurnIndex !== undefined) {
        if (turnHadProductiveProgress) {
          consecutiveNoProgressTurns = 0
        } else {
          consecutiveNoProgressTurns += 1
        }
      }
      lastSeenTurnIndex = ev.turnIndex
      turnHadProductiveProgress = false
    }

    if (ev.progressMade === true) {
      turnHadProductiveProgress = true
      consecutiveNoProgressTurns = 0
      consecutiveFailCount = 0
      lastFailSig = ""
      zeroProgressTestCount = 0
      lastTestDigest = ""
      actionSeq.length = 0
      tokensSinceProgress = 0
      unproductiveTokenEvents = 0
      sawProductiveToolSinceLastUsage = true
      windowStartMs = null
    }

    // Accumulate tokens since last productive tool progress.
    // Note: agent workers emit step `usage`/`stats` right AFTER executing that step's
    // tool calls. When productive tool progress already occurred before this usage
    // receipt arrived, consume the flag instead of misattributing productive code-gen
    // tokens as an unproductive burn spike.
    const evTok = eventTokenCount(ev)
    const isExplicitUsageEvent =
      ev.kind === "usage" ||
      (typeof ev.tokens === "number" && ev.tokens > 0) ||
      (typeof ev.inputTokens === "number" && ev.inputTokens > 0) ||
      (typeof ev.outputTokens === "number" && ev.outputTokens > 0)
    const countThisTokenEvent =
      explicitUsageTokens > 0
        ? isExplicitUsageEvent
        : ev.kind === "text_delta" || ev.kind === "thinking_delta"

    if (countThisTokenEvent && evTok > 0) {
      if (isExplicitUsageEvent && sawProductiveToolSinceLastUsage) {
        sawProductiveToolSinceLastUsage = false
        tokensSinceProgress = 0
        unproductiveTokenEvents = 0
        windowStartMs = null
      } else {
        if (windowStartMs === null) windowStartMs = ev.createdAtMs
        tokensSinceProgress += evTok
        unproductiveTokenEvents += 1
      }
    }

    // Tool & step outcome handling
    if (ev.kind === "tool_result" || ev.kind === "step_failed" || ev.kind === "step_completed") {
      const toolName = (ev.toolName ?? "tool").trim() || "tool"
      const toolArgs = (ev.toolArgs ?? "").trim()
      const output = (ev.output ?? "").trim()
      const failed = isEventFailure(ev)
      const isEdit = isEditOrWriteAction(toolName, toolArgs)
      const isTest = isTestOrVerifyCommand(toolName, toolArgs)
      const normTool = normalizeSignatureText(toolName)
      const normArgs = normalizeSignatureText(toolArgs)
      const digest = failed ? extractErrorDigest(output) : "ok"
      const actionSig = `${normTool}::${normArgs}::${failed ? `fail:${digest}` : "ok"}`
      const shortArgs = toolArgs.length > 64 ? `${toolArgs.slice(0, 61)}…` : toolArgs
      const humanLabel = shortArgs.length > 0 ? `${toolName}(${shortArgs})` : toolName

      actionSeq.push({
        sig: actionSig,
        label: humanLabel,
        isEdit,
        isFailingTest: isTest && failed
      })

      if (failed) {
        if (isTest) {
          if (digest === lastTestDigest && (sawEditSinceLastTest || lastSeenTurnIndex !== undefined)) {
            zeroProgressTestCount += 1
          } else if (digest === lastTestDigest && zeroProgressTestCount > 0) {
            zeroProgressTestCount += 1
          } else {
            lastTestDigest = digest
            zeroProgressTestCount = 1
            zeroProgressEvidence = []
          }
          zeroProgressToolLabel = humanLabel
          zeroProgressEvidence.push(
            `Attempt #${zeroProgressTestCount}: ${humanLabel} failed with "${digest}"`
          )
          sawEditSinceLastTest = false
        }

        const failSig = `${normTool}::${normArgs}::${digest}`
        if (failSig === lastFailSig) {
          consecutiveFailCount += 1
        } else {
          lastFailSig = failSig
          consecutiveFailCount = 1
          consecutiveFailEvidence = []
          consecutiveFailToolLabel = humanLabel
          consecutiveFailDigest = digest
        }
        consecutiveFailEvidence.push(
          `Failure #${consecutiveFailCount}: ${humanLabel} -> ${digest}`
        )
      } else {
        // Non-failing tool/step execution
        if (isEdit) {
          sawEditSinceLastTest = true
          // Intervening edit breaks raw consecutive tool-failure streak so edit/test loops
          // are accurately classified as `zero_progress` instead of raw repeated tool failure.
          consecutiveFailCount = 0
          lastFailSig = ""
          consecutiveFailEvidence = []
          // Novel successful file writes/edits count as productive workspace progress for
          // token-burn velocity tracking (while still letting edit->failing-test loops
          // trigger `zero_progress` above).
          if (!recentActionSigs.has(actionSig)) {
            turnHadProductiveProgress = true
            tokensSinceProgress = 0
            unproductiveTokenEvents = 0
            sawProductiveToolSinceLastUsage = true
            windowStartMs = null
          }
        } else if (isTest) {
          // A passing test/check is definitive progress!
          turnHadProductiveProgress = true
          consecutiveNoProgressTurns = 0
          zeroProgressTestCount = 0
          lastTestDigest = ""
          zeroProgressEvidence = []
          consecutiveFailCount = 0
          lastFailSig = ""
          consecutiveFailEvidence = []
          actionSeq.length = 0
          tokensSinceProgress = 0
          unproductiveTokenEvents = 0
          sawProductiveToolSinceLastUsage = true
          windowStartMs = null
        } else {
          // Any non-failing tool call breaks consecutive failure streak on a different tool.
          consecutiveFailCount = 0
          lastFailSig = ""
          consecutiveFailEvidence = []
          // Novel successful tool result resets token-burn progress window.
          if (!recentActionSigs.has(actionSig)) {
            turnHadProductiveProgress = true
            tokensSinceProgress = 0
            unproductiveTokenEvents = 0
            sawProductiveToolSinceLastUsage = true
            windowStartMs = null
          }
        }
      }

      recentActionSigs.add(actionSig)
      if (recentActionSigs.size > 64) {
        const first = recentActionSigs.values().next().value
        if (first !== undefined) recentActionSigs.delete(first)
      }
    }

    // 1. Check zero-progress edit/test loop
    if (zeroProgressTestCount >= config.maxZeroProgressTurns) {
      return makeHaltVerdict({
        triggerKind: "zero_progress",
        summary: `Halted zero-progress edit/test loop after ${zeroProgressTestCount} identical failures.`,
        rootCause: `${zeroProgressToolLabel || "Verification"} failed ${zeroProgressTestCount} times with the exact same error ("${lastTestDigest}") despite repeated attempts.`,
        suggestedNextStep:
          "Inspect the failing assertion directly, inspect the underlying fixture or dependency assumption, or steer the agent toward a different strategy.",
        evidence: zeroProgressEvidence.slice(-4),
        tokensBurned: totalTokens,
        costPer1kMicros: costPer1k
      })
    }

    // 2. Check repeated identical tool failures
    if (consecutiveFailCount >= config.maxRepeatedToolFailures) {
      return makeHaltVerdict({
        triggerKind: "repeated_tool_failure",
        summary: `Halted after ${consecutiveFailCount} repeated identical tool failures (${consecutiveFailToolLabel}).`,
        rootCause: `${consecutiveFailToolLabel} failed ${consecutiveFailCount} consecutive times with "${consecutiveFailDigest}".`,
        suggestedNextStep:
          "Provide missing environment/context or steer the agent to fix the root failure before retrying the command.",
        evidence: consecutiveFailEvidence.slice(-4),
        tokensBurned: totalTokens,
        costPer1kMicros: costPer1k
      })
    }

    // 3. Check circular action cycles (A -> B -> A -> B... or period 2..4)
    for (let period = 2; period <= 4; period += 1) {
      const needed = period * config.maxCircularActionCycles
      if (actionSeq.length < needed) continue
      const tail = actionSeq.slice(actionSeq.length - needed)
      const pattern = tail.slice(0, period)
      // Must contain at least 2 distinct actions so it's a genuine cycle (not single-tool repeat)
      const distinctInPattern = new Set(pattern.map((p) => p.sig))
      if (distinctInPattern.size < 2) continue
      // Let edit -> failing-test loops be reported specifically as `zero_progress`
      const isEditTestCycle =
        pattern.some((p) => p.isEdit) && pattern.some((p) => p.isFailingTest)
      if (isEditTestCycle) continue

      let allMatch = true
      for (let i = period; i < tail.length; i += 1) {
        if (tail[i]!.sig !== pattern[i % period]!.sig) {
          allMatch = false
          break
        }
      }
      if (allMatch) {
        const cycleLabel = pattern.map((p) => p.label).join(" -> ")
        const evidence: Array<string> = []
        for (let c = 0; c < config.maxCircularActionCycles; c += 1) {
          evidence.push(`Cycle #${c + 1}: ${cycleLabel}`)
        }
        return makeHaltVerdict({
          triggerKind: "circular_actions",
          summary: `Halted circular action cycle (${cycleLabel}) repeating ${config.maxCircularActionCycles}x without progress.`,
          rootCause: `Agent repeated the exact ${period}-step cycle (${cycleLabel}) ${config.maxCircularActionCycles} times without making workspace progress.`,
          suggestedNextStep:
            "Steer the agent to break out of the loop by narrowing scope, supplying the missing file/answer, or trying an alternative approach.",
          evidence,
          tokensBurned: totalTokens,
          costPer1kMicros: costPer1k
        })
      }
    }

    // 4. Check zero-progress multi-turn stall
    if (consecutiveNoProgressTurns >= config.maxZeroProgressTurns) {
      return makeHaltVerdict({
        triggerKind: "zero_progress",
        summary: `Halted after ${consecutiveNoProgressTurns} consecutive turns without measurable progress.`,
        rootCause: `Run completed ${consecutiveNoProgressTurns} turns without novel successful tool outputs or passing verification.`,
        suggestedNextStep:
          "Steer the agent with concrete acceptance criteria or inspect the last tool output to unblock progress.",
        evidence: [
          `${consecutiveNoProgressTurns} consecutive turns recorded without workspace progress`,
          `${formatCompactTokens(totalTokens)} burned (${formatUsdMicros(computeCostMicros(totalTokens, costPer1k))})`
        ],
        tokensBurned: totalTokens,
        costPer1kMicros: costPer1k
      })
    }

    // 5. Check token-burn velocity spike without tool progress
    // Require at least 2 unproductive token events so a single legitimate long generation
    // step (e.g. reasoning + multi-file Write output) cannot fabricate a 0ms velocity spike.
    if (windowStartMs !== null && tokensSinceProgress > 0 && unproductiveTokenEvents >= 2) {
      const elapsedMs = Math.max(0, latestMs - windowStartMs)
      const elapsedMin = Math.max(elapsedMs, 15_000) / 60_000
      const velocityPerMin = Math.round(tokensSinceProgress / elapsedMin)
      const minTokenFloor = Math.max(500, Math.round(config.maxTokenVelocityPerMin * 0.4))
      const burstExceeded =
        tokensSinceProgress >= config.maxTokenVelocityPerMin && elapsedMs <= 60_000
      const rateExceeded =
        tokensSinceProgress >= minTokenFloor && velocityPerMin >= config.maxTokenVelocityPerMin

      if (burstExceeded || rateExceeded) {
        const effectiveRate = Math.max(velocityPerMin, tokensSinceProgress)
        return makeHaltVerdict({
          triggerKind: "token_burn_spike",
          summary: `Halted token-burn spike (${formatCompactTokens(tokensSinceProgress)} burned without tool progress).`,
          rootCause: `Burned ${formatCompactTokens(tokensSinceProgress)} (~${formatCompactTokens(effectiveRate)}/min, limit ${formatCompactTokens(config.maxTokenVelocityPerMin)}/min) without completing a productive tool step.`,
          suggestedNextStep:
            "Steer the agent to emit a focused action or switch to a bounded checklist before resuming.",
          evidence: [
            `Unproductive window: ${formatCompactTokens(tokensSinceProgress)} in ${Math.max(1, Math.round(elapsedMs / 1000))}s`,
            `Observed burn velocity: ~${formatCompactTokens(effectiveRate)}/min (cap: ${formatCompactTokens(config.maxTokenVelocityPerMin)}/min)`,
            `Estimated spend so far: ${formatUsdMicros(computeCostMicros(totalTokens, costPer1k))}`
          ],
          tokensBurned: totalTokens,
          costPer1kMicros: costPer1k
        })
      }
    }
  }

  return makeCleanVerdict(totalTokens, costPer1k)
}

export interface FireLoopMonitorApi {
  readonly getConfig: (accountId?: string | undefined) => Effect.Effect<FireLoopConfig>
  readonly updateConfig: (
    accountId: string,
    patch: Partial<FireLoopConfig>
  ) => Effect.Effect<FireLoopConfig>
  readonly recordEventSync: (
    runKey: string,
    event: FireLoopEvent,
    opts?: {
      readonly accountId?: string | undefined
      readonly config?: Partial<FireLoopConfig> | undefined
    }
  ) => FireLoopVerdict
  readonly recordEvent: (
    runKey: string,
    event: FireLoopEvent,
    opts?: {
      readonly accountId?: string | undefined
      readonly config?: Partial<FireLoopConfig> | undefined
    }
  ) => Effect.Effect<FireLoopVerdict>
  readonly evaluateEvents: (
    events: ReadonlyArray<FireLoopEvent>,
    config?: Partial<FireLoopConfig> | undefined
  ) => Effect.Effect<FireLoopVerdict>
  readonly getLastVerdict: (runKey: string) => Effect.Effect<FireLoopVerdict | null>
  readonly resetRunSync: (runKey: string) => void
  readonly resetRun: (runKey: string) => Effect.Effect<void>
}

export const makeFireLoopMonitor = (
  defaultConfig?: Partial<FireLoopConfig> | undefined
): FireLoopMonitorApi => {
  const baseConfig = normalizeFireLoopConfig(DEFAULT_FIRE_LOOP_CONFIG, defaultConfig)
  const configByAccount = new Map<string, FireLoopConfig>()
  const eventsByRun = new Map<string, Array<FireLoopEvent>>()
  const lastVerdictByRun = new Map<string, FireLoopVerdict>()

  const resolveConfig = (
    accountId?: string | undefined,
    override?: Partial<FireLoopConfig> | undefined
  ): FireLoopConfig => {
    const acctCfg = accountId ? (configByAccount.get(accountId.trim()) ?? baseConfig) : baseConfig
    return override ? normalizeFireLoopConfig(acctCfg, override) : acctCfg
  }

  const recordEventSync: FireLoopMonitorApi["recordEventSync"] = (runKey, event, opts) => {
    const cleanKey = runKey.trim()
    let buf = eventsByRun.get(cleanKey)
    if (!buf) {
      buf = []
      eventsByRun.set(cleanKey, buf)
    }
    buf.push(event)
    if (buf.length > MAX_BUFFER_EVENTS) {
      buf.splice(0, buf.length - MAX_BUFFER_EVENTS)
    }
    const cfg = resolveConfig(opts?.accountId, opts?.config)
    const verdict = evaluateFireLoopEvents(buf, cfg)
    lastVerdictByRun.set(cleanKey, verdict)
    return verdict
  }

  const resetRunSync: FireLoopMonitorApi["resetRunSync"] = (runKey) => {
    const cleanKey = runKey.trim()
    eventsByRun.delete(cleanKey)
    lastVerdictByRun.delete(cleanKey)
  }

  return FireLoopMonitor.of({
    getConfig: (accountId) => Effect.sync(() => resolveConfig(accountId)),
    updateConfig: (accountId, patch) =>
      Effect.sync(() => {
        const cleanAcct = accountId.trim()
        const current = configByAccount.get(cleanAcct) ?? baseConfig
        const next = normalizeFireLoopConfig(current, patch)
        configByAccount.set(cleanAcct, next)
        return next
      }),
    recordEventSync,
    recordEvent: (runKey, event, opts) => Effect.sync(() => recordEventSync(runKey, event, opts)),
    evaluateEvents: (events, config) =>
      Effect.sync(() => evaluateFireLoopEvents(events, config ?? baseConfig)),
    getLastVerdict: (runKey) => Effect.sync(() => lastVerdictByRun.get(runKey.trim()) ?? null),
    resetRunSync,
    resetRun: (runKey) => Effect.sync(() => resetRunSync(runKey))
  })
}

export class FireLoopMonitor extends Context.Service<
  FireLoopMonitor,
  FireLoopMonitorApi
>()("openagents/FireLoopMonitor") {
  static readonly make = makeFireLoopMonitor

  static readonly layerMemory = (
    defaultConfig?: Partial<FireLoopConfig> | undefined
  ): Layer.Layer<FireLoopMonitor> =>
    Layer.sync(FireLoopMonitor, () => makeFireLoopMonitor(defaultConfig))

  static readonly layerLive: Layer.Layer<FireLoopMonitor> = Layer.sync(
    FireLoopMonitor,
    () => makeFireLoopMonitor()
  )
}
