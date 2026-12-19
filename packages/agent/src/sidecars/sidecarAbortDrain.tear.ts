// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14881)
/**
 * Tear Effect 4 Model-Based State-Machine Suite (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for SYB-06 (`#14881`) Loopback Sidecar Graceful `POST /v1/abort` + Active-Batch Drain &
 * Zero-Sudo UMA Residency Telemetry (`packages/agent/src/sidecars/HttpSidecarSupervisor.ts`).
 *
 * Drives REAL `gracefulStopSidecarEffect` and `probeSidecarResidencyEffect` across concurrent
 * (`concurrency: 2`) sequences of sidecar boots, active prefill/decode batch arrivals, residency
 * probes, and stop/restart requests across three sidecar personalities:
 *   (a) `"modern"` (`psionic-*-serve` with `POST /v1/abort` + `/health` `in_flight_requests` drain):
 *       proves `POST /v1/abort` drains `in_flight_requests -> 0` BEFORE `SIGTERM`, and `SIGKILL`
 *       is NEVER sent while `in_flight_requests > 0` before `drainTimeoutMs`.
 *   (b) `"legacy_404"` (pre-`SYB-06` sidecar returning HTTP `404` on `POST /v1/abort`):
 *       proves immediate fallback straight to `SIGTERM` with zero drain-timeout stall and zero `SIGKILL`.
 *   (c) `"wedged_gpu"` (stuck Metal/CUDA command queue ignoring abort drain and `SIGTERM`):
 *       proves `drainTimeoutMs` + `sigtermTimeoutMs` escalate cleanly to `SIGKILL` within the
 *       bounded deadline (`<= abortTimeoutMs + drainTimeoutMs + sigtermTimeoutMs + sigkillWaitMs`).
 *
 * Harness-only planted bug (`--plant-bug`, `bug: "premature-sigkill-before-drain"`):
 *   Simulates the pre-SYB-06 abrupt `SIGKILL` bug inside the test harness (bypassing `/v1/abort`
 *   drain and sending `SIGKILL` while `in_flight_requests > 0` before `drainTimeoutMs`), proving
 *   `pnpm test:tear:planted` deterministically catches mid-prefill `SIGKILL` regressions.
 */
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  gracefulStopSidecarEffect,
  probeSidecarResidencyEffect,
  type GracefulStopSidecarResult,
  type SidecarResidencyTelemetry
} from "./HttpSidecarSupervisor.ts"

export type SidecarPersonality = "modern" | "legacy_404" | "wedged_gpu"

export type SidecarDrainAction =
  | {
      readonly op: "boot"
      readonly personality: SidecarPersonality
      readonly initialInFlight: 0 | 2 | 3
    }
  | { readonly op: "enqueueBatch"; readonly requests: 1 | 2 }
  | { readonly op: "probeResidency" }
  | { readonly op: "stop" }

export interface SidecarDrainReply {
  readonly op: SidecarDrainAction["op"]
  readonly ok: boolean
  readonly personality: SidecarPersonality | null
  readonly aliveAfter: boolean
  readonly stopResult?: GracefulStopSidecarResult | undefined
  readonly residency?: SidecarResidencyTelemetry | null | undefined
}

export interface SidecarDrainSnapshot {
  readonly alive: boolean
  readonly personality: SidecarPersonality | null
  readonly inFlightRequests: number
  readonly draining: boolean
  readonly prematureSigkillViolations: number
  readonly prematureSigtermViolations: number
  readonly modernUnnecessarySigkills: number
  readonly modernMissingAbortCount: number
  readonly legacyDrainPollViolations: number
  readonly legacySigkills: number
  readonly wedgedDeadlineViolations: number
  readonly wedgedMissingSigkillCount: number
  readonly unreapedStopViolations: number
  readonly peakFootprintViolations: number
  readonly completedStops: number
}

interface SimulatedSidecarProcess {
  readonly pid: number
  readonly port: number
  readonly personality: SidecarPersonality
  readonly maxSlots: number
  alive: boolean
  draining: boolean
  inFlightRequests: number
  abortCalls: number
  gpuResidentBytes: number
  hostAnonBytes: number
  peakFootprintBytes: number
  stopInitiatedAtMs: number | null
  sigtermCount: number
  sigkillCount: number
  sawLegacy404Abort: boolean
  reapedRecorded: boolean
}

const TEST_ABORT_TIMEOUT_MS = 150
const TEST_DRAIN_TIMEOUT_MS = 400
const TEST_DRAIN_POLL_MS = 50
const TEST_SIGTERM_TIMEOUT_MS = 200
const TEST_SIGKILL_WAIT_MS = 50
const MAX_BOUNDED_STOP_DEADLINE_MS =
  TEST_ABORT_TIMEOUT_MS +
  TEST_DRAIN_TIMEOUT_MS +
  TEST_SIGTERM_TIMEOUT_MS +
  TEST_SIGKILL_WAIT_MS +
  250

const GIB = 1024 ** 3
const MIB = 1024 * 1024

class SidecarAbortDrainHarness {
  readonly sched: EffectHostScheduler
  private readonly plantPrematureSigkillBug: boolean
  private nextPid = 10_000
  private nextPort = 29_100
  private proc: SimulatedSidecarProcess | null = null

  private prematureSigkillViolations = 0
  private prematureSigtermViolations = 0
  private modernUnnecessarySigkills = 0
  private modernMissingAbortCount = 0
  private legacyDrainPollViolations = 0
  private legacySigkills = 0
  private wedgedDeadlineViolations = 0
  private wedgedMissingSigkillCount = 0
  private unreapedStopViolations = 0
  private peakFootprintViolations = 0
  private completedStops = 0

  constructor(seed: bigint, plantPrematureSigkillBug: boolean) {
    this.plantPrematureSigkillBug = plantPrematureSigkillBug
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_700_000_000_000
      }
    })
  }

  private recomputeFootprint(p: SimulatedSidecarProcess): void {
    const baseGpu = 18 * GIB
    const baseHostAnon = 768 * MIB
    p.gpuResidentBytes = baseGpu + p.inFlightRequests * 256 * MIB
    p.hostAnonBytes = baseHostAnon + p.inFlightRequests * 32 * MIB
    const combined = p.gpuResidentBytes + p.hostAnonBytes
    if (combined > p.peakFootprintBytes) {
      p.peakFootprintBytes = combined
    }
  }

  private readonly fetchImpl: typeof fetch = async (input, init) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const parsed = new URL(urlStr)
    const reqPort = Number.parseInt(parsed.port, 10)
    const p = this.proc
    if (!p || !p.alive || p.port !== reqPort) {
      throw new TypeError("fetch failed: ECONNREFUSED")
    }

    const method = (init?.method ?? "GET").toUpperCase()
    if (method === "POST" && parsed.pathname === "/v1/abort") {
      p.abortCalls += 1
      if (p.personality === "legacy_404") {
        p.sawLegacy404Abort = true
        return new Response(JSON.stringify({ error: "not_found" }), {
          status: 404,
          headers: { "content-type": "application/json" }
        })
      }
      p.draining = true
      const aborted = p.inFlightRequests
      if (p.personality === "modern" && p.inFlightRequests === 0) {
        this.recomputeFootprint(p)
      }
      return new Response(
        JSON.stringify({
          ok: true,
          aborted,
          in_flight_requests: p.inFlightRequests,
          draining: true,
          gpu_resident_bytes: p.gpuResidentBytes,
          host_anon_bytes: p.hostAnonBytes,
          peak_footprint_bytes: p.peakFootprintBytes
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" }
        }
      )
    }

    if (method === "GET" && (parsed.pathname === "/health" || parsed.pathname === "/server_info")) {
      // On a healthy modern sidecar, each chunk boundary after `/v1/abort` drains one active slot.
      if (
        parsed.pathname === "/health" &&
        p.personality === "modern" &&
        p.draining &&
        p.inFlightRequests > 0
      ) {
        p.inFlightRequests = Math.max(0, p.inFlightRequests - 1)
        this.recomputeFootprint(p)
      }
      return new Response(
        JSON.stringify({
          ok: true,
          status: "ok",
          engine: "psionic-metal",
          in_flight_requests: p.inFlightRequests,
          draining: p.draining,
          gpu_resident_bytes: p.gpuResidentBytes,
          host_anon_bytes: p.hostAnonBytes,
          peak_footprint_bytes: p.peakFootprintBytes,
          kernel_cache_hit: true,
          compile_ms: 14
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" }
        }
      )
    }

    return new Response("not found", { status: 404 })
  }

  private nowVirtualMs(): number {
    return 1_700_000_000_000 + Number(this.sched.runtime.nowNs() / 1_000_000n)
  }

  private readonly isPidAlive = (pid: number): boolean => {
    return this.proc !== null && this.proc.pid === pid && this.proc.alive
  }

  private readonly sendSignal = (pid: number, signal: "SIGTERM" | "SIGKILL"): void => {
    const p = this.proc
    if (!p || p.pid !== pid || !p.alive) return
    const now = this.nowVirtualMs()
    const elapsedSinceStop = p.stopInitiatedAtMs !== null ? now - p.stopInitiatedAtMs : 0

    if (signal === "SIGTERM") {
      p.sigtermCount += 1
      if (
        p.personality === "modern" &&
        p.inFlightRequests > 0 &&
        elapsedSinceStop < TEST_DRAIN_TIMEOUT_MS
      ) {
        this.prematureSigtermViolations += 1
      }
      if (p.personality !== "wedged_gpu") {
        // Clean sidecar exits promptly on SIGTERM
        p.inFlightRequests = 0
        p.alive = false
      }
      return
    }

    // SIGKILL
    p.sigkillCount += 1
    if (
      p.inFlightRequests > 0 &&
      elapsedSinceStop < TEST_DRAIN_TIMEOUT_MS + TEST_SIGTERM_TIMEOUT_MS
    ) {
      this.prematureSigkillViolations += 1
    }
    p.alive = false
  }

  async act(action: SidecarDrainAction): Promise<SidecarDrainReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `sidecar:${action.op}`,
        Effect.gen(function* () {
          switch (action.op) {
            case "boot": {
              if (self.proc && self.proc.alive) {
                return {
                  op: "boot" as const,
                  ok: false,
                  personality: self.proc.personality,
                  aliveAfter: true
                }
              }
              const pid = self.nextPid++
              const port = self.nextPort++
              const proc: SimulatedSidecarProcess = {
                pid,
                port,
                personality: action.personality,
                maxSlots: 4,
                alive: true,
                draining: false,
                inFlightRequests: action.initialInFlight,
                abortCalls: 0,
                gpuResidentBytes: 0,
                hostAnonBytes: 0,
                peakFootprintBytes: 0,
                stopInitiatedAtMs: null,
                sigtermCount: 0,
                sigkillCount: 0,
                sawLegacy404Abort: false,
                reapedRecorded: false
              }
              self.recomputeFootprint(proc)
              self.proc = proc
              yield* Effect.yieldNow
              return {
                op: "boot" as const,
                ok: true,
                personality: proc.personality,
                aliveAfter: proc.alive
              }
            }

            case "enqueueBatch": {
              const p = self.proc
              if (!p || !p.alive || p.draining || p.inFlightRequests >= p.maxSlots) {
                return {
                  op: "enqueueBatch" as const,
                  ok: false,
                  personality: p?.personality ?? null,
                  aliveAfter: Boolean(p?.alive)
                }
              }
              p.inFlightRequests = Math.min(p.maxSlots, p.inFlightRequests + action.requests)
              self.recomputeFootprint(p)
              yield* Effect.yieldNow
              return {
                op: "enqueueBatch" as const,
                ok: true,
                personality: p.personality,
                aliveAfter: p.alive
              }
            }

            case "probeResidency": {
              const p = self.proc
              if (!p || !p.alive) {
                return {
                  op: "probeResidency" as const,
                  ok: false,
                  personality: p?.personality ?? null,
                  aliveAfter: false,
                  residency: null
                }
              }
              const residency = yield* probeSidecarResidencyEffect(p.port, {
                timeoutMs: 200,
                fetchFn: self.fetchImpl
              })
              if (residency) {
                const gpu = residency.gpuResidentBytes ?? 0
                const hostAnon = residency.hostAnonBytes ?? 0
                const peak = residency.peakFootprintBytes ?? 0
                if (gpu <= 0 || hostAnon <= 0 || peak < gpu + hostAnon) {
                  self.peakFootprintViolations += 1
                }
              }
              return {
                op: "probeResidency" as const,
                ok: residency !== null,
                personality: p.personality,
                aliveAfter: p.alive,
                residency
              }
            }

            case "stop": {
              const target = self.proc
              if (!target || !target.alive) {
                return {
                  op: "stop" as const,
                  ok: true,
                  personality: target?.personality ?? null,
                  aliveAfter: false
                }
              }
              const stopStart = yield* Clock.currentTimeMillis
              if (target.stopInitiatedAtMs === null) {
                target.stopInitiatedAtMs = stopStart
              }

              // Harness-only planted bug (`--plant-bug`): skips `/v1/abort` drain and sends abrupt
              // SIGKILL while active batches are still in flight!
              if (self.plantPrematureSigkillBug && target.inFlightRequests > 0) {
                self.sendSignal(target.pid, "SIGKILL")
                self.completedStops += 1
                return {
                  op: "stop" as const,
                  ok: true,
                  personality: target.personality,
                  aliveAfter: target.alive
                }
              }

              const result = yield* gracefulStopSidecarEffect({
                name: `tear-${target.personality}`,
                port: target.port,
                pids: [target.pid],
                fetchFn: self.fetchImpl,
                abortTimeoutMs: TEST_ABORT_TIMEOUT_MS,
                drainTimeoutMs: TEST_DRAIN_TIMEOUT_MS,
                drainPollMs: TEST_DRAIN_POLL_MS,
                sigtermTimeoutMs: TEST_SIGTERM_TIMEOUT_MS,
                sigkillWaitMs: TEST_SIGKILL_WAIT_MS,
                isPidAlive: self.isPidAlive,
                sendSignal: self.sendSignal
              })

              if (target.personality === "legacy_404") {
                if (
                  (result.abortOutcome !== "unsupported" &&
                    result.abortOutcome !== "unreachable") ||
                  result.drainElapsedMs > 0 ||
                  result.drainTimedOut
                ) {
                  self.legacyDrainPollViolations += 1
                }
              }

              if (target.alive) {
                self.unreapedStopViolations += 1
              }
              if (result.totalElapsedMs > MAX_BOUNDED_STOP_DEADLINE_MS) {
                self.wedgedDeadlineViolations += 1
              }

              if (!target.alive && !target.reapedRecorded) {
                target.reapedRecorded = true
                self.completedStops += 1
                if (target.personality === "modern") {
                  if (target.abortCalls === 0) {
                    self.modernMissingAbortCount += 1
                  }
                  if (target.sigkillCount > 0) {
                    self.modernUnnecessarySigkills += 1
                  }
                } else if (target.personality === "legacy_404") {
                  if (!target.sawLegacy404Abort) {
                    self.legacyDrainPollViolations += 1
                  }
                  if (target.sigkillCount > 0) {
                    self.legacySigkills += 1
                  }
                } else if (target.personality === "wedged_gpu") {
                  if (target.sigkillCount === 0) {
                    self.wedgedMissingSigkillCount += 1
                  }
                  if (result.totalElapsedMs > MAX_BOUNDED_STOP_DEADLINE_MS) {
                    self.wedgedDeadlineViolations += 1
                  }
                }
              }

              return {
                op: "stop" as const,
                ok: !target.alive,
                personality: target.personality,
                aliveAfter: target.alive,
                stopResult: result
              }
            }
          }
        })
      )
    )
  }

  observe(): SidecarDrainSnapshot {
    return {
      alive: Boolean(this.proc?.alive),
      personality: this.proc?.alive ? this.proc.personality : null,
      inFlightRequests: this.proc?.alive ? this.proc.inFlightRequests : 0,
      draining: Boolean(this.proc?.alive && this.proc.draining),
      prematureSigkillViolations: this.prematureSigkillViolations,
      prematureSigtermViolations: this.prematureSigtermViolations,
      modernUnnecessarySigkills: this.modernUnnecessarySigkills,
      modernMissingAbortCount: this.modernMissingAbortCount,
      legacyDrainPollViolations: this.legacyDrainPollViolations,
      legacySigkills: this.legacySigkills,
      wedgedDeadlineViolations: this.wedgedDeadlineViolations,
      wedgedMissingSigkillCount: this.wedgedMissingSigkillCount,
      unreapedStopViolations: this.unreapedStopViolations,
      peakFootprintViolations: this.peakFootprintViolations,
      completedStops: this.completedStops
    }
  }
}

interface SidecarModelState {
  step: number
}

const sidecarHost = host<
  SidecarAbortDrainHarness,
  SidecarDrainAction,
  SidecarDrainReply,
  SidecarDrainSnapshot
>({
  open: (ctx) =>
    new SidecarAbortDrainHarness(ctx.seed, ctx.bug === "premature-sigkill-before-drain"),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched
})

export default test<SidecarDrainAction, SidecarModelState, { sidecar: typeof sidecarHost }>({
  id: "agent-sidecar-abort-drain",
  description:
    "SYB-06 graceful POST /v1/abort -> active-batch /health drain -> SIGTERM -> bounded SIGKILL escalation & zero-sudo UMA residency telemetry",
  bug: "premature-sigkill-before-drain",
  maxSteps: 14,
  concurrency: 2,
  hosts: { sidecar: sidecarHost },

  state: () => ({ step: 0 }),

  choices(w): Choice<SidecarDrainAction>[] {
    const snap = w.snapshots.sidecar
    const out: Choice<SidecarDrainAction>[] = []

    if (!snap.alive) {
      out.push(choice({ op: "boot", personality: "modern", initialInFlight: 2 }, 6))
      out.push(choice({ op: "boot", personality: "modern", initialInFlight: 0 }, 2))
      out.push(choice({ op: "boot", personality: "legacy_404", initialInFlight: 2 }, 3))
      out.push(choice({ op: "boot", personality: "wedged_gpu", initialInFlight: 3 }, 3))
      return out
    }

    out.push(choice({ op: "enqueueBatch", requests: 1 }, 3))
    out.push(choice({ op: "enqueueBatch", requests: 2 }, 2))
    out.push(choice({ op: "probeResidency" }, 3))
    out.push(choice({ op: "stop" }, 6))
    return out
  },

  act(w, action) {
    w.state.step += 1
    w.hosts.sidecar.send(action)
  },

  check(w) {
    const snap = w.snapshots.sidecar
    assert(
      snap.unreapedStopViolations === 0,
      "sidecar-reaped-after-graceful-stop",
      `observed ${snap.unreapedStopViolations} unreaped sidecars after stop`
    )
    expect(
      snap.prematureSigkillViolations,
      "never-sigkill-active-batch-before-drain-timeout"
    ).toEqual(0)
    expect(
      snap.prematureSigtermViolations,
      "never-sigterm-modern-sidecar-while-in-flight-before-drain-timeout"
    ).toEqual(0)
    expect(
      snap.modernUnnecessarySigkills,
      "modern-happy-path-drains-without-sigkill"
    ).toEqual(0)
    expect(
      snap.modernMissingAbortCount,
      "modern-stop-always-posts-v1-abort-first"
    ).toEqual(0)
    expect(
      snap.legacyDrainPollViolations,
      "legacy-404-skips-drain-polls"
    ).toEqual(0)
    expect(
      snap.legacySigkills,
      "legacy-404-exits-cleanly-on-sigterm"
    ).toEqual(0)
    expect(
      snap.wedgedMissingSigkillCount,
      "wedged-gpu-escalates-to-sigkill"
    ).toEqual(0)
    expect(
      snap.wedgedDeadlineViolations,
      "wedged-gpu-stop-respects-bounded-deadline"
    ).toEqual(0)
    expect(
      snap.peakFootprintViolations,
      "uma-residency-positive-and-peak-footprint-monotonic"
    ).toEqual(0)
  }
})
