/**
 * Local `0600` persistence for Psionic Code Earn Mode (`~/.openagents/psionic-code/earn.json`),
 * reactive rail-pill subscriptions, and single-use `EarnApprovalTokenVault` (`#14977`).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  defaultEarnModeState,
  EarnApprovalTokenVault,
  EarnModeStateV1Schema,
  formatEarnRailPill,
  type EarnModeStateV1,
  type EarnSettledReceiptEntry
} from "@openagentsinc/shared/earn-concierge.ts"
import type { TraceAttribution, TraceVisibility } from "@openagentsinc/shared/trace-broker.ts"

export interface EarnStatePatch {
  readonly enabled?: boolean | undefined
  readonly showRailHints?: boolean | undefined
  readonly defaultTraceVisibility?: TraceVisibility | undefined
  readonly defaultTraceAttribution?: TraceAttribution | undefined
  readonly acceptedTermsVersion?: string | null | undefined
  readonly acceptedTermsSha256?: string | null | undefined
  readonly computeOptInWhenLive?: boolean | undefined
  readonly computeOnlyOnAc?: boolean | undefined
  readonly computeGpuIdleAfterSec?: number | undefined
  readonly computeMaxGpuTempC?: number | undefined
  readonly githubIssuesOptInWhenLive?: boolean | undefined
  readonly bugReportsOptInWhenLive?: boolean | undefined
  readonly psionicOptimizationOptInWhenLive?: boolean | undefined
}

export function resolveEarnStatePath(
  homeDir: string = os.homedir(),
  env: Readonly<Record<string, string | undefined>> = process.env
): string {
  const override = env["PSIONIC_EARN_STATE_FILE"]?.trim()
  if (override && override.length > 0) {
    return path.resolve(override)
  }
  return path.join(homeDir, ".openagents", "psionic-code", "earn.json")
}

export function readEarnModeStateSync(
  homeDir: string = os.homedir(),
  env: Readonly<Record<string, string | undefined>> = process.env
): EarnModeStateV1 {
  const filePath = resolveEarnStatePath(homeDir, env)
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const decoded = Schema.decodeUnknownOption(EarnModeStateV1Schema)(JSON.parse(raw))
    if (Option.isSome(decoded)) {
      return decoded.value
    }
  } catch {
    // Fall back to canonical default state when absent or malformed
  }
  return defaultEarnModeState()
}

export function writeEarnModeStateSync(
  next: EarnModeStateV1,
  homeDir: string = os.homedir(),
  env: Readonly<Record<string, string | undefined>> = process.env
): EarnModeStateV1 {
  const filePath = resolveEarnStatePath(homeDir, env)
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(tmpPath, `${JSON.stringify(next, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  try {
    fs.chmodSync(tmpPath, 0o600)
  } catch {
    // Windows chmod no-op
  }
  fs.renameSync(tmpPath, filePath)
  return next
}

export function updateEarnModeStateSync(
  patch: EarnStatePatch,
  homeDir: string = os.homedir(),
  env: Readonly<Record<string, string | undefined>> = process.env
): EarnModeStateV1 {
  const prev = readEarnModeStateSync(homeDir, env)
  const next: EarnModeStateV1 = {
    ...prev,
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : prev.enabled,
    showRailHints:
      typeof patch.showRailHints === "boolean" ? patch.showRailHints : prev.showRailHints,
    defaultTraceVisibility: patch.defaultTraceVisibility ?? prev.defaultTraceVisibility,
    defaultTraceAttribution: patch.defaultTraceAttribution ?? prev.defaultTraceAttribution,
    acceptedTermsVersion:
      patch.acceptedTermsVersion !== undefined
        ? patch.acceptedTermsVersion
        : prev.acceptedTermsVersion,
    acceptedTermsSha256:
      patch.acceptedTermsSha256 !== undefined
        ? patch.acceptedTermsSha256
        : prev.acceptedTermsSha256,
    lanes: {
      traces: prev.lanes.traces,
      compute: {
        optInWhenLive:
          typeof patch.computeOptInWhenLive === "boolean"
            ? patch.computeOptInWhenLive
            : prev.lanes.compute.optInWhenLive,
        onlyOnAc:
          typeof patch.computeOnlyOnAc === "boolean"
            ? patch.computeOnlyOnAc
            : prev.lanes.compute.onlyOnAc,
        gpuIdleAfterSec:
          typeof patch.computeGpuIdleAfterSec === "number" &&
          Number.isFinite(patch.computeGpuIdleAfterSec)
            ? Math.max(0, Math.min(86_400, Math.trunc(patch.computeGpuIdleAfterSec)))
            : prev.lanes.compute.gpuIdleAfterSec,
        maxGpuTempC:
          typeof patch.computeMaxGpuTempC === "number" && Number.isFinite(patch.computeMaxGpuTempC)
            ? Math.max(40, Math.min(100, Math.trunc(patch.computeMaxGpuTempC)))
            : prev.lanes.compute.maxGpuTempC
      },
      githubIssues: {
        optInWhenLive:
          typeof patch.githubIssuesOptInWhenLive === "boolean"
            ? patch.githubIssuesOptInWhenLive
            : prev.lanes.githubIssues.optInWhenLive
      },
      bugReports: {
        optInWhenLive:
          typeof patch.bugReportsOptInWhenLive === "boolean"
            ? patch.bugReportsOptInWhenLive
            : prev.lanes.bugReports.optInWhenLive
      },
      psionicOptimization: {
        optInWhenLive:
          typeof patch.psionicOptimizationOptInWhenLive === "boolean"
            ? patch.psionicOptimizationOptInWhenLive
            : prev.lanes.psionicOptimization.optInWhenLive
      }
    }
  }
  return writeEarnModeStateSync(next, homeDir, env)
}

export function recordEarnReceiptSync(
  receipt: EarnSettledReceiptEntry,
  homeDir: string = os.homedir(),
  env: Readonly<Record<string, string | undefined>> = process.env
): EarnModeStateV1 {
  const prev = readEarnModeStateSync(homeDir, env)
  if (prev.receipts.some((r) => r.purchaseId === receipt.purchaseId)) {
    return prev
  }
  const receipts = [receipt, ...prev.receipts].slice(0, 200)
  const isRefund = receipt.kind === "refund"
  const next: EarnModeStateV1 = {
    ...prev,
    stats: {
      settledTraceCount: prev.stats.settledTraceCount + (isRefund ? 0 : receipt.acceptedCount),
      totalEarnedSats: prev.stats.totalEarnedSats + (isRefund ? 0 : receipt.settledSats),
      lastSoldAtMs: isRefund ? prev.stats.lastSoldAtMs : receipt.settledAtMs
    },
    receipts
  }
  return writeEarnModeStateSync(next, homeDir, env)
}

export function recordEarnRefundReceiptSync(
  input: {
    readonly paymentId: string
    readonly amountSats: number
    readonly daveNpub: string
    readonly settledAtMs?: number | undefined
  },
  homeDir: string = os.homedir(),
  env: Readonly<Record<string, string | undefined>> = process.env
): EarnModeStateV1 {
  const paymentId = input.paymentId.trim() || `refund_${Date.now()}`
  return recordEarnReceiptSync(
    {
      purchaseId: `refund_${paymentId}`,
      quoteId: `refund_${paymentId}`,
      lane: "traces",
      kind: "refund",
      visibility: "private",
      acceptedCount: 0,
      settledSats: Math.max(0, Math.trunc(input.amountSats)),
      agreementEventId: "",
      sparkTransferId: paymentId,
      buyerLabel: `Refund -> Dave (${input.daveNpub.slice(0, 16)}…)`,
      settledAtMs: input.settledAtMs ?? Date.now()
    },
    homeDir,
    env
  )
}

type EarnBadgeListener = () => void
const badgeListeners = new Set<EarnBadgeListener>()

export function subscribeEarnStateChanges(listener: EarnBadgeListener): () => void {
  badgeListeners.add(listener)
  return () => {
    badgeListeners.delete(listener)
  }
}

export function notifyEarnStateChanged(): void {
  for (const listener of badgeListeners) {
    try {
      listener()
    } catch {
      // ignore listener errors
    }
  }
}

const sharedVault = new EarnApprovalTokenVault(crypto.randomBytes(16).toString("hex"))

export function getSharedEarnApprovalVault(): EarnApprovalTokenVault {
  return sharedVault
}

export { formatEarnRailPill }
