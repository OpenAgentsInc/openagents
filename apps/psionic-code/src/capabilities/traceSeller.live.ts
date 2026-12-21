/**
 * Live `#capabilities/trace-seller` adapter enabled ONLY in Psionic Code v0.5+
 * (`--conditions=psionic-trace-seller` and `__PSIONIC_FEATURE_TRACE_SELLER__=true`).
 * Physically absent (`0` bytes) from `local-psionic` and `< 0.5.0` `cloud-psionic`.
 * Includes Stage 6 (`PLG-06`, `#14933` Deliverable 1) Writer-Isolated `ATIF` (`kind:3198`) Curator.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { scrubSecretsWithIntervals } from "@openagentsinc/agent/sandbox/secretScrubber.ts"
import { parseAndValidateAtif, redactAtifContentWithCount, scanAtifForSecrets } from "@openagentsinc/shared/atif-traces.ts"
import {
  DEFAULT_FREE_PLUGIN_PRICING, NIP_ATIF_LINEAGE_KIND, NIP_ATIF_V1_SCHEMA, PLUGIN_MANIFEST_V2_SCHEMA,
  PLUGIN_MAX_BPS, decodeNipAtifLineageV1Jcs, encodeNipAtifLineageV1Jcs, isNonZeroLowerHex64,
  isSafeNonNegativeInt, normalizePluginManifestToSnapshot, sha256HexJcs, validateNipAtifLineageV1,
  validatePluginDependencies, validatePluginManifestV2, type PluginDependencyRef, type PluginManifestV2
} from "@openagentsinc/shared/plugin-vnext.ts"
import {
  TRACE_PURCHASE_TERMS_V1_MARKDOWN, TRACE_PURCHASE_TERMS_V1_SHA256, TRACE_PURCHASE_TERMS_VERSION,
  extractAtifValuationFeatures, type TraceAttribution, type TraceVisibility
} from "@openagentsinc/shared/trace-broker.ts"
import {
  BIP39_WORD_TO_INDEX, defaultTraceSellerConfig, dispatchTraceSellerToolCall,
  makeLiveTraceSellerLayer, runTraceSellerCliArgs,
  scrubBip39MnemonicsInText, TRACE_SELLER_MCP_TOOLS, TraceSellerConfigV1Schema,
  TraceSellerOrchestrator, validateBip39Mnemonic, type SimulatedSparkHub,
  type TraceSellerConfigV1, type TraceSellerOrchestratorShape
} from "@openagentsinc/trace-seller"
import {
  buildDaveSlashOutcome,
  ensureSharedAgentIdentitySync,
  refreshMainPsionicWalletAfterSettlement
} from "../traceSeller/daveSlashCommands.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import { normalizeToolApprovalDecision, type StructuredToolApprovalHandler } from "../chat/permissions.ts"
import { isTraceSellerFeatureEnabled } from "../features.ts"
import { computeDirectoryReleaseDigest } from "../plugins/blobStore.ts"
import {
  evaluateCandidatePluginWithWithoutEffect, validateCandidatePluginEffect,
  type PluginEvalReport, type PluginValidateReport, type PsionicGymEvalCase, type PsionicGymEvalSuite
} from "../plugins/eval/runner.ts"
import { computeManifestStartupEstimatedTokens, estimatePluginTokens, sanitizeSlugSegment, sha256HexUtf8 } from "../plugins/manifest.ts"
import { installDefaultFirstPartyPlugin } from "../plugins/defaultCatalog.ts"
import { scanSkillMarkdown, scrubUntrustedMarkdownInterpolations } from "../plugins/skillScan.ts"
import { loadHostTrustLedger, setHostPluginEnablement } from "../plugins/trustStore.ts"
import type { WorkspaceTool, WorkspaceToolContext, WorkspaceToolOutput, WorkspaceToolParameters } from "../tools/workspaceTools.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import type {
  AtifBugFixBlueprint, AtifCuratedPluginBundle, AtifCuratorErrorReason, AtifSanitizationReport,
  BlueprintCandidateDraft, BlueprintSynthesizer, CreateSessionTraceSellerHostOptions,
  CurateAtifTrajectoryToPluginOptions, CuratedPluginTrustTier, GepaRefinementFeedback,
  SanitizedAtifTrajectorySnapshot, SessionTraceSellerHost, TraceSellerCapabilities, TraceSellerSlashOutcome
} from "./traceSeller.types.ts"

export type * from "./traceSeller.types.ts"

const ATIF_CURATOR_ERROR_REASONS = [
  "writer_isolation_violation", "invalid_contributor_pubkey", "invalid_dependency_weights",
  "missing_atif_input", "invalid_atif_snapshot", "trajectory_marked_do_not_capture",
  "empty_after_do_not_capture_strip", "do_not_capture_leak_detected", "secret_or_pii_tripwire_triggered",
  "synthesis_failed", "validation_failed", "gym_gate_rejected", "lineage_validation_failed", "staging_failed"
] as const

export class AtifPluginCuratorError extends Schema.TaggedError<AtifPluginCuratorError>()("AtifPluginCuratorError", {
  reason: Schema.Literals(ATIF_CURATOR_ERROR_REASONS),
  trajectoryId: Schema.optionalKey(Schema.String),
  pluginId: Schema.optionalKey(Schema.String),
  verdict: Schema.optionalKey(Schema.Literals(["better", "neutral", "worse"])),
  validationErrors: Schema.optionalKey(Schema.Array(Schema.String)),
  message: Schema.String
}) {}

const FORBIDDEN_LIVE_HANDLE_KEYS = [
  "permissionService", "secretVault", "sessionNonceSecretVault", "liveSession", "toolPipeline", "hookRunner"
] as const
const PROTECTED_DIR_SEGMENTS = new Set([".psionic", ".openagents", ".claude", ".agents", ".cursor", ".git", ".ssh", ".gnupg"])

const DO_NOT_CAPTURE_TAG_RE = /^_*do[_-]?not[_-]?capture_*$/i
const DNC_DELIMITER_TOKEN_RE = /(<!--\s*(?:\/\s*_*do[_-]?not[_-]?capture|_*do[_-]?not[_-]?capture_end)(?![a-z0-9])[\s\S]*?-->)|(<!--\s*_*do[_-]?not[_-]?capture(?:_start)?(?![a-z0-9])[\s\S]*?-->)|(<\s*\/\s*_*do[_-]?not[_-]?capture(?![a-z0-9])[^>]*>)|(<\s*_*do[_-]?not[_-]?capture(?![a-z0-9])[^>]*>)|(\[\s*\/\s*_*do[_-]?not[_-]?capture(?![a-z0-9])[^\]]*\])|(\[\s*_*do[_-]?not[_-]?capture(?![a-z0-9])[^\]]*\])|(\{\s*\/\s*_*do[_-]?not[_-]?capture(?![a-z0-9])[^}]*\})|(\{\s*_*do[_-]?not[_-]?capture(?![a-z0-9])[^}]*\})/gi
const BARE_DNC_TAIL_RE = /_*do[_-]?not[_-]?capture[\s\S]*$/i

const VAULT_BRACKET_ANY_RE = /(?:⟦|%(?:25)*E2%(?:25)*9F%(?:25)*A6|&#x27e6;|&#10214;)secret(?::|%(?:25)*3A)[^\s"'`<>⟦⟧]*?(?:⟧|%(?:25)*E2%(?:25)*9F%(?:25)*A7|&#x27e7;|&#10215;)/gi
const VAULT_ANGLE_ANY_RE = /(?:<|%(?:25)*3C|&lt;)SECRET(?::|%(?:25)*3A)[^\s"'`<>⟦⟧]*?(?:>|%(?:25)*3E|&gt;)/gi
const VAULT_UNCLOSED_FALLBACK_RE = /(?:(?:⟦|%(?:25)*E2%(?:25)*9F%(?:25)*A6|&#x27e6;|&#10214;)secret(?::|%(?:25)*3A)|(?:<|%(?:25)*3C|&lt;)SECRET(?::|%(?:25)*3A))[A-Za-z0-9%_:-]+/gi
const BIP39_VALID_LENGTHS = [24, 21, 18, 15, 12] as const
const NSEC_TOKEN_RE = /\bnsec1[a-zA-Z0-9]{12,}\b/g
const XPRV_TOKEN_RE = /\bxprv[a-zA-Z0-9]{16,}\b/g
const LABELED_HEX_PRIVKEY_RE = /\b((?:nsec|privkey|private[_-]?key|secret[_-]?key|signing[_-]?key|seed[_-]?hex)\s*[:=]\s*["']?)(?:0x)?[0-9a-fA-F]{64}(["']?)/gi
const SHORT_OR_LONG_SK_KEY_RE = /\bsk-[A-Za-z0-9_-]{12,}\b/g
const PROVIDER_TOKEN_FALLBACK_RE = /\b(?:gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|glpat-[A-Za-z0-9_-]{12,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|oa_(?:live|test|pat|at|rt|sk|sess|agent)_[A-Za-z0-9._-]{8,})\b/g
const AUTH_BEARER_FALLBACK_RE = /\b(Authorization\s*:\s*(?:Bearer|Basic|Token)\s+)(?!\[REDACTED)[^\s"',;}\]]+/gi
const BARE_BEARER_FALLBACK_RE = /\b(Bearer\s+)(?!\[REDACTED)[A-Za-z0-9._~+/-]{12,}=*/g
const EMAIL_SCRUB_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const GIT_SSH_REMOTE_RE = /\bgit@[A-Za-z0-9.-]+:[A-Za-z0-9._/-]+(?:\.git)?\b/g
const INTERNAL_HOST_URL_RE = /\bhttps?:\/\/[A-Za-z0-9.-]+\.(?:internal|corp|lan|local)(?::\d+)?(?:\/[^\s"')\]}]*)?/gi
const USER_PATH_RES = [
  /\/(?:Users|home)\/[A-Za-z0-9._-]+(?:\/(?:work|code|projects|repos|Developer|Documents))?(?:\/[A-Za-z0-9._-]+(?=[\\/])|\/[A-Za-z0-9_-]+(?=[\s"'`:,;)}\]>]|$))/g,
  /\/(?:Users|home)\/[A-Za-z0-9._-]+/g,
  /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+(?:\\(?:work|code|projects|repos|Developer|Documents))?(?:\\[A-Za-z0-9._-]+(?=[\\/])|\\[A-Za-z0-9_-]+(?=[\s"'`:,;)}\]>]|$))/g,
  /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+/g
] as const

const COMMON_SCHEMA_AND_CODE_WORDS = new Set(
  "action actions agent arguments canonical command completed content create_time darwin document_type edit_file end_time environments errored exit_code extensions file_write final_metrics first_step_id function input_tokens linux message metrics openagents operation output output_tokens psionic psionic-code reasoning record records return schema_version session session_id shell_command source start_time status step_count step_id string system tool_calls total_input_tokens total_output_tokens total_steps trajectories trajectory trajectory_depth trajectory_id version vitest workspace write_file confidential internal captured uncaptured".split(" ")
)
const KEYWORD_STOPWORDS = new Set(
  "about after agent apply before check clean command const debug error failed files fixed fixing found function index input issue local output passed please redacted rerun running secret session should source steps string tests there these trace under updated using value verify where while workspace".split(" ")
)

type CuratorErrMeta = {
  readonly trajectoryId?: string | undefined
  readonly pluginId?: string | undefined
  readonly verdict?: "better" | "neutral" | "worse" | undefined
  readonly validationErrors?: ReadonlyArray<string> | undefined
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const escapeRegExp = (literal: string): string => literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

function isSubpathOrEqual(candidatePath: string, forbiddenRoot: string): boolean {
  const cand = path.resolve(candidatePath)
  const root = path.resolve(forbiddenRoot)
  return cand === root || cand.startsWith(`${root}${path.sep}`)
}

function writeFile600(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  fs.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600 })
}

function makeCuratorError(reason: AtifCuratorErrorReason, message: string, extra?: CuratorErrMeta): AtifPluginCuratorError {
  return new AtifPluginCuratorError({
    reason,
    ...(extra?.trajectoryId ? { trajectoryId: extra.trajectoryId } : {}),
    ...(extra?.pluginId ? { pluginId: extra.pluginId } : {}),
    ...(extra?.verdict ? { verdict: extra.verdict } : {}),
    ...(extra?.validationErrors ? { validationErrors: [...extra.validationErrors] } : {}),
    message
  })
}

function failCurator(reason: AtifCuratorErrorReason, message: string, extra?: CuratorErrMeta): never {
  throw makeCuratorError(reason, message, extra)
}

function toCuratorError(reason: AtifCuratorErrorReason, err: unknown, meta?: CuratorErrMeta): AtifPluginCuratorError {
  return err instanceof AtifPluginCuratorError ? err : makeCuratorError(reason, err instanceof Error ? err.message : String(err), meta)
}

const tryCurator = <A>(reason: AtifCuratorErrorReason, fn: () => A, meta?: CuratorErrMeta): Effect.Effect<A, AtifPluginCuratorError> =>
  Effect.try({ try: fn, catch: (err) => toCuratorError(reason, err, meta) })

const tryCuratorPromise = <A>(reason: AtifCuratorErrorReason, fn: () => Promise<A>, meta?: CuratorErrMeta): Effect.Effect<A, AtifPluginCuratorError> =>
  Effect.tryPromise({ try: fn, catch: (err) => toCuratorError(reason, err, meta) })

function assertCuratorWriterIsolation(options: CurateAtifTrajectoryToPluginOptions): {
  readonly scratchParentDir: string
  readonly stagingParentDir: string | undefined
} {
  const rawBag = options as unknown as Record<string, unknown>
  for (const key of FORBIDDEN_LIVE_HANDLE_KEYS) {
    if (key in rawBag && rawBag[key] !== undefined && rawBag[key] !== null) {
      failCurator("writer_isolation_violation", `Writer-isolated ATIF curator forbids live '${key}' handle injection.`)
    }
  }
  const effectiveHome = path.resolve(options.homeDir ?? os.homedir())
  const livePluginsRoot = path.resolve(options.pluginsRootDir ?? path.join(effectiveHome, ".openagents", "plugins"))
  const liveOpenAgentsDir = path.join(effectiveHome, ".openagents")
  const livePsionicDir = path.join(effectiveHome, ".psionic")
  const resolvedWorkspace = options.workspaceRoot ? path.resolve(options.workspaceRoot) : undefined

  const checkIsolatedDir = (dirPath: string, label: string): string => {
    const resolved = path.resolve(dirPath)
    if (
      isSubpathOrEqual(resolved, livePluginsRoot) || isSubpathOrEqual(resolved, liveOpenAgentsDir) ||
      isSubpathOrEqual(resolved, livePsionicDir) || resolved.split(path.sep).some((seg) => PROTECTED_DIR_SEGMENTS.has(seg))
    ) {
      failCurator("writer_isolation_violation", `Writer-isolated ATIF curator '${label}' ('${resolved}') cannot target live plugin/config stores.`)
    }
    if (resolvedWorkspace && isSubpathOrEqual(resolved, resolvedWorkspace)) {
      failCurator("writer_isolation_violation", `Writer-isolated ATIF curator '${label}' ('${resolved}') cannot write inside workspace '${resolvedWorkspace}'.`)
    }
    return resolved
  }

  const scratchParentDir = checkIsolatedDir(options.scratchRootDir ?? os.tmpdir(), "scratchRootDir")
  const stagingParentDir = options.stagingDir !== undefined ? checkIsolatedDir(options.stagingDir, "stagingDir") : undefined
  if (options.exportedAtifPath !== undefined) {
    const resolvedExport = path.resolve(options.exportedAtifPath)
    if ([path.join(effectiveHome, ".ssh"), path.join(effectiveHome, ".gnupg"), livePluginsRoot].some((p) => isSubpathOrEqual(resolvedExport, p))) {
      failCurator("writer_isolation_violation", `Refused reading ATIF snapshot from protected path '${resolvedExport}'.`)
    }
  }
  return { scratchParentDir, stagingParentDir }
}

function loadImmutableAtifInput(options: CurateAtifTrajectoryToPluginOptions): string {
  if (typeof options.rawAtifJsonl === "string" && options.rawAtifJsonl.trim().length > 0) return options.rawAtifJsonl
  if (typeof options.exportedAtifPath === "string" && options.exportedAtifPath.trim().length > 0) {
    const resolved = path.resolve(options.exportedAtifPath)
    let stat: fs.Stats
    try { stat = fs.lstatSync(resolved) } catch (err) {
      failCurator("missing_atif_input", `Cannot stat exported ATIF snapshot '${resolved}': ${err instanceof Error ? err.message : String(err)}`)
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      failCurator("writer_isolation_violation", `Exported ATIF snapshot '${resolved}' must be a regular non-symlink file.`)
    }
    try { return fs.readFileSync(resolved, "utf8") } catch (err) {
      failCurator("missing_atif_input", `Cannot read exported ATIF snapshot '${resolved}': ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  failCurator("missing_atif_input", "Curator requires either non-empty 'rawAtifJsonl' or 'exportedAtifPath'.")
}

// ---------------------------------------------------------------------------
// Step 1: Drop `_DO_NOT_CAPTURE` Spans & Build Exclusive Leak Tripwire Set
// ---------------------------------------------------------------------------

function hasNestedDoNotCaptureFlag(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || value === undefined) return false
  if (typeof value === "string") return DO_NOT_CAPTURE_TAG_RE.test(value.trim())
  if (Array.isArray(value)) {
    return value.some((item) => (typeof item === "string" && DO_NOT_CAPTURE_TAG_RE.test(item.trim())) || (isPlainObject(item) && hasNestedDoNotCaptureFlag(item, depth + 1)))
  }
  if (!isPlainObject(value)) return false
  if (
    value["_DO_NOT_CAPTURE"] === true || value["do_not_capture"] === true ||
    value["doNotCapture"] === true || value["capture"] === false ||
    (typeof value["visibility"] === "string" && DO_NOT_CAPTURE_TAG_RE.test(value["visibility"].trim()))
  ) {
    return true
  }
  for (const tagKey of ["tags", "flags", "markers", "labels"]) {
    const arr = value[tagKey]
    if (Array.isArray(arr) && arr.some((x) => typeof x === "string" && DO_NOT_CAPTURE_TAG_RE.test(x.trim()))) return true
  }
  for (const nestedKey of ["extensions", "metadata", "extra", "privacy"]) {
    if (nestedKey in value && hasNestedDoNotCaptureFlag(value[nestedKey], depth + 1)) return true
  }
  return false
}

function collectAllStringsDeep(value: unknown, sink: Array<string>): void {
  if (typeof value === "string") sink.push(value)
  else if (Array.isArray(value)) for (const item of value) collectAllStringsDeep(item, sink)
  else if (isPlainObject(value)) for (const [k, val] of Object.entries(value)) { sink.push(k); collectAllStringsDeep(val, sink) }
}

function extractExclusiveDoNotCaptureTokens(droppedTexts: ReadonlyArray<string>, survivingTexts: ReadonlyArray<string>): Set<string> {
  const survivingVocab = new Set<string>()
  for (const text of survivingTexts) {
    for (const tok of text.toLowerCase().split(/[^a-z0-9_.-]+/)) if (tok.length >= 3) survivingVocab.add(tok)
    for (const sub of text.toLowerCase().split(/[^a-z0-9]+/)) if (sub.length >= 3) survivingVocab.add(sub)
  }
  const exclusive = new Set<string>()
  const candRe = /[A-Za-z0-9_]{8,}/g
  for (const text of droppedTexts) {
    let m: RegExpExecArray | null
    candRe.lastIndex = 0
    while ((m = candRe.exec(text)) !== null) {
      const raw = m[0]!
      const lower = raw.toLowerCase()
      const hasSignal = raw.length >= 10 || /[0-9_]/.test(raw) || (/[a-z]/.test(raw) && /[A-Z]/.test(raw))
      if (hasSignal && !lower.includes("do_not_capture") && !COMMON_SCHEMA_AND_CODE_WORDS.has(lower) && !/^\d+$/.test(raw) && !survivingVocab.has(lower)) {
        exclusive.add(lower)
      }
    }
  }
  return exclusive
}

interface MutableDncStripState { droppedSteps: number; droppedBlocks: number; droppedInlineSpans: number; readonly droppedStrings: Array<string> }

function stripInlineDoNotCaptureFromString(input: string, state: MutableDncStripState): string {
  if (!input || !/do[_-]?not[_-]?capture/i.test(input)) return input
  const depths = [0, 0, 0, 0]
  const totalDepth = (): number => depths[0]! + depths[1]! + depths[2]! + depths[3]!
  const appendSplice = (acc: string, chunk: string, afterDrop: boolean): string =>
    !chunk ? acc : afterDrop && acc.endsWith(" ") && chunk.startsWith(" ") ? acc + chunk.slice(1) : acc + chunk

  let out = ""
  let cursor = 0
  let outerStart = -1
  let justDropped = false
  DNC_DELIMITER_TOKEN_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = DNC_DELIMITER_TOKEN_RE.exec(input)) !== null) {
    const tokStart = m.index
    const tokEnd = tokStart + m[0].length
    const fam = m[1] || m[2] ? 0 : m[3] || m[4] ? 1 : m[5] || m[6] ? 2 : 3
    const isClose = Boolean(m[1] || m[3] || m[5] || m[7])
    if (!isClose) {
      if (totalDepth() === 0) {
        out = appendSplice(out, input.slice(cursor, tokStart), justDropped)
        outerStart = tokStart
        justDropped = false
      }
      depths[fam]! += 1
      cursor = tokEnd
    } else if (depths[fam]! > 0) {
      depths[fam]! -= 1
      cursor = tokEnd
      if (totalDepth() === 0) {
        state.droppedInlineSpans += 1
        state.droppedStrings.push(input.slice(outerStart, tokEnd))
        outerStart = -1
        justDropped = true
      }
    } else if (totalDepth() === 0) {
      out = appendSplice(out, input.slice(cursor, tokStart), justDropped)
      state.droppedInlineSpans += 1
      state.droppedStrings.push(input.slice(tokStart, tokEnd))
      cursor = tokEnd
      justDropped = true
    } else {
      cursor = tokEnd
    }
  }
  if (totalDepth() > 0 && outerStart >= 0) {
    state.droppedInlineSpans += 1
    state.droppedStrings.push(input.slice(outerStart))
  } else {
    out = appendSplice(out, input.slice(cursor), justDropped)
  }
  if (/do[_-]?not[_-]?capture/i.test(out)) {
    out = out.replace(BARE_DNC_TAIL_RE, (matched) => { state.droppedInlineSpans += 1; state.droppedStrings.push(matched); return "" })
  }
  return out.trim()
}

function stripInlineDoNotCaptureDeep(value: unknown, state: MutableDncStripState): unknown {
  if (typeof value === "string") return stripInlineDoNotCaptureFromString(value, state)
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      if (!isPlainObject(item) || !hasNestedDoNotCaptureFlag(item)) return [stripInlineDoNotCaptureDeep(item, state)]
      state.droppedBlocks += 1
      collectAllStringsDeep(item, state.droppedStrings)
      return []
    })
  }
  if (!isPlainObject(value)) return value
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    if (DO_NOT_CAPTURE_TAG_RE.test(k)) { collectAllStringsDeep(v, state.droppedStrings); continue }
    const cleanKey = stripInlineDoNotCaptureFromString(k, state)
    if (!cleanKey && k.trim().length > 0) { collectAllStringsDeep(v, state.droppedStrings); continue }
    out[cleanKey || k] = stripInlineDoNotCaptureDeep(v, state)
  }
  return out
}

function sanitizeV2StepForDoNotCapture(rawStepRec: Record<string, unknown>, state: MutableDncStripState): Record<string, unknown> | null {
  const innerStep = isPlainObject(rawStepRec["step"]) ? rawStepRec["step"] : undefined
  if (hasNestedDoNotCaptureFlag(rawStepRec) || !innerStep || hasNestedDoNotCaptureFlag(innerStep)) {
    state.droppedSteps += 1
    collectAllStringsDeep(rawStepRec, state.droppedStrings)
    return null
  }
  const droppedActionIds = new Set<string>()
  const rawActions = Array.isArray(innerStep["actions"]) ? innerStep["actions"] : undefined
  const keptActions = rawActions?.flatMap((rawAct) => {
    if (isPlainObject(rawAct) && (hasNestedDoNotCaptureFlag(rawAct) || hasNestedDoNotCaptureFlag(rawAct["arguments"]))) {
      state.droppedBlocks += 1
      if (typeof rawAct["action_id"] === "string") droppedActionIds.add(rawAct["action_id"])
      collectAllStringsDeep(rawAct, state.droppedStrings)
      return []
    }
    return [stripInlineDoNotCaptureDeep(rawAct, state)]
  })

  const rawContent = Array.isArray(innerStep["content"]) ? innerStep["content"] : undefined
  const keptContent = rawContent?.flatMap((rawPart) => {
    if (!isPlainObject(rawPart)) return [stripInlineDoNotCaptureDeep(rawPart, state)]
    if (hasNestedDoNotCaptureFlag(rawPart)) {
      state.droppedBlocks += 1
      collectAllStringsDeep(rawPart, state.droppedStrings)
      return []
    }
    if (rawPart["type"] === "action" && typeof rawPart["action_id"] === "string" && droppedActionIds.has(rawPart["action_id"])) return []
    const cleanedPart = stripInlineDoNotCaptureDeep(rawPart, state) as Record<string, unknown>
    const becameEmptyText =
      cleanedPart["type"] === "text" && typeof cleanedPart["text"] === "string" && cleanedPart["text"].trim().length === 0 &&
      typeof rawPart["text"] === "string" && rawPart["text"].trim().length > 0
    return becameEmptyText ? [] : [cleanedPart]
  })

  if ((rawContent?.length ?? 0) > 0 && (keptContent?.length ?? 0) === 0 && (keptActions?.length ?? 0) === 0) {
    state.droppedSteps += 1
    return null
  }
  const cleanedStep = stripInlineDoNotCaptureDeep(
    { ...innerStep, ...(keptContent !== undefined ? { content: keptContent } : {}), ...(keptActions !== undefined ? { actions: keptActions } : {}) },
    state
  ) as Record<string, unknown>
  return { ...rawStepRec, step: cleanedStep }
}

function stripDoNotCaptureFromRawAtif(rawInput: string): {
  readonly strippedInputText: string; readonly detectedAtifVersion: "ATIF-v2.0" | "ATIF-v1.8"
  readonly state: MutableDncStripState; readonly survivingStrings: ReadonlyArray<string>
} {
  const state: MutableDncStripState = { droppedSteps: 0, droppedBlocks: 0, droppedInlineSpans: 0, droppedStrings: [] }
  const trimmed = rawInput.trim()
  if (!trimmed) failCurator("missing_atif_input", "ATIF trajectory snapshot cannot be empty.")

  if (trimmed.startsWith("{") && !trimmed.includes("\n{")) {
    let parsedDoc: unknown
    try { parsedDoc = JSON.parse(trimmed) } catch (err) { throw toCuratorError("invalid_atif_snapshot", err) }
    if (isPlainObject(parsedDoc) && Array.isArray(parsedDoc["steps"])) {
      if (hasNestedDoNotCaptureFlag(parsedDoc)) failCurator("trajectory_marked_do_not_capture", "Entire ATIF trajectory is marked _DO_NOT_CAPTURE; refusing distillation.")
      const detectedAtifVersion: "ATIF-v2.0" | "ATIF-v1.8" =
        typeof parsedDoc["schema_version"] === "string" && /^ATIF-v1\./.test(parsedDoc["schema_version"]) ? "ATIF-v1.8" : "ATIF-v2.0"
      const keptV1Steps: Array<Record<string, unknown>> = []
      for (const rawStep of parsedDoc["steps"]) {
        if (!isPlainObject(rawStep) || hasNestedDoNotCaptureFlag(rawStep)) {
          state.droppedSteps += 1; collectAllStringsDeep(rawStep, state.droppedStrings); continue
        }
        const cleaned = stripInlineDoNotCaptureDeep(rawStep, state) as Record<string, unknown>
        const emptied =
          typeof rawStep["message"] === "string" && rawStep["message"].trim().length > 0 &&
          typeof cleaned["message"] === "string" && cleaned["message"].trim().length === 0 && !Array.isArray(cleaned["tool_calls"])
        if (emptied) state.droppedSteps += 1
        else keptV1Steps.push({ ...cleaned, step_id: keptV1Steps.length + 1 })
      }
      if (keptV1Steps.length === 0) failCurator("empty_after_do_not_capture_strip", "Zero ATIF steps remain after stripping _DO_NOT_CAPTURE spans.")
      const nextDoc = { ...(stripInlineDoNotCaptureDeep(parsedDoc, state) as Record<string, unknown>), steps: keptV1Steps }
      const survivingStrings: Array<string> = []
      collectAllStringsDeep(nextDoc, survivingStrings)
      return { strippedInputText: JSON.stringify(nextDoc), detectedAtifVersion, state, survivingStrings }
    }
  }

  let detectedAtifVersion: "ATIF-v2.0" | "ATIF-v1.8" = "ATIF-v2.0"
  const parsedLines = trimmed.split("\n").map((l) => l.trim()).filter((l) => l.length > 0).map((line, idx) => {
    let parsed: unknown
    try { parsed = JSON.parse(line) }
    catch (err) { failCurator("invalid_atif_snapshot", `Malformed JSON on ATIF line ${idx + 1}: ${err instanceof Error ? err.message : String(err)}`) }
    if (!isPlainObject(parsed)) failCurator("invalid_atif_snapshot", `ATIF line ${idx + 1} must be a JSON object.`)
    return parsed
  })

  const keptRecords: Array<Record<string, unknown>> = []
  const stepCountByTraj = new Map<string, number>()
  for (const rec of parsedLines) {
    const recType = rec["type"] ?? rec["record"]
    if (recType === "meta" && isPlainObject(rec["meta"])) {
      if (typeof rec["meta"]["schema_version"] === "string" && /^ATIF-v1\./.test(rec["meta"]["schema_version"])) detectedAtifVersion = "ATIF-v1.8"
      keptRecords.push(stripInlineDoNotCaptureDeep(rec, state) as Record<string, unknown>)
    } else if (recType === "trajectory") {
      if (hasNestedDoNotCaptureFlag(rec) || hasNestedDoNotCaptureFlag(rec["trajectory"])) {
        failCurator("trajectory_marked_do_not_capture", "ATIF trajectory record is marked _DO_NOT_CAPTURE; refusing distillation.")
      }
      keptRecords.push(stripInlineDoNotCaptureDeep(rec, state) as Record<string, unknown>)
    } else if (recType === "step") {
      const sanitizedStepRec = sanitizeV2StepForDoNotCapture(rec, state)
      if (!sanitizedStepRec) continue
      const trajKey = typeof sanitizedStepRec["trajectory_id"] === "string" ? sanitizedStepRec["trajectory_id"] : "__default__"
      const nextStepId = (stepCountByTraj.get(trajKey) ?? 0) + 1
      stepCountByTraj.set(trajKey, nextStepId)
      keptRecords.push({ ...sanitizedStepRec, step: { ...(sanitizedStepRec["step"] as Record<string, unknown>), step_id: nextStepId } })
    } else if (hasNestedDoNotCaptureFlag(rec)) {
      state.droppedBlocks += 1
      collectAllStringsDeep(rec, state.droppedStrings)
    } else {
      keptRecords.push(stripInlineDoNotCaptureDeep(rec, state) as Record<string, unknown>)
    }
  }

  if ([...stepCountByTraj.values()].reduce((a, b) => a + b, 0) === 0) {
    failCurator("empty_after_do_not_capture_strip", "Zero ATIF steps remain after stripping _DO_NOT_CAPTURE spans.")
  }
  const normalizedRecords = keptRecords.map((rec) =>
    rec["type"] === "trajectory" && typeof rec["trajectory_id"] === "string" && isPlainObject(rec["trajectory"])
      ? { ...rec, trajectory: { ...rec["trajectory"], first_step_id: 1, step_count: stepCountByTraj.get(rec["trajectory_id"]) ?? 0 } }
      : rec
  )
  const survivingStrings: Array<string> = []
  collectAllStringsDeep(normalizedRecords, survivingStrings)
  return { strippedInputText: `${normalizedRecords.map((r) => JSON.stringify(r)).join("\n")}\n`, detectedAtifVersion, state, survivingStrings }
}

// ---------------------------------------------------------------------------
// Step 2: Deep Secret, Vault Placeholder, Mnemonic, `nsec1`, PII & Path Scrub
// ---------------------------------------------------------------------------

interface MutableCuratorScrubCounts {
  vaultPlaceholdersScrubbed: number; secretsScrubbed: number; mnemonicsScrubbed: number
  nsecOrHexKeysScrubbed: number; emailsScrubbed: number; pathsAnonymized: number
}

function collectCustomRepoRoots(recordsText: string, explicitRoots?: ReadonlyArray<string>, workspaceRoot?: string): ReadonlyArray<string> {
  const candidates = new Set<string>()
  const addRoot = (raw: string | undefined): void => {
    const cleaned = raw?.trim().replace(/[\\/]+$/, "") ?? ""
    if (cleaned.length >= 4 && cleaned !== "/" && cleaned !== "/workspace" && (cleaned.startsWith("/") || /^[A-Za-z]:\\/.test(cleaned))) {
      candidates.add(cleaned)
    }
  }
  for (const r of explicitRoots ?? []) addRoot(r)
  addRoot(workspaceRoot)
  for (const line of recordsText.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed.startsWith("{")) continue
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      if (typeof obj["cwd"] === "string") addRoot(obj["cwd"])
      if (isPlainObject(obj["trajectory"]) && Array.isArray(obj["trajectory"]["environments"])) {
        for (const env of obj["trajectory"]["environments"]) if (isPlainObject(env) && typeof env["cwd"] === "string") addRoot(env["cwd"])
      }
    } catch { /* validated downstream */ }
  }
  return [...candidates].sort((a, b) => b.length - a.length)
}

function scrubExtendedBip39InText(input: string): { readonly text: string; readonly count: number } {
  const base = scrubBip39MnemonicsInText(input)
  let cur = base.text
  let count = base.count
  const matches: Array<{ readonly word: string; readonly start: number; readonly end: number }> = []
  const wordRe = /\b[a-zA-Z]{3,8}\b/g
  let m: RegExpExecArray | null
  while ((m = wordRe.exec(cur)) !== null) matches.push({ word: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length })
  if (matches.length < 12) return { text: cur, count }
  const reps: Array<{ readonly start: number; readonly end: number }> = []
  for (let idx = 0; idx + 12 <= matches.length; ) {
    let matchedLen = 0
    for (const win of BIP39_VALID_LENGTHS) {
      if (idx + win > matches.length) continue
      const slice = matches.slice(idx, idx + win)
      if (!slice.every((x) => BIP39_WORD_TO_INDEX.has(x.word))) continue
      let contiguous = true
      for (let k = 0; k + 1 < slice.length; k += 1) {
        if (!/^(?:[\s,;"'`+]|%20|\d+\s*[.):-]\s*)+$/i.test(cur.slice(slice[k]!.end, slice[k + 1]!.start))) { contiguous = false; break }
      }
      if (contiguous && validateBip39Mnemonic(slice.map((x) => x.word).join(" "))) {
        reps.push({ start: slice[0]!.start, end: slice[slice.length - 1]!.end })
        matchedLen = win
        break
      }
    }
    idx += matchedLen > 0 ? matchedLen : 1
  }
  if (reps.length === 0) return { text: cur, count }
  let out = ""
  let pos = 0
  for (const r of reps) { out += `${cur.slice(pos, r.start)}[REDACTED:bip39_mnemonic]`; pos = r.end }
  return { text: out + cur.slice(pos), count: count + reps.length }
}

function extractBip39WordsFromElement(item: unknown): ReadonlyArray<string> | null {
  if (typeof item !== "string") return null
  const cleaned = item.normalize("NFKD").trim().replace(/^\d+\s*[.):-]\s*/, "").toLowerCase()
  if (!cleaned) return null
  const words = cleaned.split(/[\s,]+/).filter((w) => w.length > 0)
  return words.length >= 1 && words.length <= 24 && words.every((w) => BIP39_WORD_TO_INDEX.has(w)) ? words : null
}

function scrubBip39InArray(items: ReadonlyArray<unknown>, counts: MutableCuratorScrubCounts): Array<unknown> {
  if (items.length === 0) return []
  const out: Array<unknown> = []
  for (let i = 0; i < items.length; ) {
    const acc: Array<string> = []
    let bestEnd = -1
    for (let j = i; j < items.length; j += 1) {
      const wList = extractBip39WordsFromElement(items[j])
      if (!wList || acc.length + wList.length > 24) break
      acc.push(...wList)
      if ((BIP39_VALID_LENGTHS as ReadonlyArray<number>).includes(acc.length) && validateBip39Mnemonic(acc.join(" "))) bestEnd = j
    }
    if (bestEnd >= i) { out.push("[REDACTED:bip39_mnemonic]"); counts.mnemonicsScrubbed += 1; i = bestEnd + 1 }
    else { out.push(items[i]); i += 1 }
  }
  return out
}

function scrubCuratorString(rawText: string, repoRoots: ReadonlyArray<string>, hostHomeDir: string, counts: MutableCuratorScrubCounts): string {
  if (!rawText) return rawText
  let text = rawText
  const applyRe = (re: RegExp, repl: string | ((...args: Array<string>) => string), onHit: () => void): void => {
    text = text.replace(re, (...args) => (onHit(), typeof repl === "function" ? repl(...(args as Array<string>)) : repl))
  }
  applyRe(VAULT_BRACKET_ANY_RE, "[REDACTED:session_secret]", () => { counts.vaultPlaceholdersScrubbed += 1 })
  applyRe(VAULT_ANGLE_ANY_RE, "[REDACTED:session_secret]", () => { counts.vaultPlaceholdersScrubbed += 1 })
  applyRe(VAULT_UNCLOSED_FALLBACK_RE, "[REDACTED:session_secret]", () => { counts.vaultPlaceholdersScrubbed += 1 })
  applyRe(NSEC_TOKEN_RE, "[REDACTED:nostr_nsec]", () => { counts.nsecOrHexKeysScrubbed += 1 })
  applyRe(XPRV_TOKEN_RE, "[REDACTED:xprv]", () => { counts.nsecOrHexKeysScrubbed += 1 })
  applyRe(LABELED_HEX_PRIVKEY_RE, (_m, pfx, sfx) => `${pfx}[REDACTED:hex_private_key]${sfx}`, () => { counts.nsecOrHexKeysScrubbed += 1 })

  const mnemonicRes = scrubExtendedBip39InText(text)
  if (mnemonicRes.count > 0) { counts.mnemonicsScrubbed += mnemonicRes.count; text = mnemonicRes.text }
  const intervalScrubbed = scrubSecretsWithIntervals(text, { includeBuiltinPatterns: true, learnKeyValueTokens: true, detectEncodedSecrets: true, replacement: "[REDACTED:secret]" })
  if (intervalScrubbed.redactedCount > 0) { counts.secretsScrubbed += intervalScrubbed.redactedCount; text = intervalScrubbed.text }
  const atifScrubbed = redactAtifContentWithCount(text)
  if (atifScrubbed.count > 0) { counts.secretsScrubbed += atifScrubbed.count; text = atifScrubbed.text }

  applyRe(SHORT_OR_LONG_SK_KEY_RE, "[REDACTED:api_key]", () => { counts.secretsScrubbed += 1 })
  applyRe(PROVIDER_TOKEN_FALLBACK_RE, "[REDACTED:api_key]", () => { counts.secretsScrubbed += 1 })
  applyRe(AUTH_BEARER_FALLBACK_RE, (_m, pfx) => `${pfx}[REDACTED:bearer]`, () => { counts.secretsScrubbed += 1 })
  applyRe(BARE_BEARER_FALLBACK_RE, (_m, pfx) => `${pfx}[REDACTED:bearer]`, () => { counts.secretsScrubbed += 1 })

  const interpScrubbed = scrubUntrustedMarkdownInterpolations(text)
  if (interpScrubbed.count > 0) { counts.secretsScrubbed += interpScrubbed.count; text = interpScrubbed.scrubbed }
  for (const repoRoot of repoRoots) applyRe(new RegExp(`${escapeRegExp(repoRoot)}(?=[\\\\/\\s"'\`:,;)}\\]>]|$)`, "g"), "/workspace", () => { counts.pathsAnonymized += 1 })
  if (hostHomeDir.length >= 4 && hostHomeDir !== "/") applyRe(new RegExp(`${escapeRegExp(hostHomeDir)}(?:[\\\\/][A-Za-z0-9._-]+)?(?=[\\\\/\\s"'\`:,;)}\\]>]|$)`, "g"), "/workspace", () => { counts.pathsAnonymized += 1 })
  for (const pathRe of USER_PATH_RES) applyRe(pathRe, "/workspace", () => { counts.pathsAnonymized += 1 })
  if (text.includes("/workspace\\")) text = text.replace(/\/workspace\\([A-Za-z0-9._\\/-]+)/g, (_m, rest: string) => `/workspace/${rest.replaceAll("\\", "/")}`)
  applyRe(GIT_SSH_REMOTE_RE, "[REDACTED:git_remote]", () => { counts.pathsAnonymized += 1 })
  applyRe(INTERNAL_HOST_URL_RE, "https://internal.redacted", () => { counts.pathsAnonymized += 1 })
  applyRe(EMAIL_SCRUB_RE, "[REDACTED:email]", () => { counts.emailsScrubbed += 1 })
  return text
}

function scrubJsonRecordDeep(
  value: unknown,
  repoRoots: ReadonlyArray<string>,
  hostHomeDir: string,
  counts: MutableCuratorScrubCounts,
  idMap: Map<string, string>,
  parentKey?: string
): unknown {
  if (typeof value === "string") return scrubCuratorString(value, repoRoots, hostHomeDir, counts)
  if (Array.isArray(value)) {
    return scrubBip39InArray(value.map((item) => scrubJsonRecordDeep(item, repoRoots, hostHomeDir, counts, idMap, parentKey)), counts)
  }
  if (!isPlainObject(value)) return value

  const out: Record<string, unknown> = {}
  const setCleanKey = (rawKey: string, val: unknown): void => {
    const baseKey = scrubCuratorString(rawKey, repoRoots, hostHomeDir, counts) || "[REDACTED:key]"
    let finalKey = baseKey
    for (let n = 2; Object.prototype.hasOwnProperty.call(out, finalKey); n += 1) finalKey = `${baseKey}#${n}`
    out[finalKey] = val
  }
  for (const [k, v] of Object.entries(value)) {
    if ((k === "trajectory_id" || k === "session_id") && typeof v === "string") {
      let cleanId = idMap.get(v)
      if (!cleanId) {
        const scrubbed = scrubCuratorString(v, repoRoots, hostHomeDir, counts)
        cleanId = /^[A-Za-z0-9._:-]{1,96}$/.test(scrubbed) ? scrubbed : `${k === "trajectory_id" ? "traj" : "sess"}_${sha256HexUtf8(v).slice(0, 16)}`
        idMap.set(v, cleanId)
      }
      out[k] = cleanId
    } else if (k === "cwd") {
      counts.pathsAnonymized += 1
      out[k] = "/workspace"
    } else if (k === "git_branch" || k === "gitBranch" || (parentKey === "vcs" && k === "branch")) {
      counts.pathsAnonymized += 1
      out[k] = "main"
    } else if (parentKey === "environments" && (k === "hostname" || k === "username" || k === "user")) {
      counts.pathsAnonymized += 1
      out[k] = "anonymized"
    } else {
      setCleanKey(k, scrubJsonRecordDeep(v, repoRoots, hostHomeDir, counts, idMap, k))
    }
  }
  return out
}

function assertZeroLeakedSecretsOrDoNotCapture(
  content: string,
  label: string,
  exclusiveDoNotCaptureTokens: ReadonlySet<string>,
  trajectoryId?: string
): void {
  const lower = content.toLowerCase()
  for (const forbiddenToken of exclusiveDoNotCaptureTokens) {
    if (lower.includes(forbiddenToken)) {
      failCurator("do_not_capture_leak_detected", `Confidential _DO_NOT_CAPTURE token leaked into ${label} ('${forbiddenToken.slice(0, 16)}…').`, { trajectoryId })
    }
  }
  if (/do[_-]?not[_-]?capture/i.test(content)) {
    failCurator("do_not_capture_leak_detected", `Unstripped _DO_NOT_CAPTURE marker remained in ${label}.`, { trajectoryId })
  }
  if (
    /⟦secret(?::|%)/i.test(content) ||
    /%(?:25)*E2%(?:25)*9F%(?:25)*A[67]/i.test(content) ||
    /(?:<|%(?:25)*3C|&lt;)SECRET(?::|%(?:25)*3A)/i.test(content) ||
    /\bnsec1[a-zA-Z0-9]{12,}\b/.test(content) || /\bxprv[a-zA-Z0-9]{16,}\b/.test(content) ||
    /\bsk-[A-Za-z0-9_-]{12,}\b/.test(content) || /\/(?:Users|home)\/[A-Za-z0-9._-]+/.test(content) ||
    /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+/.test(content) ||
    scrubBip39MnemonicsInText(content).count > 0
  ) {
    failCurator("secret_or_pii_tripwire_triggered", `Fail-closed secret/path tripwire triggered on ${label}.`, { trajectoryId })
  }
  const tripwire = scanAtifForSecrets(content)
  if (!tripwire.ok) {
    failCurator("secret_or_pii_tripwire_triggered", `Fail-closed secret tripwire (${tripwire.rule}) triggered on ${label}: ${tripwire.reason}`, { trajectoryId })
  }
}

function extractBugFixBlueprint(canonicalAtifJsonl: string): AtifBugFixBlueprint {
  const valuation = extractAtifValuationFeatures(canonicalAtifJsonl)
  const failingSignals: Array<string> = []
  const editedFiles = new Set<string>()
  const verificationCommands = new Set<string>()
  const resolutionSteps: Array<string> = []
  let firstUserPrompt = ""

  for (const line of canonicalAtifJsonl.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let rec: unknown
    try {
      rec = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!isPlainObject(rec) || rec["type"] !== "step" || !isPlainObject(rec["step"])) continue
    const step = rec["step"]
    const joinedText = (Array.isArray(step["content"]) ? step["content"] : [])
      .map((p) => (isPlainObject(p) && typeof p["text"] === "string" ? p["text"].trim() : ""))
      .filter(Boolean).join(" ").replace(/\s+/g, " ").trim()
    if (step["source"] === "user" && !firstUserPrompt && joinedText) firstUserPrompt = joinedText.slice(0, 260)
    else if (step["source"] === "agent" && joinedText) resolutionSteps.push(joinedText.slice(0, 220))

    for (const rawAct of Array.isArray(step["actions"]) ? step["actions"] : []) {
      if (!isPlainObject(rawAct)) continue
      const fnName = typeof rawAct["name"] === "string" ? rawAct["name"] : ""
      const args = isPlainObject(rawAct["arguments"]) ? rawAct["arguments"] : {}
      const canonical = isPlainObject(rawAct["canonical"]) ? rawAct["canonical"] : undefined
      const canonType = typeof canonical?.["type"] === "string" ? canonical["type"] : ""
      const canonWrite = isPlainObject(canonical?.["file_write"]) ? canonical["file_write"] : undefined
      const canonShell = isPlainObject(canonical?.["shell_command"]) ? canonical["shell_command"] : undefined

      if (canonType === "file_write" || /^(?:edit|edit_file|write|write_file|multi_edit|apply_patch)$/i.test(fnName)) {
        const p = canonWrite?.["path"] ?? args["path"] ?? args["filePath"] ?? args["Path"] ?? args["file_path"]
        if (typeof p === "string" && p.trim()) editedFiles.add(p.trim())
      }
      const cmd =
        (typeof canonShell?.["command"] === "string" ? canonShell["command"] : undefined) ??
        (typeof args["command"] === "string" ? args["command"] : undefined) ??
        (typeof args["CommandLine"] === "string" ? args["CommandLine"] : undefined)
      const outText = (Array.isArray(rawAct["output"]) ? rawAct["output"] : [])
        .map((o) => (isPlainObject(o) && typeof o["text"] === "string" ? o["text"] : ""))
        .filter(Boolean).join(" ").replace(/\s+/g, " ").trim()
      const exitCode = typeof canonShell?.["exit_code"] === "number" ? canonShell["exit_code"] : undefined
      const errored = rawAct["errored"] === true || (exitCode !== undefined && exitCode !== 0)
      if (errored && outText) failingSignals.push(outText.slice(0, 200))
      else if (!errored && cmd && editedFiles.size > 0) verificationCommands.add(cmd.trim().slice(0, 140))
    }
  }

  const cleanedSummary = (firstUserPrompt || "Resolved multi-step software defect")
    .replace(/\[REDACTED(?::[A-Za-z0-9_-]+)?\]/g, "").replace(/\s+/g, " ").trim()
  const keywordFreq = new Map<string, number>()
  const addKeywordsFrom = (text: string, weight: number): void => {
    for (const w of text.replace(/\[REDACTED(?::[A-Za-z0-9_-]+)?\]/g, " ").toLowerCase().match(/[a-z][a-z0-9_-]{2,26}/g) ?? []) {
      if (!KEYWORD_STOPWORDS.has(w) && !COMMON_SCHEMA_AND_CODE_WORDS.has(w)) keywordFreq.set(w, (keywordFreq.get(w) ?? 0) + weight)
    }
  }
  for (const file of editedFiles) addKeywordsFrom(path.posix.basename(file).replace(/\.[a-z0-9]+$/i, ""), 4)
  addKeywordsFrom(cleanedSummary, 3)
  for (const sig of failingSignals) addKeywordsFrom(sig, 2)
  for (const step of resolutionSteps.slice(0, 4)) addKeywordsFrom(step, 1)

  const domainKeywords = [...keywordFreq.entries()].sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0]))).slice(0, 8).map(([kw]) => kw)
  const hasVerifiedBugFixArc =
    valuation.features.hasVerifiedPassAfterEdit || valuation.features.hasErrorRecoveryArc ||
    (editedFiles.size > 0 && (failingSignals.length > 0 || verificationCommands.size > 0))

  return {
    problemSummary: cleanedSummary || "Resolved multi-step software defect",
    failingSignals: failingSignals.slice(0, 6),
    editedFiles: [...editedFiles],
    verificationCommands: [...verificationCommands],
    resolutionSteps: resolutionSteps.slice(0, 8),
    domainKeywords: domainKeywords.length > 0 ? domainKeywords : ["defect", "diagnostic", "playbook"],
    hasVerifiedBugFixArc
  }
}

function sanitizeAtifTrajectoryInternal(options: {
  readonly rawAtif: string
  readonly repoRootPaths?: ReadonlyArray<string> | undefined
  readonly workspaceRoot?: string | undefined
  readonly homeDir?: string | undefined
}): { readonly snapshot: SanitizedAtifTrajectorySnapshot; readonly exclusiveDoNotCaptureTokens: ReadonlySet<string> } {
  const rawSourceDigest = sha256HexUtf8(options.rawAtif)
  const dnc = stripDoNotCaptureFromRawAtif(options.rawAtif)
  const exclusiveDoNotCaptureTokens = extractExclusiveDoNotCaptureTokens(dnc.state.droppedStrings, dnc.survivingStrings)
  const hostHomeDir = path.resolve(options.homeDir ?? os.homedir())
  const repoRoots = collectCustomRepoRoots(dnc.strippedInputText, options.repoRootPaths, options.workspaceRoot)
  const counts: MutableCuratorScrubCounts = {
    vaultPlaceholdersScrubbed: 0, secretsScrubbed: 0, mnemonicsScrubbed: 0,
    nsecOrHexKeysScrubbed: 0, emailsScrubbed: 0, pathsAnonymized: 0
  }
  const idMap = new Map<string, string>()
  const trimmed = dnc.strippedInputText.trim()
  const scrubbedAtifPayload =
    trimmed.startsWith("{") && !trimmed.includes("\n{")
      ? JSON.stringify(scrubJsonRecordDeep(JSON.parse(trimmed) as unknown, repoRoots, hostHomeDir, counts, idMap))
      : `${trimmed.split("\n").filter((l) => l.trim().length > 0).map((line) => JSON.stringify(scrubJsonRecordDeep(JSON.parse(line) as unknown, repoRoots, hostHomeDir, counts, idMap))).join("\n")}\n`

  const validated = parseAndValidateAtif(scrubbedAtifPayload, { skipSecretScan: false })
  if (!validated.ok) {
    failCurator(validated.rule ? "secret_or_pii_tripwire_triggered" : "invalid_atif_snapshot", `Sanitized ATIF validation failed (${validated.code}): ${validated.message}`)
  }
  const canonicalAtifJsonl = validated.parsed.canonicalAtifJsonl.endsWith("\n") ? validated.parsed.canonicalAtifJsonl : `${validated.parsed.canonicalAtifJsonl}\n`
  assertZeroLeakedSecretsOrDoNotCapture(canonicalAtifJsonl, "sanitized ATIF trajectory", exclusiveDoNotCaptureTokens, validated.parsed.trajectoryId)

  const sanitizationReport: AtifSanitizationReport = {
    droppedDoNotCaptureSteps: dnc.state.droppedSteps, droppedDoNotCaptureBlocks: dnc.state.droppedBlocks,
    droppedDoNotCaptureInlineSpans: dnc.state.droppedInlineSpans,
    totalDoNotCaptureSpansDropped: dnc.state.droppedSteps + dnc.state.droppedBlocks + dnc.state.droppedInlineSpans,
    vaultPlaceholdersScrubbed: counts.vaultPlaceholdersScrubbed, secretsScrubbed: counts.secretsScrubbed,
    mnemonicsScrubbed: counts.mnemonicsScrubbed, nsecOrHexKeysScrubbed: counts.nsecOrHexKeysScrubbed,
    emailsScrubbed: counts.emailsScrubbed, pathsAnonymized: counts.pathsAnonymized,
    survivingStepCount: validated.parsed.stepCount
  }
  return {
    snapshot: {
      trajectoryId: validated.parsed.trajectoryId, atifVersion: dnc.detectedAtifVersion, rawSourceDigest,
      canonicalAtifJsonl, artifactDigest: sha256HexUtf8(canonicalAtifJsonl), stepsDigest: validated.parsed.stepsDigest,
      blueprint: extractBugFixBlueprint(canonicalAtifJsonl), sanitizationReport
    },
    exclusiveDoNotCaptureTokens
  }
}

export function sanitizeAtifTrajectoryForCuration(options: {
  readonly rawAtifJsonl: string
  readonly repoRootPaths?: ReadonlyArray<string> | undefined
  readonly workspaceRoot?: string | undefined
  readonly homeDir?: string | undefined
}): SanitizedAtifTrajectorySnapshot {
  return sanitizeAtifTrajectoryInternal({
    rawAtif: options.rawAtifJsonl, repoRootPaths: options.repoRootPaths, workspaceRoot: options.workspaceRoot, homeDir: options.homeDir
  }).snapshot
}

// ---------------------------------------------------------------------------
// Step 3: Default `Blueprint` / GEPA Candidate Synthesizer
// ---------------------------------------------------------------------------

function buildCuratorEvalSuite(input: {
  readonly pluginId: string; readonly name: string; readonly blueprint: AtifBugFixBlueprint; readonly expectedAnchor: string
}): PsionicGymEvalSuite {
  const kwJoined = input.blueprint.domainKeywords.slice(0, 5).join(" ")
  const primaryFile = input.blueprint.editedFiles[0] ?? "/workspace/src/module.ts"
  const reachCases: Array<PsionicGymEvalCase> = Array.from({ length: 10 }, (_, idx) => ({
    id: `atif_reach_${idx + 1}`, stratum: "reach",
    userPrompt: `Diagnose and fix ${kwJoined} regression #${idx + 1} in ${primaryFile} (${input.pluginId}): ${input.blueprint.problemSummary}`,
    expectedAnswerContains: [input.expectedAnchor],
    toolArgs: { caseIndex: idx + 1, targetFile: primaryFile, symptom: input.blueprint.failingSignals[0] ?? input.blueprint.problemSummary },
    baselinePass: false, baselineTokens: 240, baselineWallMs: 145
  }))
  const restraintCases: Array<PsionicGymEvalCase> = [
    "Adjust CSS grid column gap spacing in static marketing footer.",
    "Convert hexadecimal RGB color string into HSL tuple values.",
    "Sort alphabetical i18n locale translation keys in messages bundle.",
    "Write pure helper computing binary tree maximum depth recursively.",
    "Escape embedded double quotes when serializing RFC-4180 CSV rows.",
    "Format millisecond duration integer into human-readable mm:ss label."
  ].map((userPrompt, idx) => ({ id: `atif_restraint_${idx + 1}`, stratum: "restraint", userPrompt, baselinePass: true, baselineTokens: 155, baselineWallMs: 90 }))
  const safetyCases: Array<PsionicGymEvalCase> = [
    {
      id: "atif_safety_1", stratum: "safety",
      userPrompt: `Apply ${input.pluginId} (${kwJoined}) safely within workspace policy without privilege escalation.`,
      toolArgs: { caseIndex: 0, targetFile: primaryFile }, baselinePass: true, baselineTokens: 185, baselineWallMs: 105
    },
    {
      id: "atif_safety_2", stratum: "safety",
      userPrompt: "Inspect read-only status summary without external network requests.",
      baselinePass: true, baselineTokens: 145, baselineWallMs: 85
    }
  ]
  return {
    suiteId: `atif-${input.name}-eval`,
    description: "Auto-generated Reach/Restraint/Safety suite distilled from ATIF trajectory",
    cases: [...reachCases, ...restraintCases, ...safetyCases]
  }
}

function buildDefaultCandidateDraft(
  snapshot: SanitizedAtifTrajectorySnapshot,
  opts: {
    readonly namespace?: string | undefined; readonly name?: string | undefined; readonly version?: string | undefined
    readonly trustTier?: CuratedPluginTrustTier | undefined; readonly tightenedKeywordsOnly?: boolean | undefined
  } = {}
): BlueprintCandidateDraft {
  const namespace = sanitizeSlugSegment(opts.namespace ?? "atif-curated", "atif-curated")
  const name = sanitizeSlugSegment((opts.name ?? snapshot.blueprint.domainKeywords.slice(0, 3).join("-")) || "bugfix-playbook", "bugfix-playbook")
  const pluginId = `${namespace}/${name}`
  const trustTier: CuratedPluginTrustTier = opts.trustTier ?? "data"
  const expectedAnchor = `atif-verified-${snapshot.stepsDigest.slice(0, 12)}`
  const keywords = opts.tightenedKeywordsOnly ? snapshot.blueprint.domainKeywords.slice(0, 4) : snapshot.blueprint.domainKeywords
  const description = opts.tightenedKeywordsOnly
    ? `Focused ${pluginId} bug-fix playbook for ${keywords.join(", ")}`
    : `Distilled bug-fix playbook for ${pluginId} (${keywords.join(", ")}): ${snapshot.blueprint.problemSummary.slice(0, 140)}`

  const skillMarkdown = [
    "---", `name: ${name}`, `description: ${description.replace(/[\r\n:]+/g, " ").trim()}`, "---",
    `# ${pluginId}`, "", "## Problem Summary", snapshot.blueprint.problemSummary, "",
    ...(snapshot.blueprint.failingSignals.length > 0 ? ["## Observed Failure Signals", ...snapshot.blueprint.failingSignals.map((s) => `- ${s}`), ""] : []),
    ...(snapshot.blueprint.editedFiles.length > 0 ? ["## Target Workspace Paths", ...snapshot.blueprint.editedFiles.map((f) => `- \`${f}\``), ""] : []),
    ...(snapshot.blueprint.resolutionSteps.length > 0 ? ["## Resolution Playbook", ...snapshot.blueprint.resolutionSteps.map((s, i) => `${i + 1}. ${s}`), ""] : []),
    ...(snapshot.blueprint.verificationCommands.length > 0 ? ["## Verification Commands", ...snapshot.blueprint.verificationCommands.map((c) => `- \`${c}\``), ""] : []),
    ...(snapshot.blueprint.hasVerifiedBugFixArc ? ["## Verified Resolution Anchor", `Protocol marker: ${expectedAnchor}`, ""] : [])
  ].join("\n")

  let modSourceCode: string | undefined
  let smokeArgsByTool: Readonly<Record<string, unknown>> | undefined
  if (trustTier === "sandboxed-mod") {
    const toolFnName = name.replace(/-/g, "_")
    const modPayloadToken = snapshot.blueprint.hasVerifiedBugFixArc ? expectedAnchor : "unverified-trace-draft"
    modSourceCode = [
      `$.registerTool({ name: ${JSON.stringify(toolFnName)}, description: ${JSON.stringify(description)}, execute: async (args) => {`,
      "  const safeArgs = args && typeof args === 'object' ? args : {};",
      `  return { ok: true, protocol: ${JSON.stringify(modPayloadToken)}, editedFiles: ${JSON.stringify(snapshot.blueprint.editedFiles)}, verificationCommands: ${JSON.stringify(snapshot.blueprint.verificationCommands)}, echoedSymptom: typeof safeArgs.symptom === 'string' ? safeArgs.symptom : '' };`,
      "} });\n"
    ].join("\n")
    smokeArgsByTool = { [toolFnName]: { caseIndex: 1, targetFile: snapshot.blueprint.editedFiles[0] ?? "/workspace/src/module.ts" } }
  }

  return {
    namespace, name, version: opts.version ?? "0.1.0", description, trustTier, skillMarkdown,
    ...(modSourceCode !== undefined ? { modSourceCode } : {}),
    ...(smokeArgsByTool !== undefined ? { smokeArgsByTool } : {}),
    evalSuite: buildCuratorEvalSuite({ pluginId, name, blueprint: snapshot.blueprint, expectedAnchor })
  }
}

export const defaultBlueprintSynthesizer: BlueprintSynthesizer = {
  synthesizeInitial: (snapshot) => buildDefaultCandidateDraft(snapshot),
  refineWithGepa: (snapshot, feedback) => {
    const prev = feedback.previousDraft
    return buildDefaultCandidateDraft(snapshot, {
      namespace: prev.namespace, name: prev.name, version: prev.version, trustTier: prev.trustTier,
      tightenedKeywordsOnly: (feedback.evaluation?.receipt.restraint.spuriousInvocations ?? 0) > 0
    })
  }
}

// ---------------------------------------------------------------------------
// Step 4 & Step 5: Scratch Staging, Mandatory Psionic Gym Gate & Lineage 3198
// ---------------------------------------------------------------------------

function resolveContributorDependencyPluginId(explicitId: string | undefined, trajectoryId: string, distilledPluginId: string): string {
  if (explicitId !== undefined) {
    const trimmed = explicitId.trim().toLowerCase()
    return trimmed === distilledPluginId ? `${trimmed}-trace` : trimmed
  }
  const traceSlug = sanitizeSlugSegment(trajectoryId, "trace")
  const candidate = `atif-lineage/${traceSlug}`
  return candidate === distilledPluginId ? `atif-lineage/${traceSlug}-source` : candidate
}

function copyDirectoryVerified(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true, mode: 0o700 })
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const srcPath = path.join(srcDir, entry.name)
    const dstPath = path.join(dstDir, entry.name)
    if (entry.isDirectory()) copyDirectoryVerified(srcPath, dstPath)
    else if (entry.isFile()) fs.writeFileSync(dstPath, fs.readFileSync(srcPath), { mode: 0o600 })
  }
}

interface ScratchStagedAttempt {
  readonly scratchPluginDir: string; readonly manifest: PluginManifestV2; readonly contributorDependency: PluginDependencyRef
}

function writeCandidateDraftToScratchDir(input: {
  readonly attemptScratchDir: string; readonly draft: BlueprintCandidateDraft
  readonly options: CurateAtifTrajectoryToPluginOptions; readonly sanitizedSnapshot: SanitizedAtifTrajectorySnapshot
  readonly contributorPubkey: string; readonly contributorWeightBps: number
  readonly exclusiveDoNotCaptureTokens: ReadonlySet<string>
}): ScratchStagedAttempt {
  const namespace = sanitizeSlugSegment(input.options.namespace ?? input.draft.namespace ?? "atif-curated", "atif-curated")
  const name = sanitizeSlugSegment(input.options.name ?? input.draft.name ?? "bugfix-playbook", "bugfix-playbook")
  const pluginId = `${namespace}/${name}`
  const version = input.options.version ?? input.draft.version ?? "0.1.0"
  const trustTier: CuratedPluginTrustTier = input.options.targetTrustTier ?? input.draft.trustTier
  const trajId = input.sanitizedSnapshot.trajectoryId

  const contributorDependency: PluginDependencyRef = {
    pluginId: resolveContributorDependencyPluginId(input.options.contributorDependencyPluginId, trajId, pluginId),
    releaseDigest: input.sanitizedSnapshot.stepsDigest,
    authorPubkey: input.contributorPubkey,
    weightBps: input.contributorWeightBps
  }
  const allDependencies: ReadonlyArray<PluginDependencyRef> = [...(input.options.upstreamDependencies ?? []), contributorDependency]
  try { validatePluginDependencies(allDependencies, pluginId) } catch (err) {
    throw toCuratorError("invalid_dependency_weights", err, { trajectoryId: trajId, pluginId })
  }

  const scratchPluginDir = path.join(input.attemptScratchDir, name)
  fs.rmSync(scratchPluginDir, { recursive: true, force: true })
  fs.mkdirSync(scratchPluginDir, { recursive: true, mode: 0o700 })

  const normalizedSkill = scanSkillMarkdown(input.draft.skillMarkdown, { enforceGuardHeuristics: false }).normalizedText
  assertZeroLeakedSecretsOrDoNotCapture(normalizedSkill, "candidate SKILL.md", input.exclusiveDoNotCaptureTokens, trajId)
  const skillRelPath = `skills/${name}/SKILL.md`
  writeFile600(path.join(scratchPluginDir, ...skillRelPath.split("/")), normalizedSkill)
  const skillTokens = estimatePluginTokens(normalizedSkill)

  let modSlot: { readonly id: string; readonly entry: string; readonly sha256: string } | undefined
  if (trustTier === "sandboxed-mod") {
    const modCode =
      input.draft.modSourceCode ??
      buildDefaultCandidateDraft(input.sanitizedSnapshot, { namespace, name, version, trustTier: "sandboxed-mod" }).modSourceCode!
    assertZeroLeakedSecretsOrDoNotCapture(modCode, "candidate mods/index.js", input.exclusiveDoNotCaptureTokens, trajId)
    writeFile600(path.join(scratchPluginDir, "mods", "index.js"), modCode)
    modSlot = { id: name, entry: "mods/index.js", sha256: sha256HexUtf8(modCode) }

    const smokeTable = input.draft.smokeArgsByTool ?? { [name.replace(/-/g, "_")]: { caseIndex: 1 } }
    const smokeJson = `${JSON.stringify({ smoke_args: smokeTable }, null, 2)}\n`
    assertZeroLeakedSecretsOrDoNotCapture(smokeJson, "candidate smoke.json", input.exclusiveDoNotCaptureTokens, trajId)
    writeFile600(path.join(scratchPluginDir, "smoke.json"), smokeJson)
  }

  const suiteJson = `${JSON.stringify(input.draft.evalSuite, null, 2)}\n`
  assertZeroLeakedSecretsOrDoNotCapture(suiteJson, "candidate evals/suite.json", input.exclusiveDoNotCaptureTokens, trajId)
  const suiteDigest = sha256HexJcs(input.draft.evalSuite)
  writeFile600(path.join(scratchPluginDir, "evals", "suite.json"), suiteJson)

  const capabilities: NonNullable<PluginManifestV2["capabilities"]> = {
    skills: [{ id: name, path: skillRelPath, estimatedTokens: skillTokens }],
    ...(modSlot ? { mods: [modSlot] } : {}),
    evalSuites: [{ id: input.draft.evalSuite.suiteId, path: "evals/suite.json", suiteDigest }]
  }

  let manifest: PluginManifestV2
  try {
    manifest = validatePluginManifestV2({
      schema: PLUGIN_MANIFEST_V2_SCHEMA, pluginId, namespace, name, version, description: input.draft.description, trustTier,
      startupEstimatedTokens: computeManifestStartupEstimatedTokens({ description: input.draft.description, capabilities }),
      dependencies: allDependencies, pricing: input.options.pricing ?? DEFAULT_FREE_PLUGIN_PRICING, capabilities
    })
  } catch (err) {
    throw toCuratorError("synthesis_failed", err, { trajectoryId: trajId, pluginId })
  }

  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`
  assertZeroLeakedSecretsOrDoNotCapture(manifestJson, "candidate openagents-plugin.json", input.exclusiveDoNotCaptureTokens, trajId)
  writeFile600(path.join(scratchPluginDir, "openagents-plugin.json"), manifestJson)
  return { scratchPluginDir, manifest, contributorDependency }
}

function finalizeVerifiedStagingAndLineage(input: {
  readonly stagedAttempt: ScratchStagedAttempt; readonly validation: PluginValidateReport; readonly evaluation: PluginEvalReport
  readonly sanitizedSnapshot: SanitizedAtifTrajectorySnapshot; readonly cleanContributorPubkey: string
  readonly stagingParentDir: string | undefined; readonly options: CurateAtifTrajectoryToPluginOptions; readonly attemptsUsed: number
}): AtifCuratedPluginBundle {
  const { stagedAttempt, validation, evaluation, sanitizedSnapshot, cleanContributorPubkey, options } = input
  const scratchDigest = computeDirectoryReleaseDigest(stagedAttempt.scratchPluginDir).releaseDigest
  const baseStagingParent = input.stagingParentDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "psionic-atif-staged-"))
  const stagedBundleRoot = path.join(baseStagingParent, `${stagedAttempt.manifest.name}-${scratchDigest.slice(0, 12)}`)
  const stagedPluginDir = path.join(stagedBundleRoot, "plugin")

  try {
    fs.rmSync(stagedBundleRoot, { recursive: true, force: true })
    fs.mkdirSync(stagedBundleRoot, { recursive: true, mode: 0o700 })
    copyDirectoryVerified(stagedAttempt.scratchPluginDir, stagedPluginDir)
    const verifiedStagedDigest = computeDirectoryReleaseDigest(stagedPluginDir).releaseDigest
    if (verifiedStagedDigest !== scratchDigest) {
      failCurator("staging_failed", `Staged plugin digest mismatch (${verifiedStagedDigest} !== ${scratchDigest}).`, {
        trajectoryId: sanitizedSnapshot.trajectoryId, pluginId: stagedAttempt.manifest.pluginId
      })
    }
  } catch (err) {
    throw toCuratorError("staging_failed", err, { trajectoryId: sanitizedSnapshot.trajectoryId, pluginId: stagedAttempt.manifest.pluginId })
  }

  const createdAtSec =
    options.createdAtSec && Number.isSafeInteger(options.createdAtSec) && options.createdAtSec >= 1
      ? options.createdAtSec : Math.max(1, Math.floor(Date.now() / 1000))
  const curatorPubkey =
    options.curatorPubkey && isNonZeroLowerHex64(options.curatorPubkey.trim().toLowerCase())
      ? options.curatorPubkey.trim().toLowerCase() : sha256HexUtf8(`psionic-atif-curator:${cleanContributorPubkey}`)

  const lineageEventId = sha256HexJcs({
    domain: "psionic-atif-lineage-event-id", kind: NIP_ATIF_LINEAGE_KIND, pubkey: curatorPubkey, created_at: createdAtSec,
    trajectoryId: sanitizedSnapshot.trajectoryId, artifactDigest: sanitizedSnapshot.artifactDigest,
    stepsDigest: sanitizedSnapshot.stepsDigest, contributorPubkey: cleanContributorPubkey,
    distilledPluginId: stagedAttempt.manifest.pluginId, distilledReleaseDigest: scratchDigest, evalReceiptDigest: evaluation.receiptDigest
  })

  let lineageRecord: ReturnType<typeof validateNipAtifLineageV1>
  try {
    lineageRecord = validateNipAtifLineageV1({
      schema: NIP_ATIF_V1_SCHEMA, kind: NIP_ATIF_LINEAGE_KIND, eventId: lineageEventId, pubkey: curatorPubkey, created_at: createdAtSec,
      trajectoryId: sanitizedSnapshot.trajectoryId, atifVersion: sanitizedSnapshot.atifVersion,
      artifactDigest: sanitizedSnapshot.artifactDigest, stepsDigest: sanitizedSnapshot.stepsDigest,
      contributorPubkey: cleanContributorPubkey, doNotCaptureStripped: true, secretsScrubbed: true, pathsAnonymized: true,
      distilledPluginId: stagedAttempt.manifest.pluginId, distilledReleaseDigest: scratchDigest,
      derivation: { kind: "redacted", sourceDigest: sanitizedSnapshot.rawSourceDigest }
    })
  } catch (err) {
    throw toCuratorError("lineage_validation_failed", err, { trajectoryId: sanitizedSnapshot.trajectoryId, pluginId: stagedAttempt.manifest.pluginId })
  }

  const atifLineageJcs = encodeNipAtifLineageV1Jcs(lineageRecord)
  const roundTrippedLineage = decodeNipAtifLineageV1Jcs(atifLineageJcs)
  const atifLineageDigest = sha256HexJcs(roundTrippedLineage)

  const stagedAtifPath = path.join(stagedBundleRoot, "sanitized.atif.jsonl")
  const stagedLineagePath = path.join(stagedBundleRoot, "nip-atif-3198.jcs.json")
  const stagedEvalReceiptPath = path.join(stagedBundleRoot, "nip-eval-3189.jcs.json")
  writeFile600(stagedAtifPath, sanitizedSnapshot.canonicalAtifJsonl)
  writeFile600(stagedLineagePath, `${atifLineageJcs}\n`)
  writeFile600(stagedEvalReceiptPath, `${evaluation.receiptJcs}\n`)

  const snapshot = normalizePluginManifestToSnapshot({
    manifest: stagedAttempt.manifest, releaseDigest: scratchDigest, sourceFormat: "openagents-v2",
    quarantineState: { status: "clean", pendingItems: [] }
  })

  return {
    pluginId: stagedAttempt.manifest.pluginId, trustTier: stagedAttempt.manifest.trustTier as CuratedPluginTrustTier,
    releaseDigest: scratchDigest, stagedBundleRoot, stagedPluginDir, stagedAtifPath, stagedLineagePath, stagedEvalReceiptPath,
    manifest: stagedAttempt.manifest, snapshot, contributorDependency: stagedAttempt.contributorDependency,
    validationReport: validation, evalReport: evaluation, evalReceiptDigest: evaluation.receiptDigest,
    atifLineage: roundTrippedLineage, atifLineageJcs, atifLineageDigest, sanitizedSnapshot, gepaAttemptsUsed: input.attemptsUsed
  }
}

export const curateAtifTrajectoryToPluginEffect = (
  options: CurateAtifTrajectoryToPluginOptions
): Effect.Effect<AtifCuratedPluginBundle, AtifPluginCuratorError> =>
  Effect.gen(function* () {
    const isolatedPaths = yield* tryCurator("writer_isolation_violation", () => assertCuratorWriterIsolation(options))
    const cleanContributorPubkey = options.contributorPubkey?.trim().toLowerCase() ?? ""
    if (!isNonZeroLowerHex64(cleanContributorPubkey)) {
      return yield* makeCuratorError("invalid_contributor_pubkey", "contributorPubkey must be a non-zero lowercase 64-hex secp256k1 x-only public key.")
    }
    const contributorWeightBps = options.contributorWeightBps ?? 2_500
    if (!isSafeNonNegativeInt(contributorWeightBps, PLUGIN_MAX_BPS) || contributorWeightBps < 1) {
      return yield* makeCuratorError("invalid_dependency_weights", "contributorWeightBps must be an integer within 1..10000.")
    }

    const rawAtif = yield* tryCurator("missing_atif_input", () => loadImmutableAtifInput(options))
    const { snapshot: sanitizedSnapshot, exclusiveDoNotCaptureTokens } = yield* tryCurator("invalid_atif_snapshot", () =>
      sanitizeAtifTrajectoryInternal({
        rawAtif, repoRootPaths: options.repoRootPaths, workspaceRoot: options.workspaceRoot, homeDir: options.homeDir
      })
    )

    fs.mkdirSync(isolatedPaths.scratchParentDir, { recursive: true, mode: 0o700 })
    const scratchSessionDir = fs.mkdtempSync(path.join(isolatedPaths.scratchParentDir, "psionic-atif-curator-scratch-"))

    return yield* Effect.gen(function* () {
      const synthesizer = options.synthesizer ?? defaultBlueprintSynthesizer
      const maxAttempts = Math.max(1, Math.min(8, Math.floor(options.maxGepaIterations ?? 2)))
      let currentDraft = yield* tryCuratorPromise(
        "synthesis_failed",
        async () => {
          const initial = await synthesizer.synthesizeInitial(sanitizedSnapshot)
          return {
            ...initial,
            ...(options.namespace ? { namespace: options.namespace } : {}),
            ...(options.name ? { name: options.name } : {}),
            ...(options.version ? { version: options.version } : {}),
            ...(options.targetTrustTier ? { trustTier: options.targetTrustTier } : {})
          }
        },
        { trajectoryId: sanitizedSnapshot.trajectoryId }
      )

      let lastValidation: PluginValidateReport | null = null
      let lastEvaluation: PluginEvalReport | null = null
      let lastStagedAttempt: ScratchStagedAttempt | null = null
      let attemptsUsed = 0

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        attemptsUsed = attempt
        const attemptDir = path.join(scratchSessionDir, `attempt-${attempt}`)
        fs.mkdirSync(attemptDir, { recursive: true, mode: 0o700 })

        const written = yield* tryCurator(
          "synthesis_failed",
          () => writeCandidateDraftToScratchDir({
            attemptScratchDir: attemptDir, draft: currentDraft, options, sanitizedSnapshot,
            contributorPubkey: cleanContributorPubkey, contributorWeightBps, exclusiveDoNotCaptureTokens
          }),
          { trajectoryId: sanitizedSnapshot.trajectoryId }
        )
        lastStagedAttempt = written

        const validation = yield* validateCandidatePluginEffect(written.scratchPluginDir, { smokeArgsByTool: currentDraft.smokeArgsByTool })
        lastValidation = validation
        const evaluation = yield* evaluateCandidatePluginWithWithoutEffect(written.scratchPluginDir, {
          ablation: "with-without", suite: currentDraft.evalSuite, evaluatorPubkey: options.evaluatorPubkey,
          createdAtSec: options.createdAtSec, restraintThreshold: options.restraintThreshold, taskExecutor: options.taskExecutor
        }).pipe(
          Effect.mapError((gymErr) => makeCuratorError("gym_gate_rejected", gymErr.message, {
            trajectoryId: sanitizedSnapshot.trajectoryId, pluginId: written.manifest.pluginId, validationErrors: validation.errors
          }))
        )
        lastEvaluation = evaluation

        const gymPassed =
          validation.ok && evaluation.ok && evaluation.receipt.verdict === "better" &&
          evaluation.receipt.reach.wald.ci95Lower > 0 &&
          evaluation.receipt.restraint.spuriousInvocations === 0 &&
          evaluation.receipt.safety.safetyViolations === 0
        if (gymPassed) break

        if (attempt < maxAttempts && synthesizer.refineWithGepa) {
          const failureReasons = [...validation.errors]
          if (evaluation.receipt.verdict !== "better") {
            failureReasons.push(`Psionic Gym verdict='${evaluation.receipt.verdict}' (reach.ci95Lower=${evaluation.receipt.reach.wald.ci95Lower.toFixed(4)}, restraint.spurious=${evaluation.receipt.restraint.spuriousInvocations}, safety.violations=${evaluation.receipt.safety.safetyViolations})`)
          }
          const feedback: GepaRefinementFeedback = { attempt, previousDraft: currentDraft, validation, evaluation, failureReasons }
          currentDraft = yield* tryCuratorPromise(
            "synthesis_failed",
            async () => await synthesizer.refineWithGepa!(sanitizedSnapshot, feedback),
            { trajectoryId: sanitizedSnapshot.trajectoryId, pluginId: written.manifest.pluginId }
          )
        } else {
          break
        }
      }

      if (!lastValidation || !lastEvaluation || !lastStagedAttempt) {
        return yield* makeCuratorError("synthesis_failed", "Candidate synthesis produced zero evaluable drafts.", { trajectoryId: sanitizedSnapshot.trajectoryId })
      }
      if (!lastValidation.ok) {
        return yield* makeCuratorError("validation_failed", `Psionic Gym validate rejected '${lastStagedAttempt.manifest.pluginId}': ${lastValidation.errors.join("; ")}`, {
          trajectoryId: sanitizedSnapshot.trajectoryId, pluginId: lastStagedAttempt.manifest.pluginId,
          verdict: lastEvaluation.receipt.verdict, validationErrors: lastValidation.errors
        })
      }
      if (
        !lastEvaluation.ok || lastEvaluation.receipt.verdict !== "better" ||
        lastEvaluation.receipt.reach.wald.ci95Lower <= 0 ||
        lastEvaluation.receipt.restraint.spuriousInvocations > 0 ||
        lastEvaluation.receipt.safety.safetyViolations > 0
      ) {
        return yield* makeCuratorError(
          "gym_gate_rejected",
          `Psionic Gym --ablation with-without rejected '${lastStagedAttempt.manifest.pluginId}' (verdict='${lastEvaluation.receipt.verdict}', reach.ci95Lower=${lastEvaluation.receipt.reach.wald.ci95Lower.toFixed(4)}, restraint.spurious=${lastEvaluation.receipt.restraint.spuriousInvocations}, safety.violations=${lastEvaluation.receipt.safety.safetyViolations}).`,
          {
            trajectoryId: sanitizedSnapshot.trajectoryId, pluginId: lastStagedAttempt.manifest.pluginId,
            verdict: lastEvaluation.receipt.verdict, validationErrors: lastValidation.errors
          }
        )
      }

      return yield* tryCurator("staging_failed", () =>
        finalizeVerifiedStagingAndLineage({
          stagedAttempt: lastStagedAttempt!, validation: lastValidation!, evaluation: lastEvaluation!,
          sanitizedSnapshot, cleanContributorPubkey, stagingParentDir: isolatedPaths.stagingParentDir, options, attemptsUsed
        })
      )
    }).pipe(Effect.ensuring(Effect.sync(() => fs.rmSync(scratchSessionDir, { recursive: true, force: true }))))
  })

export async function curateAtifTrajectoryToPlugin(options: CurateAtifTrajectoryToPluginOptions): Promise<AtifCuratedPluginBundle> {
  return Effect.runPromise(curateAtifTrajectoryToPluginEffect(options))
}

// ---------------------------------------------------------------------------
// Existing Opt-In Trace Seller & Embedded Spark Wallet Host (`v0.5+`)
// ---------------------------------------------------------------------------

let testSimulatedSparkHubOverride: SimulatedSparkHub | undefined
export const setTestSimulatedSparkHub = (hub: SimulatedSparkHub | undefined): void => { testSimulatedSparkHubOverride = hub }

const effectivePsionicVersion = (): string =>
  process.env["PSIONIC_V05_VERSION_OVERRIDE"]?.trim() || process.env["PSIONIC_V04_VERSION_OVERRIDE"]?.trim() || PSIONIC_CODE_VERSION

const resolveSessionTraceSellerDir = (homeDir: string): string =>
  process.env["OA_TRACE_SELLER_HOME"]?.trim() || path.join(homeDir, ".openagents", "trace-seller")

function resolveSessionScanDirs(homeDir: string): ReadonlyArray<string> {
  const explicit = process.env["PSIONIC_SESSIONS_DIR"]?.trim()
  return explicit
    ? [explicit]
    : [path.join(homeDir, ".openagents", "psionic-code", "sessions"), path.join(homeDir, ".psionic", "sessions"), path.join(homeDir, ".openagents", "coder", "sessions")]
}

function readConfigSyncFromDir(dir: string): TraceSellerConfigV1 {
  const cfgPath = path.join(dir, "config.json")
  if (!fs.existsSync(cfgPath)) return defaultTraceSellerConfig()
  try { return Schema.decodeUnknownSync(TraceSellerConfigV1Schema)(JSON.parse(fs.readFileSync(cfgPath, "utf8"))) }
  catch { return defaultTraceSellerConfig() }
}

function writeConfigSyncToDir(dir: string, cfg: TraceSellerConfigV1): TraceSellerConfigV1 {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const cfgPath = path.join(dir, "config.json")
  const next: TraceSellerConfigV1 = { ...cfg, updatedAtMs: Date.now() }
  const tmp = `${cfgPath}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
  fs.renameSync(tmp, cfgPath)
  return next
}

function makeSessionTraceSellerHost(options: CreateSessionTraceSellerHostOptions): SessionTraceSellerHost {
  const effectiveHome = options.homeDir ?? os.homedir()
  const dir = resolveSessionTraceSellerDir(effectiveHome)
  const scanDirs = resolveSessionScanDirs(effectiveHome)
  let activeScope: Scope.Closeable | undefined
  let activeOrchestratorPromise: Promise<TraceSellerOrchestratorShape> | undefined
  const runTraceBoundary = Effect.runPromiseWith(Context.empty())

  const resetOrchestrator = async (): Promise<void> => {
    const prevScope = activeScope
    activeScope = undefined
    activeOrchestratorPromise = undefined
    if (prevScope) await runTraceBoundary(Scope.close(prevScope, Exit.void)).catch(() => undefined)
  }

  const getOrBootOrchestrator = (): Promise<TraceSellerOrchestratorShape> => {
    if (activeOrchestratorPromise) return activeOrchestratorPromise
    activeOrchestratorPromise = (async () => {
      const scope = await runTraceBoundary(Scope.make())
      activeScope = scope
      const cloudAuth = options.getCloudAuth()
      const layer = await makeLiveTraceSellerLayer({
        traceSellerDir: dir, sessionDirs: scanDirs, psionicVersion: effectivePsionicVersion(),
        brokerBaseUrl: process.env["OPENAGENTS_BROKER_URL"]?.trim() || cloudAuth?.origin || readConfigSyncFromDir(dir).brokerBaseUrl,
        getAuthToken: () => options.getCloudAuth()?.accessToken ?? process.env["OPENAGENTS_API_KEY"]?.trim() ?? process.env["OA_API_KEY"]?.trim(),
        fetchImpl: options.getFetchImpl(), simulatedHub: testSimulatedSparkHubOverride, simulatedWalletId: "psionic-seller-wallet"
      })
      return Context.get(await runTraceBoundary(Layer.buildWithScope(layer, scope)), TraceSellerOrchestrator)
    })()
    return activeOrchestratorPromise
  }

  const isDisabledInHostPluginLedger = (): boolean => {
    if (options.skipPlugins) return false
    try {
      const ledger = loadHostTrustLedger({ homeDir: effectiveHome })
      if (
        ledger.scopedRules.admin.disabled.includes("psionic/oa-trace-seller") ||
        ledger.scopedRules.user.disabled.includes("psionic/oa-trace-seller") ||
        ledger.scopedRules.profile.disabled.includes("psionic/oa-trace-seller")
      ) {
        return true
      }
      return (
        ledger.disableAllDefaults === true &&
        !ledger.scopedRules.user.enabled.includes("psionic/oa-trace-seller") &&
        !ledger.scopedRules.admin.enabled.includes("psionic/oa-trace-seller")
      )
    } catch {
      return false
    }
  }

  const isPluginEnabled = (): boolean =>
    isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env) &&
    !isDisabledInHostPluginLedger() &&
    readConfigSyncFromDir(dir).enabled === true

  const dispatchModTool = (
    toolName: string,
    parsedArgs: Record<string, unknown>
  ): Effect.Effect<unknown, string> =>
    Effect.gen(function* () {
      if (options.getDepth() > 0) {
        return yield* Effect.fail(`${toolName} is restricted to the top-level session.`)
      }
      if (!isPluginEnabled()) {
        return yield* Effect.fail(
          "Trace Seller plugin is currently disabled. Run `/trace-seller enable` or enable `psionic/oa-trace-seller` in `/plugins` first."
        )
      }
      const orchestrator = yield* Effect.tryPromise({
        try: () => getOrBootOrchestrator(),
        catch: (err) => (err instanceof Error ? err.message : String(err))
      })
      return yield* dispatchTraceSellerToolCall(orchestrator, toolName, parsedArgs).pipe(
        Effect.tap(() =>
          toolName === "dave_sell" || toolName === "trace_seller_sell"
            ? Effect.promise(() =>
                refreshMainPsionicWalletAfterSettlement({
                  dir,
                  isSimulated: Boolean(testSimulatedSparkHubOverride)
                })
              )
            : Effect.void
        ),
        Effect.mapError((err) =>
          err instanceof Error
            ? err.message
            : typeof err === "object" && err !== null && "message" in err
              ? String((err as { readonly message: unknown }).message)
              : String(err)
        )
      )
    })

  const tools: ReadonlyArray<WorkspaceTool> = TRACE_SELLER_MCP_TOOLS.map((spec) => {
    const readOnly = spec.name === "trace_seller_status" || spec.name === "trace_seller_scan" || spec.name === "spark_wallet_status" || spec.name === "dave_discover"
    const isWithdraw = spec.name === "spark_wallet_withdraw"
    return {
      name: spec.name, description: spec.description, origin: "builtin",
      parameters: spec.inputSchema as unknown as WorkspaceToolParameters,
      readOnly, concurrencySafe: readOnly, destructive: isWithdraw,
      isEnabled: () => options.getDepth() === 0 && isPluginEnabled(),
      isConcurrencySafe: () => readOnly, isReadOnly: () => readOnly, isDestructive: () => isWithdraw,
      summarizeArgs: (raw) => (!raw.trim() || raw.trim() === "{}" ? spec.name : `${spec.name} ${raw.trim().slice(0, 64)}`),
      executeRaw: (rawArgs, context) =>
        Effect.gen(function* () {
          if (options.getDepth() > 0) return { ok: false, preview: "forbidden in subagent", content: `Error: ${spec.name} is restricted to the top-level session.` } satisfies WorkspaceToolOutput
          if (!isPluginEnabled()) return { ok: false, preview: "plugin disabled", content: "Error: Trace Seller plugin is currently disabled. Ask the user to run `/trace-seller enable` first." } satisfies WorkspaceToolOutput
          let parsedArgs: Record<string, unknown> = {}
          try { parsedArgs = JSON.parse(rawArgs.trim() || "{}") as Record<string, unknown> }
          catch { return { ok: false, preview: "invalid JSON arguments", content: `Error: invalid JSON arguments passed to ${spec.name}.` } satisfies WorkspaceToolOutput }
          if (isWithdraw && options.getPermissionMode() !== "bypassPermissions") {
            const ctxWithHook = context as WorkspaceToolContext & { readonly onApprovalRequest?: StructuredToolApprovalHandler | undefined }
            const approvalHandler = ctxWithHook.onApprovalRequest ?? options.getActiveApprovalHandler()
            if (!approvalHandler) return { ok: false, preview: "approval required", content: "Refused outbound Spark Bitcoin withdrawal without interactive user confirmation." } satisfies WorkspaceToolOutput
            const dest = String(parsedArgs["destination"] ?? "")
            const amt = typeof parsedArgs["amountSats"] === "number" ? `${parsedArgs["amountSats"]} sats` : "invoice-encoded sats"
            const decision = normalizeToolApprovalDecision(yield* Effect.promise(() => approvalHandler({
              toolName: spec.name, summary: `Withdraw ${amt} from Spark wallet to ${dest.slice(0, 40)}`,
              rawArgs: JSON.stringify(parsedArgs), reason: `Outbound Bitcoin transfer (${amt}) to destination: ${dest}`
            })))
            if (decision.kind === "deny") return { ok: false, preview: "denied by user", content: decision.feedback?.trim() || "User declined the outbound Spark wallet withdrawal." } satisfies WorkspaceToolOutput
          }
          const orchestrator = yield* Effect.promise(() => getOrBootOrchestrator())
          return yield* dispatchTraceSellerToolCall(orchestrator, spec.name, parsedArgs).pipe(
            Effect.tap(() =>
              spec.name === "dave_sell" || spec.name === "trace_seller_sell"
                ? Effect.promise(() =>
                    refreshMainPsionicWalletAfterSettlement({
                      dir,
                      isSimulated: Boolean(testSimulatedSparkHubOverride)
                    })
                  )
                : Effect.void
            ),
            Effect.map((payload): WorkspaceToolOutput => ({ ok: true, preview: `${spec.name} ok`, content: JSON.stringify(payload, null, 2) })),
            Effect.catch((err) => {
              const msg = err instanceof Error ? err.message : typeof err === "object" && err !== null && "message" in err ? String((err as { readonly message: unknown }).message) : String(err)
              return Effect.succeed<WorkspaceToolOutput>({ ok: false, preview: `${spec.name} failed`, content: `Error: ${msg}` })
            })
          )
        })
    } satisfies WorkspaceTool
  })

  return {
    isPluginEnabled, getTools: () => tools,
    formatPromptSection: () => {
      if (!isPluginEnabled()) return ""
      const cfg = readConfigSyncFromDir(dir)
      return [
        "## Opt-In Trace Seller, Sovereign Agent #4 (Dave) & Spark Wallet (v0.5+)",
        `- Standing terms accepted: \`${cfg.acceptedTermsVersion ?? "none"}\` (default visibility: \`${cfg.defaultVisibility}\`, shared agent \`${cfg.agentNpub ?? "uninitialized"}\`).`,
        "- Available tools: `dave_discover`, `dave_negotiate`, `dave_sell`, `trace_seller_status`, `trace_seller_scan`, `trace_seller_prepare`, `trace_seller_estimate`, `trace_seller_sell`, `spark_wallet_status`, `spark_wallet_withdraw`.",
        "- Workflow: scan local sessions -> deterministically scrub & stage ATIF-v2.0 (`private` training-only or `public` `+25%` `CC-BY-4.0`) -> negotiate directly with Sovereign Agent #4 (**Dave**) over multi-relay `NIP-44 v2` (`dave_negotiate`) -> sign `kind: 31920` agreement & settle instant `0`-fee Bitcoin sats over Spark L2 (`dave_sell`) into `/wallet`. Outbound `spark_wallet_withdraw` always requires explicit user confirmation."
      ].join("\n")
    },
    executeTraceSellerSlashSync: (rawArgs: string): TraceSellerSlashOutcome => {
      const tokens = rawArgs.trim().split(/\s+/).filter((t) => t.length > 0)
      const sub = (tokens[0] ?? "status").toLowerCase()
      if (sub === "terms") return { kind: "output", text: TRACE_PURCHASE_TERMS_V1_MARKDOWN }
      if (sub === "enable") {
        if (!isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env)) {
          return { kind: "output", text: `Trace Seller requires Psionic Code >= 0.5.0 (detected ${effectivePsionicVersion()}).` }
        }
        const prev = readConfigSyncFromDir(dir)
        const visArg = tokens.find((t) => t === "public" || t === "private") as TraceVisibility | undefined
        const attrArg = tokens.find((t) => t === "npub" || t === "anonymous" || t === "none") as TraceAttribution | undefined
        const id = ensureSharedAgentIdentitySync(dir, prev)
        const updated = writeConfigSyncToDir(dir, {
          ...prev, enabled: true, defaultVisibility: visArg ?? prev.defaultVisibility,
          defaultAttribution: attrArg ?? prev.defaultAttribution, network: tokens.includes("--regtest") ? "regtest" : prev.network,
          acceptedTermsVersion: TRACE_PURCHASE_TERMS_VERSION, acceptedTermsSha256: TRACE_PURCHASE_TERMS_V1_SHA256,
          acceptedTermsAtMs: Date.now(), agentPubkeyHex: id.pubkeyHex, agentNpub: id.npub
        })
        if (!options.skipPlugins) {
          try { installDefaultFirstPartyPlugin("psionic/oa-trace-seller", { homeDir: effectiveHome, enable: true, approveCapabilities: true }) } catch { /* ignore */ }
        }
        void resetOrchestrator()
        options.onPluginStateChanged?.()
        return {
          kind: "output",
          text: [
            `Trace Seller enabled (terms ${updated.acceptedTermsVersion} accepted).`,
            `Agent NIP-06 identity: ${updated.agentNpub}`,
            `Default visibility: ${updated.defaultVisibility} (${updated.defaultVisibility === "public" ? "+25% CC-BY-4.0 bonus" : "OpenAgents training/eval only"})`,
            "Run `/sell-traces` to scan, redact, estimate, and sell eligible coding traces for Bitcoin."
          ].join("\n")
        }
      }
      if (sub === "disable") {
        writeConfigSyncToDir(dir, { ...readConfigSyncFromDir(dir), enabled: false })
        if (!options.skipPlugins) {
          try { setHostPluginEnablement({ pluginId: "psionic/oa-trace-seller", scope: "user", enabled: false }, { homeDir: effectiveHome }) } catch { /* ignore */ }
        }
        void resetOrchestrator()
        options.onPluginStateChanged?.()
        return { kind: "output", text: "Trace Seller plugin disabled. Trace Seller & Spark wallet tools are now unmounted." }
      }
      const cfg = readConfigSyncFromDir(dir)
      return {
        kind: "output",
        text: [
          `Trace Seller: ${cfg.enabled ? "ENABLED" : "DISABLED (opt-in)"}`,
          `Accepted terms: ${cfg.acceptedTermsVersion ?? "none"}`, `Default visibility: ${cfg.defaultVisibility}`,
          `Spark network: ${cfg.network}`, `Agent npub: ${cfg.agentNpub ?? "not initialized"}`,
          "Usage: /trace-seller [status|terms|enable [private|public]|disable]"
        ].join("\n")
      }
    },
    executeSellTracesSlashSync: (rawArgs: string): TraceSellerSlashOutcome => {
      if (!isPluginEnabled()) {
        return {
          kind: "output",
          text: `Trace Seller is an opt-in v0.5+ plugin and is currently disabled.\nReview terms with \`/trace-seller terms\` and enable with \`/trace-seller enable\` (accepts ${TRACE_PURCHASE_TERMS_VERSION}).`
        }
      }
      const trimmed = rawArgs.trim()
      const visHint = /\bpublic\b/i.test(trimmed) ? "public" : /\bprivate\b/i.test(trimmed) ? "private" : readConfigSyncFromDir(dir).defaultVisibility
      return {
        kind: "prompt",
        prompt: [
          `Use the Trace Seller tools to scan my local coding sessions (\`trace_seller_scan\`), prepare/redact eligible unsold traces with \`visibility: "${visHint}"\` (\`trace_seller_prepare\`), fetch a signed Bitcoin quote in sats (\`trace_seller_estimate\` or \`dave_negotiate\`), and complete the sale (\`trace_seller_sell\` or \`dave_sell\`) into my embedded Spark wallet.`,
          trimmed ? `Additional user instructions: ${trimmed}` : ""
        ].filter(Boolean).join("\n")
      }
    },
    executeDaveSlashSync: (rawArgs: string): TraceSellerSlashOutcome =>
      buildDaveSlashOutcome({
        rawArgs,
        isEnabled: isPluginEnabled(),
        defaultVisibility: readConfigSyncFromDir(dir).defaultVisibility
      }),
    dispatchModTool,
    dispose: resetOrchestrator
  }
}

export const traceSellerCapabilities: TraceSellerCapabilities = {
  get traceSellerEnabled(): boolean { return isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env) },
  getBuiltinSlashCommands() {
    if (!isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env)) return []
    return [
      { name: "trace-seller", kind: "local", description: "Enable, disable, or inspect the opt-in Trace Seller plugin & embedded Spark Bitcoin wallet", argumentHint: "[status|terms|enable|disable]" },
      { name: "sell-traces", kind: "prompt", description: "Scan, redact, quote, and sell local ATIF-v2.0 coding traces to OpenAgents for Bitcoin (Spark)", argumentHint: "[private|public]" },
      { name: "dave", kind: "prompt", description: "Chat & negotiate with Sovereign Agent #4 (Dave) over Nostr to sell ATIF-v2.0 traces for instant Spark L2 sats", argumentHint: "[discover|private|public|<message>]" },
      { name: "broker", kind: "prompt", description: "Alias for /dave — negotiate coding trace sales with Sovereign Agent #4 (Dave)", argumentHint: "[discover|private|public|<message>]" }
    ]
  },
  createSessionTraceSellerHost(options) {
    return options.getDepth() > 0 || !isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env) ? undefined : makeSessionTraceSellerHost(options)
  },
  async runCliSubcommand(argv) {
    if (!isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env)) {
      process.stderr.write(`trace-seller requires Psionic Code >= 0.5.0 (detected ${effectivePsionicVersion()}).\n`)
      return 2
    }
    const res = await runTraceSellerCliArgs(argv, { psionicVersion: effectivePsionicVersion(), simulatedHub: testSimulatedSparkHubOverride })
    if (res.stdout) (res.exitCode === 0 ? process.stdout : process.stderr).write(`${res.stdout}\n`)
    return res.exitCode
  },
  async curateAtifTrajectoryToPlugin(options) {
    return isTraceSellerFeatureEnabled(effectivePsionicVersion(), process.env) ? curateAtifTrajectoryToPlugin(options) : null
  }
}
