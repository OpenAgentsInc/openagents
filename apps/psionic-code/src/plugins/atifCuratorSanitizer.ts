/**
 * Stage 6 (`PLG-06`, `#14933`) — Writer-Isolated `ATIF` (`kind:3198`) Trajectory Sanitizer,
 * `_DO_NOT_CAPTURE` Stripper, Secret/Mnemonic/Path Scrubbing, and Bug-Fix Blueprint Extractor.
 *
 * Strictly imported only by `#capabilities/trace-seller` (`traceSeller.live.ts`), shipping `0` bytes
 * in `local-psionic` (`verify:purity`).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { scrubSecretsWithIntervals } from "@openagentsinc/agent/sandbox/secretScrubber.ts"
import {
  parseAndValidateAtif,
  redactAtifContentWithCount,
  scanAtifForSecrets
} from "@openagentsinc/shared/atif-traces.ts"
import { extractAtifValuationFeatures } from "@openagentsinc/shared/trace-broker.ts"
import {
  BIP39_WORD_TO_INDEX,
  scrubBip39MnemonicsInText,
  validateBip39Mnemonic
} from "@openagentsinc/trace-seller"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type {
  AtifBugFixBlueprint,
  AtifCuratorErrorReason,
  AtifSanitizationReport,
  CurateAtifTrajectoryToPluginOptions,
  SanitizedAtifTrajectorySnapshot
} from "../capabilities/traceSeller.types.ts"
import { sha256HexUtf8 } from "./manifest.ts"
import { scrubUntrustedMarkdownInterpolations } from "./skillScan.ts"

const ATIF_CURATOR_ERROR_REASONS = [
  "writer_isolation_violation",
  "invalid_contributor_pubkey",
  "invalid_dependency_weights",
  "missing_atif_input",
  "invalid_atif_snapshot",
  "trajectory_marked_do_not_capture",
  "empty_after_do_not_capture_strip",
  "do_not_capture_leak_detected",
  "secret_or_pii_tripwire_triggered",
  "synthesis_failed",
  "validation_failed",
  "gym_gate_rejected",
  "lineage_validation_failed",
  "staging_failed"
] as const

export class AtifPluginCuratorError extends Schema.TaggedError<AtifPluginCuratorError>()(
  "AtifPluginCuratorError",
  {
    reason: Schema.Literals(ATIF_CURATOR_ERROR_REASONS),
    trajectoryId: Schema.optionalKey(Schema.String),
    pluginId: Schema.optionalKey(Schema.String),
    verdict: Schema.optionalKey(Schema.Literals(["better", "neutral", "worse"])),
    validationErrors: Schema.optionalKey(Schema.Array(Schema.String)),
    message: Schema.String
  }
) {}

const FORBIDDEN_LIVE_HANDLE_KEYS = [
  "permissionService",
  "secretVault",
  "sessionNonceSecretVault",
  "liveSession",
  "toolPipeline",
  "hookRunner"
] as const
const PROTECTED_DIR_SEGMENTS = new Set([
  ".psionic",
  ".openagents",
  ".claude",
  ".agents",
  ".cursor",
  ".git",
  ".ssh",
  ".gnupg"
])

const DO_NOT_CAPTURE_TAG_RE = /^_*do[_-]?not[_-]?capture_*$/i
const DNC_DELIMITER_TOKEN_RE =
  /(<!--\s*(?:\/\s*_*do[_-]?not[_-]?capture|_*do[_-]?not[_-]?capture_end)(?![a-z0-9])[\s\S]*?-->)|(<!--\s*_*do[_-]?not[_-]?capture(?:_start)?(?![a-z0-9])[\s\S]*?-->)|(<\s*\/\s*_*do[_-]?not[_-]?capture(?![a-z0-9])[^>]*>)|(<\s*_*do[_-]?not[_-]?capture(?![a-z0-9])[^>]*>)|(\[\s*\/\s*_*do[_-]?not[_-]?capture(?![a-z0-9])[^\]]*\])|(\[\s*_*do[_-]?not[_-]?capture(?![a-z0-9])[^\]]*\])|(\{\s*\/\s*_*do[_-]?not[_-]?capture(?![a-z0-9])[^}]*\})|(\{\s*_*do[_-]?not[_-]?capture(?![a-z0-9])[^}]*\})/gi
const BARE_DNC_TAIL_RE = /_*do[_-]?not[_-]?capture[\s\S]*$/i

const VAULT_BRACKET_ANY_RE =
  /(?:⟦|%(?:25)*E2%(?:25)*9F%(?:25)*A6|&#x27e6;|&#10214;)secret(?::|%(?:25)*3A)[^\s"'`<>⟦⟧]*?(?:⟧|%(?:25)*E2%(?:25)*9F%(?:25)*A7|&#x27e7;|&#10215;)/gi
const VAULT_ANGLE_ANY_RE =
  /(?:<|%(?:25)*3C|&lt;)SECRET(?::|%(?:25)*3A)[^\s"'`<>⟦⟧]*?(?:>|%(?:25)*3E|&gt;)/gi
const VAULT_UNCLOSED_FALLBACK_RE =
  /(?:(?:⟦|%(?:25)*E2%(?:25)*9F%(?:25)*A6|&#x27e6;|&#10214;)secret(?::|%(?:25)*3A)|(?:<|%(?:25)*3C|&lt;)SECRET(?::|%(?:25)*3A))[A-Za-z0-9%_:-]+/gi
const BIP39_VALID_LENGTHS = [24, 21, 18, 15, 12] as const
const NSEC_TOKEN_RE = /\bnsec1[a-zA-Z0-9]{12,}\b/g
const XPRV_TOKEN_RE = /\bxprv[a-zA-Z0-9]{16,}\b/g
const LABELED_HEX_PRIVKEY_RE =
  /\b((?:nsec|privkey|private[_-]?key|secret[_-]?key|signing[_-]?key|seed[_-]?hex)\s*[:=]\s*["']?)(?:0x)?[0-9a-fA-F]{64}(["']?)/gi
const SHORT_OR_LONG_SK_KEY_RE = /\bsk-[A-Za-z0-9_-]{12,}\b/g
const PROVIDER_TOKEN_FALLBACK_RE =
  /\b(?:gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|glpat-[A-Za-z0-9_-]{12,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|oa_(?:live|test|pat|at|rt|sk|sess|agent)_[A-Za-z0-9._-]{8,})\b/g
const AUTH_BEARER_FALLBACK_RE =
  /\b(Authorization\s*:\s*(?:Bearer|Basic|Token)\s+)(?!\[REDACTED)[^\s"',;}\]]+/gi
const BARE_BEARER_FALLBACK_RE = /\b(Bearer\s+)(?!\[REDACTED)[A-Za-z0-9._~+/-]{12,}=*/g
const EMAIL_SCRUB_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const GIT_SSH_REMOTE_RE = /\bgit@[A-Za-z0-9.-]+:[A-Za-z0-9._/-]+(?:\.git)?\b/g
const INTERNAL_HOST_URL_RE =
  /\bhttps?:\/\/[A-Za-z0-9.-]+\.(?:internal|corp|lan|local)(?::\d+)?(?:\/[^\s"')\]}]*)?/gi
const USER_PATH_RES = [
  /\/(?:Users|home)\/[A-Za-z0-9._-]+(?:\/(?:work|code|projects|repos|Developer|Documents))?(?:\/[A-Za-z0-9._-]+(?=[\\/])|\/[A-Za-z0-9_-]+(?=[\s"'`:,;)}\]>]|$))/g,
  /\/(?:Users|home)\/[A-Za-z0-9._-]+/g,
  /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+(?:\\(?:work|code|projects|repos|Developer|Documents))?(?:\\[A-Za-z0-9._-]+(?=[\\/])|\\[A-Za-z0-9_-]+(?=[\s"'`:,;)}\]>]|$))/g,
  /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+/g
] as const

const COMMON_SCHEMA_AND_CODE_WORDS = new Set(
  "action actions agent arguments canonical command completed content create_time darwin document_type edit_file end_time environments errored exit_code extensions file_write final_metrics first_step_id function input_tokens linux message metrics openagents operation output output_tokens psionic psionic-code reasoning record records return schema_version session session_id shell_command source start_time status step_count step_id string system tool_calls total_input_tokens total_output_tokens total_steps trajectories trajectory trajectory_depth trajectory_id version vitest workspace write_file confidential internal captured uncaptured".split(
    " "
  )
)
const KEYWORD_STOPWORDS = new Set(
  "about after agent apply before check clean command const debug error failed files fixed fixing found function index input issue local output passed please redacted rerun running secret session should source steps string tests there these trace under updated using value verify where while workspace".split(
    " "
  )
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
  const cand = path.resolve(candidatePath),
    root = path.resolve(forbiddenRoot)
  return cand === root || cand.startsWith(`${root}${path.sep}`)
}
export function writeFile600(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  fs.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600 })
}

export function makeCuratorError(
  reason: AtifCuratorErrorReason,
  message: string,
  extra?: CuratorErrMeta
): AtifPluginCuratorError {
  return new AtifPluginCuratorError({
    reason,
    ...(extra?.trajectoryId ? { trajectoryId: extra.trajectoryId } : {}),
    ...(extra?.pluginId ? { pluginId: extra.pluginId } : {}),
    ...(extra?.verdict ? { verdict: extra.verdict } : {}),
    ...(extra?.validationErrors ? { validationErrors: [...extra.validationErrors] } : {}),
    message
  })
}

export function failCurator(
  reason: AtifCuratorErrorReason,
  message: string,
  extra?: CuratorErrMeta
): never {
  throw makeCuratorError(reason, message, extra)
}

export function toCuratorError(
  reason: AtifCuratorErrorReason,
  err: unknown,
  meta?: CuratorErrMeta
): AtifPluginCuratorError {
  return err instanceof AtifPluginCuratorError
    ? err
    : makeCuratorError(reason, err instanceof Error ? err.message : String(err), meta)
}

export const tryCurator = <A>(
  reason: AtifCuratorErrorReason,
  fn: () => A,
  meta?: CuratorErrMeta
): Effect.Effect<A, AtifPluginCuratorError> =>
  Effect.try({ try: fn, catch: (err) => toCuratorError(reason, err, meta) })

export const tryCuratorPromise = <A>(
  reason: AtifCuratorErrorReason,
  fn: () => Promise<A>,
  meta?: CuratorErrMeta
): Effect.Effect<A, AtifPluginCuratorError> =>
  Effect.tryPromise({ try: fn, catch: (err) => toCuratorError(reason, err, meta) })

export function assertCuratorWriterIsolation(options: CurateAtifTrajectoryToPluginOptions): {
  readonly scratchParentDir: string
  readonly stagingParentDir: string | undefined
} {
  const rawBag = options as unknown as Record<string, unknown>
  for (const key of FORBIDDEN_LIVE_HANDLE_KEYS) {
    if (key in rawBag && rawBag[key] !== undefined && rawBag[key] !== null) {
      failCurator(
        "writer_isolation_violation",
        `Writer-isolated ATIF curator forbids live '${key}' handle injection.`
      )
    }
  }
  const effectiveHome = path.resolve(options.homeDir ?? os.homedir())
  const livePluginsRoot = path.resolve(
    options.pluginsRootDir ?? path.join(effectiveHome, ".openagents", "plugins")
  )
  const liveOpenAgentsDir = path.join(effectiveHome, ".openagents")
  const livePsionicDir = path.join(effectiveHome, ".psionic")
  const resolvedWorkspace = options.workspaceRoot ? path.resolve(options.workspaceRoot) : undefined

  const checkIsolatedDir = (dirPath: string, label: string): string => {
    const resolved = path.resolve(dirPath)
    if (
      isSubpathOrEqual(resolved, livePluginsRoot) ||
      isSubpathOrEqual(resolved, liveOpenAgentsDir) ||
      isSubpathOrEqual(resolved, livePsionicDir) ||
      resolved.split(path.sep).some((seg) => PROTECTED_DIR_SEGMENTS.has(seg))
    ) {
      failCurator(
        "writer_isolation_violation",
        `Writer-isolated ATIF curator '${label}' ('${resolved}') cannot target live plugin/config stores.`
      )
    }
    if (resolvedWorkspace && isSubpathOrEqual(resolved, resolvedWorkspace)) {
      failCurator(
        "writer_isolation_violation",
        `Writer-isolated ATIF curator '${label}' ('${resolved}') cannot write inside workspace '${resolvedWorkspace}'.`
      )
    }
    return resolved
  }

  const scratchParentDir = checkIsolatedDir(options.scratchRootDir ?? os.tmpdir(), "scratchRootDir")
  const stagingParentDir =
    options.stagingDir !== undefined
      ? checkIsolatedDir(options.stagingDir, "stagingDir")
      : undefined
  if (options.exportedAtifPath !== undefined) {
    const resolvedExport = path.resolve(options.exportedAtifPath)
    if (
      [path.join(effectiveHome, ".ssh"), path.join(effectiveHome, ".gnupg"), livePluginsRoot].some(
        (p) => isSubpathOrEqual(resolvedExport, p)
      )
    ) {
      failCurator(
        "writer_isolation_violation",
        `Refused reading ATIF snapshot from protected path '${resolvedExport}'.`
      )
    }
  }
  return { scratchParentDir, stagingParentDir }
}

export function loadImmutableAtifInput(options: CurateAtifTrajectoryToPluginOptions): string {
  if (typeof options.rawAtifJsonl === "string" && options.rawAtifJsonl.trim().length > 0)
    return options.rawAtifJsonl
  if (typeof options.exportedAtifPath === "string" && options.exportedAtifPath.trim().length > 0) {
    const resolved = path.resolve(options.exportedAtifPath)
    let stat: fs.Stats
    try {
      stat = fs.lstatSync(resolved)
    } catch (err) {
      failCurator(
        "missing_atif_input",
        `Cannot stat exported ATIF snapshot '${resolved}': ${err instanceof Error ? err.message : String(err)}`
      )
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      failCurator(
        "writer_isolation_violation",
        `Exported ATIF snapshot '${resolved}' must be a regular non-symlink file.`
      )
    }
    try {
      return fs.readFileSync(resolved, "utf8")
    } catch (err) {
      failCurator(
        "missing_atif_input",
        `Cannot read exported ATIF snapshot '${resolved}': ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }
  failCurator(
    "missing_atif_input",
    "Curator requires either non-empty 'rawAtifJsonl' or 'exportedAtifPath'."
  )
}

// ---------------------------------------------------------------------------
// Step 1: Drop `_DO_NOT_CAPTURE` Spans & Build Exclusive Leak Tripwire Set
// ---------------------------------------------------------------------------

function hasNestedDoNotCaptureFlag(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || value === undefined) return false
  if (typeof value === "string") return DO_NOT_CAPTURE_TAG_RE.test(value.trim())
  if (Array.isArray(value)) {
    return value.some(
      (item) =>
        (typeof item === "string" && DO_NOT_CAPTURE_TAG_RE.test(item.trim())) ||
        (isPlainObject(item) && hasNestedDoNotCaptureFlag(item, depth + 1))
    )
  }
  if (!isPlainObject(value)) return false
  if (
    value["_DO_NOT_CAPTURE"] === true ||
    value["do_not_capture"] === true ||
    value["doNotCapture"] === true ||
    value["capture"] === false ||
    (typeof value["visibility"] === "string" &&
      DO_NOT_CAPTURE_TAG_RE.test(value["visibility"].trim()))
  ) {
    return true
  }
  for (const tagKey of ["tags", "flags", "markers", "labels"]) {
    const arr = value[tagKey]
    if (
      Array.isArray(arr) &&
      arr.some((x) => typeof x === "string" && DO_NOT_CAPTURE_TAG_RE.test(x.trim()))
    )
      return true
  }
  for (const nestedKey of ["extensions", "metadata", "extra", "privacy"]) {
    if (nestedKey in value && hasNestedDoNotCaptureFlag(value[nestedKey], depth + 1)) return true
  }
  return false
}

function collectAllStringsDeep(value: unknown, sink: Array<string>): void {
  if (typeof value === "string") sink.push(value)
  else if (Array.isArray(value)) for (const item of value) collectAllStringsDeep(item, sink)
  else if (isPlainObject(value))
    for (const [k, val] of Object.entries(value)) {
      sink.push(k)
      collectAllStringsDeep(val, sink)
    }
}

function extractExclusiveDoNotCaptureTokens(
  droppedTexts: ReadonlyArray<string>,
  survivingTexts: ReadonlyArray<string>
): Set<string> {
  const survivingVocab = new Set<string>()
  for (const text of survivingTexts) {
    for (const tok of text.toLowerCase().split(/[^a-z0-9_.-]+/))
      if (tok.length >= 3) survivingVocab.add(tok)
    for (const sub of text.toLowerCase().split(/[^a-z0-9]+/))
      if (sub.length >= 3) survivingVocab.add(sub)
  }
  const exclusive = new Set<string>()
  const candRe = /[A-Za-z0-9_]{8,}/g
  for (const text of droppedTexts) {
    let m: RegExpExecArray | null
    candRe.lastIndex = 0
    while ((m = candRe.exec(text)) !== null) {
      const raw = m[0]!
      const lower = raw.toLowerCase()
      const hasSignal =
        raw.length >= 10 || /[0-9_]/.test(raw) || (/[a-z]/.test(raw) && /[A-Z]/.test(raw))
      if (
        hasSignal &&
        !lower.includes("do_not_capture") &&
        !COMMON_SCHEMA_AND_CODE_WORDS.has(lower) &&
        !/^\d+$/.test(raw) &&
        !survivingVocab.has(lower)
      ) {
        exclusive.add(lower)
      }
    }
  }
  return exclusive
}

interface MutableDncStripState {
  droppedSteps: number
  droppedBlocks: number
  droppedInlineSpans: number
  readonly droppedStrings: Array<string>
}

function stripInlineDoNotCaptureFromString(input: string, state: MutableDncStripState): string {
  if (!input || !/do[_-]?not[_-]?capture/i.test(input)) return input
  const depths = [0, 0, 0, 0]
  const totalDepth = (): number => depths[0]! + depths[1]! + depths[2]! + depths[3]!
  const appendSplice = (acc: string, chunk: string, afterDrop: boolean): string =>
    !chunk
      ? acc
      : afterDrop && acc.endsWith(" ") && chunk.startsWith(" ")
        ? acc + chunk.slice(1)
        : acc + chunk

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
    out = out.replace(BARE_DNC_TAIL_RE, (matched) => {
      state.droppedInlineSpans += 1
      state.droppedStrings.push(matched)
      return ""
    })
  }
  return out.trim()
}

function stripInlineDoNotCaptureDeep(value: unknown, state: MutableDncStripState): unknown {
  if (typeof value === "string") return stripInlineDoNotCaptureFromString(value, state)
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      if (!isPlainObject(item) || !hasNestedDoNotCaptureFlag(item))
        return [stripInlineDoNotCaptureDeep(item, state)]
      state.droppedBlocks += 1
      collectAllStringsDeep(item, state.droppedStrings)
      return []
    })
  }
  if (!isPlainObject(value)) return value
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    if (DO_NOT_CAPTURE_TAG_RE.test(k)) {
      collectAllStringsDeep(v, state.droppedStrings)
      continue
    }
    const cleanKey = stripInlineDoNotCaptureFromString(k, state)
    if (!cleanKey && k.trim().length > 0) {
      collectAllStringsDeep(v, state.droppedStrings)
      continue
    }
    out[cleanKey || k] = stripInlineDoNotCaptureDeep(v, state)
  }
  return out
}

function sanitizeV2StepForDoNotCapture(
  rawStepRec: Record<string, unknown>,
  state: MutableDncStripState
): Record<string, unknown> | null {
  const innerStep = isPlainObject(rawStepRec["step"]) ? rawStepRec["step"] : undefined
  if (hasNestedDoNotCaptureFlag(rawStepRec) || !innerStep || hasNestedDoNotCaptureFlag(innerStep)) {
    state.droppedSteps += 1
    collectAllStringsDeep(rawStepRec, state.droppedStrings)
    return null
  }
  const droppedActionIds = new Set<string>()
  const rawActions = Array.isArray(innerStep["actions"]) ? innerStep["actions"] : undefined
  const keptActions = rawActions?.flatMap((rawAct) => {
    if (
      isPlainObject(rawAct) &&
      (hasNestedDoNotCaptureFlag(rawAct) || hasNestedDoNotCaptureFlag(rawAct["arguments"]))
    ) {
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
    if (
      rawPart["type"] === "action" &&
      typeof rawPart["action_id"] === "string" &&
      droppedActionIds.has(rawPart["action_id"])
    )
      return []
    const cleanedPart = stripInlineDoNotCaptureDeep(rawPart, state) as Record<string, unknown>
    const becameEmptyText =
      cleanedPart["type"] === "text" &&
      typeof cleanedPart["text"] === "string" &&
      cleanedPart["text"].trim().length === 0 &&
      typeof rawPart["text"] === "string" &&
      rawPart["text"].trim().length > 0
    return becameEmptyText ? [] : [cleanedPart]
  })

  if (
    (rawContent?.length ?? 0) > 0 &&
    (keptContent?.length ?? 0) === 0 &&
    (keptActions?.length ?? 0) === 0
  ) {
    state.droppedSteps += 1
    return null
  }
  const cleanedStep = stripInlineDoNotCaptureDeep(
    {
      ...innerStep,
      ...(keptContent !== undefined ? { content: keptContent } : {}),
      ...(keptActions !== undefined ? { actions: keptActions } : {})
    },
    state
  ) as Record<string, unknown>
  return { ...rawStepRec, step: cleanedStep }
}

function stripDoNotCaptureFromRawAtif(rawInput: string): {
  readonly strippedInputText: string
  readonly detectedAtifVersion: "ATIF-v2.0" | "ATIF-v1.8"
  readonly state: MutableDncStripState
  readonly survivingStrings: ReadonlyArray<string>
} {
  const state: MutableDncStripState = {
    droppedSteps: 0,
    droppedBlocks: 0,
    droppedInlineSpans: 0,
    droppedStrings: []
  }
  const trimmed = rawInput.trim()
  if (!trimmed) failCurator("missing_atif_input", "ATIF trajectory snapshot cannot be empty.")

  if (trimmed.startsWith("{") && !trimmed.includes("\n{")) {
    let parsedDoc: unknown
    try {
      parsedDoc = JSON.parse(trimmed)
    } catch (err) {
      throw toCuratorError("invalid_atif_snapshot", err)
    }
    if (isPlainObject(parsedDoc) && Array.isArray(parsedDoc["steps"])) {
      if (hasNestedDoNotCaptureFlag(parsedDoc))
        failCurator(
          "trajectory_marked_do_not_capture",
          "Entire ATIF trajectory is marked _DO_NOT_CAPTURE; refusing distillation."
        )
      const detectedAtifVersion: "ATIF-v2.0" | "ATIF-v1.8" =
        typeof parsedDoc["schema_version"] === "string" &&
        /^ATIF-v1\./.test(parsedDoc["schema_version"])
          ? "ATIF-v1.8"
          : "ATIF-v2.0"
      const keptV1Steps: Array<Record<string, unknown>> = []
      for (const rawStep of parsedDoc["steps"]) {
        if (!isPlainObject(rawStep) || hasNestedDoNotCaptureFlag(rawStep)) {
          state.droppedSteps += 1
          collectAllStringsDeep(rawStep, state.droppedStrings)
          continue
        }
        const cleaned = stripInlineDoNotCaptureDeep(rawStep, state) as Record<string, unknown>
        const emptied =
          typeof rawStep["message"] === "string" &&
          rawStep["message"].trim().length > 0 &&
          typeof cleaned["message"] === "string" &&
          cleaned["message"].trim().length === 0 &&
          !Array.isArray(cleaned["tool_calls"])
        if (emptied) state.droppedSteps += 1
        else keptV1Steps.push({ ...cleaned, step_id: keptV1Steps.length + 1 })
      }
      if (keptV1Steps.length === 0)
        failCurator(
          "empty_after_do_not_capture_strip",
          "Zero ATIF steps remain after stripping _DO_NOT_CAPTURE spans."
        )
      const nextDoc = {
        ...(stripInlineDoNotCaptureDeep(parsedDoc, state) as Record<string, unknown>),
        steps: keptV1Steps
      }
      const survivingStrings: Array<string> = []
      collectAllStringsDeep(nextDoc, survivingStrings)
      return {
        strippedInputText: JSON.stringify(nextDoc),
        detectedAtifVersion,
        state,
        survivingStrings
      }
    }
  }

  let detectedAtifVersion: "ATIF-v2.0" | "ATIF-v1.8" = "ATIF-v2.0"
  const parsedLines = trimmed
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((line, idx) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch (err) {
        failCurator(
          "invalid_atif_snapshot",
          `Malformed JSON on ATIF line ${idx + 1}: ${err instanceof Error ? err.message : String(err)}`
        )
      }
      if (!isPlainObject(parsed))
        failCurator("invalid_atif_snapshot", `ATIF line ${idx + 1} must be a JSON object.`)
      return parsed
    })

  const keptRecords: Array<Record<string, unknown>> = []
  const stepCountByTraj = new Map<string, number>()
  for (const rec of parsedLines) {
    const recType = rec["type"] ?? rec["record"]
    if (recType === "meta" && isPlainObject(rec["meta"])) {
      if (
        typeof rec["meta"]["schema_version"] === "string" &&
        /^ATIF-v1\./.test(rec["meta"]["schema_version"])
      )
        detectedAtifVersion = "ATIF-v1.8"
      keptRecords.push(stripInlineDoNotCaptureDeep(rec, state) as Record<string, unknown>)
    } else if (recType === "trajectory") {
      if (hasNestedDoNotCaptureFlag(rec) || hasNestedDoNotCaptureFlag(rec["trajectory"])) {
        failCurator(
          "trajectory_marked_do_not_capture",
          "ATIF trajectory record is marked _DO_NOT_CAPTURE; refusing distillation."
        )
      }
      keptRecords.push(stripInlineDoNotCaptureDeep(rec, state) as Record<string, unknown>)
    } else if (recType === "step") {
      const sanitizedStepRec = sanitizeV2StepForDoNotCapture(rec, state)
      if (!sanitizedStepRec) continue
      const trajKey =
        typeof sanitizedStepRec["trajectory_id"] === "string"
          ? sanitizedStepRec["trajectory_id"]
          : "__default__"
      const nextStepId = (stepCountByTraj.get(trajKey) ?? 0) + 1
      stepCountByTraj.set(trajKey, nextStepId)
      keptRecords.push({
        ...sanitizedStepRec,
        step: { ...(sanitizedStepRec["step"] as Record<string, unknown>), step_id: nextStepId }
      })
    } else if (hasNestedDoNotCaptureFlag(rec)) {
      state.droppedBlocks += 1
      collectAllStringsDeep(rec, state.droppedStrings)
    } else {
      keptRecords.push(stripInlineDoNotCaptureDeep(rec, state) as Record<string, unknown>)
    }
  }

  if ([...stepCountByTraj.values()].reduce((a, b) => a + b, 0) === 0) {
    failCurator(
      "empty_after_do_not_capture_strip",
      "Zero ATIF steps remain after stripping _DO_NOT_CAPTURE spans."
    )
  }
  const normalizedRecords = keptRecords.map((rec) =>
    rec["type"] === "trajectory" &&
    typeof rec["trajectory_id"] === "string" &&
    isPlainObject(rec["trajectory"])
      ? {
          ...rec,
          trajectory: {
            ...rec["trajectory"],
            first_step_id: 1,
            step_count: stepCountByTraj.get(rec["trajectory_id"]) ?? 0
          }
        }
      : rec
  )
  const survivingStrings: Array<string> = []
  collectAllStringsDeep(normalizedRecords, survivingStrings)
  return {
    strippedInputText: `${normalizedRecords.map((r) => JSON.stringify(r)).join("\n")}\n`,
    detectedAtifVersion,
    state,
    survivingStrings
  }
}

// ---------------------------------------------------------------------------
// Step 2: Deep Secret, Vault Placeholder, Mnemonic, `nsec1`, PII & Path Scrub
// ---------------------------------------------------------------------------

interface MutableCuratorScrubCounts {
  vaultPlaceholdersScrubbed: number
  secretsScrubbed: number
  mnemonicsScrubbed: number
  nsecOrHexKeysScrubbed: number
  emailsScrubbed: number
  pathsAnonymized: number
}

function collectCustomRepoRoots(
  recordsText: string,
  explicitRoots?: ReadonlyArray<string>,
  workspaceRoot?: string
): ReadonlyArray<string> {
  const candidates = new Set<string>()
  const addRoot = (raw: string | undefined): void => {
    const cleaned = raw?.trim().replace(/[\\/]+$/, "") ?? ""
    if (
      cleaned.length >= 4 &&
      cleaned !== "/" &&
      cleaned !== "/workspace" &&
      (cleaned.startsWith("/") || /^[A-Za-z]:\\/.test(cleaned))
    ) {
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
        for (const env of obj["trajectory"]["environments"])
          if (isPlainObject(env) && typeof env["cwd"] === "string") addRoot(env["cwd"])
      }
    } catch {
      /* validated downstream */
    }
  }
  return [...candidates].sort((a, b) => b.length - a.length)
}

function scrubExtendedBip39InText(input: string): {
  readonly text: string
  readonly count: number
} {
  const base = scrubBip39MnemonicsInText(input)
  let cur = base.text
  let count = base.count
  const matches: Array<{ readonly word: string; readonly start: number; readonly end: number }> = []
  const wordRe = /\b[a-zA-Z]{3,8}\b/g
  let m: RegExpExecArray | null
  while ((m = wordRe.exec(cur)) !== null)
    matches.push({ word: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length })
  if (matches.length < 12) return { text: cur, count }
  const reps: Array<{ readonly start: number; readonly end: number }> = []
  for (let idx = 0; idx + 12 <= matches.length;) {
    let matchedLen = 0
    for (const win of BIP39_VALID_LENGTHS) {
      if (idx + win > matches.length) continue
      const slice = matches.slice(idx, idx + win)
      if (!slice.every((x) => BIP39_WORD_TO_INDEX.has(x.word))) continue
      let contiguous = true
      for (let k = 0; k + 1 < slice.length; k += 1) {
        if (
          !/^(?:[\s,;"'`+]|%20|\d+\s*[.):-]\s*)+$/i.test(
            cur.slice(slice[k]!.end, slice[k + 1]!.start)
          )
        ) {
          contiguous = false
          break
        }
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
  for (const r of reps) {
    out += `${cur.slice(pos, r.start)}[REDACTED:bip39_mnemonic]`
    pos = r.end
  }
  return { text: out + cur.slice(pos), count: count + reps.length }
}

function extractBip39WordsFromElement(item: unknown): ReadonlyArray<string> | null {
  if (typeof item !== "string") return null
  const cleaned = item
    .normalize("NFKD")
    .trim()
    .replace(/^\d+\s*[.):-]\s*/, "")
    .toLowerCase()
  if (!cleaned) return null
  const words = cleaned.split(/[\s,]+/).filter((w) => w.length > 0)
  return words.length >= 1 && words.length <= 24 && words.every((w) => BIP39_WORD_TO_INDEX.has(w))
    ? words
    : null
}

function scrubBip39InArray(
  items: ReadonlyArray<unknown>,
  counts: MutableCuratorScrubCounts
): Array<unknown> {
  if (items.length === 0) return []
  const out: Array<unknown> = []
  for (let i = 0; i < items.length;) {
    const acc: Array<string> = []
    let bestEnd = -1
    for (let j = i; j < items.length; j += 1) {
      const wList = extractBip39WordsFromElement(items[j])
      if (!wList || acc.length + wList.length > 24) break
      acc.push(...wList)
      if (
        (BIP39_VALID_LENGTHS as ReadonlyArray<number>).includes(acc.length) &&
        validateBip39Mnemonic(acc.join(" "))
      )
        bestEnd = j
    }
    if (bestEnd >= i) {
      out.push("[REDACTED:bip39_mnemonic]")
      counts.mnemonicsScrubbed += 1
      i = bestEnd + 1
    } else {
      out.push(items[i])
      i += 1
    }
  }
  return out
}

function scrubCuratorString(
  rawText: string,
  repoRoots: ReadonlyArray<string>,
  hostHomeDir: string,
  counts: MutableCuratorScrubCounts
): string {
  if (!rawText) return rawText
  let text = rawText
  const applyRe = (
    re: RegExp,
    repl: string | ((...args: Array<string>) => string),
    onHit: () => void
  ): void => {
    text = text.replace(
      re,
      (...args) => (onHit(), typeof repl === "function" ? repl(...(args as Array<string>)) : repl)
    )
  }
  applyRe(VAULT_BRACKET_ANY_RE, "[REDACTED:session_secret]", () => {
    counts.vaultPlaceholdersScrubbed += 1
  })
  applyRe(VAULT_ANGLE_ANY_RE, "[REDACTED:session_secret]", () => {
    counts.vaultPlaceholdersScrubbed += 1
  })
  applyRe(VAULT_UNCLOSED_FALLBACK_RE, "[REDACTED:session_secret]", () => {
    counts.vaultPlaceholdersScrubbed += 1
  })
  applyRe(NSEC_TOKEN_RE, "[REDACTED:nostr_nsec]", () => {
    counts.nsecOrHexKeysScrubbed += 1
  })
  applyRe(XPRV_TOKEN_RE, "[REDACTED:xprv]", () => {
    counts.nsecOrHexKeysScrubbed += 1
  })
  applyRe(
    LABELED_HEX_PRIVKEY_RE,
    (_m, pfx, sfx) => `${pfx}[REDACTED:hex_private_key]${sfx}`,
    () => {
      counts.nsecOrHexKeysScrubbed += 1
    }
  )

  const mnemonicRes = scrubExtendedBip39InText(text)
  if (mnemonicRes.count > 0) {
    counts.mnemonicsScrubbed += mnemonicRes.count
    text = mnemonicRes.text
  }
  const intervalScrubbed = scrubSecretsWithIntervals(text, {
    includeBuiltinPatterns: true,
    learnKeyValueTokens: true,
    detectEncodedSecrets: true,
    replacement: "[REDACTED:secret]"
  })
  if (intervalScrubbed.redactedCount > 0) {
    counts.secretsScrubbed += intervalScrubbed.redactedCount
    text = intervalScrubbed.text
  }
  const atifScrubbed = redactAtifContentWithCount(text)
  if (atifScrubbed.count > 0) {
    counts.secretsScrubbed += atifScrubbed.count
    text = atifScrubbed.text
  }

  applyRe(SHORT_OR_LONG_SK_KEY_RE, "[REDACTED:api_key]", () => {
    counts.secretsScrubbed += 1
  })
  applyRe(PROVIDER_TOKEN_FALLBACK_RE, "[REDACTED:api_key]", () => {
    counts.secretsScrubbed += 1
  })
  applyRe(
    AUTH_BEARER_FALLBACK_RE,
    (_m, pfx) => `${pfx}[REDACTED:bearer]`,
    () => {
      counts.secretsScrubbed += 1
    }
  )
  applyRe(
    BARE_BEARER_FALLBACK_RE,
    (_m, pfx) => `${pfx}[REDACTED:bearer]`,
    () => {
      counts.secretsScrubbed += 1
    }
  )

  const interpScrubbed = scrubUntrustedMarkdownInterpolations(text)
  if (interpScrubbed.count > 0) {
    counts.secretsScrubbed += interpScrubbed.count
    text = interpScrubbed.scrubbed
  }
  for (const repoRoot of repoRoots)
    applyRe(
      new RegExp(`${escapeRegExp(repoRoot)}(?=[\\\\/\\s"'\`:,;)}\\]>]|$)`, "g"),
      "/workspace",
      () => {
        counts.pathsAnonymized += 1
      }
    )
  if (hostHomeDir.length >= 4 && hostHomeDir !== "/")
    applyRe(
      new RegExp(
        `${escapeRegExp(hostHomeDir)}(?:[\\\\/][A-Za-z0-9._-]+)?(?=[\\\\/\\s"'\`:,;)}\\]>]|$)`,
        "g"
      ),
      "/workspace",
      () => {
        counts.pathsAnonymized += 1
      }
    )
  for (const pathRe of USER_PATH_RES)
    applyRe(pathRe, "/workspace", () => {
      counts.pathsAnonymized += 1
    })
  if (text.includes("/workspace\\"))
    text = text.replace(
      /\/workspace\\([A-Za-z0-9._\\/-]+)/g,
      (_m, rest: string) => `/workspace/${rest.replaceAll("\\", "/")}`
    )
  applyRe(GIT_SSH_REMOTE_RE, "[REDACTED:git_remote]", () => {
    counts.pathsAnonymized += 1
  })
  applyRe(INTERNAL_HOST_URL_RE, "https://internal.redacted", () => {
    counts.pathsAnonymized += 1
  })
  applyRe(EMAIL_SCRUB_RE, "[REDACTED:email]", () => {
    counts.emailsScrubbed += 1
  })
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
    return scrubBip39InArray(
      value.map((item) =>
        scrubJsonRecordDeep(item, repoRoots, hostHomeDir, counts, idMap, parentKey)
      ),
      counts
    )
  }
  if (!isPlainObject(value)) return value

  const out: Record<string, unknown> = {}
  const setCleanKey = (rawKey: string, val: unknown): void => {
    const baseKey = scrubCuratorString(rawKey, repoRoots, hostHomeDir, counts) || "[REDACTED:key]"
    let finalKey = baseKey
    for (let n = 2; Object.prototype.hasOwnProperty.call(out, finalKey); n += 1)
      finalKey = `${baseKey}#${n}`
    out[finalKey] = val
  }
  for (const [k, v] of Object.entries(value)) {
    if ((k === "trajectory_id" || k === "session_id") && typeof v === "string") {
      let cleanId = idMap.get(v)
      if (!cleanId) {
        const scrubbed = scrubCuratorString(v, repoRoots, hostHomeDir, counts)
        cleanId = /^[A-Za-z0-9._:-]{1,96}$/.test(scrubbed)
          ? scrubbed
          : `${k === "trajectory_id" ? "traj" : "sess"}_${sha256HexUtf8(v).slice(0, 16)}`
        idMap.set(v, cleanId)
      }
      out[k] = cleanId
    } else if (k === "cwd") {
      counts.pathsAnonymized += 1
      out[k] = "/workspace"
    } else if (k === "git_branch" || k === "gitBranch" || (parentKey === "vcs" && k === "branch")) {
      counts.pathsAnonymized += 1
      out[k] = "main"
    } else if (
      parentKey === "environments" &&
      (k === "hostname" || k === "username" || k === "user")
    ) {
      counts.pathsAnonymized += 1
      out[k] = "anonymized"
    } else {
      setCleanKey(k, scrubJsonRecordDeep(v, repoRoots, hostHomeDir, counts, idMap, k))
    }
  }
  return out
}

export function assertZeroLeakedSecretsOrDoNotCapture(
  content: string,
  label: string,
  exclusiveDoNotCaptureTokens: ReadonlySet<string>,
  trajectoryId?: string
): void {
  const lower = content.toLowerCase()
  for (const forbiddenToken of exclusiveDoNotCaptureTokens) {
    if (lower.includes(forbiddenToken)) {
      failCurator(
        "do_not_capture_leak_detected",
        `Confidential _DO_NOT_CAPTURE token leaked into ${label} ('${forbiddenToken.slice(0, 16)}…').`,
        { trajectoryId }
      )
    }
  }
  if (/do[_-]?not[_-]?capture/i.test(content)) {
    failCurator(
      "do_not_capture_leak_detected",
      `Unstripped _DO_NOT_CAPTURE marker remained in ${label}.`,
      { trajectoryId }
    )
  }
  if (
    /⟦secret(?::|%)/i.test(content) ||
    /%(?:25)*E2%(?:25)*9F%(?:25)*A[67]/i.test(content) ||
    /(?:<|%(?:25)*3C|&lt;)SECRET(?::|%(?:25)*3A)/i.test(content) ||
    /\bnsec1[a-zA-Z0-9]{12,}\b/.test(content) ||
    /\bxprv[a-zA-Z0-9]{16,}\b/.test(content) ||
    /\bsk-[A-Za-z0-9_-]{12,}\b/.test(content) ||
    /\/(?:Users|home)\/[A-Za-z0-9._-]+/.test(content) ||
    /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+/.test(content) ||
    scrubBip39MnemonicsInText(content).count > 0
  ) {
    failCurator(
      "secret_or_pii_tripwire_triggered",
      `Fail-closed secret/path tripwire triggered on ${label}.`,
      { trajectoryId }
    )
  }
  const tripwire = scanAtifForSecrets(content)
  if (!tripwire.ok) {
    failCurator(
      "secret_or_pii_tripwire_triggered",
      `Fail-closed secret tripwire (${tripwire.rule}) triggered on ${label}: ${tripwire.reason}`,
      { trajectoryId }
    )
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
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
    if (step["source"] === "user" && !firstUserPrompt && joinedText)
      firstUserPrompt = joinedText.slice(0, 260)
    else if (step["source"] === "agent" && joinedText)
      resolutionSteps.push(joinedText.slice(0, 220))

    for (const rawAct of Array.isArray(step["actions"]) ? step["actions"] : []) {
      if (!isPlainObject(rawAct)) continue
      const fnName = typeof rawAct["name"] === "string" ? rawAct["name"] : ""
      const args = isPlainObject(rawAct["arguments"]) ? rawAct["arguments"] : {}
      const canonical = isPlainObject(rawAct["canonical"]) ? rawAct["canonical"] : undefined
      const canonType = typeof canonical?.["type"] === "string" ? canonical["type"] : ""
      const canonWrite = isPlainObject(canonical?.["file_write"])
        ? canonical["file_write"]
        : undefined
      const canonShell = isPlainObject(canonical?.["shell_command"])
        ? canonical["shell_command"]
        : undefined

      if (
        canonType === "file_write" ||
        /^(?:edit|edit_file|write|write_file|multi_edit|apply_patch)$/i.test(fnName)
      ) {
        const p =
          canonWrite?.["path"] ??
          args["path"] ??
          args["filePath"] ??
          args["Path"] ??
          args["file_path"]
        if (typeof p === "string" && p.trim()) editedFiles.add(p.trim())
      }
      const cmd =
        (typeof canonShell?.["command"] === "string" ? canonShell["command"] : undefined) ??
        (typeof args["command"] === "string" ? args["command"] : undefined) ??
        (typeof args["CommandLine"] === "string" ? args["CommandLine"] : undefined)
      const outText = (Array.isArray(rawAct["output"]) ? rawAct["output"] : [])
        .map((o) => (isPlainObject(o) && typeof o["text"] === "string" ? o["text"] : ""))
        .filter(Boolean)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
      const exitCode =
        typeof canonShell?.["exit_code"] === "number" ? canonShell["exit_code"] : undefined
      const errored = rawAct["errored"] === true || (exitCode !== undefined && exitCode !== 0)
      if (errored && outText) failingSignals.push(outText.slice(0, 200))
      else if (!errored && cmd && editedFiles.size > 0)
        verificationCommands.add(cmd.trim().slice(0, 140))
    }
  }

  const cleanedSummary = (firstUserPrompt || "Resolved multi-step software defect")
    .replace(/\[REDACTED(?::[A-Za-z0-9_-]+)?\]/g, "")
    .replace(/\s+/g, " ")
    .trim()
  const keywordFreq = new Map<string, number>()
  const addKeywordsFrom = (text: string, weight: number): void => {
    for (const w of text
      .replace(/\[REDACTED(?::[A-Za-z0-9_-]+)?\]/g, " ")
      .toLowerCase()
      .match(/[a-z][a-z0-9_-]{2,26}/g) ?? []) {
      if (!KEYWORD_STOPWORDS.has(w) && !COMMON_SCHEMA_AND_CODE_WORDS.has(w))
        keywordFreq.set(w, (keywordFreq.get(w) ?? 0) + weight)
    }
  }
  for (const file of editedFiles)
    addKeywordsFrom(path.posix.basename(file).replace(/\.[a-z0-9]+$/i, ""), 4)
  addKeywordsFrom(cleanedSummary, 3)
  for (const sig of failingSignals) addKeywordsFrom(sig, 2)
  for (const step of resolutionSteps.slice(0, 4)) addKeywordsFrom(step, 1)

  const domainKeywords = [...keywordFreq.entries()]
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .slice(0, 8)
    .map(([kw]) => kw)
  const hasVerifiedBugFixArc =
    valuation.features.hasVerifiedPassAfterEdit ||
    valuation.features.hasErrorRecoveryArc ||
    (editedFiles.size > 0 && (failingSignals.length > 0 || verificationCommands.size > 0))

  return {
    problemSummary: cleanedSummary || "Resolved multi-step software defect",
    failingSignals: failingSignals.slice(0, 6),
    editedFiles: [...editedFiles],
    verificationCommands: [...verificationCommands],
    resolutionSteps: resolutionSteps.slice(0, 8),
    domainKeywords:
      domainKeywords.length > 0 ? domainKeywords : ["defect", "diagnostic", "playbook"],
    hasVerifiedBugFixArc
  }
}

export function sanitizeAtifTrajectoryInternal(options: {
  readonly rawAtif: string
  readonly repoRootPaths?: ReadonlyArray<string> | undefined
  readonly workspaceRoot?: string | undefined
  readonly homeDir?: string | undefined
}): {
  readonly snapshot: SanitizedAtifTrajectorySnapshot
  readonly exclusiveDoNotCaptureTokens: ReadonlySet<string>
} {
  const rawSourceDigest = sha256HexUtf8(options.rawAtif)
  const dnc = stripDoNotCaptureFromRawAtif(options.rawAtif)
  const exclusiveDoNotCaptureTokens = extractExclusiveDoNotCaptureTokens(
    dnc.state.droppedStrings,
    dnc.survivingStrings
  )
  const hostHomeDir = path.resolve(options.homeDir ?? os.homedir())
  const repoRoots = collectCustomRepoRoots(
    dnc.strippedInputText,
    options.repoRootPaths,
    options.workspaceRoot
  )
  const counts: MutableCuratorScrubCounts = {
    vaultPlaceholdersScrubbed: 0,
    secretsScrubbed: 0,
    mnemonicsScrubbed: 0,
    nsecOrHexKeysScrubbed: 0,
    emailsScrubbed: 0,
    pathsAnonymized: 0
  }
  const idMap = new Map<string, string>()
  const trimmed = dnc.strippedInputText.trim()
  const scrubbedAtifPayload =
    trimmed.startsWith("{") && !trimmed.includes("\n{")
      ? JSON.stringify(
          scrubJsonRecordDeep(JSON.parse(trimmed) as unknown, repoRoots, hostHomeDir, counts, idMap)
        )
      : `${trimmed
          .split("\n")
          .filter((l) => l.trim().length > 0)
          .map((line) =>
            JSON.stringify(
              scrubJsonRecordDeep(
                JSON.parse(line) as unknown,
                repoRoots,
                hostHomeDir,
                counts,
                idMap
              )
            )
          )
          .join("\n")}\n`

  const validated = parseAndValidateAtif(scrubbedAtifPayload, { skipSecretScan: false })
  if (!validated.ok) {
    failCurator(
      validated.rule ? "secret_or_pii_tripwire_triggered" : "invalid_atif_snapshot",
      `Sanitized ATIF validation failed (${validated.code}): ${validated.message}`
    )
  }
  const canonicalAtifJsonl = validated.parsed.canonicalAtifJsonl.endsWith("\n")
    ? validated.parsed.canonicalAtifJsonl
    : `${validated.parsed.canonicalAtifJsonl}\n`
  assertZeroLeakedSecretsOrDoNotCapture(
    canonicalAtifJsonl,
    "sanitized ATIF trajectory",
    exclusiveDoNotCaptureTokens,
    validated.parsed.trajectoryId
  )

  const sanitizationReport: AtifSanitizationReport = {
    droppedDoNotCaptureSteps: dnc.state.droppedSteps,
    droppedDoNotCaptureBlocks: dnc.state.droppedBlocks,
    droppedDoNotCaptureInlineSpans: dnc.state.droppedInlineSpans,
    totalDoNotCaptureSpansDropped:
      dnc.state.droppedSteps + dnc.state.droppedBlocks + dnc.state.droppedInlineSpans,
    vaultPlaceholdersScrubbed: counts.vaultPlaceholdersScrubbed,
    secretsScrubbed: counts.secretsScrubbed,
    mnemonicsScrubbed: counts.mnemonicsScrubbed,
    nsecOrHexKeysScrubbed: counts.nsecOrHexKeysScrubbed,
    emailsScrubbed: counts.emailsScrubbed,
    pathsAnonymized: counts.pathsAnonymized,
    survivingStepCount: validated.parsed.stepCount
  }
  return {
    snapshot: {
      trajectoryId: validated.parsed.trajectoryId,
      atifVersion: dnc.detectedAtifVersion,
      rawSourceDigest,
      canonicalAtifJsonl,
      artifactDigest: sha256HexUtf8(canonicalAtifJsonl),
      stepsDigest: validated.parsed.stepsDigest,
      blueprint: extractBugFixBlueprint(canonicalAtifJsonl),
      sanitizationReport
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
    rawAtif: options.rawAtifJsonl,
    repoRootPaths: options.repoRootPaths,
    workspaceRoot: options.workspaceRoot,
    homeDir: options.homeDir
  }).snapshot
}
