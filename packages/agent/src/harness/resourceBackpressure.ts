import fs from "node:fs"
import os from "node:os"

export const HS_CRITICAL_RAM_MB = 1024 as const
export const HS_CRITICAL_DISK_MB = 1024 as const
export const HS_ELEVATED_RAM_MB = 3072 as const
export const HS_ELEVATED_DISK_MB = 4096 as const
export const HS_ELEVATED_VRAM_MB = 1536 as const
export const HS_SUBAGENT_BLOCKED = 0 as const
export const HS_SUBAGENT_MIN = 1 as const
export const HS_SUBAGENT_MAX = 8 as const

export type HostPressureLevel = "normal" | "elevated" | "critical"

export interface HostResourceTelemetryInput {
  readonly freeRamMb: number
  /** Negative (`-1`), `null`, or `undefined` denotes unified/unknown discrete VRAM. */
  readonly freeVramMb?: number | null | undefined
  readonly freeDiskMb: number
  readonly requestedMaxSubagents?: number | undefined
}

export interface HostResourceBackpressureEvaluation {
  readonly maxConcurrentSubagents: number
  readonly pressureLevel: HostPressureLevel
  /**
   * Append-only `<context_delta kind="host_load_pressure">` block when elevated/critical,
   * or `null` when normal (mutating zero `Snapshot B` system-prefix bytes!).
   */
  readonly contextDeltaXml: string | null
  readonly reasons: ReadonlyArray<string>
}

/**
 * Exact TypeScript mirror of `hs_auth_compute_subagent_cap` in
 * `runtime/agent/host-safety-policy.coax` (`#authority`, 0 surviving mutants, #44713).
 */
export const computeSubagentCapPolicy = (
  requestedMax: number,
  freeRamMb: number,
  freeVramMb: number,
  freeDiskMb: number
): number => {
  const reqInt = Math.trunc(requestedMax)
  const ramInt = Math.floor(freeRamMb)
  const vramInt = Math.floor(freeVramMb)
  const diskInt = Math.floor(freeDiskMb)

  if (ramInt < HS_CRITICAL_RAM_MB || diskInt < HS_CRITICAL_DISK_MB) {
    return HS_SUBAGENT_BLOCKED
  }
  if (
    ramInt < HS_ELEVATED_RAM_MB ||
    diskInt < HS_ELEVATED_DISK_MB ||
    (vramInt >= 0 && vramInt < HS_ELEVATED_VRAM_MB)
  ) {
    return HS_SUBAGENT_MIN
  }
  if (reqInt < HS_SUBAGENT_MIN) {
    return HS_SUBAGENT_MIN
  }
  if (reqInt > HS_SUBAGENT_MAX) {
    return HS_SUBAGENT_MAX
  }
  return reqInt
}

export const evaluateHostResourceBackpressure = (
  input: HostResourceTelemetryInput
): HostResourceBackpressureEvaluation => {
  const requestedMax = input.requestedMaxSubagents ?? 4
  const freeRamMb = Math.floor(input.freeRamMb)
  const freeVramMb =
    input.freeVramMb === null || input.freeVramMb === undefined || !Number.isFinite(input.freeVramMb)
      ? -1
      : Math.floor(input.freeVramMb)
  const freeDiskMb = Math.floor(input.freeDiskMb)

  const maxConcurrentSubagents = computeSubagentCapPolicy(
    requestedMax,
    freeRamMb,
    freeVramMb,
    freeDiskMb
  )

  const reasons: Array<string> = []
  let pressureLevel: HostPressureLevel = "normal"

  if (freeRamMb < HS_CRITICAL_RAM_MB || freeDiskMb < HS_CRITICAL_DISK_MB) {
    pressureLevel = "critical"
    if (freeRamMb < HS_CRITICAL_RAM_MB) {
      reasons.push(`free_ram_mb=${freeRamMb}<${HS_CRITICAL_RAM_MB}`)
    }
    if (freeDiskMb < HS_CRITICAL_DISK_MB) {
      reasons.push(`free_disk_mb=${freeDiskMb}<${HS_CRITICAL_DISK_MB}`)
    }
  } else if (
    freeRamMb < HS_ELEVATED_RAM_MB ||
    freeDiskMb < HS_ELEVATED_DISK_MB ||
    (freeVramMb >= 0 && freeVramMb < HS_ELEVATED_VRAM_MB)
  ) {
    pressureLevel = "elevated"
    if (freeRamMb < HS_ELEVATED_RAM_MB) {
      reasons.push(`free_ram_mb=${freeRamMb}<${HS_ELEVATED_RAM_MB}`)
    }
    if (freeDiskMb < HS_ELEVATED_DISK_MB) {
      reasons.push(`free_disk_mb=${freeDiskMb}<${HS_ELEVATED_DISK_MB}`)
    }
    if (freeVramMb >= 0 && freeVramMb < HS_ELEVATED_VRAM_MB) {
      reasons.push(`free_vram_mb=${freeVramMb}<${HS_ELEVATED_VRAM_MB}`)
    }
  }

  if (pressureLevel === "normal") {
    return {
      maxConcurrentSubagents,
      pressureLevel: "normal",
      contextDeltaXml: null,
      reasons: []
    }
  }

  const vramAttr = freeVramMb >= 0 ? ` freeVramMb="${freeVramMb}"` : ""
  const guidance =
    pressureLevel === "critical"
      ? "CRITICAL host resource pressure: new subagent/worktree spawns are blocked (maxConcurrentSubagents=0). Prefer targeted in-place reads/checks, clean up temporary artifacts, and avoid heavy parallel builds."
      : "Elevated host resource pressure: subagent concurrency is capped at 1 (maxConcurrentSubagents=1). Avoid fanning out parallel subagents or large scratch allocations."

  const contextDeltaXml = [
    `<context_delta kind="host_load_pressure" level="${pressureLevel}" maxConcurrentSubagents="${maxConcurrentSubagents}" freeRamMb="${freeRamMb}"${vramAttr} freeDiskMb="${freeDiskMb}">`,
    `[Host Resource Backpressure (${reasons.join(", ")})] ${guidance}`,
    "</context_delta>"
  ].join("\n")

  return {
    maxConcurrentSubagents,
    pressureLevel,
    contextDeltaXml,
    reasons
  }
}

export const probeLocalHostResourceTelemetry = (
  targetPath = process.cwd(),
  freeVramMb?: number | null | undefined
): HostResourceTelemetryInput => {
  const freeRamMb = Math.floor(os.freemem() / (1024 * 1024))
  let freeDiskMb = 16_384
  try {
    const stat = fs.statfsSync(targetPath)
    freeDiskMb = Math.floor((Number(stat.bavail) * Number(stat.bsize)) / (1024 * 1024))
  } catch {
    // Keep conservative healthy fallback if statfs is unavailable on synthetic fs
  }
  return {
    freeRamMb,
    freeDiskMb,
    ...(freeVramMb !== undefined ? { freeVramMb } : {})
  }
}
