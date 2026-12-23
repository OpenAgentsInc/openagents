/**
 * Host Unified-Memory Pressure Telemetry, `(pid, startTime)` Reuse Guard & Linux PSI Sampler (`#15068`).
 *
 * Wraps and extends `hostMemoryGuard.ts` backwards-compatibly:
 *   - Canonical wire enum: `HostMemoryPressureLevel = "NORMAL" | "WARN" | "CRITICAL"`.
 *   - `(pid, startTime)` PID-reuse verification guard for descendant `ri_phys_footprint` accounting
 *     (reusing `captureProcessIdentity` / `doesProcessIdentityMatch` from `@openagentsinc/shared`).
 *   - Linux `/proc/pressure/memory` (`avg10`, `avg60`, `avg300`, `total`) PSI parser & sampler.
 *   - `0.4` hysteresis (`DEFAULT_HOST_MEMORY_HYSTERESIS`) + automatic idle warm-pool eviction hook.
 *   - Strictly bounded `HostResourcesSnapshot` for authenticated `GET /api/host/resources`
 *     and minimal `HostHealthPublicProjection` (`{ ok, level }`) for unauthenticated probes.
 *
 * Pure thin-core module — `0` `Effect.run*` or `ManagedRuntime.make` calls.
 */
import fs from "node:fs"
import {
  captureProcessIdentity,
  doesProcessIdentityMatch,
  type ProcessIdentity,
  type ProcessIdentityProbeDeps
} from "@openagentsinc/shared/node/processIdentity.ts"
import * as Effect from "effect/Effect"
import {
  computeParallelWorkerCapForLevel,
  DEFAULT_CRITICAL_USAGE_RATIO,
  DEFAULT_HOST_MEMORY_HYSTERESIS,
  DEFAULT_HOST_MEMORY_POLL_MS,
  DEFAULT_WARN_USAGE_RATIO,
  evaluateMemoryPressureTransition,
  evictRegisteredIdleHelpers,
  evictRegisteredWarmPoolsEffect,
  formatHostMemoryStatusLine,
  getRegisteredWarmIdleCount,
  getSharedHostMemoryGuard,
  HostMemoryGuard,
  inspectHostMemoryStatusSnapshot,
  isBackgroundSubagentAdmissionPaused,
  makeHostMemoryGuardScoped,
  parseFootprintCliOutput,
  parseLinuxMeminfo,
  probeHostMemorySampleSync,
  registerIdleHelperEvictionTarget,
  registerWarmPoolEvictionTarget,
  setGlobalWarmWorkerRetentionPolicy,
  setSharedHostMemoryGuard,
  shouldRetainIdleWarmWorkers,
  type HostMemoryGuardOptions,
  type HostMemoryGuardSnapshot,
  type HostMemoryMitigationCounters,
  type HostMemoryPressureLevel,
  type HostMemoryProbeSource,
  type HysteresisState,
  type HysteresisTransitionConfig,
  type ProcessFootprintEntry,
  type RawHostMemorySample
} from "./hostMemoryGuard.ts"
import {
  unloadIdleUnpinnedLocalPsionicSidecars,
  type UnloadIdleLocalSidecarsResult
} from "./localPsionicProcessControl.ts"

export {
  computeParallelWorkerCapForLevel,
  DEFAULT_CRITICAL_USAGE_RATIO,
  DEFAULT_HOST_MEMORY_HYSTERESIS,
  DEFAULT_HOST_MEMORY_POLL_MS,
  DEFAULT_WARN_USAGE_RATIO,
  evaluateMemoryPressureTransition,
  evictRegisteredIdleHelpers,
  evictRegisteredWarmPoolsEffect,
  formatHostMemoryStatusLine,
  getRegisteredWarmIdleCount,
  getSharedHostMemoryGuard,
  HostMemoryGuard,
  inspectHostMemoryStatusSnapshot,
  isBackgroundSubagentAdmissionPaused,
  makeHostMemoryGuardScoped,
  parseFootprintCliOutput,
  parseLinuxMeminfo,
  probeHostMemorySampleSync,
  registerIdleHelperEvictionTarget,
  registerWarmPoolEvictionTarget,
  setGlobalWarmWorkerRetentionPolicy,
  setSharedHostMemoryGuard,
  shouldRetainIdleWarmWorkers,
  type HostMemoryGuardOptions,
  type HostMemoryGuardSnapshot,
  type HostMemoryMitigationCounters,
  type HostMemoryPressureLevel,
  type HostMemoryProbeSource,
  type HysteresisState,
  type HysteresisTransitionConfig,
  type ProcessFootprintEntry,
  type RawHostMemorySample
}

export const MAX_HOST_RESOURCE_PROCESSES = 24
export const MAX_HOST_RESOURCE_QUOTA_WINDOWS = 12
export const MAX_TRACKED_PROCESS_IDENTITIES = 512

export const DEFAULT_PSI_WARN_AVG10 = 10
export const DEFAULT_PSI_CRITICAL_AVG10 = 25
export const DEFAULT_PSI_FULL_CRITICAL_AVG10 = 10

// ---------------------------------------------------------------------------
// Linux `/proc/pressure/memory` PSI Parser & Sampler
// ---------------------------------------------------------------------------

export interface PsiPressureRow {
  readonly avg10: number
  readonly avg60: number
  readonly avg300: number
  readonly total: number
}

export interface LinuxMemoryPsiSample {
  readonly some?: PsiPressureRow | undefined
  readonly full?: PsiPressureRow | undefined
}

function parsePsiRow(rawLine: string): PsiPressureRow | undefined {
  const avg10Match = /\bavg10=([0-9]+(?:\.[0-9]+)?)\b/.exec(rawLine)
  if (!avg10Match) return undefined
  const avg10 = Number.parseFloat(avg10Match[1] ?? "")
  if (!Number.isFinite(avg10) || avg10 < 0) return undefined

  const avg60Match = /\bavg60=([0-9]+(?:\.[0-9]+)?)\b/.exec(rawLine)
  const avg300Match = /\bavg300=([0-9]+(?:\.[0-9]+)?)\b/.exec(rawLine)
  const totalMatch = /\btotal=([0-9]+)\b/.exec(rawLine)

  const avg60 = avg60Match ? Number.parseFloat(avg60Match[1] ?? "0") : 0
  const avg300 = avg300Match ? Number.parseFloat(avg300Match[1] ?? "0") : 0
  const total = totalMatch ? Number.parseInt(totalMatch[1] ?? "0", 10) : 0

  return {
    avg10,
    avg60: Number.isFinite(avg60) && avg60 >= 0 ? avg60 : 0,
    avg300: Number.isFinite(avg300) && avg300 >= 0 ? avg300 : 0,
    total: Number.isFinite(total) && total >= 0 ? total : 0
  }
}

/**
 * Parses Linux `/proc/pressure/memory` PSI output (`some` and `full` rows).
 * Example line: `some avg10=1.25 avg60=0.40 avg300=0.10 total=123456`
 */
export function parseLinuxMemoryPsi(rawPsi: string): LinuxMemoryPsiSample {
  let some: PsiPressureRow | undefined
  let full: PsiPressureRow | undefined
  for (const line of rawPsi.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.startsWith("some ")) {
      some = parsePsiRow(trimmed)
    } else if (trimmed.startsWith("full ")) {
      full = parsePsiRow(trimmed)
    }
  }
  return {
    ...(some !== undefined ? { some } : {}),
    ...(full !== undefined ? { full } : {})
  }
}

/**
 * Reads `/proc/pressure/memory` on Linux. Returns `undefined` on non-Linux hosts or when unreadable.
 */
export function sampleLinuxMemoryPsi(options?: {
  readonly platform?: NodeJS.Platform | undefined
  readonly readFileSync?: ((filePath: string) => string) | undefined
}): LinuxMemoryPsiSample | undefined {
  const platform = options?.platform ?? process.platform
  if (platform !== "linux") return undefined
  const readFn = options?.readFileSync ?? ((p: string) => fs.readFileSync(p, "utf8"))
  try {
    const raw = readFn("/proc/pressure/memory")
    const parsed = parseLinuxMemoryPsi(raw)
    if (parsed.some === undefined && parsed.full === undefined) return undefined
    return parsed
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------------------
// `(pid, startTime)` PID-Reuse Verification Guard for Footprint Accounting
// ---------------------------------------------------------------------------

export interface ProcessStartTimeIdentity {
  readonly pid: number
  readonly startTimeToken: string
  readonly pgid?: number | undefined
  readonly startTimeSec?: number | undefined
  readonly capturedAtMs?: number | undefined
}

export type ProcessVerificationReason =
  | "matched"
  | "pid_reused"
  | "not_running"
  | "invalid_pid"

export interface ProcessVerificationResult {
  readonly verified: boolean
  readonly reason: ProcessVerificationReason
  readonly liveIdentity?: ProcessIdentity | undefined
}

/**
 * Verifies that a live OS process still matches its recorded `(pid, startTimeToken)` identity,
 * preventing stale PIDs from mis-attributing footprint bytes after OS PID reuse.
 */
export function verifyTrackedProcessIdentity(
  expected: ProcessStartTimeIdentity,
  deps: ProcessIdentityProbeDeps = {}
): ProcessVerificationResult {
  if (
    !Number.isInteger(expected.pid) ||
    expected.pid <= 1 ||
    expected.startTimeToken.trim().length === 0
  ) {
    return { verified: false, reason: "invalid_pid" }
  }
  const live = captureProcessIdentity(expected.pid, deps)
  if (!live) {
    return { verified: false, reason: "not_running" }
  }
  const expectedFull: ProcessIdentity = {
    pid: expected.pid,
    pgid: expected.pgid ?? live.pgid,
    startTimeToken: expected.startTimeToken,
    ...(expected.startTimeSec !== undefined ? { startTimeSec: expected.startTimeSec } : {}),
    capturedAtMs: expected.capturedAtMs ?? live.capturedAtMs
  }
  if (!doesProcessIdentityMatch(expectedFull, live)) {
    return { verified: false, reason: "pid_reused", liveIdentity: live }
  }
  return { verified: true, reason: "matched", liveIdentity: live }
}

export interface FilteredFootprintResult {
  readonly verified: ReadonlyArray<ProcessFootprintEntry>
  readonly rejected: ReadonlyArray<{
    readonly pid: number
    readonly reason: ProcessVerificationReason
    readonly physFootprintBytes: number
  }>
  readonly totalFootprintBytes: number
}

/**
 * Filters sampled `ProcessFootprintEntry` items against recorded `(pid, startTimeToken)`
 * identities, rejecting any PID that exited or was reused by another process.
 */
export function filterVerifiedProcessFootprints(
  entries: ReadonlyArray<ProcessFootprintEntry>,
  expectedIdentities: ReadonlyMap<number, ProcessStartTimeIdentity> | ReadonlyArray<ProcessStartTimeIdentity>,
  deps: ProcessIdentityProbeDeps = {}
): FilteredFootprintResult {
  const byPid = Array.isArray(expectedIdentities)
    ? new Map(expectedIdentities.map((id) => [id.pid, id]))
    : (expectedIdentities as ReadonlyMap<number, ProcessStartTimeIdentity>)

  const verified: Array<ProcessFootprintEntry> = []
  const rejected: Array<{
    readonly pid: number
    readonly reason: ProcessVerificationReason
    readonly physFootprintBytes: number
  }> = []
  let totalFootprintBytes = 0

  for (const entry of entries) {
    const expected = byPid.get(entry.pid)
    if (!expected) {
      // Unrecorded PID — verify it is at least currently alive before accounting
      const live = captureProcessIdentity(entry.pid, deps)
      if (!live) {
        rejected.push({
          pid: entry.pid,
          reason: "not_running",
          physFootprintBytes: entry.physFootprintBytes
        })
        continue
      }
      verified.push({
        pid: entry.pid,
        physFootprintBytes: entry.physFootprintBytes,
        startTimeToken: live.startTimeToken
      })
      totalFootprintBytes += entry.physFootprintBytes
      continue
    }

    const check = verifyTrackedProcessIdentity(expected, deps)
    if (!check.verified) {
      rejected.push({
        pid: entry.pid,
        reason: check.reason,
        physFootprintBytes: entry.physFootprintBytes
      })
      continue
    }

    verified.push({
      pid: entry.pid,
      physFootprintBytes: entry.physFootprintBytes,
      startTimeToken: check.liveIdentity?.startTimeToken ?? expected.startTimeToken
    })
    totalFootprintBytes += entry.physFootprintBytes
  }

  return { verified, rejected, totalFootprintBytes }
}

/**
 * Bounded `(pid -> startTimeToken)` registry used across memory-pressure polling ticks
 * to detect and exclude reused PIDs when aggregating descendant `ri_phys_footprint`.
 */
export class TrackedProcessIdentityRegistry {
  private readonly maxEntries: number
  private readonly map = new Map<number, ProcessStartTimeIdentity>()

  constructor(maxEntries: number = MAX_TRACKED_PROCESS_IDENTITIES) {
    this.maxEntries = Math.max(16, Math.floor(maxEntries))
  }

  record(identity: ProcessStartTimeIdentity): void {
    if (!Number.isInteger(identity.pid) || identity.pid <= 1) return
    if (this.map.has(identity.pid)) {
      this.map.delete(identity.pid)
    } else if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value
      if (oldest !== undefined) this.map.delete(oldest)
    }
    this.map.set(identity.pid, identity)
  }

  get(pid: number): ProcessStartTimeIdentity | undefined {
    return this.map.get(pid)
  }

  delete(pid: number): void {
    this.map.delete(pid)
  }

  size(): number {
    return this.map.size
  }

  reconcileSample(
    sample: RawHostMemorySample,
    deps: ProcessIdentityProbeDeps = {}
  ): RawHostMemorySample {
    const verified: Array<ProcessFootprintEntry> = []
    let totalFootprintBytes = 0
    for (const entry of sample.processes) {
      const live = captureProcessIdentity(entry.pid, deps)
      if (!live) {
        this.map.delete(entry.pid)
        continue
      }
      const prev = this.map.get(entry.pid)
      if (prev && prev.startTimeToken !== live.startTimeToken) {
        // PID was reused by a different process — drop stale accounting and replace token.
        this.map.delete(entry.pid)
        continue
      }
      this.record({
        pid: entry.pid,
        pgid: live.pgid,
        startTimeToken: live.startTimeToken,
        ...(live.startTimeSec !== undefined ? { startTimeSec: live.startTimeSec } : {}),
        capturedAtMs: live.capturedAtMs
      })
      verified.push({
        pid: entry.pid,
        physFootprintBytes: entry.physFootprintBytes,
        startTimeToken: live.startTimeToken
      })
      totalFootprintBytes += entry.physFootprintBytes
    }
    return {
      ...sample,
      processes: verified,
      totalFootprintBytes
    }
  }
}

// ---------------------------------------------------------------------------
// Hysteresis (`0.4`) + Linux PSI Pressure Transition Evaluator
// ---------------------------------------------------------------------------

export interface PsiHysteresisTransitionConfig extends HysteresisTransitionConfig {
  /** Linux PSI `some.avg10` threshold entering `WARN` (default: `10`). */
  readonly psiWarnAvg10?: number | undefined
  /** Linux PSI `some.avg10` threshold entering `CRITICAL` (default: `25`). */
  readonly psiCriticalAvg10?: number | undefined
  /** Linux PSI `full.avg10` threshold entering `CRITICAL` (default: `10`). */
  readonly psiFullCriticalAvg10?: number | undefined
}

/**
 * Evaluates memory pressure transitions with `0.4` hysteresis (`DEFAULT_HOST_MEMORY_HYSTERESIS`)
 * and Linux `/proc/pressure/memory` (`avg10`) PSI escalation signals.
 */
export function evaluateMemoryPressureWithPsi(
  prev: Pick<HysteresisState, "level" | "smoothedScore">,
  sample: Pick<
    RawHostMemorySample,
    | "rawKernelLevel"
    | "totalMemoryBytes"
    | "availableMemoryBytes"
    | "cgroupCurrentBytes"
    | "cgroupMaxBytes"
    | "totalFootprintBytes"
    | "psiMemoryAvg10"
    | "psiMemoryFullAvg10"
  >,
  config: PsiHysteresisTransitionConfig = {}
): HysteresisState {
  const psiWarn = Math.max(0.1, config.psiWarnAvg10 ?? DEFAULT_PSI_WARN_AVG10)
  const psiCrit = Math.max(psiWarn + 0.1, config.psiCriticalAvg10 ?? DEFAULT_PSI_CRITICAL_AVG10)
  const psiFullCrit = Math.max(0.1, config.psiFullCriticalAvg10 ?? DEFAULT_PSI_FULL_CRITICAL_AVG10)

  let effectiveKernelLevel: 1 | 2 | 4 = sample.rawKernelLevel
  const someAvg10 = sample.psiMemoryAvg10
  const fullAvg10 = sample.psiMemoryFullAvg10
  if (
    (someAvg10 !== undefined && someAvg10 >= psiCrit) ||
    (fullAvg10 !== undefined && fullAvg10 >= psiFullCrit)
  ) {
    effectiveKernelLevel = 4
  } else if (someAvg10 !== undefined && someAvg10 >= psiWarn && effectiveKernelLevel < 2) {
    effectiveKernelLevel = 2
  }

  return evaluateMemoryPressureTransition(
    prev,
    {
      rawKernelLevel: effectiveKernelLevel,
      totalMemoryBytes: sample.totalMemoryBytes,
      availableMemoryBytes: sample.availableMemoryBytes,
      cgroupCurrentBytes: sample.cgroupCurrentBytes,
      cgroupMaxBytes: sample.cgroupMaxBytes,
      totalFootprintBytes: sample.totalFootprintBytes
    },
    {
      hysteresis: config.hysteresis ?? DEFAULT_HOST_MEMORY_HYSTERESIS,
      warnUsageRatio: config.warnUsageRatio,
      criticalUsageRatio: config.criticalUsageRatio
    }
  )
}

// ---------------------------------------------------------------------------
// Idle Warm-Pool / Cache Eviction Hook & PSI-Aware Guard Factory
// ---------------------------------------------------------------------------

export interface EvictIdleCachesResult {
  readonly evictedWarmWorkers: number
  readonly evictedIdleHelperSessions: number
  readonly unloadedSidecarPorts: ReadonlyArray<number>
  readonly skippedPinnedPorts: ReadonlyArray<number>
  readonly skippedBusyPorts: ReadonlyArray<number>
}

export function evictIdleCachesAndWarmPoolsEffect(options?: {
  readonly includeSidecars?: boolean | undefined
  readonly homeDir?: string | undefined
  readonly evictWarmPoolsEffect?: (() => Effect.Effect<number>) | undefined
  readonly evictIdleHelpersFn?: (() => number) | undefined
  readonly unloadIdleSidecarsFn?: (() => Promise<UnloadIdleLocalSidecarsResult>) | undefined
}): Effect.Effect<EvictIdleCachesResult> {
  const warmEff = options?.evictWarmPoolsEffect ?? evictRegisteredWarmPoolsEffect
  const helpersFn = options?.evictIdleHelpersFn ?? evictRegisteredIdleHelpers
  const sidecarsFn =
    options?.unloadIdleSidecarsFn ??
    (() => unloadIdleUnpinnedLocalPsionicSidecars({ homeDir: options?.homeDir }))

  return Effect.gen(function* () {
    const evictedWarmWorkers = yield* warmEff()
    const evictedIdleHelperSessions = helpersFn()
    let sidecarResult: UnloadIdleLocalSidecarsResult = {
      unloadedPorts: [],
      skippedPinnedPorts: [],
      skippedBusyPorts: []
    }
    if (options?.includeSidecars === true) {
      sidecarResult = yield* Effect.promise(() =>
        sidecarsFn().catch(
          (): UnloadIdleLocalSidecarsResult => ({
            unloadedPorts: [],
            skippedPinnedPorts: [],
            skippedBusyPorts: []
          })
        )
      )
    }
    return {
      evictedWarmWorkers,
      evictedIdleHelperSessions,
      unloadedSidecarPorts: sidecarResult.unloadedPorts,
      skippedPinnedPorts: sidecarResult.skippedPinnedPorts,
      skippedBusyPorts: sidecarResult.skippedBusyPorts
    }
  })
}

export interface PressureAwareGuardOptions extends HostMemoryGuardOptions {
  readonly verifyProcessIdentities?: boolean | undefined
  readonly processIdentityDeps?: ProcessIdentityProbeDeps | undefined
  readonly psiReadFileSync?: ((filePath: string) => string) | undefined
}

/**
 * Creates a `HostMemoryGuard` enhanced with `0.4` hysteresis (`DEFAULT_HOST_MEMORY_HYSTERESIS`),
 * `(pid, startTime)` PID-reuse filtering, Linux `/proc/pressure/memory` (`avg10`) enrichment,
 * and automatic idle warm-pool eviction on `WARN`/`CRITICAL`.
 */
export function createPressureAwareMemoryGuard(
  options: PressureAwareGuardOptions = {}
): HostMemoryGuard {
  const registry = new TrackedProcessIdentityRegistry()
  const baseSampleFn =
    options.sampleFn ??
    (() =>
      probeHostMemorySampleSync({
        rootPid: options.rootPid,
        ...(options.getExtraPids ? { extraPids: options.getExtraPids() } : {}),
        homeDir: options.homeDir
      }))

  const wrappedSampleFn = async (): Promise<RawHostMemorySample> => {
    const raw = await baseSampleFn()
    const psi =
      raw.psiMemoryAvg10 === undefined
        ? sampleLinuxMemoryPsi({ readFileSync: options.psiReadFileSync })
        : undefined
    const withPsi: RawHostMemorySample = psi
      ? {
          ...raw,
          ...(psi.some !== undefined ? { psiMemoryAvg10: psi.some.avg10 } : {}),
          ...(psi.full !== undefined ? { psiMemoryFullAvg10: psi.full.avg10 } : {})
        }
      : raw
    if (options.verifyProcessIdentities !== false && withPsi.source !== "synthetic") {
      return registry.reconcileSample(withPsi, options.processIdentityDeps)
    }
    return withPsi
  }

  return new HostMemoryGuard({
    ...options,
    hysteresis: options.hysteresis ?? DEFAULT_HOST_MEMORY_HYSTERESIS,
    sampleFn: wrappedSampleFn,
    evictIdleWarmPoolsEffect:
      options.evictIdleWarmPoolsEffect ?? (() => evictRegisteredWarmPoolsEffect()),
    evictIdleHelpersFn: options.evictIdleHelpersFn ?? (() => evictRegisteredIdleHelpers())
  })
}

// ---------------------------------------------------------------------------
// Bounded `HostResourcesSnapshot` & Privacy-Safe Public Projection
// ---------------------------------------------------------------------------

export interface HostQuotaWindowSummary {
  readonly id: string
  readonly label: string
  readonly usedPercent: number
  readonly resetAtMs?: number | undefined
}

export interface HostResourceProcessSummary {
  readonly pid: number
  readonly physFootprintBytes: number
  readonly startTimeToken?: string | undefined
}

export interface HostResourcesSnapshot {
  readonly level: HostMemoryPressureLevel
  readonly usageRatio: number
  readonly availableBytes: number
  readonly totalBytes: number
  readonly footprintBytes: number
  readonly processCount: number
  readonly parallelWorkerCap: number
  readonly backgroundSubagentAdmissionsPaused: boolean
  readonly warmIdleCount: number
  readonly psiSomeAvg10?: number | undefined
  readonly psiFullAvg10?: number | undefined
  readonly source: HostMemoryProbeSource
  readonly sampledAtMs: number
  readonly processes: ReadonlyArray<HostResourceProcessSummary>
  readonly quotaWindows: ReadonlyArray<HostQuotaWindowSummary>
  readonly mitigations: HostMemoryMitigationCounters
}

/**
 * Unauthenticated bootstrap/mDNS liveness projection for `GET /api/health`.
 * NEVER includes PIDs, process names, or quota windows.
 */
export interface HostHealthPublicProjection {
  readonly ok: true
  readonly level: HostMemoryPressureLevel
}

export function buildPublicHealthProjection(
  snapshot: Pick<HostMemoryGuardSnapshot, "level"> | Pick<HostResourcesSnapshot, "level">
): HostHealthPublicProjection {
  return {
    ok: true,
    level: snapshot.level
  }
}

export function buildHostResourcesSnapshot(options?: {
  readonly guardSnapshot?: HostMemoryGuardSnapshot | undefined
  readonly quotaWindows?: ReadonlyArray<HostQuotaWindowSummary> | undefined
  readonly homeDir?: string | undefined
  readonly warmIdleCount?: number | undefined
  readonly maxProcesses?: number | undefined
  readonly maxQuotaWindows?: number | undefined
}): HostResourcesSnapshot {
  const snap = options?.guardSnapshot ?? inspectHostMemoryStatusSnapshot({ homeDir: options?.homeDir })
  const maxProcs = Math.max(
    0,
    Math.min(MAX_HOST_RESOURCE_PROCESSES, Math.floor(options?.maxProcesses ?? MAX_HOST_RESOURCE_PROCESSES))
  )
  const maxQuotas = Math.max(
    0,
    Math.min(
      MAX_HOST_RESOURCE_QUOTA_WINDOWS,
      Math.floor(options?.maxQuotaWindows ?? MAX_HOST_RESOURCE_QUOTA_WINDOWS)
    )
  )

  const sortedProcesses = [...snap.processes]
    .sort((a, b) => b.physFootprintBytes - a.physFootprintBytes || a.pid - b.pid)
    .slice(0, maxProcs)
    .map((p): HostResourceProcessSummary => ({
      pid: p.pid,
      physFootprintBytes: p.physFootprintBytes,
      ...(p.startTimeToken !== undefined ? { startTimeToken: p.startTimeToken } : {})
    }))

  const boundedQuotas = (options?.quotaWindows ?? []).slice(0, maxQuotas).map((q) => ({
    id: q.id,
    label: q.label,
    usedPercent: Math.max(0, Math.min(100, Number.isFinite(q.usedPercent) ? q.usedPercent : 0)),
    ...(q.resetAtMs !== undefined && Number.isFinite(q.resetAtMs) ? { resetAtMs: q.resetAtMs } : {})
  }))

  const availableBytes =
    snap.availableMemoryBytes !== undefined
      ? Math.max(0, Math.round(snap.availableMemoryBytes))
      : Math.max(0, Math.round(snap.totalMemoryBytes - snap.totalFootprintBytes))

  return {
    level: snap.level,
    usageRatio: snap.usageRatio,
    availableBytes,
    totalBytes: Math.max(0, Math.round(snap.totalMemoryBytes)),
    footprintBytes: Math.max(0, Math.round(snap.totalFootprintBytes)),
    processCount: snap.processCount,
    parallelWorkerCap: snap.parallelWorkerCap,
    backgroundSubagentAdmissionsPaused: snap.backgroundSubagentAdmissionsPaused,
    warmIdleCount: options?.warmIdleCount ?? getRegisteredWarmIdleCount(),
    ...(snap.psiMemoryAvg10 !== undefined ? { psiSomeAvg10: snap.psiMemoryAvg10 } : {}),
    ...(snap.psiMemoryFullAvg10 !== undefined ? { psiFullAvg10: snap.psiMemoryFullAvg10 } : {}),
    source: snap.source,
    sampledAtMs: snap.sampledAtMs,
    processes: sortedProcesses,
    quotaWindows: boundedQuotas,
    mitigations: snap.mitigations
  }
}
