/**
 * Live 5-Lane Earn Runtime Controls (`#15126` §3, `SPEC.md` §2.7):
 *   - `psi earn compute status | start | stop --role validator | rollout | seed | train | auto`
 *   - `/earn bug` & `/earn optimize` local slash handlers
 *
 * Extracted as a focused companion module so `earnTools.ts` (`1,692` LOC) and
 * `earnCli.ts` (`1,066` LOC) stay strictly below `check-thin-core` & `check-architecture` caps.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  syncEarnGovernorConfigFiles,
  type SpareComputeGovernorInput,
  type SyncedEarnGovernorSettings
} from "@openagentsinc/agent/earn/computeGovernor.ts"
import { extractScrubbedAtifBugSlice } from "./bugSlice.ts"
import {
  notifyEarnStateChanged,
  readEarnModeStateSync,
  updateEarnModeStateSync
} from "./earnState.ts"
import { probeSpareComputeReadiness, type SpareComputeReadinessReport } from "./spareCompute.ts"

export const EARN_COMPUTE_ROLES = ["validator", "rollout", "seed", "train", "auto"] as const
export type EarnComputeRole = (typeof EARN_COMPUTE_ROLES)[number]

export function isValidEarnComputeRole(raw: string): raw is EarnComputeRole {
  return (EARN_COMPUTE_ROLES as ReadonlyArray<string>).includes(raw)
}

export interface EarnComputeRuntimeFile {
  readonly schema: "openagents.psionic-code.earn-compute-runtime.v1"
  readonly running: boolean
  readonly requestedRole: EarnComputeRole
  readonly effectiveRole: Exclude<EarnComputeRole, "auto">
  readonly startedAtMs: number | null
  readonly stoppedAtMs: number | null
}

function resolveComputeRuntimePath(homeDir: string): string {
  return path.join(homeDir, ".openagents", "psionic-code", "earn-compute-runtime.json")
}

function readComputeRuntimeSync(homeDir: string): EarnComputeRuntimeFile {
  try {
    const raw = JSON.parse(fs.readFileSync(resolveComputeRuntimePath(homeDir), "utf8")) as Partial<EarnComputeRuntimeFile>
    if (
      raw.schema === "openagents.psionic-code.earn-compute-runtime.v1" &&
      typeof raw.running === "boolean" &&
      typeof raw.requestedRole === "string" &&
      isValidEarnComputeRole(raw.requestedRole)
    ) {
      return {
        schema: "openagents.psionic-code.earn-compute-runtime.v1",
        running: raw.running,
        requestedRole: raw.requestedRole,
        effectiveRole:
          raw.effectiveRole === "validator" ||
          raw.effectiveRole === "rollout" ||
          raw.effectiveRole === "seed" ||
          raw.effectiveRole === "train"
            ? raw.effectiveRole
            : "validator",
        startedAtMs: typeof raw.startedAtMs === "number" ? raw.startedAtMs : null,
        stoppedAtMs: typeof raw.stoppedAtMs === "number" ? raw.stoppedAtMs : null
      }
    }
  } catch {
    // default idle state
  }
  return {
    schema: "openagents.psionic-code.earn-compute-runtime.v1",
    running: false,
    requestedRole: "auto",
    effectiveRole: "validator",
    startedAtMs: null,
    stoppedAtMs: null
  }
}

function writeComputeRuntimeSync(homeDir: string, state: EarnComputeRuntimeFile): void {
  const filePath = resolveComputeRuntimePath(homeDir)
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
  fs.renameSync(tmp, filePath)
}

export function resolveEffectiveComputeRole(
  role: EarnComputeRole,
  readiness: SpareComputeReadinessReport
): Exclude<EarnComputeRole, "auto"> {
  if (role !== "auto") return role
  return readiness.hardwareTier === "tier1_gpu_oaci_diloco" ? "rollout" : "validator"
}

export interface ControlEarnComputeResult {
  readonly ok: boolean
  readonly availability: "live"
  readonly action: "status" | "start" | "stop"
  readonly runtime: EarnComputeRuntimeFile
  readonly syncedGovernor: SyncedEarnGovernorSettings
  readonly readiness: SpareComputeReadinessReport
  readonly detail: string
}

export function controlEarnComputeRuntime(input: {
  readonly action: "status" | "start" | "stop"
  readonly role?: EarnComputeRole | undefined
  readonly homeDir?: string | undefined
  readonly governorOverrides?: SpareComputeGovernorInput | undefined
  readonly nowMs?: number | undefined
}): ControlEarnComputeResult {
  const homeDir = input.homeDir ?? os.homedir()
  const nowMs = input.nowMs ?? Date.now()
  const prevRuntime = readComputeRuntimeSync(homeDir)
  const requestedRole = input.role ?? prevRuntime.requestedRole

  if (input.action === "stop") {
    const syncedGovernor = syncEarnGovernorConfigFiles(homeDir)
    const readiness = probeSpareComputeReadiness({
      homeDir,
      governorOverrides: input.governorOverrides
    })
    const stopped: EarnComputeRuntimeFile = {
      schema: "openagents.psionic-code.earn-compute-runtime.v1",
      running: false,
      requestedRole,
      effectiveRole: resolveEffectiveComputeRole(requestedRole, readiness),
      startedAtMs: prevRuntime.startedAtMs,
      stoppedAtMs: nowMs
    }
    writeComputeRuntimeSync(homeDir, stopped)
    notifyEarnStateChanged()
    return {
      ok: true,
      availability: "live",
      action: "stop",
      runtime: stopped,
      syncedGovernor,
      readiness,
      detail: `Stopped Spare Compute worker (role=${stopped.effectiveRole}).`
    }
  }

  if (input.action === "start") {
    updateEarnModeStateSync({ enabled: true, computeOptInWhenLive: true }, homeDir)
    const syncedGovernor = syncEarnGovernorConfigFiles(homeDir, {
      enabled: true,
      optInWhenLive: true,
      ...(input.governorOverrides?.onlyOnAc !== undefined
        ? { onlyOnAc: input.governorOverrides.onlyOnAc }
        : {}),
      ...(input.governorOverrides?.maxGpuTempC !== undefined
        ? { maxGpuTempC: input.governorOverrides.maxGpuTempC }
        : {})
    })
    const readiness = probeSpareComputeReadiness({
      homeDir,
      governorOverrides: { optInWhenLive: true, ...input.governorOverrides }
    })
    const effectiveRole = resolveEffectiveComputeRole(requestedRole, readiness)
    const admitted = readiness.governorDecision.admitted
    const nextRuntime: EarnComputeRuntimeFile = {
      schema: "openagents.psionic-code.earn-compute-runtime.v1",
      running: admitted,
      requestedRole,
      effectiveRole,
      startedAtMs: admitted ? nowMs : prevRuntime.startedAtMs,
      stoppedAtMs: admitted ? null : prevRuntime.stoppedAtMs
    }
    writeComputeRuntimeSync(homeDir, nextRuntime)
    notifyEarnStateChanged()
    return {
      ok: admitted,
      availability: "live",
      action: "start",
      runtime: nextRuntime,
      syncedGovernor,
      readiness,
      detail: admitted
        ? `Started Spare Compute [LIVE] worker (role=${effectiveRole}, Snapshot A QW4PMMAP hot, <5ms LOCAL preemption).`
        : `Spare Compute start deferred by Owner-First Governor: ${readiness.governorDecision.detail}`
    }
  }

  const syncedGovernor = syncEarnGovernorConfigFiles(homeDir)
  const readiness = probeSpareComputeReadiness({
    homeDir,
    governorOverrides: input.governorOverrides
  })
  const statusRuntime: EarnComputeRuntimeFile = {
    ...prevRuntime,
    requestedRole,
    effectiveRole: resolveEffectiveComputeRole(requestedRole, readiness)
  }
  return {
    ok: true,
    availability: "live",
    action: "status",
    runtime: statusRuntime,
    syncedGovernor,
    readiness,
    detail: `Spare Compute [LIVE] · running=${String(statusRuntime.running)} · role=${statusRuntime.effectiveRole} (${statusRuntime.requestedRole}) · tier=${readiness.hardwareTier}`
  }
}

/**
 * Local zero-latency slash subcommand handler for `/earn bug` and `/earn optimize`
 * inside Psionic Code's `/earn` session.
 */
export function tryHandleLocalEarnSlashSubcommand(
  rawText: string,
  homeDir: string = os.homedir()
): string | null {
  const trimmed = rawText.trim()
  const normalized = trimmed.replace(/^\/earn\s+/i, "").trim()
  const lower = normalized.toLowerCase()

  if (lower === "bug" || lower.startsWith("bug ")) {
    const state = readEarnModeStateSync(homeDir)
    const args = normalized.slice(3).trim()
    if (args === "on" || args === "--opt-in") {
      updateEarnModeStateSync({ bugReportsOptInWhenLive: true }, homeDir)
      notifyEarnStateChanged()
      return "Reproducible Bug Reports `[LIVE]` enabled (`50–500 sats` via UUIDv5 Spark L2 on `--network=none` clean-room reproduction)."
    }
    if (args === "off" || args === "--opt-out") {
      updateEarnModeStateSync({ bugReportsOptInWhenLive: false }, homeDir)
      notifyEarnStateChanged()
      return "Reproducible Bug Reports `[LIVE]` paused."
    }
    if (args.startsWith("{") || args.includes("--repro")) {
      const sample = extractScrubbedAtifBugSlice({
        rawAtifJsonlOrSteps: [{ step_id: 1, source: "tool", is_error: true, text: args.slice(0, 240) }],
        errorCode: "USER_REPORTED_FAULT",
        stackLines: [],
        subsystem: "psionic-code",
        reproCommand: "bun test"
      })
      if (!sample.ok) {
        return `Bug report rejected (${sample.httpStatus} ${sample.code}): ${sample.error}`
      }
      return `Prepared Wasm-scrubbed \`${sample.bundle.schemaVersion}\` slice (\`${sample.bundle.reportId}\`, sig \`${sample.bundle.faultSignature.signatureSha256.slice(0, 16)}…\`). Submit via \`POST /api/v1/earn/bug-reports\` or \`psi earn bug --atif <session.jsonl> --repro '<cmd>'\` for \`50–500 sats\`.`
    }
    return `Reproducible Bug Reports \`[LIVE]\` (opt-in=${String(state.lanes.bugReports.optInWhenLive)}): export Wasm-scrubbed \`[-3..+1]\` ATIF-v2.0 slices via \`psi earn bug --atif <file> --repro '<cmd>'\` (\`50–500 sats\` UUIDv5 Spark L2; \`0 sats\` on duplicate/unrepro).`
  }

  if (lower === "optimize" || lower.startsWith("optimize ") || lower === "rsi" || lower.startsWith("rsi ")) {
    const rest = normalized.replace(/^(?:optimize|rsi)\b/i, "").trim()
    if (rest === "on" || rest === "--opt-in") {
      updateEarnModeStateSync({ psionicOptimizationOptInWhenLive: true }, homeDir)
      notifyEarnStateChanged()
      return "Psionic Optimization (`/rsi` & Kernels) `[LIVE]` enabled (`ctl -> cand -> ctl` + blind `Vault` `95%` Wald CI + `>= 3` trainers + `PLG-06` `70/20/10` royalties)."
    }
    if (rest === "off" || rest === "--opt-out") {
      updateEarnModeStateSync({ psionicOptimizationOptInWhenLive: false }, homeDir)
      notifyEarnStateChanged()
      return "Psionic Optimization (`/rsi` & Kernels) `[LIVE]` paused."
    }
    const state = readEarnModeStateSync(homeDir)
    return `Psionic Optimization \`[LIVE]\` (opt-in=${String(state.lanes.psionicOptimization.optInWhenLive)}): interleaved \`ctl -> cand -> ctl\` lossless kernel gate + blind \`Vault\` \`95%\` Wald CI (\`>= 3\` trainers, \`NIP-XP\` monetaryValue=0) settling \`70/20/10\` \`PLG-06\` Spark L2 royalties.`
  }

  return null
}
