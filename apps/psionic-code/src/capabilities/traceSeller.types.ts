/**
 * Shared TypeScript contract for `#capabilities/trace-seller` subpath imports.
 *
 * Resolved to `traceSeller.disabled.ts` under BOTH `v0.2` (`local-psionic`) AND `< 0.5.0`
 * `cloud` conditions so literally 0 bytes and 0 CLI/slash/tool surfaces of
 * Trace Seller ship in `local-psionic` or `< 0.5.0` `cloud-psionic`.
 *
 * Resolved to `traceSeller.live.ts` strictly under `--conditions=psionic-trace-seller`
 * (`>= 0.5.0` builds, `--profile v04-cloud` / `v05-cloud`, and `vitest.v04.config.ts`).
 *
 * CRITICAL: Uses `import type` ONLY (`0` runtime bytes, `0` wire schema literals).
 */
import type * as Effect from "effect/Effect"
import type {
  NipAtifLineageV1,
  PluginDependencyRef,
  PluginManifestV2,
  PluginPricingSpec,
  ResolvedPluginSnapshot
} from "@openagentsinc/shared/plugin-vnext.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type {
  AgentPermissionMode,
  StructuredToolApprovalHandler
} from "../chat/permissions.ts"
import type { CommandDescriptor } from "../contracts/command.ts"
import type {
  PluginEvalReport,
  PluginValidateReport,
  PsionicGymEvalSuite,
  PsionicGymTaskExecutor
} from "../plugins/eval/runner.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"

export type TraceSellerSlashOutcome =
  | { readonly kind: "output"; readonly text: string }
  | { readonly kind: "prompt"; readonly prompt: string }

export interface SessionTraceSellerHost {
  readonly isPluginEnabled: () => boolean
  readonly getTools: () => ReadonlyArray<WorkspaceTool>
  readonly formatPromptSection: () => string
  readonly executeTraceSellerSlashSync: (rawArgs: string) => TraceSellerSlashOutcome
  readonly executeSellTracesSlashSync: (rawArgs: string) => TraceSellerSlashOutcome
  readonly executeDaveSlashSync: (rawArgs: string) => TraceSellerSlashOutcome
  readonly dispatchModTool?:
    | ((toolName: string, args: Record<string, unknown>) => Effect.Effect<unknown, string>)
    | undefined
  readonly dispose: () => Promise<void>
}

export interface CreateSessionTraceSellerHostOptions {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly skipPlugins?: boolean | undefined
  readonly getDepth: () => number
  readonly getCloudAuth: () => OpenAgentsStoredAuth | undefined
  readonly getPermissionMode: () => AgentPermissionMode
  readonly getActiveApprovalHandler: () => StructuredToolApprovalHandler | undefined
  readonly getFetchImpl: () => typeof fetch | undefined
  readonly onPluginStateChanged?: (() => void) | undefined
}

// ---------------------------------------------------------------------------
// Stage 6 (`PLG-06`, `#14933`) — Writer-Isolated `ATIF` (`kind:3198`) Curator
// ---------------------------------------------------------------------------

export type AtifCuratorErrorReason =
  | "writer_isolation_violation"
  | "invalid_contributor_pubkey"
  | "invalid_dependency_weights"
  | "missing_atif_input"
  | "invalid_atif_snapshot"
  | "trajectory_marked_do_not_capture"
  | "empty_after_do_not_capture_strip"
  | "do_not_capture_leak_detected"
  | "secret_or_pii_tripwire_triggered"
  | "synthesis_failed"
  | "validation_failed"
  | "gym_gate_rejected"
  | "lineage_validation_failed"
  | "staging_failed"

export type CuratedPluginTrustTier = "data" | "sandboxed-mod"

export interface AtifSanitizationReport {
  readonly droppedDoNotCaptureSteps: number
  readonly droppedDoNotCaptureBlocks: number
  readonly droppedDoNotCaptureInlineSpans: number
  readonly totalDoNotCaptureSpansDropped: number
  readonly vaultPlaceholdersScrubbed: number
  readonly secretsScrubbed: number
  readonly mnemonicsScrubbed: number
  readonly nsecOrHexKeysScrubbed: number
  readonly emailsScrubbed: number
  readonly pathsAnonymized: number
  readonly survivingStepCount: number
}

export interface AtifBugFixBlueprint {
  readonly problemSummary: string
  readonly failingSignals: ReadonlyArray<string>
  readonly editedFiles: ReadonlyArray<string>
  readonly verificationCommands: ReadonlyArray<string>
  readonly resolutionSteps: ReadonlyArray<string>
  readonly domainKeywords: ReadonlyArray<string>
  readonly hasVerifiedBugFixArc: boolean
}

export interface SanitizedAtifTrajectorySnapshot {
  readonly trajectoryId: string
  readonly atifVersion: "ATIF-v2.0" | "ATIF-v1.8"
  readonly rawSourceDigest: string
  readonly canonicalAtifJsonl: string
  readonly artifactDigest: string
  readonly stepsDigest: string
  readonly blueprint: AtifBugFixBlueprint
  readonly sanitizationReport: AtifSanitizationReport
}

export interface BlueprintCandidateDraft {
  readonly namespace?: string | undefined
  readonly name?: string | undefined
  readonly version?: string | undefined
  readonly description: string
  readonly trustTier: CuratedPluginTrustTier
  readonly skillMarkdown: string
  readonly modSourceCode?: string | undefined
  readonly smokeArgsByTool?: Readonly<Record<string, unknown>> | undefined
  readonly evalSuite: PsionicGymEvalSuite
}

export interface GepaRefinementFeedback {
  readonly attempt: number
  readonly previousDraft: BlueprintCandidateDraft
  readonly validation: PluginValidateReport
  readonly evaluation: PluginEvalReport | null
  readonly failureReasons: ReadonlyArray<string>
}

export interface BlueprintSynthesizer {
  readonly synthesizeInitial: (
    snapshot: SanitizedAtifTrajectorySnapshot
  ) => BlueprintCandidateDraft | Promise<BlueprintCandidateDraft>
  readonly refineWithGepa?:
    | ((
        snapshot: SanitizedAtifTrajectorySnapshot,
        feedback: GepaRefinementFeedback
      ) => BlueprintCandidateDraft | Promise<BlueprintCandidateDraft>)
    | undefined
}

export interface CurateAtifTrajectoryToPluginOptions {
  /** Immutable exported ATIF JSONL / JSON snapshot text (preferred). */
  readonly rawAtifJsonl?: string | undefined
  /** Read-only path to an exported `.atif.jsonl` / `.atif-e.jsonl` / `.json` snapshot file. */
  readonly exportedAtifPath?: string | undefined
  /** 64-hex secp256k1 x-only public key of the ATIF trace contributor for `dependencies[]` royalties. */
  readonly contributorPubkey: string
  /** Contributor royalty weight in `dependencies[]` (`1..10000` bps, default `2500`). */
  readonly contributorWeightBps?: number | undefined
  /** Optional `<namespace>/<name>` identifier for the contributor lineage ref in `dependencies[]`. */
  readonly contributorDependencyPluginId?: string | undefined
  /** Additional upstream `PluginDependencyRef` entries alongside the trace contributor. */
  readonly upstreamDependencies?: ReadonlyArray<PluginDependencyRef> | undefined
  /** Target plugin namespace (lowercase `[a-z0-9-]+`, default `"atif-curated"`). */
  readonly namespace?: string | undefined
  /** Target plugin name slug (lowercase `[a-z0-9-]+`, auto-derived from bug-fix summary if omitted). */
  readonly name?: string | undefined
  /** Semver version for distilled plugin (default `"0.1.0"`). */
  readonly version?: string | undefined
  /** Target capability tier: Tier-0 `"data"` (`SKILL.md`) or Tier-2 `"sandboxed-mod"` (`mods/index.js`). */
  readonly targetTrustTier?: CuratedPluginTrustTier | undefined
  /** Optional capability pricing spec (`free` by default, or `per-call` USD/msat split). */
  readonly pricing?: PluginPricingSpec | undefined
  /** Custom absolute host/repo roots to anonymize to `/workspace` alongside `/Users/*` and `/home/*`. */
  readonly repoRootPaths?: ReadonlyArray<string> | undefined
  /** Pluggable Blueprint / GEPA candidate synthesizer and iterative refinement loop. */
  readonly synthesizer?: BlueprintSynthesizer | undefined
  /** Maximum synthesis + GEPA refinement attempts in scratch space (`1..8`, default `2`). */
  readonly maxGepaIterations?: number | undefined
  /** Isolated scratch parent directory (must never point inside `~/.openagents/plugins/` or `.psionic/`). */
  readonly scratchRootDir?: string | undefined
  /** Isolated output staging directory (must never point inside `~/.openagents/plugins/` or `.psionic/`). */
  readonly stagingDir?: string | undefined
  /** Host home directory used solely to enforce writer-isolation exclusion of `~/.openagents/plugins/`. */
  readonly homeDir?: string | undefined
  /** Live plugins root directory used solely to enforce writer-isolation exclusion (`0` live writes). */
  readonly pluginsRootDir?: string | undefined
  /** Workspace root used solely to block writes into live workspace directories and anonymize paths. */
  readonly workspaceRoot?: string | undefined
  /** 64-hex curator signer pubkey recorded on `NipAtifLineageV1` (`pubkey`). */
  readonly curatorPubkey?: string | undefined
  /** 64-hex evaluator pubkey recorded on `NipEvalReceiptV2` (`pubkey`). */
  readonly evaluatorPubkey?: string | undefined
  /** Deterministic unix timestamp in seconds (`>= 1`) for `NIP-ATIF` & `NIP-EVAL` receipts. */
  readonly createdAtSec?: number | undefined
  /** Stage-4 `Jev` shortlist restraint threshold override. */
  readonly restraintThreshold?: number | undefined
  /** Optional task executor passed to M5 `evaluateCandidatePluginWithWithout`. */
  readonly taskExecutor?: PsionicGymTaskExecutor | undefined
}

export interface AtifCuratedPluginBundle {
  readonly pluginId: string
  readonly trustTier: CuratedPluginTrustTier
  readonly releaseDigest: string
  readonly stagedBundleRoot: string
  readonly stagedPluginDir: string
  readonly stagedAtifPath: string
  readonly stagedLineagePath: string
  readonly stagedEvalReceiptPath: string
  readonly manifest: PluginManifestV2
  readonly snapshot: ResolvedPluginSnapshot
  readonly contributorDependency: PluginDependencyRef
  readonly validationReport: PluginValidateReport
  readonly evalReport: PluginEvalReport
  readonly evalReceiptDigest: string
  readonly atifLineage: NipAtifLineageV1
  readonly atifLineageJcs: string
  readonly atifLineageDigest: string
  readonly sanitizedSnapshot: SanitizedAtifTrajectorySnapshot
  readonly gepaAttemptsUsed: number
}

export interface TraceSellerCapabilities {
  readonly traceSellerEnabled: boolean
  getBuiltinSlashCommands(): ReadonlyArray<CommandDescriptor>
  createSessionTraceSellerHost(
    options: CreateSessionTraceSellerHostOptions
  ): SessionTraceSellerHost | undefined
  runCliSubcommand(argv: ReadonlyArray<string>): Promise<number>
  curateAtifTrajectoryToPlugin(
    options: CurateAtifTrajectoryToPluginOptions
  ): Promise<AtifCuratedPluginBundle | null>
}
