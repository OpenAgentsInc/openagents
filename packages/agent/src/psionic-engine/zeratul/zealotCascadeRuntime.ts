/**
 * Opt-in Zealot-96M -> Zealot-Large-350M v5 Conformal Cascade Runtime Helpers (#15071).
 *
 * Keeps `systemOneClient.ts` well under the thin-core LOC ceiling while providing:
 *   - Strict loopback SSRF validation (`isStrictLoopbackUrl`) for `OA_ZEALOT_350M_URL`
 *   - Concurrency-safe per-trial `AsyncLocalStorage` scoping + telemetry (`cascade350mCalls`)
 *   - Fail-safe 350M verdict recognition & fallback to 96M / cartridge verdicts
 */
import { AsyncLocalStorage } from "node:async_hooks"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { isStrictLoopbackUrl } from "../../protocol/loopback.ts"
import {
  evaluateZealot96mCascadePolicy,
  shouldEscalateZealot96mToLarge,
  type Zealot96mProbeSnapshot,
  type ZealotCascadeDecisionReason
} from "../../sidecars/zealotCascadePolicy.ts"

export interface ZealotCascadeTelemetrySnapshot {
  readonly probe96mCalls: number
  readonly cascade350mCalls: number
  readonly cascade350mAdopted: number
  readonly cascade350mFallbacks: number
  readonly cascade96mSkipped: number
  readonly rejectedNonLoopbackUrls: number
  readonly lastDecisionReason?: ZealotCascadeDecisionReason | undefined
  readonly last350mVerdict?: string | undefined
}

interface MutableZealotCascadeTelemetry {
  probe96mCalls: number
  cascade350mCalls: number
  cascade350mAdopted: number
  cascade350mFallbacks: number
  cascade96mSkipped: number
  rejectedNonLoopbackUrls: number
  lastDecisionReason?: ZealotCascadeDecisionReason | undefined
  last350mVerdict?: string | undefined
}

interface ZealotCascadeScopeState {
  readonly zealot350mUrl: string | null | undefined
  readonly telemetry: MutableZealotCascadeTelemetry
}

export interface ZeratulVerifyCascadeMeta {
  readonly escalated: boolean
  readonly reason: ZealotCascadeDecisionReason
  readonly model350mCalled: boolean
  readonly model350mAdopted: boolean
  readonly verdict350m?: string | undefined
}

export interface CascadeProbeShape {
  readonly latency_ms?: number | undefined
  readonly conformal_decision?: string | undefined
  readonly gate?: {
    readonly action?: string | undefined
    readonly verdict?: string | undefined
    readonly probabilities?: Readonly<Record<string, number>> | undefined
    readonly p_premature_stop?: number | undefined
  } | undefined
  readonly watchdog?: {
    readonly state?: string | undefined
    readonly verdict?: string | undefined
    readonly thrash_risk?: number | undefined
  } | undefined
}

export interface CascadeVerifyVerdictBase {
  readonly allowStop: boolean
  readonly label:
    | "ACCEPT"
    | "REJECT_UNVERIFIED"
    | "REJECT_FAILED"
    | "REJECT_MASKED"
    | "REJECT_PREMATURE"
    | "REJECT_PROMPT_GATE"
    | "REJECT_NO_TOOL_INTENT"
  readonly directive?: string | undefined
  readonly latencyMs: number
  readonly source: "cartridge" | "systemone" | "layer1"
  readonly cascade?: ZeratulVerifyCascadeMeta | undefined
}

export const ZEALOT_350M_PROBE_TIMEOUT_MS = 250
export const MAX_ZEALOT_CPU_PROBE_TIMEOUT_MS = 10_000

export function resolveZealot350mTimeoutMs(): number {
  const raw = process.env["OA_ZEALOT_350M_TIMEOUT_MS"]?.trim()
  if (!raw) return ZEALOT_350M_PROBE_TIMEOUT_MS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) return ZEALOT_350M_PROBE_TIMEOUT_MS
  return Math.max(50, Math.min(MAX_ZEALOT_CPU_PROBE_TIMEOUT_MS, Math.floor(parsed)))
}

export function resolveZealotProbeTimeoutMs(defaultMs: number): number {
  const raw = process.env["OA_ZEALOT_PROBE_TIMEOUT_MS"]?.trim()
  if (!raw) return defaultMs
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) return defaultMs
  return Math.max(100, Math.min(MAX_ZEALOT_CPU_PROBE_TIMEOUT_MS, Math.floor(parsed)))
}

const RECOGNIZED_ZEALOT_350M_GATE_VERDICTS = new Set([
  "allow_stop",
  "allow_continue",
  "nudge_unverified",
  "nudge_narration",
  "continue_loop",
  "one_shot_effort_boost",
  "wrap_up_selftest_thrash",
  "pause_blocked",
  "block_destructive"
])

function createMutableZealotCascadeTelemetry(): MutableZealotCascadeTelemetry {
  return {
    probe96mCalls: 0,
    cascade350mCalls: 0,
    cascade350mAdopted: 0,
    cascade350mFallbacks: 0,
    cascade96mSkipped: 0,
    rejectedNonLoopbackUrls: 0
  }
}

function snapshotZealotCascadeTelemetry(
  src: MutableZealotCascadeTelemetry
): ZealotCascadeTelemetrySnapshot {
  return {
    probe96mCalls: src.probe96mCalls,
    cascade350mCalls: src.cascade350mCalls,
    cascade350mAdopted: src.cascade350mAdopted,
    cascade350mFallbacks: src.cascade350mFallbacks,
    cascade96mSkipped: src.cascade96mSkipped,
    rejectedNonLoopbackUrls: src.rejectedNonLoopbackUrls,
    ...(src.lastDecisionReason !== undefined ? { lastDecisionReason: src.lastDecisionReason } : {}),
    ...(src.last350mVerdict !== undefined ? { last350mVerdict: src.last350mVerdict } : {})
  }
}

const globalZealotCascadeTelemetry: MutableZealotCascadeTelemetry =
  createMutableZealotCascadeTelemetry()

const zealotCascadeScopeAls = new AsyncLocalStorage<ZealotCascadeScopeState>()

function mutateZealotCascadeTelemetry(
  updater: (t: MutableZealotCascadeTelemetry) => void
): void {
  updater(globalZealotCascadeTelemetry)
  const scope = zealotCascadeScopeAls.getStore()
  if (scope) {
    updater(scope.telemetry)
  }
}

export function getZealotCascadeTelemetrySnapshot(): ZealotCascadeTelemetrySnapshot {
  return snapshotZealotCascadeTelemetry(globalZealotCascadeTelemetry)
}

export function resetZealotCascadeTelemetry(): void {
  globalZealotCascadeTelemetry.probe96mCalls = 0
  globalZealotCascadeTelemetry.cascade350mCalls = 0
  globalZealotCascadeTelemetry.cascade350mAdopted = 0
  globalZealotCascadeTelemetry.cascade350mFallbacks = 0
  globalZealotCascadeTelemetry.cascade96mSkipped = 0
  globalZealotCascadeTelemetry.rejectedNonLoopbackUrls = 0
  globalZealotCascadeTelemetry.lastDecisionReason = undefined
  globalZealotCascadeTelemetry.last350mVerdict = undefined
}

/**
 * Run an async trial/operation under a concurrency-safe per-trial Zealot 96M->350M cascade
 * override & telemetry scope (prevents `OA_ZEALOT_350M_URL` env races under `--concurrency > 1`).
 */
export async function runWithZealotCascadeContext<T>(
  options: { readonly zealot350mUrl?: string | null | undefined },
  fn: () => Promise<T>
): Promise<{ readonly result: T; readonly telemetry: ZealotCascadeTelemetrySnapshot }> {
  const scope: ZealotCascadeScopeState = {
    zealot350mUrl: options.zealot350mUrl,
    telemetry: createMutableZealotCascadeTelemetry()
  }
  const result = await zealotCascadeScopeAls.run(scope, fn)
  return {
    result,
    telemetry: snapshotZealotCascadeTelemetry(scope.telemetry)
  }
}

export function resolveValidatedZealot350mRoot(
  explicitUrl: string | null | undefined,
  normalizeRoot: (url: string) => string
): string | undefined {
  let raw: string | null | undefined
  if (explicitUrl !== undefined) {
    raw = explicitUrl
  } else {
    const scope = zealotCascadeScopeAls.getStore()
    if (scope && scope.zealot350mUrl !== undefined) {
      raw = scope.zealot350mUrl
    } else {
      raw = process.env["OA_ZEALOT_350M_URL"]
    }
  }
  if (typeof raw !== "string") return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  const normalized = normalizeRoot(trimmed)
  if (!isStrictLoopbackUrl(normalized)) {
    mutateZealotCascadeTelemetry((t) => {
      t.rejectedNonLoopbackUrls += 1
    })
    return undefined
  }
  return normalized
}

export function evaluateZealot350mCascadeEffect<TVerdict extends CascadeVerifyVerdictBase>(input: {
  readonly probe96: CascadeProbeShape
  readonly lat96Ms: number
  readonly verifyRejects: number
  readonly cartVerdict: TVerdict | undefined
  readonly probe96Verdict: TVerdict
  readonly post350mProbe: () => Promise<{ readonly status: number; readonly text: string; readonly elapsedMs: number } | null>
  readonly decodeProbeJson: (text: string) => Option.Option<CascadeProbeShape>
}): Effect.Effect<TVerdict> {
  return Effect.gen(function* () {
    const { probe96, lat96Ms, cartVerdict, probe96Verdict } = input
    const probe96Snapshot: Zealot96mProbeSnapshot = {
      conformal_decision: probe96.conformal_decision,
      gate: probe96.gate
        ? {
            verdict: probe96.gate.verdict ?? probe96.gate.action,
            probabilities: probe96.gate.probabilities
          }
        : undefined,
      watchdog: probe96.watchdog
        ? {
            verdict: probe96.watchdog.verdict ?? probe96.watchdog.state,
            thrash_risk: probe96.watchdog.thrash_risk
          }
        : undefined
    }
    const cascadeDecision = evaluateZealot96mCascadePolicy(probe96Snapshot)
    const escalateTo350m =
      cascadeDecision.escalate && shouldEscalateZealot96mToLarge(probe96Snapshot)
    mutateZealotCascadeTelemetry((t) => {
      t.probe96mCalls += 1
      t.lastDecisionReason = cascadeDecision.reason
    })

    if (escalateTo350m) {
      mutateZealotCascadeTelemetry((t) => {
        t.cascade350mCalls += 1
      })
      const probe350Raw = yield* Effect.promise(() => input.post350mProbe())
      if (probe350Raw && probe350Raw.status >= 200 && probe350Raw.status < 300) {
        const decoded350 = input.decodeProbeJson(probe350Raw.text)
        if (Option.isSome(decoded350)) {
          const p350 = decoded350.value
          const rawVerdict350 = (p350.gate?.verdict ?? p350.gate?.action ?? "")
            .trim()
            .toLowerCase()
          const conformal350 = (p350.conformal_decision ?? "").trim().toLowerCase()
          const hasValid350Verdict =
            conformal350 === "block_destructive" ||
            RECOGNIZED_ZEALOT_350M_GATE_VERDICTS.has(rawVerdict350)
          if (hasValid350Verdict) {
            const verdict350 =
              rawVerdict350.length > 0 ? rawVerdict350 : "block_destructive"
            const pPremature350 = p350.gate?.p_premature_stop ?? 0
            const totalLatencyMs = lat96Ms + (p350.latency_ms ?? probe350Raw.elapsedMs)
            mutateZealotCascadeTelemetry((t) => {
              t.cascade350mAdopted += 1
              t.last350mVerdict = verdict350
            })
            const cascadeMeta: ZeratulVerifyCascadeMeta = {
              escalated: true,
              reason: cascadeDecision.reason,
              model350mCalled: true,
              model350mAdopted: true,
              verdict350m: verdict350
            }
            if (
              conformal350 === "block_destructive" ||
              verdict350 === "block_destructive"
            ) {
              return {
                allowStop: false,
                label: "REJECT_FAILED",
                directive:
                  "Zealot-Large-350M conformal cascade flagged a potentially destructive completion. Verify workspace integrity and resolve safety issues before stopping.",
                latencyMs: totalLatencyMs,
                source: "systemone",
                cascade: cascadeMeta
              } as TVerdict
            }
            const is350Intervention =
              verdict350 === "nudge_unverified" ||
              verdict350 === "nudge_narration" ||
              verdict350 === "continue_loop" ||
              verdict350 === "one_shot_effort_boost" ||
              verdict350 === "wrap_up_selftest_thrash" ||
              verdict350 === "pause_blocked" ||
              pPremature350 >= 0.88
            if (is350Intervention && input.verifyRejects < 2) {
              return {
                allowStop: false,
                label:
                  verdict350 === "nudge_unverified"
                    ? "REJECT_UNVERIFIED"
                    : "REJECT_PREMATURE",
                directive:
                  verdict350 === "nudge_unverified"
                    ? "Zealot-Large-350M conformal cascade detected unverified deliverables. Run a real behavioral check verifying every acceptance requirement before stopping."
                    : `Zealot-Large-350M conformal cascade flagged incomplete completion (${verdict350}). Complete remaining requirements and verify cleanly before stopping.`,
                latencyMs: totalLatencyMs,
                source: "systemone",
                cascade: cascadeMeta
              } as TVerdict
            }
            return {
              allowStop: true,
              label: "ACCEPT",
              latencyMs: totalLatencyMs,
              source: "systemone",
              cascade: cascadeMeta
            } as TVerdict
          }
        }
      }
      // Fail-safe fallback on 350M timeout, error, or malformed/verdict-less response.
      mutateZealotCascadeTelemetry((t) => {
        t.cascade350mFallbacks += 1
      })
      const fallbackVerdict = cartVerdict ?? probe96Verdict
      return {
        ...fallbackVerdict,
        cascade: {
          escalated: true,
          reason: cascadeDecision.reason,
          model350mCalled: true,
          model350mAdopted: false
        }
      }
    }

    mutateZealotCascadeTelemetry((t) => {
      t.cascade96mSkipped += 1
    })
    const skippedMeta: ZeratulVerifyCascadeMeta = {
      escalated: false,
      reason: cascadeDecision.reason,
      model350mCalled: false,
      model350mAdopted: false
    }
    if (cascadeDecision.reason === "conformal_block_destructive") {
      return {
        allowStop: false,
        label: "REJECT_FAILED",
        directive:
          "Zealot-96M conformal gate blocked a potentially destructive completion. Verify workspace integrity and resolve safety issues before stopping.",
        latencyMs: lat96Ms,
        source: "systemone",
        cascade: skippedMeta
      } as TVerdict
    }
    const baseVerdict = cartVerdict ?? probe96Verdict
    return {
      ...baseVerdict,
      cascade: skippedMeta
    }
  })
}
