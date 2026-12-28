/**
 * Layer 1 — Zero-dependency startup phase profiler for Psionic Code.
 *
 * Uses `node:perf_hooks` (`performance.now()`) to capture phase-by-phase ms timings
 * when `PSIONIC_PROFILE_STARTUP=1` is set, adding negligible overhead when disabled.
 */
import { performance } from "node:perf_hooks"

export interface StartupPhaseEntry {
  readonly name: string
  readonly startMs: number
  readonly endMs: number
  readonly durationMs: number
  readonly detail?: string | undefined
}

export interface StartupProfilerOptions {
  readonly enabled?: boolean | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly originMs?: number | undefined
}

const isTruthyEnvFlag = (raw: string | undefined): boolean => {
  const norm = raw?.trim().toLowerCase()
  return norm === "1" || norm === "true" || norm === "yes"
}

export function isStartupProfilingEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  return isTruthyEnvFlag(env["PSIONIC_PROFILE_STARTUP"])
}

export function isPerfBenchEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  return isTruthyEnvFlag(env["PSIONIC_PERF_BENCH"])
}

const roundPhaseMs = (v: number): number => Math.round(v * 1000) / 1000

export class StartupProfiler {
  readonly enabled: boolean
  readonly reportToStderr: boolean
  private readonly originMs: number
  private readonly spawnToOriginMs: number
  private lastMarkMs: number
  private readonly phases: Array<StartupPhaseEntry> = []

  constructor(options: StartupProfilerOptions = {}) {
    const env = options.env ?? process.env
    const explicitProfile = isStartupProfilingEnabled(env)
    const benchMode = isPerfBenchEnabled(env)
    this.enabled = options.enabled ?? (explicitProfile || benchMode)
    this.reportToStderr = options.enabled ?? explicitProfile
    const now = options.originMs ?? (this.enabled ? performance.now() : 0)
    this.originMs = now
    this.lastMarkMs = now

    let spawnDeltaMs = 0
    if (this.enabled) {
      if ("Bun" in globalThis) {
        // In Bun, `process.hrtime.bigint()` starts at 0 at `bun` process launch.
        spawnDeltaMs = Math.max(0, Number(process.hrtime.bigint()) / 1_000_000)
        const rawEpoch = env["PSIONIC_BENCH_SPAWN_EPOCH_MS"]?.trim()
        if (rawEpoch) {
          const parsedEpoch = Number.parseFloat(rawEpoch)
          const nowEpoch = performance.timeOrigin + performance.now()
          if (Number.isFinite(parsedEpoch) && parsedEpoch > 0 && nowEpoch >= parsedEpoch) {
            spawnDeltaMs = Math.max(spawnDeltaMs, nowEpoch - parsedEpoch)
          }
        }
      } else {
        const rawSpawn = env["PSIONIC_BENCH_SPAWN_NS"]?.trim()
        if (rawSpawn && /^\d+$/.test(rawSpawn)) {
          try {
            const spawnNs = BigInt(rawSpawn)
            const curNs = process.hrtime.bigint()
            if (spawnNs > 0n && curNs >= spawnNs) {
              spawnDeltaMs = Number(curNs - spawnNs) / 1_000_000
            }
          } catch {
            /* ignore malformed env */
          }
        }
      }
    }
    this.spawnToOriginMs = roundPhaseMs(spawnDeltaMs)
  }

  mark(name: string, detail?: string): void {
    if (!this.enabled) return
    const now = performance.now()
    this.phases.push({
      name,
      startMs: this.lastMarkMs - this.originMs,
      endMs: now - this.originMs,
      durationMs: Math.max(0, now - this.lastMarkMs),
      ...(detail !== undefined ? { detail } : {})
    })
    this.lastMarkMs = now
  }

  measureSync<T>(name: string, fn: () => T, detail?: string): T {
    if (!this.enabled) return fn()
    const start = performance.now()
    try {
      return fn()
    } finally {
      const end = performance.now()
      this.phases.push({
        name,
        startMs: start - this.originMs,
        endMs: end - this.originMs,
        durationMs: Math.max(0, end - start),
        ...(detail !== undefined ? { detail } : {})
      })
      this.lastMarkMs = end
    }
  }

  async measureAsync<T>(name: string, fn: () => Promise<T>, detail?: string): Promise<T> {
    if (!this.enabled) return fn()
    const start = performance.now()
    try {
      return await fn()
    } finally {
      const end = performance.now()
      this.phases.push({
        name,
        startMs: start - this.originMs,
        endMs: end - this.originMs,
        durationMs: Math.max(0, end - start),
        ...(detail !== undefined ? { detail } : {})
      })
      this.lastMarkMs = end
    }
  }

  getPhases(): ReadonlyArray<StartupPhaseEntry> {
    return [...this.phases]
  }

  getSpawnToOriginMs(): number {
    return this.spawnToOriginMs
  }

  toPhasesRecord(): Record<string, number> {
    const out: Record<string, number> = {}
    if (this.spawnToOriginMs > 0) {
      out["bunAndModuleLoadMs"] = this.spawnToOriginMs
    }
    for (const p of this.phases) {
      out[p.name] = roundPhaseMs((out[p.name] ?? 0) + p.durationMs)
    }
    return out
  }

  getTotalMs(): number {
    if (!this.enabled) return 0
    return Math.max(0, performance.now() - this.originMs)
  }

  formatReport(): string {
    const totalMs = this.getTotalMs()
    const lines: Array<string> = [
      `[psionic-code startup profile] total=${totalMs.toFixed(2)}ms`
    ]
    for (const phase of this.phases) {
      const padded = phase.name.padEnd(24, " ")
      const detailSuffix = phase.detail ? ` (${phase.detail})` : ""
      lines.push(`  ${padded} ${phase.durationMs.toFixed(2)}ms${detailSuffix}`)
    }
    return lines.join("\n")
  }

  writeReport(writer: (chunk: string) => void = (s) => void process.stderr.write(s)): void {
    if (!this.reportToStderr) return
    writer(`${this.formatReport()}\n`)
  }
}
