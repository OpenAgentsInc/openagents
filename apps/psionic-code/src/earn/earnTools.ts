/**
 * Scoped local tool runtime for Psionic Code Earn Mode (`psionic/oa-earn`, `#14977`).
 *
 * Exposes ONLY the 8 `EARN_CONCIERGE_ALLOWED_TOOLS` (`earn_*`) to `google/gemini-helium`:
 *   - `0` raw file/shell/env access (`CPL-EARN-02`)
 *   - Mandatory `#authority` Coax Wasm `secret-scrub` + `scanAtifForSecrets` before previews
 *   - Out-of-band human `userApprovalToken` required before `kind:31920` signing (`CPL-EARN-03`)
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { scanAtifForSecrets } from "@openagentsinc/shared/atif-traces.ts"
import {
  EARN_CONCIERGE_ALLOWED_TOOLS,
  EARN_POST_E1_LOCAL_TOOLS,
  mergeEarnAndTraceSellerReceipts,
  type EarnActionApprovalBinding,
  type EarnAnyToolName,
  type EarnApprovalTokenVault,
  type EarnConciergeToolName,
  type EarnModeStateV1
} from "@openagentsinc/shared/earn-concierge.ts"
import { scanSecretBytesWithCoaxWasm } from "@openagentsinc/shared/security/coaxSecretScrub.ts"
import {
  extractAtifValuationFeatures,
  scoreTraceValuation,
  TRACE_PURCHASE_TERMS_V1_SHA256,
  TRACE_PURCHASE_TERMS_VERSION,
  type BrokerQuoteV1,
  type SaleSettlementReceiptV1,
  type TraceAttribution,
  type TraceVisibility
} from "@openagentsinc/shared/trace-broker.ts"
import {
  appendTraceLedgerReceipt,
  coerceSessionFileToAtifString,
  defaultTraceSellerConfig,
  deliverTracesToDaveOnNostr,
  formatDaveOfferCard,
  negotiateWithDaveOnNostr,
  prepareTraceForSaleAsync,
  readTraceLedgerReceipts,
  resolveTraceSellerDir,
  scanLocalSessions,
  type DaveNegotiationOffer,
  type PreparedTraceBundle,
  type ScannedSessionCandidate
} from "@openagentsinc/trace-seller"
import {
  deriveNip06KeypairFromMnemonic,
  readExistingWalletSeedSync,
  readWalletPolicyFileSync,
  resolveWalletPaths
} from "@openagentsinc/wallet"
import { readStoredOpenAgentsAuth } from "../auth/openagentsAuth.ts"
import {
  ensureSharedAgentIdentitySync,
  refreshMainPsionicWalletAfterSettlement
} from "../traceSeller/daveSlashCommands.ts"
import { attestEarnTraceSaleForExplorer } from "../wallet/walletExplorerSync.ts"
import { getPsionicWalletRuntime } from "../wallet/walletRuntime.ts"
import {
  getSharedEarnApprovalVault,
  notifyEarnStateChanged,
  readEarnModeStateSync,
  recordEarnReceiptSync,
  subscribeEarnStateChanges,
  updateEarnModeStateSync
} from "./earnState.ts"
import {
  checkComputeGovernorAdmission,
  runCartridgeDilocoCampaign,
  type CartridgeDilocoCampaignInput,
  type CartridgeDilocoCampaignReceipt,
  type ComputeGovernorConfig
} from "./cartridgeDiloco.ts"
import {
  BugReportDedupeAndReproRegistry,
  extractScrubbedAtifBugSlice,
  getSharedBugReportRegistry,
  type BugReportBundleV1,
  type SandboxReproVerdict,
  type SparkBugBountySettlementResult
} from "./bugSlice.ts"
import {
  getSharedGitHubBountyMarketplace,
  GitHubBountyMarketplaceCoordinator,
  listNipMktGitHubBounties,
  type CleanWorktreeReproOutcome,
  type IssueTriageBundleInput,
  type ListedGitHubBounty,
  type NipMktBountyEventLike
} from "./githubBounties.ts"
import {
  getSharedRsiOptimizationCoordinator,
  RsiOptimizationCoordinator
} from "./rsiOptimization.ts"
import {
  probeSpareComputeReadiness,
  SpareComputeSessionCoordinator
} from "./spareCompute.ts"
import type { AuthorPayoutSettlementDriver } from "@openagentsinc/agent/clearing/authorRoyaltySweeper.ts"
import type { RsiVerificationEvidence } from "@openagentsinc/agent/earn/rsiRoyaltyBridge.ts"
import type { PluginDependencyRef } from "@openagentsinc/shared/plugin-vnext.ts"

export interface ScannedEarnTraceSummary {
  readonly sessionId: string
  readonly trajectoryId: string
  readonly filePath: string
  readonly sourceHarness: string
  readonly expiresInDays?: number | undefined
  readonly stepCount: number
  readonly toolCallCount: number
  readonly hasVerifiedPassAfterEdit: boolean
  readonly hasErrorRecoveryArc: boolean
  readonly noveltySignals: ReadonlyArray<string>
  readonly estimatedPrivateSats: number
  readonly estimatedPublicSats: number
  readonly updatedAtMs: number
}

export interface EarnLocalOverview {
  readonly state: EarnModeStateV1
  readonly cloudAuthenticated: boolean
  readonly cloudEmail: string | null
  readonly walletInitialized: boolean
  readonly walletBalanceSats: number
  readonly walletSparkAddress: string | null
  readonly agentNpub: string | null
  readonly unsoldEligibleCount: number
  readonly estimatedPrivateTotalSats: number
  readonly estimatedPublicTotalSats: number
  readonly scanPending?: boolean | undefined
  readonly lanes: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly availability: "live" | "coming_soon"
    readonly summary: string
  }>
}

export interface PendingEarnSaleOffer {
  readonly quoteId: string
  readonly daveNpub: string
  readonly davePubkeyHex: string
  readonly daveVerifiedBalanceSats: number
  readonly visibility: TraceVisibility
  readonly attribution: TraceAttribution
  readonly traceCount: number
  readonly totalPayoutSats: number
  readonly termsVersion: string
  readonly termsSha256: string
  readonly redactionsApplied: number
  readonly offerCardText: string
  readonly quote: BrokerQuoteV1
  readonly offer: DaveNegotiationOffer
  readonly preparedBundles: ReadonlyArray<PreparedTraceBundle>
}

export interface CustomDaveAdapter {
  readonly negotiate: (input: {
    readonly bundles: ReadonlyArray<PreparedTraceBundle>
    readonly visibility: TraceVisibility
    readonly attribution: TraceAttribution
    readonly sellerPubkeyHex: string
    readonly sellerSparkAddress?: string | undefined
  }) => Promise<{
    readonly daveNpub: string
    readonly davePubkeyHex: string
    readonly daveVerifiedBalanceSats: number
    readonly quote: BrokerQuoteV1
    readonly offerCardText: string
  }>
  readonly deliver: (input: {
    readonly pending: PendingEarnSaleOffer
  }) => Promise<{
    readonly receipt: SaleSettlementReceiptV1
    readonly agreementEventId: string
  }>
}

export interface EarnToolRuntimeOptions {
  readonly homeDir?: string | undefined
  readonly cwd?: string | undefined
  readonly sessionDirs?: ReadonlyArray<string> | undefined
  readonly traceSellerDir?: string | undefined
  readonly relayUrls?: ReadonlyArray<string> | undefined
  readonly approvalVault?: EarnApprovalTokenVault | undefined
  readonly customDaveAdapter?: CustomDaveAdapter | undefined
  readonly onPendingOfferChanged?: ((offer: PendingEarnSaleOffer | null) => void) | undefined
  readonly bugRegistry?: BugReportDedupeAndReproRegistry | undefined
  readonly bugSandboxReproducer?: ((bundle: BugReportBundleV1) => SandboxReproVerdict | Promise<SandboxReproVerdict>) | undefined
  readonly bugSparkSettlementDriver?: ((req: { readonly reportId: string; readonly signatureSha256: string; readonly amountSats: number }) => SparkBugBountySettlementResult | Promise<SparkBugBountySettlementResult>) | undefined
  readonly spareComputeCoordinator?: SpareComputeSessionCoordinator | undefined
  readonly githubMarketplace?: GitHubBountyMarketplaceCoordinator | undefined
  readonly issueCleanWorktreeReproducer?: ((bundle: IssueTriageBundleInput) => CleanWorktreeReproOutcome | Promise<CleanWorktreeReproOutcome>) | undefined
  readonly rsiCoordinator?: RsiOptimizationCoordinator | undefined
  readonly rsiSettlementDriver?: AuthorPayoutSettlementDriver | undefined
}

export const DEFAULT_EARN_SCAN_LIMIT = 30

const DO_NOT_CAPTURE_MARKER_RE = /_*do[_-]?not[_-]?capture_*|"com\.openagents\.earn\.concierge"\s*:\s*true|"_DO_NOT_SELL"\s*:\s*true/i

const EARN_SCAN_CACHE_TTL_MS = 300_000
const earnScanCache = new Map<
  string,
  {
    readonly expiresAtMs: number
    readonly value?: ReadonlyArray<ScannedEarnTraceSummary> | undefined
    readonly inflight?: Promise<ReadonlyArray<ScannedEarnTraceSummary>> | undefined
  }
>()

subscribeEarnStateChanges(() => {
  earnScanCache.clear()
})

export function invalidateEarnUnsoldScanCache(): void {
  earnScanCache.clear()
}

export async function scanEarnUnsoldTraces(options?: {
  readonly homeDir?: string | undefined
  readonly sessionDirs?: ReadonlyArray<string> | undefined
  readonly traceSellerDir?: string | undefined
  readonly limit?: number | undefined
  readonly bypassCache?: boolean | undefined
}): Promise<ReadonlyArray<ScannedEarnTraceSummary>> {
  const effectiveHomeDir = options?.homeDir ?? os.homedir()
  const effectiveTraceSellerDir = resolveTraceSellerDir(
    options?.traceSellerDir ?? path.join(effectiveHomeDir, ".openagents", "trace-seller")
  )
  const effectiveLimit = options?.limit ?? DEFAULT_EARN_SCAN_LIMIT
  const cacheKey = JSON.stringify({
    homeDir: effectiveHomeDir,
    sessionDirs: options?.sessionDirs ?? null,
    traceSellerDir: effectiveTraceSellerDir,
    limit: effectiveLimit
  })
  const now = Date.now()
  if (!options?.bypassCache) {
    const cached = earnScanCache.get(cacheKey)
    if (cached) {
      if (cached.value && cached.expiresAtMs > now) {
        return cached.value
      }
      if (cached.inflight) {
        return cached.inflight
      }
    }
  }

  const runScan = async (): Promise<ReadonlyArray<ScannedEarnTraceSummary>> => {
    const raw = await scanLocalSessions({
      homeDir: effectiveHomeDir,
      sessionDirs: options?.sessionDirs,
      traceSellerDir: effectiveTraceSellerDir,
      limit: effectiveLimit,
      onlyEligibleUnsold: true
    })
    const eligibleCandidates: ReadonlyArray<ScannedSessionCandidate> = raw.filter(
      (c) => c.eligible && !c.alreadySold
    )
    const out: Array<ScannedEarnTraceSummary> = []
    for (const cand of eligibleCandidates) {
      try {
        let features = cand.valuationFeatures
        let provenance = cand.provenance
        if (!features || !provenance) {
          const content = await fsp.readFile(cand.filePath, "utf8")
          if (DO_NOT_CAPTURE_MARKER_RE.test(content)) continue
          const atif = coerceSessionFileToAtifString(content, cand.sessionId)
          if (!atif) continue
          const extracted = extractAtifValuationFeatures(atif)
          features = extracted.features
          provenance =
            extracted.cloudRequestIds.length > 0 ? "openagents_verified" : "self_reported"
        }
        const priv = scoreTraceValuation({
          features,
          visibility: "private",
          provenance
        })
        const pub = scoreTraceValuation({
          features,
          visibility: "public",
          provenance
        })
        if (!priv.accepted) continue
        out.push({
          sessionId: cand.sessionId,
          trajectoryId: cand.trajectoryId,
          filePath: cand.filePath,
          sourceHarness: cand.sourceHarness,
          ...(cand.expiresInDays !== undefined ? { expiresInDays: cand.expiresInDays } : {}),
          stepCount: features.stepCount,
          toolCallCount: features.toolCallCount,
          hasVerifiedPassAfterEdit: features.hasVerifiedPassAfterEdit,
          hasErrorRecoveryArc: features.hasErrorRecoveryArc,
          noveltySignals: features.noveltySignals,
          estimatedPrivateSats: priv.payoutSats,
          estimatedPublicSats: pub.payoutSats,
          updatedAtMs: cand.updatedAtMs
        })
      } catch {
        continue
      }
    }
    return out
  }

  const promise = runScan()
    .then((result) => {
      earnScanCache.set(cacheKey, {
        expiresAtMs: Date.now() + EARN_SCAN_CACHE_TTL_MS,
        value: result
      })
      return result
    })
    .catch((err) => {
      earnScanCache.delete(cacheKey)
      throw err
    })
  earnScanCache.set(cacheKey, { expiresAtMs: now + EARN_SCAN_CACHE_TTL_MS, inflight: promise })
  return promise
}

function buildEarnLocalOverviewFromParts(input: {
  readonly state: EarnModeStateV1
  readonly storedAuth: ReturnType<typeof readStoredOpenAgentsAuth>
  readonly walletInitialized: boolean
  readonly walletBalanceSats: number
  readonly walletSparkAddress: string | null
  readonly agentNpub: string | null
  readonly unsold: ReadonlyArray<ScannedEarnTraceSummary>
  readonly scanPending: boolean
}): EarnLocalOverview {
  const {
    state,
    storedAuth,
    walletInitialized,
    walletBalanceSats,
    walletSparkAddress,
    agentNpub,
    unsold,
    scanPending
  } = input
  const estimatedPrivateTotalSats = unsold.reduce((s, t) => s + t.estimatedPrivateSats, 0)
  const estimatedPublicTotalSats = unsold.reduce((s, t) => s + t.estimatedPublicSats, 0)

  return {
    state,
    cloudAuthenticated: Boolean(storedAuth?.accessToken),
    cloudEmail: storedAuth?.email || null,
    walletInitialized,
    walletBalanceSats,
    walletSparkAddress,
    agentNpub,
    unsoldEligibleCount: unsold.length,
    estimatedPrivateTotalSats,
    estimatedPublicTotalSats,
    scanPending,
    lanes: [
      {
        id: "traces",
        label: "Agent Traces (ATIF-v2.0)",
        availability: "live",
        summary: scanPending
          ? "Scanning local coding sessions…"
          : unsold.length > 0
            ? `${unsold.length} unsold trace(s) ready (estimate: ${
                estimatedPrivateTotalSats === estimatedPublicTotalSats
                  ? `~${estimatedPrivateTotalSats} sats`
                  : `~${estimatedPrivateTotalSats}–${estimatedPublicTotalSats} sats`
              }; final payout quoted on offer)`
            : "0 new eligible traces right now (4+ steps & 2+ tool calls qualify)"
      },
      {
        id: "compute",
        label: "Spare Compute (OACI PQ2, W5 DiLoCo & BEP-52)",
        availability: "coming_soon",
        summary: `Owner-first (<5ms abort, AC-only=${String(state.lanes.compute.onlyOnAc)}, <=${state.lanes.compute.maxGpuTempC}C) · opt-in=${String(state.lanes.compute.optInWhenLive)}`
      },
      {
        id: "github_issues",
        label: "GitHub Issues (Triage & Escrowed Bounties)",
        availability: "coming_soon",
        summary: "Clean-worktree reproducible issue bundles & NIP-MKT Spark bounties"
      },
      {
        id: "bug_reports",
        label: "Reproducible Bug Reports",
        availability: "coming_soon",
        summary: "Scrubbed ATIF-v2.0 failure slices paid upon deterministic sandbox reproduction"
      },
      {
        id: "psionic_opt",
        label: "Psionic Optimization (/rsi & Kernels)",
        availability: "coming_soon",
        summary: "Verified Metal/CUDA/TPU kernel & Terminal-Bench Vault Pareto bounties + PLG-06 royalties"
      }
    ]
  }
}

/**
 * Synchronous, sub-millisecond overview snapshot used for instant frame-0 `/earn` TUI
 * rendering. Uses cached trace scan results when warm and sets `scanPending: true`
 * when cold so the TUI never blocks on multi-second disk scanning before switching screens.
 */
export function computeEarnLocalOverviewFastSync(
  opts: EarnToolRuntimeOptions = {}
): EarnLocalOverview {
  const homeDir = opts.homeDir ?? os.homedir()
  const state = readEarnModeStateSync(homeDir)
  const storedAuth = readStoredOpenAgentsAuth(homeDir)
  let walletInitialized = false
  let walletBalanceSats = 0
  let walletSparkAddress: string | null = null
  let agentNpub: string | null = null
  try {
    const snap = getPsionicWalletRuntime().getSnapshot()
    walletInitialized = snap.initialized
    walletBalanceSats = snap.balanceSats
    walletSparkAddress = snap.sparkAddress
    agentNpub = snap.npub
  } catch {
    // Degrade gracefully when wallet runtime is offline in minimal test harnesses
  }

  const effectiveTraceSellerDir = resolveTraceSellerDir(
    opts.traceSellerDir ?? path.join(homeDir, ".openagents", "trace-seller")
  )
  const cacheKey = JSON.stringify({
    homeDir,
    sessionDirs: opts.sessionDirs ?? null,
    traceSellerDir: effectiveTraceSellerDir,
    limit: DEFAULT_EARN_SCAN_LIMIT
  })
  const cached = earnScanCache.get(cacheKey)
  const warmUnsold =
    cached?.value && cached.expiresAtMs > Date.now() ? cached.value : undefined

  return buildEarnLocalOverviewFromParts({
    state,
    storedAuth,
    walletInitialized,
    walletBalanceSats,
    walletSparkAddress,
    agentNpub,
    unsold: warmUnsold ?? [],
    scanPending: warmUnsold === undefined
  })
}

export async function computeEarnLocalOverview(
  opts: EarnToolRuntimeOptions = {}
): Promise<EarnLocalOverview> {
  const homeDir = opts.homeDir ?? os.homedir()
  const rawState = readEarnModeStateSync(homeDir)
  const traceSellerDir = resolveTraceSellerDir(
    opts.traceSellerDir ?? path.join(homeDir, ".openagents", "trace-seller")
  )
  const ledgerReceipts = await readTraceLedgerReceipts(traceSellerDir)
  const reconciled = mergeEarnAndTraceSellerReceipts(rawState.receipts, ledgerReceipts)
  const state: EarnModeStateV1 = {
    ...rawState,
    stats: reconciled.stats,
    receipts: [...reconciled.receipts]
  }
  const storedAuth = readStoredOpenAgentsAuth(homeDir)
  let walletInitialized = false
  let walletBalanceSats = 0
  let walletSparkAddress: string | null = null
  let agentNpub: string | null = null
  try {
    const snap = getPsionicWalletRuntime().getSnapshot()
    walletInitialized = snap.initialized
    walletBalanceSats = snap.balanceSats
    walletSparkAddress = snap.sparkAddress
    agentNpub = snap.npub
  } catch {
    // Degrade gracefully when wallet runtime is offline in minimal test harnesses
  }

  const unsold = await scanEarnUnsoldTraces({
    homeDir,
    sessionDirs: opts.sessionDirs,
    traceSellerDir,
    limit: DEFAULT_EARN_SCAN_LIMIT
  })

  return buildEarnLocalOverviewFromParts({
    state,
    storedAuth,
    walletInitialized,
    walletBalanceSats,
    walletSparkAddress,
    agentNpub,
    unsold,
    scanPending: false
  })
}

export function buildConciergeWireTools(options?: {
  readonly includePostE1Tools?: boolean | undefined
}): ReadonlyArray<Record<string, unknown>> {
  const baseE1Tools: Array<Record<string, unknown>> = [
    {
      type: "function",
      function: {
        name: "earn_get_overview",
        description: "Inspect local Earn Mode state, /wallet sats balance, unsold trace count, and all 5 earning lanes.",
        parameters: { type: "object", properties: {}, additionalProperties: false }
      }
    },
    {
      type: "function",
      function: {
        name: "earn_set_mode",
        description: "Toggle Earn Mode on/off or update default trace visibility and upcoming lane preferences.",
        parameters: {
          type: "object",
          properties: {
            enabled: { type: "boolean" },
            showRailHints: { type: "boolean" },
            defaultTraceVisibility: { type: "string", enum: ["private", "public"] },
            computeOptInWhenLive: { type: "boolean" },
            githubIssuesOptInWhenLive: { type: "boolean" },
            bugReportsOptInWhenLive: { type: "boolean" },
            psionicOptimizationOptInWhenLive: { type: "boolean" }
          },
          additionalProperties: false
        }
      }
    },
    {
      type: "function",
      function: {
        name: "earn_scan_traces",
        description: "Scan local coding sessions for unsold eligible ATIF-v2.0 trajectories and estimate private/public satoshi payouts.",
        parameters: {
          type: "object",
          properties: {
            limit: { type: "number" }
          },
          additionalProperties: false
        }
      }
    },
    {
      type: "function",
      function: {
        name: "earn_prepare_traces",
        description: "Run deterministic Coax Wasm secret-scrub and PII redaction on unsold traces and return redaction counts + safe sample previews.",
        parameters: {
          type: "object",
          properties: {
            visibility: { type: "string", enum: ["private", "public"] },
            trajectoryIds: { type: "array", items: { type: "string" } }
          },
          additionalProperties: false
        }
      }
    },
    {
      type: "function",
      function: {
        name: "earn_negotiate_dave",
        description: "Negotiate a binding Bitcoin Spark L2 quote with Sovereign Agent #4 (Dave) over multi-relay Nostr NIP-44 v2 and stage the human confirmation card.",
        parameters: {
          type: "object",
          properties: {
            visibility: { type: "string", enum: ["private", "public"] },
            attribution: { type: "string", enum: ["none", "anonymous", "npub"] },
            sellerMessage: { type: "string" }
          },
          additionalProperties: false
        }
      }
    },
    {
      type: "function",
      function: {
        name: "earn_confirm_trace_sale",
        description: "Complete a staged Dave trace sale ONLY after the user approves the Offer Card and supplies a single-use userApprovalToken.",
        parameters: {
          type: "object",
          properties: {
            quoteId: { type: "string" },
            userApprovalToken: { type: "string" }
          },
          required: ["quoteId", "userApprovalToken"],
          additionalProperties: false
        }
      }
    },
    {
      type: "function",
      function: {
        name: "earn_probe_lanes",
        description: "Probe local hardware, CPU/GPU/RAM, git repository remote, and stack readiness for upcoming Compute, GitHub Issues, Bug Reports, and Psionic Optimization lanes.",
        parameters: { type: "object", properties: {}, additionalProperties: false }
      }
    },
    {
      type: "function",
      function: {
        name: "earn_list_history",
        description: "List previously settled Earn Mode payouts, Spark TransferIds, and kind:31920 agreement IDs.",
        parameters: { type: "object", properties: {}, additionalProperties: false }
      }
    }
  ]

  if (options?.includePostE1Tools !== true) {
    // Deployed https://openagents.com/api/v1 enforces the 8-tool E1 allowlist on
    // X-OpenAgents-Surface: earn-concierge while Lanes 2-5 remain [SOON].
    return baseE1Tools
  }

  return [
    ...baseE1Tools,
    {
      type: "function",
      function: {
        name: "earn_export_bug_slice",
        description: "Extract a Wasm-scrubbed [-3..+1] ATIF-v2.0 failure slice (openagents.bug-report.v1).",
        parameters: { type: "object", properties: { errorCode: { type: "string" }, subsystem: { type: "string" }, reproCommand: { type: "string" } }, additionalProperties: true }
      }
    },
    {
      type: "function",
      function: {
        name: "earn_probe_compute_readiness",
        description: "Inspect owner-first Spare Compute hardware tier and AC/thermal/Metal lock governors.",
        parameters: { type: "object", properties: {}, additionalProperties: false }
      }
    },
    {
      type: "function",
      function: {
        name: "earn_run_spare_compute",
        description: "Execute a governed OACI PQ2 (0x0301) or BEP-52 chunk-seeding window.",
        parameters: { type: "object", properties: { mode: { type: "string", enum: ["oaci_pq2", "bep52_seed"] } }, additionalProperties: true }
      }
    },
    {
      type: "function",
      function: {
        name: "earn_list_bounties",
        description: "List NIP-MKT (kind:30192) Spark-escrowed GitHub issue bounties filtered by stack.",
        parameters: { type: "object", properties: { stackFilter: { type: "array", items: { type: "string" } } }, additionalProperties: true }
      }
    },
    {
      type: "function",
      function: {
        name: "earn_submit_issue_triage",
        description: "Verify and submit a secret-scrubbed reproducible GitHub issue triage bundle.",
        parameters: { type: "object", properties: { triageId: { type: "string" }, userApprovalToken: { type: "string" } }, additionalProperties: true }
      }
    },
    {
      type: "function",
      function: {
        name: "earn_settle_bounty_merge",
        description: "Settle a kind:3191 Spark-escrowed GitHub bounty after verified PR merge.",
        parameters: { type: "object", properties: { bountyId: { type: "string" }, userApprovalToken: { type: "string" } }, additionalProperties: true }
      }
    },
    {
      type: "function",
      function: {
        name: "earn_submit_rsi_optimization",
        description: "Verify /rsi Vault Pareto or interleaved ctl->cand->ctl win and accrue PLG-06 70/20/10 royalties.",
        parameters: { type: "object", properties: { optimizationId: { type: "string" }, userApprovalToken: { type: "string" } }, additionalProperties: true }
      }
    }
  ]
}

export class EarnToolController {
  private readonly opts: EarnToolRuntimeOptions
  private readonly vault: EarnApprovalTokenVault
  private preparedCache: ReadonlyArray<PreparedTraceBundle> = []
  private pendingOffer: PendingEarnSaleOffer | null = null

  constructor(opts: EarnToolRuntimeOptions = {}) {
    this.opts = opts
    this.vault = opts.approvalVault ?? getSharedEarnApprovalVault()
  }

  getPendingOffer(): PendingEarnSaleOffer | null {
    return this.pendingOffer
  }

  clearPendingOffer(): void {
    this.pendingOffer = null
    this.opts.onPendingOfferChanged?.(null)
  }

  /**
   * Called strictly by out-of-band human confirmation (`yes` in Earn Mode composer or `--yes` CLI),
   * never exposed as an LLM tool.
   */
  mintHumanApprovalForPendingOffer(nowMs: number = Date.now()): string | null {
    if (!this.pendingOffer) return null
    return this.vault.mintApprovalToken(
      {
        quoteId: this.pendingOffer.quoteId,
        totalPayoutSats: this.pendingOffer.totalPayoutSats,
        visibility: this.pendingOffer.visibility,
        termsSha256: this.pendingOffer.termsSha256
      },
      nowMs
    )
  }

  mintHumanApprovalForAction(
    binding: EarnActionApprovalBinding,
    nowMs: number = Date.now()
  ): string {
    return this.vault.mintActionApprovalToken(binding, nowMs)
  }

  async executeTool(name: string, rawArgs: Record<string, unknown>): Promise<string> {
    const isAllowedE1 = EARN_CONCIERGE_ALLOWED_TOOLS.includes(name as EarnConciergeToolName)
    const isAllowedPostE1 = EARN_POST_E1_LOCAL_TOOLS.includes(
      name as (typeof EARN_POST_E1_LOCAL_TOOLS)[number]
    )
    if (!isAllowedE1 && !isAllowedPostE1) {
      return JSON.stringify({ ok: false, error: `Disallowed Earn Concierge tool '${name}'.` })
    }
    const homeDir = this.opts.homeDir ?? os.homedir()
    const traceSellerDir = resolveTraceSellerDir(
      this.opts.traceSellerDir ?? path.join(homeDir, ".openagents", "trace-seller")
    )

    try {
      switch (name as EarnAnyToolName) {
        case "earn_get_overview": {
          const overview = await computeEarnLocalOverview({
            ...this.opts,
            homeDir,
            traceSellerDir
          })
          return JSON.stringify({ ok: true, overview })
        }

        case "earn_set_mode": {
          const updated = updateEarnModeStateSync(
            {
              enabled: typeof rawArgs["enabled"] === "boolean" ? rawArgs["enabled"] : undefined,
              showRailHints:
                typeof rawArgs["showRailHints"] === "boolean" ? rawArgs["showRailHints"] : undefined,
              defaultTraceVisibility:
                rawArgs["defaultTraceVisibility"] === "public" ||
                rawArgs["defaultTraceVisibility"] === "private"
                  ? rawArgs["defaultTraceVisibility"]
                  : undefined,
              computeOptInWhenLive:
                typeof rawArgs["computeOptInWhenLive"] === "boolean"
                  ? rawArgs["computeOptInWhenLive"]
                  : undefined,
              githubIssuesOptInWhenLive:
                typeof rawArgs["githubIssuesOptInWhenLive"] === "boolean"
                  ? rawArgs["githubIssuesOptInWhenLive"]
                  : undefined,
              bugReportsOptInWhenLive:
                typeof rawArgs["bugReportsOptInWhenLive"] === "boolean"
                  ? rawArgs["bugReportsOptInWhenLive"]
                  : undefined,
              psionicOptimizationOptInWhenLive:
                typeof rawArgs["psionicOptimizationOptInWhenLive"] === "boolean"
                  ? rawArgs["psionicOptimizationOptInWhenLive"]
                  : undefined
            },
            homeDir
          )
          notifyEarnStateChanged()
          return JSON.stringify({ ok: true, state: updated })
        }

        case "earn_scan_traces": {
          const limit =
            typeof rawArgs["limit"] === "number" && Number.isFinite(rawArgs["limit"])
              ? Math.max(1, Math.min(50, Math.trunc(rawArgs["limit"])))
              : 25
          const traces = await scanEarnUnsoldTraces({
            homeDir,
            sessionDirs: this.opts.sessionDirs,
            traceSellerDir,
            limit
          })
          return JSON.stringify({
            ok: true,
            count: traces.length,
            estimatedPrivateTotalSats: traces.reduce((s, t) => s + t.estimatedPrivateSats, 0),
            estimatedPublicTotalSats: traces.reduce((s, t) => s + t.estimatedPublicSats, 0),
            traces: traces.map((t) => ({
              trajectoryId: t.trajectoryId,
              sessionId: t.sessionId,
              sourceHarness: t.sourceHarness,
              ...(typeof t.expiresInDays === "number" ? { expiresInDays: t.expiresInDays } : {}),
              stepCount: t.stepCount,
              toolCallCount: t.toolCallCount,
              hasVerifiedPassAfterEdit: t.hasVerifiedPassAfterEdit,
              hasErrorRecoveryArc: t.hasErrorRecoveryArc,
              noveltySignals: t.noveltySignals,
              estimatedPrivateSats: t.estimatedPrivateSats,
              estimatedPublicSats: t.estimatedPublicSats
            }))
          })
        }

        case "earn_prepare_traces": {
          const state = readEarnModeStateSync(homeDir)
          const visibility: TraceVisibility =
            rawArgs["visibility"] === "public" || rawArgs["visibility"] === "private"
              ? rawArgs["visibility"]
              : state.defaultTraceVisibility
          const requestedIds = Array.isArray(rawArgs["trajectoryIds"])
            ? new Set(
                rawArgs["trajectoryIds"].filter((x): x is string => typeof x === "string")
              )
            : null
          const scanned = await scanEarnUnsoldTraces({
            homeDir,
            sessionDirs: this.opts.sessionDirs,
            traceSellerDir,
            limit: requestedIds && requestedIds.size > 0 ? 50 : 8
          })
          // Prefer exact sessionId matches first so Claude Code subagents sharing a parent
          // trajectoryId don't fan out into unintended sibling bundles.
          const sessionMatches =
            requestedIds && requestedIds.size > 0
              ? scanned.filter((t) => requestedIds.has(t.sessionId))
              : []
          const targetTraces =
            requestedIds && requestedIds.size > 0
              ? sessionMatches.length > 0
                ? sessionMatches
                : scanned.filter((t) => requestedIds.has(t.trajectoryId))
              : scanned.slice(0, 6)

          if (targetTraces.length === 0) {
            return JSON.stringify({
              ok: true,
              preparedCount: 0,
              message: "No unsold eligible traces found to prepare."
            })
          }

          const prepared: Array<PreparedTraceBundle> = []
          const skippedBlocked: Array<{ readonly sessionId: string; readonly reason: string }> = []
          let totalRedactions = 0
          for (const t of targetTraces) {
            let bundle: PreparedTraceBundle
            try {
              bundle = await prepareTraceForSaleAsync({
                filePath: t.filePath,
                sessionId: t.sessionId,
                visibility,
                traceSellerDir
              })
            } catch (prepErr) {
              skippedBlocked.push({
                sessionId: t.sessionId,
                reason: prepErr instanceof Error ? prepErr.message : String(prepErr)
              })
              continue
            }
            // Enforce freestanding zero-mutant Coax Wasm secret-scrub tripwire (`#14966`)
            const wasmScan = scanSecretBytesWithCoaxWasm(
              new TextEncoder().encode(bundle.canonicalAtifJsonl)
            )
            const tsScan = scanAtifForSecrets(bundle.canonicalAtifJsonl)
            if (!wasmScan.clean || !tsScan.ok) {
              skippedBlocked.push({
                sessionId: t.sessionId,
                reason: `secret_tripwire_blocked (${!wasmScan.clean ? wasmScan.firstKind : "atif_secret"})`
              })
              continue
            }
            const r = bundle.redactionSummary
            totalRedactions +=
              r.secretsScrubbed +
              r.emailsScrubbed +
              r.headersScrubbed +
              r.tokensScrubbed +
              r.pathsScrubbed
            prepared.push(bundle)
          }
          this.preparedCache = prepared

          if (prepared.length === 0 && skippedBlocked.length > 0) {
            return JSON.stringify({
              ok: false,
              code: "secret_tripwire_blocked",
              error: `Fail-closed secret tripwire blocked all ${skippedBlocked.length} selected trace(s): ${skippedBlocked[0]?.reason ?? "secret detected"}.`,
              skippedBlocked
            })
          }

          return JSON.stringify({
            ok: true,
            visibility,
            termsVersion: TRACE_PURCHASE_TERMS_VERSION,
            preparedCount: prepared.length,
            ...(skippedBlocked.length > 0 ? { skippedBlockedCount: skippedBlocked.length, skippedBlocked } : {}),
            coaxWasmSecretScrubClean: true,
            totalRedactionsApplied: totalRedactions,
            bundles: prepared.map((b) => ({
              trajectoryId: b.descriptor.trajectoryId,
              stepsDigest: b.descriptor.stepsDigest,
              stepCount: b.descriptor.features.stepCount,
              toolCallCount: b.descriptor.features.toolCallCount,
              redactionSummary: b.redactionSummary,
              samplePreviews: b.descriptor.samplePreviews.slice(0, 2)
            }))
          })
        }

        case "earn_negotiate_dave": {
          const state = readEarnModeStateSync(homeDir)
          const visibility: TraceVisibility =
            rawArgs["visibility"] === "public" || rawArgs["visibility"] === "private"
              ? rawArgs["visibility"]
              : state.defaultTraceVisibility
          const attribution: TraceAttribution =
            rawArgs["attribution"] === "none" ||
            rawArgs["attribution"] === "anonymous" ||
            rawArgs["attribution"] === "npub"
              ? rawArgs["attribution"]
              : state.defaultTraceAttribution

          if (this.preparedCache.length === 0 || this.preparedCache[0]?.visibility !== visibility) {
            await this.executeTool("earn_prepare_traces", { visibility })
          }
          if (this.preparedCache.length === 0) {
            return JSON.stringify({
              ok: false,
              code: "no_traces_prepared",
              error: "No eligible unsold traces available to negotiate."
            })
          }

          let sparkAddress: string | undefined
          let walletAutoInitialized = false
          try {
            const walletRt = getPsionicWalletRuntime()
            let snap = walletRt.getSnapshot()
            if (!snap.initialized && !this.opts.customDaveAdapter) {
              const created = await walletRt.createWallet()
              snap = created.snapshot
              walletAutoInitialized = true
            } else if (snap.initialized && !snap.sparkAddress && !this.opts.customDaveAdapter) {
              snap = await walletRt.refresh()
            }
            sparkAddress = snap.sparkAddress ?? undefined
          } catch {
            // Fall back to trace-seller shared seed when wallet runtime is simulated
          }

          const identity = ensureSharedAgentIdentitySync(
            traceSellerDir,
            defaultTraceSellerConfig({
              enabled: true,
              defaultVisibility: visibility,
              defaultAttribution: attribution
            })
          )

          if (this.opts.customDaveAdapter) {
            const res = await this.opts.customDaveAdapter.negotiate({
              bundles: this.preparedCache,
              visibility,
              attribution,
              sellerPubkeyHex: identity.pubkeyHex,
              sellerSparkAddress: sparkAddress
            })
            const acceptedCount = res.quote.perTraceOffers.filter((o) => o.accepted).length
            if (acceptedCount === 0 || res.quote.totalPayoutSats <= 0) {
              this.pendingOffer = null
              this.opts.onPendingOfferChanged?.(null)
              const rejectReasons = Array.from(
                new Set(
                  res.quote.perTraceOffers
                    .map((o) => o.rejectionReason)
                    .filter((r): r is string => typeof r === "string" && r.trim().length > 0)
                )
              )
              const reasonSuffix = rejectReasons.length > 0 ? ` (${rejectReasons.join("; ")})` : ""
              const offeredCount = res.quote.perTraceOffers.length || this.preparedCache.length
              return JSON.stringify({
                ok: false,
                code: "no_accepted_traces",
                error: `Dave accepted 0/${offeredCount} trace(s) (0 sats)${reasonSuffix} — traces were already sold or rejected.`,
                quoteId: res.quote.quoteId,
                daveNpub: res.daveNpub,
                traceCount: this.preparedCache.length,
                acceptedCount: 0,
                totalPayoutSats: res.quote.totalPayoutSats,
                offerCard: res.offerCardText
              })
            }
            const redactionsApplied = this.preparedCache.reduce(
              (acc, b) =>
                acc +
                b.redactionSummary.secretsScrubbed +
                b.redactionSummary.emailsScrubbed +
                b.redactionSummary.pathsScrubbed +
                b.redactionSummary.tokensScrubbed +
                b.redactionSummary.headersScrubbed,
              0
            )
            const dummyOffer: DaveNegotiationOffer = {
              sessionId: `earn_${res.quote.quoteId}`,
              davePubkeyHex: res.davePubkeyHex,
              daveNpub: res.daveNpub,
              daveVerifiedBalanceSats: res.daveVerifiedBalanceSats,
              daveMessage: "Quote ready",
              injectionDetected: false,
              appliedBonusBps: 0,
              activeDemandMatched: [],
              quote: res.quote,
              confirmedRelays: []
            }
            const pending: PendingEarnSaleOffer = {
              quoteId: res.quote.quoteId,
              daveNpub: res.daveNpub,
              davePubkeyHex: res.davePubkeyHex,
              daveVerifiedBalanceSats: res.daveVerifiedBalanceSats,
              visibility,
              attribution,
              traceCount: this.preparedCache.length,
              totalPayoutSats: res.quote.totalPayoutSats,
              termsVersion: res.quote.termsVersion,
              termsSha256: res.quote.termsSha256,
              redactionsApplied,
              offerCardText: res.offerCardText,
              quote: res.quote,
              offer: dummyOffer,
              preparedBundles: this.preparedCache
            }
            this.pendingOffer = pending
            this.opts.onPendingOfferChanged?.(pending)
            return JSON.stringify({
              ok: true,
              awaitingHumanApproval: true,
              quoteId: pending.quoteId,
              daveNpub: pending.daveNpub,
              daveVerifiedBalanceSats: pending.daveVerifiedBalanceSats,
              traceCount: pending.traceCount,
              totalPayoutSats: pending.totalPayoutSats,
              visibility: pending.visibility,
              termsVersion: pending.termsVersion,
              offerCard: pending.offerCardText,
              nextStep:
                "Present the offer clearly and ask the user to press [y] on the Offer Confirmation Card in /earn to authorize signing kind:31920 and receiving 0-fee Spark L2 sats."
            })
          }

          // Live multi-relay Nostr NIP-44 v2 negotiation with Sovereign Agent #4 (Dave)
          const { deriveNip06AgentIdentity, openMnemonicEnvelope } = await import(
            "@openagentsinc/trace-seller"
          )
          const {
            readExistingWalletSeedSync,
            readMacKeychainSecret,
            WALLET_KEYCHAIN_ACCOUNT,
            WALLET_KEYCHAIN_SERVICE
          } = await import("@openagentsinc/wallet/custody.ts")
          let mnemonic: string | undefined
          try {
            const unifiedSeed = readExistingWalletSeedSync({ homeDir })
            if (unifiedSeed?.mnemonic) {
              mnemonic = unifiedSeed.mnemonic
            }
          } catch {
            // Fall through to legacy keychain / wallet-seed.enc lookup
          }
          if (
            !mnemonic &&
            process.platform === "darwin" &&
            process.env["OA_TRACE_SELLER_NO_KEYCHAIN"] !== "1"
          ) {
            mnemonic = readMacKeychainSecret(WALLET_KEYCHAIN_SERVICE, WALLET_KEYCHAIN_ACCOUNT) ?? undefined
          }
          if (!mnemonic) {
            const encPath = path.join(traceSellerDir, "wallet-seed.enc")
            const parsed = JSON.parse(fs.readFileSync(encPath, "utf8"))
            mnemonic = openMnemonicEnvelope(parsed, process.env["OA_WALLET_PASSPHRASE"])
          }
          const fullId = deriveNip06AgentIdentity(mnemonic, 0)

          const offer = await negotiateWithDaveOnNostr({
            sellerPrivateKeyHex: fullId.privateKeyHex,
            sellerPubkeyHex: fullId.pubkeyHex,
            sellerSparkAddress: sparkAddress ?? "",
            visibility,
            attribution,
            sellerMessage:
              typeof rawArgs["sellerMessage"] === "string" && rawArgs["sellerMessage"].trim()
                ? rawArgs["sellerMessage"].trim()
                : `Psionic Code /earn negotiation (${this.preparedCache.length} scrubbed ATIF-v2.0 traces)`,
            traces: this.preparedCache.map((b) => b.descriptor),
            relayUrls: this.opts.relayUrls
          })
          const offerCardText = formatDaveOfferCard(offer)
          const acceptedCount = offer.quote.perTraceOffers.filter((o) => o.accepted).length
          if (acceptedCount === 0 || offer.quote.totalPayoutSats <= 0) {
            this.pendingOffer = null
            this.opts.onPendingOfferChanged?.(null)
            const rejectReasons = Array.from(
              new Set(
                offer.quote.perTraceOffers
                  .map((o) => o.rejectionReason)
                  .filter((r): r is string => typeof r === "string" && r.trim().length > 0)
              )
            )
            const reasonSuffix = rejectReasons.length > 0 ? ` (${rejectReasons.join("; ")})` : ""
            const offeredCount = offer.quote.perTraceOffers.length || this.preparedCache.length
            return JSON.stringify({
              ok: false,
              code: "no_accepted_traces",
              error: `Dave accepted 0/${offeredCount} trace(s) (0 sats)${reasonSuffix} — traces were already sold or rejected.`,
              quoteId: offer.quote.quoteId,
              daveNpub: offer.daveNpub,
              traceCount: this.preparedCache.length,
              acceptedCount: 0,
              totalPayoutSats: offer.quote.totalPayoutSats,
              offerCard: offerCardText
            })
          }
          const redactionsApplied = this.preparedCache.reduce(
            (acc, b) =>
              acc +
              b.redactionSummary.secretsScrubbed +
              b.redactionSummary.emailsScrubbed +
              b.redactionSummary.pathsScrubbed +
              b.redactionSummary.tokensScrubbed +
              b.redactionSummary.headersScrubbed,
            0
          )
          const pending: PendingEarnSaleOffer = {
            quoteId: offer.quote.quoteId,
            daveNpub: offer.daveNpub,
            davePubkeyHex: offer.davePubkeyHex,
            daveVerifiedBalanceSats: offer.daveVerifiedBalanceSats,
            visibility,
            attribution,
            traceCount: this.preparedCache.length,
            totalPayoutSats: offer.quote.totalPayoutSats,
            termsVersion: offer.quote.termsVersion,
            termsSha256: offer.quote.termsSha256,
            redactionsApplied,
            offerCardText,
            quote: offer.quote,
            offer,
            preparedBundles: this.preparedCache
          }
          this.pendingOffer = pending
          this.opts.onPendingOfferChanged?.(pending)
          return JSON.stringify({
            ok: true,
            awaitingHumanApproval: true,
            quoteId: pending.quoteId,
            daveNpub: pending.daveNpub,
            daveVerifiedBalanceSats: pending.daveVerifiedBalanceSats,
            traceCount: pending.traceCount,
            totalPayoutSats: pending.totalPayoutSats,
            visibility: pending.visibility,
            termsVersion: pending.termsVersion,
            walletAutoInitialized,
            ...(walletAutoInitialized
              ? {
                  walletBackupNotice:
                    "Initialized a new local Bitcoin Spark L2 wallet to receive zero-fee payouts; run `/wallet` anytime to back up your 12-word recovery phrase."
                }
              : {}),
            offerCard: offerCardText,
            nextStep:
              "Ask the user to review the Offer Card and type `yes` in /earn to confirm and receive 0-fee Spark L2 sats."
          })
        }

        case "earn_confirm_trace_sale": {
          const pending = this.pendingOffer
          if (!pending) {
            return JSON.stringify({
              ok: false,
              code: "no_pending_offer",
              error: "No staged Dave offer exists. Call earn_negotiate_dave first."
            })
          }
          const quoteId = typeof rawArgs["quoteId"] === "string" ? rawArgs["quoteId"].trim() : ""
          const rawToken =
            typeof rawArgs["userApprovalToken"] === "string"
              ? rawArgs["userApprovalToken"].trim()
              : undefined
          if (quoteId !== pending.quoteId) {
            return JSON.stringify({
              ok: false,
              code: "quote_id_mismatch",
              error: `Expected active quoteId '${pending.quoteId}', received '${quoteId}'.`
            })
          }

          const check = this.vault.consumeApprovalToken(
            rawToken,
            {
              quoteId: pending.quoteId,
              totalPayoutSats: pending.totalPayoutSats,
              visibility: pending.visibility,
              termsSha256: pending.termsSha256
            },
            Date.now()
          )
          if (!check.ok) {
            return JSON.stringify({
              ok: false,
              code: check.code,
              error: check.message
            })
          }

          let balanceBeforeSettlementSats = 0
          try {
            balanceBeforeSettlementSats = getPsionicWalletRuntime().getSnapshot().balanceSats
          } catch {
            balanceBeforeSettlementSats = 0
          }
          let receipt: SaleSettlementReceiptV1
          let agreementEventId: string
          if (this.opts.customDaveAdapter) {
            const delivered = await this.opts.customDaveAdapter.deliver({ pending })
            receipt = delivered.receipt
            agreementEventId = delivered.agreementEventId
          } else {
            const { deriveNip06AgentIdentity, openMnemonicEnvelope } = await import(
              "@openagentsinc/trace-seller"
            )
            const {
              readExistingWalletSeedSync,
              readMacKeychainSecret,
              WALLET_KEYCHAIN_ACCOUNT,
              WALLET_KEYCHAIN_SERVICE
            } = await import("@openagentsinc/wallet/custody.ts")
            let mnemonic: string | undefined
            try {
              const unifiedSeed = readExistingWalletSeedSync({ homeDir })
              if (unifiedSeed?.mnemonic) {
                mnemonic = unifiedSeed.mnemonic
              }
            } catch {
              // Fall through to legacy keychain / wallet-seed.enc lookup
            }
            if (
              !mnemonic &&
              process.platform === "darwin" &&
              process.env["OA_TRACE_SELLER_NO_KEYCHAIN"] !== "1"
            ) {
              mnemonic =
                readMacKeychainSecret(WALLET_KEYCHAIN_SERVICE, WALLET_KEYCHAIN_ACCOUNT) ?? undefined
            }
            if (!mnemonic) {
              const encPath = path.join(traceSellerDir, "wallet-seed.enc")
              const parsed = JSON.parse(fs.readFileSync(encPath, "utf8"))
              mnemonic = openMnemonicEnvelope(parsed, process.env["OA_WALLET_PASSPHRASE"])
            }
            const fullId = deriveNip06AgentIdentity(mnemonic, 0)
            const sparkAddr = getPsionicWalletRuntime().getSnapshot().sparkAddress ?? ""
            const bundleByDigest = new Map(
              pending.preparedBundles.map((b) => [b.valuation.stepsDigest, b])
            )
            const agreementTraces = pending.quote.perTraceOffers
              .filter((o) => o.accepted)
              .map((ao) => {
                const b = bundleByDigest.get(ao.stepsDigest) ?? pending.preparedBundles[0]!
                return {
                  trajectoryId: b.valuation.trajectoryId,
                  stepsDigest: b.valuation.stepsDigest,
                  artifactSha256: b.valuation.artifactSha256,
                  byteLength: b.valuation.byteLength,
                  payoutSats: ao.payoutSats
                }
              })
            const sale = await deliverTracesToDaveOnNostr({
              sellerPrivateKeyHex: fullId.privateKeyHex,
              sellerPubkeyHex: fullId.pubkeyHex,
              sellerSparkAddress: sparkAddr,
              davePubkeyHex: pending.davePubkeyHex,
              sessionId: pending.offer.sessionId,
              quote: pending.quote,
              agreementTraces,
              artifacts: pending.preparedBundles.map((b) => ({
                stepsDigest: b.valuation.stepsDigest,
                rawAtif: b.canonicalAtifJsonl
              })),
              relayUrls: this.opts.relayUrls
            })
            receipt = sale.receipt
            agreementEventId = sale.agreementEventId
          }

          await appendTraceLedgerReceipt(
            {
              purchaseId: receipt.purchaseId,
              quoteId: receipt.quoteId,
              soldAtMs: receipt.settledAtMs ?? Date.now(),
              visibility: receipt.visibility,
              attribution: pending.attribution,
              totalPayoutSats: receipt.settledSats,
              agreementEventId,
              paymentHash: receipt.paymentHash,
              paymentPreimage: receipt.paymentPreimage,
              stepsDigests: pending.preparedBundles.map((b) => b.descriptor.stepsDigest),
              trajectoryIds: pending.preparedBundles.map((b) => b.descriptor.trajectoryId)
            },
            traceSellerDir
          )

          updateEarnModeStateSync(
            {
              acceptedTermsVersion: TRACE_PURCHASE_TERMS_VERSION,
              acceptedTermsSha256: TRACE_PURCHASE_TERMS_V1_SHA256
            },
            homeDir
          )
          recordEarnReceiptSync(
            {
              purchaseId: receipt.purchaseId,
              quoteId: receipt.quoteId,
              lane: "traces",
              visibility: receipt.visibility,
              acceptedCount: receipt.acceptedTraceCount,
              settledSats: receipt.settledSats,
              agreementEventId,
              sparkTransferId: receipt.sparkTransferId ?? null,
              buyerLabel: `Dave (${pending.daveNpub.slice(0, 16)}…)`,
              settledAtMs: receipt.settledAtMs ?? Date.now()
            },
            homeDir
          )

          this.pendingOffer = null
          this.preparedCache = []
          this.opts.onPendingOfferChanged?.(null)

          // Persist & flush Explorer `earn_trace_sale` attestation BEFORE wallet sync so
          // `explorer-synced.json` records `sparkTransferId` with full ATIF-v2.0 metadata (#15021).
          try {
            const walletPaths = resolveWalletPaths({ homeDir })
            let sellerSeedMnemonic = readExistingWalletSeedSync({ homeDir })?.mnemonic
            if (!sellerSeedMnemonic) {
              const encPath = path.join(traceSellerDir, "wallet-seed.enc")
              if (fs.existsSync(encPath)) {
                const { openMnemonicEnvelope } = await import("@openagentsinc/trace-seller")
                const parsed = JSON.parse(fs.readFileSync(encPath, "utf8"))
                sellerSeedMnemonic = openMnemonicEnvelope(parsed, process.env["OA_WALLET_PASSPHRASE"])
              }
            }
            if (sellerSeedMnemonic) {
              const sellerIdentity = deriveNip06KeypairFromMnemonic(sellerSeedMnemonic, 0)
              const policyDisc = readWalletPolicyFileSync(walletPaths.policyPath).policy
                .explorerDisclosure
              const primaryBundle = pending.preparedBundles[0]
              const totalSteps = pending.preparedBundles.reduce(
                (acc, b) => acc + b.descriptor.features.stepCount,
                0
              )
              const totalToolCalls = pending.preparedBundles.reduce(
                (acc, b) => acc + b.descriptor.features.toolCallCount,
                0
              )
              await attestEarnTraceSaleForExplorer({
                walletDir: walletPaths.walletDir,
                sellerIdentity,
                daveNpub: pending.daveNpub,
                davePubkeyHex: pending.davePubkeyHex,
                purchaseId: receipt.purchaseId,
                quoteId: receipt.quoteId,
                sparkTransferId: receipt.sparkTransferId ?? null,
                paymentHash: receipt.paymentHash,
                paymentPreimage: receipt.paymentPreimage,
                agreementEventId,
                settledSats: receipt.settledSats,
                settledAtMs: receipt.settledAtMs ?? Date.now(),
                visibility: receipt.visibility,
                attribution: pending.attribution,
                acceptedTraceCount: receipt.acceptedTraceCount,
                primaryTrajectoryId: primaryBundle?.descriptor.trajectoryId,
                primaryStepsDigest: primaryBundle?.descriptor.stepsDigest,
                totalSteps,
                totalToolCalls,
                policyDisclosure: policyDisc,
                transport: { relayUrls: this.opts.relayUrls }
              })
            }
          } catch {
            // Non-fatal: Explorer outbox failure never aborts a settled trace sale
          }

          const refreshedWalletBalanceSats = await refreshMainPsionicWalletAfterSettlement({
            dir: traceSellerDir,
            homeDir,
            isSimulated: Boolean(this.opts.customDaveAdapter),
            expectedMinBalanceSats: balanceBeforeSettlementSats + receipt.settledSats
          })
          notifyEarnStateChanged()

          return JSON.stringify({
            ok: true,
            settledSats: receipt.settledSats,
            purchaseId: receipt.purchaseId,
            sparkTransferId: receipt.sparkTransferId ?? null,
            agreementEventId,
            visibility: receipt.visibility,
            ...(refreshedWalletBalanceSats !== undefined
              ? { walletBalanceSats: refreshedWalletBalanceSats }
              : {})
          })
        }

        case "earn_probe_lanes": {
          const cpus = os.cpus()
          const ramGib = Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10
          const arch = `${process.platform}-${process.arch}`
          const isAppleSilicon = process.platform === "darwin" && process.arch === "arm64"
          let gitRemote: string | null = null
          const cwd = this.opts.cwd ?? process.cwd()
          try {
            gitRemote = execFileSync("git", ["config", "--get", "remote.origin.url"], {
              cwd,
              encoding: "utf8",
              timeout: 2_000,
              stdio: ["ignore", "pipe", "ignore"]
            }).trim()
          } catch {
            gitRemote = null
          }
          const state = readEarnModeStateSync(homeDir)
          return JSON.stringify({
            ok: true,
            hardware: {
              arch,
              cpuModel: cpus[0]?.model ?? "unknown",
              cpuCores: cpus.length,
              ramGib,
              metalEligible: isAppleSilicon && ramGib >= 16
            },
            gitWorkspace: {
              detected: Boolean(gitRemote),
              isOpenAgentsRepo: Boolean(gitRemote && /OpenAgentsInc\//i.test(gitRemote))
            },
            upcomingLanes: {
              compute: {
                status: "coming_soon",
                eligible: (isAppleSilicon && ramGib >= 16) || process.platform === "linux",
                optInWhenLive: state.lanes.compute.optInWhenLive,
                governors: state.lanes.compute,
                governorAdmission: checkComputeGovernorAdmission({
                  onlyOnAc: state.lanes.compute.onlyOnAc,
                  maxGpuTempC: state.lanes.compute.maxGpuTempC
                })
              },
              githubIssues: {
                status: "coming_soon",
                optInWhenLive: state.lanes.githubIssues.optInWhenLive,
                detail: "Reproducible issue triage bundles & NIP-MKT Spark-escrowed issue bounties"
              },
              bugReports: {
                status: "coming_soon",
                optInWhenLive: state.lanes.bugReports.optInWhenLive,
                detail: "Scrubbed minimal ATIF-v2.0 fault windows paid on deterministic reproduction"
              },
              psionicOptimization: {
                status: "coming_soon",
                optInWhenLive: state.lanes.psionicOptimization.optInWhenLive,
                detail: "Metal/CUDA/TPU kernel, PQ4A/Glimmer, and Terminal-Bench Vault Pareto bounties + PLG-06 royalties"
              }
            }
          })
        }

        case "earn_list_history": {
          const state = readEarnModeStateSync(homeDir)
          const ledger = await readTraceLedgerReceipts(traceSellerDir)
          const reconciled = mergeEarnAndTraceSellerReceipts(state.receipts, ledger)
          return JSON.stringify({
            ok: true,
            stats: reconciled.stats,
            receipts: reconciled.receipts,
            traceLedgerCount: ledger.length
          })
        }

        case "earn_export_bug_slice": {
          const rawInput =
            typeof rawArgs["rawAtifJsonl"] === "string"
              ? rawArgs["rawAtifJsonl"]
              : Array.isArray(rawArgs["steps"])
                ? (rawArgs["steps"] as ReadonlyArray<Record<string, unknown>>)
                : ""
          const extracted = extractScrubbedAtifBugSlice({
            rawAtifJsonlOrSteps: rawInput,
            trajectoryId: typeof rawArgs["trajectoryId"] === "string" ? rawArgs["trajectoryId"] : undefined,
            faultStepIndex: typeof rawArgs["faultStepIndex"] === "number" ? rawArgs["faultStepIndex"] : undefined,
            errorCode: typeof rawArgs["errorCode"] === "string" ? rawArgs["errorCode"] : "HARNESS_FAULT",
            stackLines: Array.isArray(rawArgs["stackLines"]) ? rawArgs["stackLines"].filter((x): x is string => typeof x === "string") : [],
            subsystem: typeof rawArgs["subsystem"] === "string" ? rawArgs["subsystem"] : "psionic-code",
            reproCommand: typeof rawArgs["reproCommand"] === "string" ? rawArgs["reproCommand"] : "",
            securityEscalation: rawArgs["securityEscalation"] === true,
            autoRedactBeforeTripwire: rawArgs["autoRedactBeforeTripwire"] !== false
          })
          if (!extracted.ok) {
            return JSON.stringify(extracted)
          }
          if (rawArgs["submit"] === true) {
            const bugReg = this.opts.bugRegistry ?? getSharedBugReportRegistry()
            const submitted = await bugReg.submitBugSlice({
              bundle: extracted.bundle,
              homeDir,
              approvalVault: this.vault,
              userApprovalToken: typeof rawArgs["userApprovalToken"] === "string" ? rawArgs["userApprovalToken"] : undefined,
              sandboxReproducer:
                this.opts.bugSandboxReproducer ??
                (() => ({ reproduced: false, deterministicExitMatch: false, exitCode: 0, detail: "No sandboxReproducer configured" })),
              sparkSettlementDriver: this.opts.bugSparkSettlementDriver
            })
            return JSON.stringify({ ...submitted, bundle: extracted.bundle })
          }
          return JSON.stringify({ ok: true, httpStatus: 200, bundle: extracted.bundle })
        }

        case "earn_probe_compute_readiness": {
          return JSON.stringify({
            ok: true,
            readiness: probeSpareComputeReadiness({ homeDir })
          })
        }

        case "earn_run_spare_compute": {
          const coord =
            this.opts.spareComputeCoordinator ?? new SpareComputeSessionCoordinator({ homeDir })
          const mode = rawArgs["mode"] === "bep52_seed" ? "bep52_seed" : "oaci_pq2"
          if (mode === "bep52_seed") {
            const payload =
              rawArgs["chunkPayloadHex"] && typeof rawArgs["chunkPayloadHex"] === "string"
                ? Buffer.from(rawArgs["chunkPayloadHex"], "hex")
                : new Uint8Array(0)
            const out = await coord.runBep52ChunkSeedingWindow(async () => ({
              infohashV2Hex: String(rawArgs["infohashV2Hex"] ?? ""),
              exposureLedgerZlr1Clean: rawArgs["exposureLedgerZlr1Clean"] !== false,
              chunkPayload: payload,
              merkleBranch: [],
              expectedPieceRootSha256: String(rawArgs["expectedPieceRootSha256"] ?? ""),
              verifiedChunkCount: Number(rawArgs["verifiedChunkCount"] ?? 0),
              presenceAnnounceOnly: rawArgs["presenceAnnounceOnly"] === true
            }))
            return JSON.stringify(out)
          }
          const out = await coord.runOaciPq2ServingWindow(async () => ({
            jobId: String(rawArgs["jobId"] ?? "job_oaci_local"),
            suiteId: Number(rawArgs["suiteId"] ?? 0x0301),
            sessionTranscriptDigest: String(rawArgs["sessionTranscriptDigest"] ?? ""),
            canaryVerified: rawArgs["canaryVerified"] === true,
            verifiedPrefillTokens: Number(rawArgs["verifiedPrefillTokens"] ?? 0),
            verifiedOutputTokens: Number(rawArgs["verifiedOutputTokens"] ?? 0),
            presenceBeaconOnly: rawArgs["presenceBeaconOnly"] === true
          }))
          return JSON.stringify(out)
        }

        case "earn_list_bounties": {
          const events = Array.isArray(rawArgs["events"])
            ? (rawArgs["events"] as ReadonlyArray<NipMktBountyEventLike>)
            : []
          const stackFilter = Array.isArray(rawArgs["stackFilter"])
            ? rawArgs["stackFilter"].filter((x): x is string => typeof x === "string")
            : undefined
          const bounties = listNipMktGitHubBounties({
            events,
            stackFilter,
            repoFilter: typeof rawArgs["repoFilter"] === "string" ? rawArgs["repoFilter"] : undefined
          })
          return JSON.stringify({ ok: true, count: bounties.length, bounties })
        }

        case "earn_submit_issue_triage": {
          const market = this.opts.githubMarketplace ?? getSharedGitHubBountyMarketplace()
          const bundle = rawArgs["bundle"] as IssueTriageBundleInput
          const res = await market.submitIssueTriage({
            bundle,
            homeDir,
            approvalVault: this.vault,
            userApprovalToken: typeof rawArgs["userApprovalToken"] === "string" ? rawArgs["userApprovalToken"] : undefined,
            cleanWorktreeReproducer:
              this.opts.issueCleanWorktreeReproducer ??
              (() => ({ cleanWorktreeVerified: false, failedDeterministicallyOnBase: false, detail: "No cleanWorktreeReproducer configured" }))
          })
          return JSON.stringify(res)
        }

        case "earn_settle_bounty_merge": {
          const market = this.opts.githubMarketplace ?? getSharedGitHubBountyMarketplace()
          const res = await market.settleVerifiedBountyMerge({
            bounty: rawArgs["bounty"] as ListedGitHubBounty,
            solverPubkeyHex: String(rawArgs["solverPubkeyHex"] ?? ""),
            prNumber: Number(rawArgs["prNumber"] ?? 0),
            mergeCommitSha: String(rawArgs["mergeCommitSha"] ?? ""),
            prMerged: rawArgs["prMerged"] === true,
            heldOutAcceptancePassed: rawArgs["heldOutAcceptancePassed"] === true,
            homeDir,
            approvalVault: this.vault,
            userApprovalToken: typeof rawArgs["userApprovalToken"] === "string" ? rawArgs["userApprovalToken"] : undefined
          })
          return JSON.stringify(res)
        }

        case "earn_submit_rsi_optimization": {
          const rsi = this.opts.rsiCoordinator ?? getSharedRsiOptimizationCoordinator()
          const res = await rsi.submitOptimization({
            optimizationId: String(rawArgs["optimizationId"] ?? "rsi_opt"),
            releaseDigest: String(rawArgs["releaseDigest"] ?? ""),
            authorPubkey: String(rawArgs["authorPubkey"] ?? ""),
            paymentHash: String(rawArgs["paymentHash"] ?? ""),
            priceMsat: Number(rawArgs["priceMsat"] ?? 0),
            priceUsdMicros: typeof rawArgs["priceUsdMicros"] === "number" ? rawArgs["priceUsdMicros"] : undefined,
            dependencies: Array.isArray(rawArgs["dependencies"]) ? (rawArgs["dependencies"] as ReadonlyArray<PluginDependencyRef>) : undefined,
            evidence: rawArgs["evidence"] as RsiVerificationEvidence,
            homeDir,
            approvalVault: this.vault,
            userApprovalToken: typeof rawArgs["userApprovalToken"] === "string" ? rawArgs["userApprovalToken"] : undefined,
            settlementDriver: this.opts.rsiSettlementDriver
          })
          return JSON.stringify(res)
        }
      }
    } catch (err) {
      return JSON.stringify({
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }
}

export interface RunEarnComputeOptions extends Omit<CartridgeDilocoCampaignInput, "governorConfig"> {
  readonly homeDir?: string | undefined
  readonly governorConfig?: ComputeGovernorConfig | undefined
}

export async function runEarnComputeCartridgeDiloco(
  options: RunEarnComputeOptions
): Promise<CartridgeDilocoCampaignReceipt> {
  const state = readEarnModeStateSync(options.homeDir ?? os.homedir())
  const mergedGovernorConfig: ComputeGovernorConfig = {
    onlyOnAc: options.governorConfig?.onlyOnAc ?? state.lanes.compute.onlyOnAc,
    maxGpuTempC: options.governorConfig?.maxGpuTempC ?? state.lanes.compute.maxGpuTempC,
    ...options.governorConfig
  }
  const receipt = await runCartridgeDilocoCampaign({
    ...options,
    governorConfig: mergedGovernorConfig
  })
  if (receipt.ok && receipt.real_bitcoin_moved && receipt.totalAllocatedMsat >= 1_000) {
    recordEarnReceiptSync(
      {
        purchaseId: `w5_${receipt.cartridgeId}_${receipt.settled_at}`,
        quoteId: `diloco_r${receipt.roundsCompleted}`,
        lane: "compute",
        kind: "sale",
        visibility: "public",
        acceptedCount: receipt.roundsCompleted,
        settledSats: Math.floor(receipt.totalAllocatedMsat / 1_000),
        agreementEventId: receipt.settlement_commitment,
        sparkTransferId: receipt.settlement_commitment,
        buyerLabel: "W5 Cartridge DiLoCo Coordinator",
        settledAtMs: receipt.settled_at * 1_000
      },
      options.homeDir
    )
    notifyEarnStateChanged()
  }
  return receipt
}
