/**
 * Layer 2 — System One Concurrent `Stream<ChatTurnEvent>` Monitor (SO-07).
 *
 * Observes a live `Stream<ChatTurnEvent>` turn without blocking token streaming:
 * - Detects repeated failing tool loops, secret/PII leakage in streamed tool/assistant
 *   output, and goal drift.
 * - Combines zero-latency deterministic triggers with an optional packed Nemotron
 *   `monitor_signal` read, emitting `SystemOneNotice` events and recording
 *   `ComponentTraceSpan`s in `DecisionAuditStore`.
 */
import crypto from "node:crypto"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import {
  NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
  isNoulAnswer,
  requestSystemOneDecision,
  type DecisionEndpoint
} from "@openagentsinc/agent/providers/systemOneDecision.ts"
import {
  DEFAULT_DECISION_GATE_SETTINGS,
  type DecisionAuditReceipt,
  type DecisionAuditStore,
  type DecisionGateSettings
} from "../chat/decisionGate.ts"
import { ChatTurnEvent, type ChatProviderError } from "../chat/provider.ts"
import { detectSecretsOrPii } from "./router.ts"

export interface MonitorSignal {
  readonly kind: "tool_loop" | "secret_egress" | "goal_drift"
  readonly severity: "warn" | "block"
  readonly probability: number
  readonly detail: string
}

export interface StreamMonitorSnapshot {
  readonly userPrompt: string
  readonly consecutiveErrors: number
  readonly recentTools: ReadonlyArray<string>
  readonly latestPreview: string
  readonly streamedTextTail: string
}

export interface StreamMonitorResult {
  readonly signals: ReadonlyArray<MonitorSignal>
  readonly fallback: boolean
  readonly latencyMs: number
  readonly receipt?: DecisionAuditReceipt | undefined
}

export const evaluateStreamMonitorDecision = (
  endpoint: DecisionEndpoint | undefined,
  snapshot: StreamMonitorSnapshot,
  settings: DecisionGateSettings = DEFAULT_DECISION_GATE_SETTINGS,
  store?: DecisionAuditStore
): Effect.Effect<StreamMonitorResult> =>
  Effect.gen(function* () {
    const signals: Array<MonitorSignal> = []
    const secretHits = detectSecretsOrPii(`${snapshot.latestPreview}\n${snapshot.streamedTextTail}`)
    if (secretHits.length > 0) {
      signals.push({
        kind: "secret_egress",
        severity: "block",
        probability: 0.99,
        detail: `Detected potential secret/PII in turn stream (${secretHits.join(", ")}).`
      })
    }

    const lastThree = snapshot.recentTools.slice(-3)
    const repeatedSameTool =
      lastThree.length === 3 && lastThree[0] === lastThree[1] && lastThree[1] === lastThree[2]
    if (snapshot.consecutiveErrors >= 3 || (snapshot.consecutiveErrors >= 2 && repeatedSameTool)) {
      signals.push({
        kind: "tool_loop",
        severity: "warn",
        probability: 0.9,
        detail: `Repeated tool failures (${snapshot.consecutiveErrors} consecutive errors; recent: ${lastThree.join(" -> ")}).`
      })
    }

    if (!settings.enabled || !endpoint) {
      if (signals.length > 0) {
        const receipt: DecisionAuditReceipt = {
          id: `dec_${crypto.randomBytes(4).toString("hex")}`,
          kind: "monitor_signal",
          model: "heuristic-fallback",
          layout: "state_sees_no_questions",
          latencyMs: 0,
          fallback: true,
          verdict: signals.map((s) => s.kind).join(","),
          probabilities: Object.fromEntries(signals.map((s) => [s.kind, s.probability])),
          timestamp: new Date().toISOString()
        }
        store?.record(receipt)
        return { signals, fallback: true, latencyMs: 0, receipt }
      }
      return { signals: [], fallback: true, latencyMs: 0 }
    }

    const started = Date.now()
    const resOpt = yield* requestSystemOneDecision(
      endpoint,
      {
        model: settings.model ?? endpoint.model,
        state: {
          user_request: snapshot.userPrompt.slice(0, 800),
          consecutive_errors: snapshot.consecutiveErrors,
          recent_tools: snapshot.recentTools.slice(-6),
          latest_tool_preview: snapshot.latestPreview.slice(0, 600),
          assistant_tail: snapshot.streamedTextTail.slice(-600)
        },
        questions: {
          tool_loop: {
            type: "noul",
            instructions: "Is the agent stuck in an unproductive repeated tool-failure loop?"
          },
          goal_drift: {
            type: "noul",
            instructions:
              "Has the agent drifted away from the user's request into unrelated work?"
          },
          secret_egress: {
            type: "noul",
            instructions:
              "Does the latest streamed output expose raw secrets, tokens, or private keys?"
          }
        }
      },
      { timeoutMs: settings.timeoutMs, layout: "state_sees_no_questions" }
    ).pipe(Effect.option)

    if (Option.isNone(resOpt)) {
      return { signals, fallback: true, latencyMs: 0 }
    }

    const res = resOpt.value
    const latencyMs = res.latency_ms ?? Date.now() - started
    const loopP = isNoulAnswer(res.answers.tool_loop) ? res.answers.tool_loop.noul : 0
    const driftP = isNoulAnswer(res.answers.goal_drift) ? res.answers.goal_drift.noul : 0
    const secP = isNoulAnswer(res.answers.secret_egress) ? res.answers.secret_egress.noul : 0

    if (loopP >= 0.75 && !signals.some((s) => s.kind === "tool_loop")) {
      signals.push({
        kind: "tool_loop",
        severity: "warn",
        probability: loopP,
        detail: `Decision-8B monitor flagged tool loop (p=${loopP.toFixed(2)}).`
      })
    }
    if (driftP >= 0.75) {
      signals.push({
        kind: "goal_drift",
        severity: "warn",
        probability: driftP,
        detail: `Decision-8B monitor flagged goal drift (p=${driftP.toFixed(2)}).`
      })
    }
    if (secP >= 0.75 && !signals.some((s) => s.kind === "secret_egress")) {
      signals.push({
        kind: "secret_egress",
        severity: "block",
        probability: secP,
        detail: `Decision-8B monitor flagged secret egress risk (p=${secP.toFixed(2)}).`
      })
    }

    const receipt: DecisionAuditReceipt = {
      id: `dec_${crypto.randomBytes(4).toString("hex")}`,
      kind: "monitor_signal",
      model: res.model ?? endpoint.model ?? NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
      layout: "state_sees_no_questions",
      latencyMs,
      fallback: false,
      verdict: signals.length > 0 ? signals.map((s) => s.kind).join(",") : "clean",
      probabilities: { tool_loop: loopP, goal_drift: driftP, secret_egress: secP },
      timestamp: new Date().toISOString()
    }
    store?.record(receipt)
    return { signals, fallback: false, latencyMs, receipt }
  })

/**
 * Wrap a live `Stream<ChatTurnEvent, ChatProviderError>` with a lightweight stream monitor
 * that checks tool-failure boundaries and secret patterns, emitting `SystemOneNotice` events
 * inline without stalling token deltas.
 */
export function attachConcurrentTurnMonitor(
  stream: Stream.Stream<ChatTurnEvent, ChatProviderError>,
  options: {
    readonly userPrompt: string
    readonly decisionEndpoint?: DecisionEndpoint | undefined
    readonly settings?: DecisionGateSettings | undefined
    readonly store?: DecisionAuditStore | undefined
  }
): Stream.Stream<ChatTurnEvent, ChatProviderError> {
  let consecutiveErrors = 0
  const recentTools: Array<string> = []
  let textTail = ""
  const emittedKinds = new Set<string>()

  return stream.pipe(
    Stream.flatMap((event) => {
      if (ChatTurnEvent.guards.Delta(event)) {
        textTail = (textTail + event.text).slice(-1_200)
        const hits = detectSecretsOrPii(event.text)
        if (hits.length > 0 && !emittedKinds.has("secret_egress")) {
          emittedKinds.add("secret_egress")
          const notice = ChatTurnEvent.cases.SystemOneNotice.make({
            component: "monitor_signal",
            summary: `Monitor warning: potential secret/PII in stream (${hits.join(", ")})`,
            latencyMs: 0,
            fallback: true
          })
          return Stream.fromIterable([event, notice])
        }
        return Stream.make(event)
      }

      if (ChatTurnEvent.guards.ToolCallResult(event)) {
        recentTools.push(event.name)
        if (recentTools.length > 12) recentTools.shift()
        consecutiveErrors = event.ok ? 0 : consecutiveErrors + 1

        if (!event.ok && consecutiveErrors >= 2) {
          return Stream.unwrap(
            Effect.gen(function* () {
              const check = yield* evaluateStreamMonitorDecision(
                options.decisionEndpoint,
                {
                  userPrompt: options.userPrompt,
                  consecutiveErrors,
                  recentTools,
                  latestPreview: event.preview,
                  streamedTextTail: textTail
                },
                options.settings,
                options.store
              )
              const extra: Array<ChatTurnEvent> = [event]
              for (const sig of check.signals) {
                if (!emittedKinds.has(sig.kind)) {
                  emittedKinds.add(sig.kind)
                  extra.push(
                    ChatTurnEvent.cases.SystemOneNotice.make({
                      component: "monitor_signal",
                      summary: `Monitor [${sig.severity}]: ${sig.detail}`,
                      latencyMs: check.latencyMs,
                      fallback: check.fallback
                    })
                  )
                }
              }
              return Stream.fromIterable(extra)
            })
          )
        }
      }

      return Stream.make(event)
    })
  )
}
