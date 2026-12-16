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

export function isStartupProfilingEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  const raw = env["PSIONIC_PROFILE_STARTUP"]?.trim().toLowerCase()
  return raw === "1" || raw === "true" || raw === "yes"
}

export class StartupProfiler {
  readonly enabled: boolean
  private readonly originMs: number
  private lastMarkMs: number
  private readonly phases: Array<StartupPhaseEntry> = []

  constructor(options: StartupProfilerOptions = {}) {
    this.enabled = options.enabled ?? isStartupProfilingEnabled(options.env)
    const now = options.originMs ?? (this.enabled ? performance.now() : 0)
    this.originMs = now
    this.lastMarkMs = now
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
    if (!this.enabled) return
    writer(`${this.formatReport()}\n`)
  }
}
