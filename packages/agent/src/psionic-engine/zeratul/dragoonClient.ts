/**
 * Local `Dragoon-300M` (`DQ8V0001`, port `:8095`) client, deterministic safety verifiers,
 * and per-call telemetry for Psionic Agent `Zeratul` (`Compact-300M v3` & `Apply-300M v2`).
 *
 * Non-negotiable safety contract:
 *  - Every call is gated on cached `/health` discovery + hard timeout (`1200ms` compact / `1500ms` apply).
 *  - `Compact` deterministically verifies 100% verbatim retention of final non-zero exit code &
 *    all critical error lines in the raw tail, AND rejects any hallucinated error line not
 *    grounded in raw `toolOutput` — falling back to head+tail preview on any violation.
 *  - `Apply` deterministically validates syntax/AST + non-truncation before any write — falling
 *    back cleanly on any drift or syntax failure.
 */
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { execFileSync } from "node:child_process"
import { getCachedDragoonBaseUrl } from "../../sidecars/dragoonStack.ts"
import {
  extractAsciiWordsLower,
  extractXmlTagInner,
  hasExtensionInSet,
  isAsciiDigit,
  splitLines,
  stripTrailingSlashes
} from "./textAndShellSyntax.ts"

export const DEFAULT_DRAGOON_BASE_URL = "http://127.0.0.1:8095"
export const DEFAULT_DRAGOON_COMPACT_TIMEOUT_MS = 1_200
export const DEFAULT_DRAGOON_APPLY_TIMEOUT_MS = 1_500
export const DEFAULT_DRAGOON_EVAL_TIMEOUT_MS = 10_000
export const DEFAULT_DRAGOON_UI_CMD_TIMEOUT_MS = 350
export const DEFAULT_DRAGOON_HEALTH_TIMEOUT_MS = 150
export const DRAGOON_SPILL_MIN_BYTES = 8 * 1024
export const DRAGOON_SPILL_MIN_LINES = 120

export interface DragoonConfig {
  readonly baseUrl: string | undefined
  readonly compactEnabled: boolean
  readonly applyEnabled: boolean
  readonly ffnWidth: 1408 | 2816
  readonly compactTimeoutMs: number
  readonly applyTimeoutMs: number
}

export interface DragoonHealthStatus {
  readonly ok: boolean
  readonly compactLoaded: boolean
  readonly applyLoaded: boolean
  readonly tassadarLoaded?: boolean | undefined
  readonly evalLoaded?: boolean | undefined
  readonly ffnWidth: number
  readonly rssMb: number
  readonly compactSha256: string
  readonly applySha256: string
  readonly tassadarSha256?: string | undefined
  readonly evalSha256?: string | undefined
  readonly checkedAtMs: number
}

export interface DragoonTelemetrySnapshot {
  readonly compactCalls: number
  readonly compactLatencyP50Ms: number
  readonly compactTokensSaved: number
  readonly applyCalls: number
  readonly applyAstPassed: number
  readonly applyAstFailed: number
  readonly applyAstPassRate: number
  readonly compactFallbacks: number
  readonly applyFallbacks: number
  readonly fallbacks: number
}

interface MutableDragoonTelemetry {
  compactCalls: number
  compactLatenciesMs: Array<number>
  compactTokensSaved: number
  applyCalls: number
  applyAstPassed: number
  applyAstFailed: number
  compactFallbacks: number
  applyFallbacks: number
}

const telemetry: MutableDragoonTelemetry = {
  compactCalls: 0,
  compactLatenciesMs: [],
  compactTokensSaved: 0,
  applyCalls: 0,
  applyAstPassed: 0,
  applyAstFailed: 0,
  compactFallbacks: 0,
  applyFallbacks: 0
}

const healthCache = new Map<string, DragoonHealthStatus>()
const HEALTH_OK_TTL_MS = 30_000
const HEALTH_FAIL_TTL_MS = 15_000

export function resetDragoonTelemetry(): void {
  telemetry.compactCalls = 0
  telemetry.compactLatenciesMs.length = 0
  telemetry.compactTokensSaved = 0
  telemetry.applyCalls = 0
  telemetry.applyAstPassed = 0
  telemetry.applyAstFailed = 0
  telemetry.compactFallbacks = 0
  telemetry.applyFallbacks = 0
}

export function resetDragoonHealthCache(): void {
  healthCache.clear()
}

export function getDragoonTelemetrySnapshot(): DragoonTelemetrySnapshot {
  const sorted = [...telemetry.compactLatenciesMs].sort((a, b) => a - b)
  const p50 =
    sorted.length === 0
      ? 0
      : sorted.length % 2 === 1
        ? sorted[Math.floor(sorted.length / 2)]!
        : (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2
  const astTotal = telemetry.applyAstPassed + telemetry.applyAstFailed
  const astPassRate = astTotal > 0 ? telemetry.applyAstPassed / astTotal : 1
  return {
    compactCalls: telemetry.compactCalls,
    compactLatencyP50Ms: Number(p50.toFixed(2)),
    compactTokensSaved: telemetry.compactTokensSaved,
    applyCalls: telemetry.applyCalls,
    applyAstPassed: telemetry.applyAstPassed,
    applyAstFailed: telemetry.applyAstFailed,
    applyAstPassRate: Number(astPassRate.toFixed(4)),
    compactFallbacks: telemetry.compactFallbacks,
    applyFallbacks: telemetry.applyFallbacks,
    fallbacks: telemetry.compactFallbacks + telemetry.applyFallbacks
  }
}

export function resolveDragoonConfig(overrides?: {
  readonly baseUrl?: string | undefined
  readonly compactEnabled?: boolean | undefined
  readonly applyEnabled?: boolean | undefined
  readonly ffnWidth?: 1408 | 2816 | undefined
  readonly compactTimeoutMs?: number | undefined
  readonly applyTimeoutMs?: number | undefined
}): DragoonConfig {
  const envUrl = process.env["OA_DRAGOON_BASE_URL"]
  const rawUrl = overrides?.baseUrl !== undefined ? overrides.baseUrl : envUrl
  let baseUrl: string | undefined
  if (rawUrl !== undefined) {
    const trimmed = rawUrl.trim()
    if (
      trimmed.length === 0 ||
      trimmed === "0" ||
      trimmed.toLowerCase() === "off" ||
      trimmed.toLowerCase() === "false" ||
      trimmed.toLowerCase() === "none"
    ) {
      baseUrl = undefined
    } else {
      baseUrl = stripTrailingSlashes(trimmed)
    }
  } else {
    baseUrl = undefined
  }

  const modeEnv = (process.env["OA_DRAGOON_MODE"] ?? "").trim().toLowerCase()
  const compactEnv = process.env["OA_DRAGOON_COMPACT"]
  const applyEnv = process.env["OA_DRAGOON_APPLY"]

  let compactEnabled = overrides?.compactEnabled ?? true
  let applyEnabled = overrides?.applyEnabled ?? true

  if (modeEnv === "off" || modeEnv === "none") {
    compactEnabled = false
    applyEnabled = false
  } else if (modeEnv === "compact") {
    compactEnabled = true
    applyEnabled = false
  } else if (modeEnv === "apply") {
    compactEnabled = false
    applyEnabled = true
  } else if (modeEnv === "both") {
    compactEnabled = true
    applyEnabled = true
  }

  if (compactEnv !== undefined && overrides?.compactEnabled === undefined) {
    compactEnabled = compactEnv !== "0" && compactEnv.toLowerCase() !== "false"
  }
  if (applyEnv !== undefined && overrides?.applyEnabled === undefined) {
    applyEnabled = applyEnv !== "0" && applyEnv.toLowerCase() !== "false"
  }

  const widthEnv = Number(process.env["OA_DRAGOON_FFN_WIDTH"] ?? "")
  const ffnWidth: 1408 | 2816 =
    overrides?.ffnWidth ?? (widthEnv === 2816 ? 2816 : 1408)

  const compactTimeoutEnv = Number(process.env["OA_DRAGOON_COMPACT_TIMEOUT_MS"] ?? "")
  const compactTimeoutMs =
    overrides?.compactTimeoutMs ??
    (Number.isFinite(compactTimeoutEnv) && compactTimeoutEnv >= 50
      ? Math.floor(compactTimeoutEnv)
      : DEFAULT_DRAGOON_COMPACT_TIMEOUT_MS)

  const applyTimeoutEnv = Number(process.env["OA_DRAGOON_APPLY_TIMEOUT_MS"] ?? "")
  const applyTimeoutMs =
    overrides?.applyTimeoutMs ??
    (Number.isFinite(applyTimeoutEnv) && applyTimeoutEnv >= 100
      ? Math.floor(applyTimeoutEnv)
      : DEFAULT_DRAGOON_APPLY_TIMEOUT_MS)

  return {
    baseUrl,
    compactEnabled: baseUrl !== undefined && compactEnabled,
    applyEnabled: baseUrl !== undefined && applyEnabled,
    ffnWidth,
    compactTimeoutMs,
    applyTimeoutMs
  }
}

export async function probeDragoonHealth(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
  nowMs: number = Date.now()
): Promise<DragoonHealthStatus> {
  const cleanUrl = stripTrailingSlashes(baseUrl)
  const cached = healthCache.get(cleanUrl)
  if (cached) {
    const ttl = cached.ok ? HEALTH_OK_TTL_MS : HEALTH_FAIL_TTL_MS
    if (nowMs - cached.checkedAtMs < ttl) {
      return cached
    }
  }

  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), DEFAULT_DRAGOON_HEALTH_TIMEOUT_MS)
  try {
    const res = await fetchImpl(`${cleanUrl}/health`, {
      method: "GET",
      signal: ac.signal
    })
    if (!res.ok) {
      const fail: DragoonHealthStatus = {
        ok: false,
        compactLoaded: false,
        applyLoaded: false,
        tassadarLoaded: false,
        ffnWidth: 1408,
        rssMb: 0,
        compactSha256: "",
        applySha256: "",
        tassadarSha256: "",
        checkedAtMs: nowMs
      }
      healthCache.set(cleanUrl, fail)
      return fail
    }
    const json = (await res.json()) as Record<string, unknown>
    const models = (json["models"] as Record<string, Record<string, unknown>> | undefined) ?? {}
    const status: DragoonHealthStatus = {
      ok: json["ok"] === true || json["status"] === "ok",
      compactLoaded: models["compact"]?.["loaded"] === true,
      applyLoaded: models["apply"]?.["loaded"] === true,
      tassadarLoaded: json["tassadar"] === true || models["tassadar"]?.["loaded"] === true,
      evalLoaded: json["eval"] === true || models["eval"]?.["loaded"] === true,
      ffnWidth: typeof json["ffnWidth"] === "number" ? json["ffnWidth"] : 1408,
      rssMb: typeof json["rssMb"] === "number" ? json["rssMb"] : 0,
      compactSha256:
        typeof models["compact"]?.["sha256"] === "string" ? models["compact"]["sha256"] : "",
      applySha256:
        typeof models["apply"]?.["sha256"] === "string" ? models["apply"]["sha256"] : "",
      tassadarSha256:
        typeof models["tassadar"]?.["sha256"] === "string" ? models["tassadar"]["sha256"] : "",
      evalSha256:
        typeof models["eval"]?.["sha256"] === "string" ? models["eval"]["sha256"] : "",
      checkedAtMs: nowMs
    }
    healthCache.set(cleanUrl, status)
    return status
  } catch {
    const fail: DragoonHealthStatus = {
      ok: false,
      compactLoaded: false,
      applyLoaded: false,
      ffnWidth: 1408,
      rssMb: 0,
      compactSha256: "",
      applySha256: "",
      checkedAtMs: nowMs
    }
    healthCache.set(cleanUrl, fail)
    return fail
  } finally {
    clearTimeout(timer)
  }
}

const CRITICAL_ERROR_MARKERS: ReadonlyArray<string> = [
  "failed", "error:", "traceback", "assertionerror", "addresssanitizer",
  "syntaxerror", "typeerror", "valueerror", "modulenotfounderror",
  "segmentation fault", "undefined reference", "error["
]

function isCriticalErrorLine(line: string): boolean {
  const lower = line.toLowerCase()
  if (CRITICAL_ERROR_MARKERS.some((m) => lower.includes(m))) return true
  return lower.includes(" error ") || lower.startsWith("error ") || lower.endsWith(" error")
}

function isBenignExitZeroLine(line: string): boolean {
  const lower = line.toLowerCase()
  for (const prefix of ["exit code", "exit status", "exit"]) {
    let idx = lower.indexOf(prefix)
    while (idx >= 0) {
      let pos = idx + prefix.length
      while (pos < lower.length && (lower[pos] === " " || lower[pos] === "=" || lower[pos] === ":")) {
        pos += 1
      }
      if (lower[pos] === "0" && (pos + 1 >= lower.length || !isAsciiDigit(lower.charCodeAt(pos + 1)))) {
        return true
      }
      idx = lower.indexOf(prefix, idx + prefix.length)
    }
  }
  return false
}

function isDividerLine(trimmed: string): boolean {
  if (trimmed.length < 6) return false
  for (let i = 0; i < trimmed.length; i += 1) {
    const c = trimmed[i]!
    if (c !== "=" && c !== "-" && c !== "*" && c !== "_") return false
  }
  return true
}

export function extractCriticalTailErrors(rawOutput: string, tailLineCount = 100): ReadonlyArray<string> {
  const lines = splitLines(rawOutput)
  const start = Math.max(0, lines.length - tailLineCount)
  const out: Array<string> = []
  const seen = new Set<string>()
  for (let i = start; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim()
    if (trimmed.length < 4) continue
    if (isDividerLine(trimmed)) continue
    if (isBenignExitZeroLine(trimmed)) continue
    if (!isCriticalErrorLine(trimmed)) continue
    const probe = trimmed.slice(0, 96)
    if (seen.has(probe)) continue
    seen.add(probe)
    out.push(probe)
    if (out.length >= 20) break
  }
  return out
}

const FILE_PATH_ANCHOR_RE =
  /(?:^|[\s"'`(\[×✗])((?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.(?:tsx?|mts|cts|jsx?|mjs|cjs|py|rs|cc|cpp|cxx|hpp|mm|metal|coax|go|java|swift|sh|json|toml|ya?ml|md|sql|proto|[chm]))(?::\d+(?::\d+)?)?(?=[\s"'`()[\]:,;]|$)/g

const STRUCTURED_ERROR_CODE_RE =
  /\b(?:TS\d{4,5}|E\d{4}|ERR_[A-Z0-9_]{3,}|ENOENT|EACCES|EPERM|EADDRINUSE|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOMEM|ENOSPC|EPIPE|SIGSEGV|SIGABRT|SIGKILL|SIGBUS)\b/g

function isErrorContextPathLine(line: string): boolean {
  const trimmed = line.trimStart()
  if (
    trimmed.startsWith("×") ||
    trimmed.startsWith("✗") ||
    trimmed.startsWith("FAIL") ||
    trimmed.startsWith("at ") ||
    trimmed.startsWith("--> ") ||
    trimmed.startsWith('File "') ||
    (trimmed.startsWith("#") && trimmed.length >= 3 && isAsciiDigit(trimmed.charCodeAt(1)))
  ) {
    return true
  }
  return isCriticalErrorLine(trimmed)
}

function extractLeadingRgPath(line: string): string | undefined {
  const trimmed = line.trimStart()
  const firstColon = trimmed.indexOf(":")
  if (firstColon <= 2) return undefined
  const secondColon = trimmed.indexOf(":", firstColon + 1)
  if (secondColon <= firstColon + 1) return undefined
  const numPart = trimmed.slice(firstColon + 1, secondColon)
  for (let i = 0; i < numPart.length; i += 1) {
    if (!isAsciiDigit(numPart.charCodeAt(i))) return undefined
  }
  const cand = trimmed.slice(0, firstColon)
  if (!cand.includes(".") || cand.includes(" ")) return undefined
  return cand
}

export function extractCriticalPathAnchors(rawOutput: string, tailLineCount = 100): ReadonlyArray<string> {
  const lines = splitLines(rawOutput)
  const start = Math.max(0, lines.length - tailLineCount)
  const errorPaths: Array<string> = []
  const errorSeen = new Set<string>()
  const rgPaths: Array<string> = []
  const rgSeen = new Set<string>()

  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i]!
    if (isErrorContextPathLine(line)) {
      FILE_PATH_ANCHOR_RE.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = FILE_PATH_ANCHOR_RE.exec(line)) !== null) {
        const candidate = m[1]!
        if (!errorSeen.has(candidate)) {
          errorSeen.add(candidate)
          errorPaths.push(candidate)
          if (errorPaths.length >= 12) break
        }
      }
    }
    const rgPath = extractLeadingRgPath(line)
    if (rgPath && !rgSeen.has(rgPath)) {
      rgSeen.add(rgPath)
      rgPaths.push(rgPath)
    }
  }

  if (errorPaths.length > 0) {
    return errorPaths
  }
  return rgPaths.length <= 6 ? rgPaths : rgPaths.slice(-6)
}

export function extractCriticalErrorCodeAnchors(rawOutput: string, tailLineCount = 100): ReadonlyArray<string> {
  const lines = splitLines(rawOutput)
  const start = Math.max(0, lines.length - tailLineCount)
  const codes: Array<string> = []
  const seen = new Set<string>()

  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i]!
    if (isBenignExitZeroLine(line)) continue
    STRUCTURED_ERROR_CODE_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = STRUCTURED_ERROR_CODE_RE.exec(line)) !== null) {
      const code = m[0]
      if (!seen.has(code)) {
        seen.add(code)
        codes.push(code)
        if (codes.length >= 12) return codes
      }
    }
  }
  return codes
}

export interface CompactVerificationResult {
  readonly ok: boolean
  readonly missingErrors: ReadonlyArray<string>
  readonly missingPaths: ReadonlyArray<string>
  readonly missingErrorCodes: ReadonlyArray<string>
  readonly hallucinatedLines: ReadonlyArray<string>
  readonly missingExitCode: boolean
}

export function verifyCompactedPreservesCriticalErrors(
  rawOutput: string,
  compacted: string,
  exitCode?: number | undefined
): CompactVerificationResult {
  const trimmedCompacted = compacted.trim()
  if (trimmedCompacted.length === 0) {
    return {
      ok: false,
      missingErrors: ["<empty_compacted>"],
      missingPaths: [],
      missingErrorCodes: [],
      hallucinatedLines: [],
      missingExitCode: true
    }
  }

  // 1. Verify final non-zero exit code is preserved
  let missingExitCode = false
  if (exitCode !== undefined && exitCode !== 0) {
    const lowerCompacted = trimmedCompacted.toLowerCase()
    const codeStr = String(exitCode)
    const hasWholeFailWord = extractAsciiWordsLower(trimmedCompacted).includes("fail")
    const hasExitCode =
      hasWholeFailWord ||
      lowerCompacted.includes(`exit=${codeStr}`) ||
      lowerCompacted.includes(`exit ${codeStr}`) ||
      lowerCompacted.includes(`exit:${codeStr}`) ||
      lowerCompacted.includes(`exit code ${codeStr}`) ||
      lowerCompacted.includes(`exit code=${codeStr}`) ||
      lowerCompacted.includes(`exit code: ${codeStr}`) ||
      lowerCompacted.includes(`exit status ${codeStr}`)
    if (!hasExitCode) {
      missingExitCode = true
    }
  }

  // 2. Verify every critical error line from raw tail is preserved verbatim
  const criticalLines = extractCriticalTailErrors(rawOutput)
  const missingErrors: Array<string> = []
  for (const errLine of criticalLines) {
    const checkKey = errLine.slice(0, 64)
    if (!trimmedCompacted.includes(checkKey)) {
      missingErrors.push(errLine)
    }
  }

  // 2b. Verify verbatim file-path anchors from failing/stack/rg tail lines are preserved
  const pathAnchors = extractCriticalPathAnchors(rawOutput)
  const missingPaths: Array<string> = []
  for (const anchor of pathAnchors) {
    if (!trimmedCompacted.includes(anchor)) {
      missingPaths.push(anchor)
    }
  }

  // 2c. Verify verbatim structured error codes (TS####, E####, ERR_*, POSIX/signal) are preserved
  const errorCodeAnchors = extractCriticalErrorCodeAnchors(rawOutput)
  const missingErrorCodes: Array<string> = []
  for (const code of errorCodeAnchors) {
    if (!trimmedCompacted.includes(code)) {
      missingErrorCodes.push(code)
    }
  }

  // 3. Anti-hallucination grounding check: lines inside VERBATIM_ERRORS:/VERIFIED: must exist in rawOutput
  const hallucinatedLines: Array<string> = []
  let inVerbatim = false
  for (const rawLine of splitLines(trimmedCompacted)) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    const upperLine = line.toUpperCase()
    if (upperLine.startsWith("VERBATIM_ERRORS:") || upperLine.startsWith("VERIFIED:")) {
      inVerbatim = true
      continue
    }
    if (upperLine.startsWith("STATUS:") || upperLine.startsWith("OMITTED:")) {
      inVerbatim = false
      continue
    }
    if (inVerbatim && line.length >= 6) {
      const probe = line.slice(0, 40)
      if (!rawOutput.includes(probe)) {
        hallucinatedLines.push(line)
      }
    }
  }

  return {
    ok:
      !missingExitCode &&
      missingErrors.length === 0 &&
      missingPaths.length === 0 &&
      missingErrorCodes.length === 0 &&
      hallucinatedLines.length === 0,
    missingErrors,
    missingPaths,
    missingErrorCodes,
    hallucinatedLines,
    missingExitCode
  }
}

export interface DragoonCompactResult {
  readonly ok: boolean
  readonly compacted?: string | undefined
  readonly latencyMs: number
  readonly tokensSaved: number
  readonly fallbackReason?: string | undefined
}

export async function compactToolOutputWithDragoon(input: {
  readonly goal: string
  readonly toolOutput: string
  readonly exitCode?: number | undefined
  readonly config?: DragoonConfig | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<DragoonCompactResult> {
  const cfg = input.config ?? resolveDragoonConfig()
  const fetchImpl = input.fetchImpl ?? fetch
  if (!cfg.baseUrl || !cfg.compactEnabled) {
    return { ok: false, latencyMs: 0, tokensSaved: 0, fallbackReason: "disabled" }
  }

  const health = await probeDragoonHealth(cfg.baseUrl, fetchImpl)
  if (!health.ok || !health.compactLoaded) {
    return { ok: false, latencyMs: 0, tokensSaved: 0, fallbackReason: "unhealthy" }
  }

  const t0 = performance.now()
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), cfg.compactTimeoutMs)
  try {
    const res = await fetchImpl(`${cfg.baseUrl}/v1/dragoon/compact`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        goal: input.goal,
        toolOutput: input.toolOutput,
        maxTokens: 96,
        ffnWidth: cfg.ffnWidth
      }),
      signal: ac.signal
    })
    const latencyMs = performance.now() - t0
    if (!res.ok) {
      telemetry.compactFallbacks += 1
      return { ok: false, latencyMs, tokensSaved: 0, fallbackReason: `http_${res.status}` }
    }
    const json = (await res.json()) as {
      readonly compacted?: string
      readonly rawInputTokens?: number
      readonly outputTokens?: number
      readonly hallucinatedDropped?: number
    }
    const compacted = typeof json.compacted === "string" ? json.compacted.trim() : ""
    const check = verifyCompactedPreservesCriticalErrors(input.toolOutput, compacted, input.exitCode)
    if (!check.ok) {
      telemetry.compactFallbacks += 1
      return {
        ok: false,
        latencyMs,
        tokensSaved: 0,
        fallbackReason:
          check.hallucinatedLines.length > 0
            ? "hallucinated_error_line"
            : check.missingExitCode
              ? "dropped_exit_code"
              : check.missingErrorCodes.length > 0
                ? "dropped_error_code"
                : check.missingPaths.length > 0
                  ? "dropped_file_path"
                  : "dropped_critical_error"
      }
    }

    const rawToks =
      typeof json.rawInputTokens === "number" && json.rawInputTokens > 0
        ? json.rawInputTokens
        : Math.ceil(input.toolOutput.length / 4)
    const outToks =
      typeof json.outputTokens === "number" && json.outputTokens > 0
        ? json.outputTokens
        : Math.ceil(compacted.length / 4)
    const tokensSaved = Math.max(0, rawToks - outToks)

    telemetry.compactCalls += 1
    telemetry.compactLatenciesMs.push(latencyMs)
    telemetry.compactTokensSaved += tokensSaved

    return { ok: true, compacted, latencyMs, tokensSaved }
  } catch (err) {
    const latencyMs = performance.now() - t0
    telemetry.compactFallbacks += 1
    const isAbort = err instanceof Error && err.name === "AbortError"
    return {
      ok: false,
      latencyMs,
      tokensSaved: 0,
      fallbackReason: isAbort ? "timeout" : "network_error"
    }
  } finally {
    clearTimeout(timer)
  }
}

export function checkBalancedDelimiters(code: string): boolean {
  const stack: Array<string> = []
  const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}" }
  let inSingle = false
  let inDouble = false
  let inBacktick = false
  let inLineComment = false
  let inBlockComment = false

  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i]!
    const next = code[i + 1] ?? ""

    if (inLineComment) {
      if (ch === "\n") inLineComment = false
      continue
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false
        i += 1
      }
      continue
    }
    if (inSingle) {
      if (ch === "\\") { i += 1; continue }
      if (ch === "'" || ch === "\n") inSingle = false
      continue
    }
    if (inDouble) {
      if (ch === "\\") { i += 1; continue }
      if (ch === '"') inDouble = false
      continue
    }
    if (inBacktick) {
      if (ch === "\\") { i += 1; continue }
      if (ch === "`") inBacktick = false
      continue
    }

    if (ch === "/" && next === "/") { inLineComment = true; i += 1; continue }
    if (ch === "/" && next === "*") { inBlockComment = true; i += 1; continue }
    if (ch === "'") { inSingle = true; continue }
    if (ch === '"') { inDouble = true; continue }
    if (ch === "`") { inBacktick = true; continue }

    if (ch in pairs) {
      stack.push(pairs[ch]!)
    } else if (ch === ")" || ch === "]" || ch === "}") {
      if (stack.length === 0 || stack[stack.length - 1] !== ch) {
        return false
      }
      stack.pop()
    }
  }
  return stack.length === 0 && !inDouble && !inBacktick && !inBlockComment
}

export function validateMergedCodeSyntax(
  filePath: string,
  original: string,
  merged: string
): { readonly ok: boolean; readonly reason?: string | undefined } {
  if (merged.trim().length === 0) {
    return { ok: false, reason: "empty_merged_output" }
  }
  if (original.length > 200 && merged.length < Math.floor(original.length * 0.35)) {
    return { ok: false, reason: "suspicious_truncation" }
  }
  const lower = filePath.toLowerCase()
  if (lower.endsWith(".json")) {
    try {
      JSON.parse(merged)
      return { ok: true }
    } catch {
      return { ok: false, reason: "invalid_json" }
    }
  }
  if (lower.endsWith(".py")) {
    const tmp = path.join(os.tmpdir(), `oa-dragoon-py-${process.pid}-${Date.now()}.py`)
    try {
      fs.writeFileSync(tmp, merged, "utf8")
      execFileSync("python3", ["-m", "py_compile", tmp], {
        stdio: "ignore",
        timeout: 3_000
      })
      return { ok: true }
    } catch {
      return { ok: false, reason: "py_compile_failed" }
    } finally {
      try { fs.unlinkSync(tmp) } catch {}
    }
  }
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    const tmp = path.join(os.tmpdir(), `oa-dragoon-js-${process.pid}-${Date.now()}${path.extname(lower)}`)
    try {
      fs.writeFileSync(tmp, merged, "utf8")
      execFileSync(process.execPath, ["--check", tmp], {
        stdio: "ignore",
        timeout: 3_000
      })
      return { ok: true }
    } catch {
      return { ok: false, reason: "node_check_failed" }
    } finally {
      try { fs.unlinkSync(tmp) } catch {}
    }
  }
  const delimiterCheckedExts = new Set([
    "ts", "tsx", "c", "cc", "cpp", "h", "hpp", "rs", "go", "java", "coax"
  ])
  if (hasExtensionInSet(lower, delimiterCheckedExts)) {
    if (!checkBalancedDelimiters(merged)) {
      return { ok: false, reason: "unbalanced_delimiters" }
    }
  }
  return { ok: true }
}

export function buildUnifiedSketchFromReplacement(oldString: string, newString: string): string {
  const oldLines = splitLines(oldString)
  const newLines = splitLines(newString)
  const out: Array<string> = []
  for (const line of oldLines) out.push(`-${line}`)
  for (const line of newLines) out.push(`+${line}`)
  return out.join("\n")
}

export interface DragoonApplyResult {
  readonly ok: boolean
  readonly merged?: string | undefined
  readonly latencyMs: number
  readonly tokPerSec: number
  readonly fallbackReason?: string | undefined
}

export async function applyEditSketchWithDragoon(input: {
  readonly filePath: string
  readonly originalFile: string
  readonly editSketch: string
  readonly goal?: string | undefined
  readonly config?: DragoonConfig | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<DragoonApplyResult> {
  const cfg = input.config ?? resolveDragoonConfig()
  const fetchImpl = input.fetchImpl ?? fetch
  if (!cfg.baseUrl || !cfg.applyEnabled) {
    return { ok: false, latencyMs: 0, tokPerSec: 0, fallbackReason: "disabled" }
  }

  const health = await probeDragoonHealth(cfg.baseUrl, fetchImpl)
  if (!health.ok || !health.applyLoaded) {
    return { ok: false, latencyMs: 0, tokPerSec: 0, fallbackReason: "unhealthy" }
  }

  const t0 = performance.now()
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), cfg.applyTimeoutMs)
  try {
    const res = await fetchImpl(`${cfg.baseUrl}/v1/dragoon/apply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        file: input.filePath,
        language: input.filePath,
        goal: input.goal ?? `apply edit to ${path.posix.basename(input.filePath)}`,
        originalFile: input.originalFile,
        editSketch: input.editSketch,
        maxTokens: 512,
        ffnWidth: cfg.ffnWidth
      }),
      signal: ac.signal
    })
    const latencyMs = performance.now() - t0
    if (!res.ok) {
      telemetry.applyFallbacks += 1
      return { ok: false, latencyMs, tokPerSec: 0, fallbackReason: `http_${res.status}` }
    }
    const json = (await res.json()) as {
      readonly merged?: string
      readonly tokPerSec?: number
    }
    const merged = typeof json.merged === "string" ? json.merged : ""
    const tokPerSec = typeof json.tokPerSec === "number" ? json.tokPerSec : 0
    telemetry.applyCalls += 1

    const syntaxCheck = validateMergedCodeSyntax(input.filePath, input.originalFile, merged)
    if (!syntaxCheck.ok) {
      telemetry.applyAstFailed += 1
      telemetry.applyFallbacks += 1
      return {
        ok: false,
        latencyMs,
        tokPerSec,
        fallbackReason: syntaxCheck.reason ?? "syntax_check_failed"
      }
    }

    telemetry.applyAstPassed += 1
    return { ok: true, merged, latencyMs, tokPerSec }
  } catch (err) {
    const latencyMs = performance.now() - t0
    telemetry.applyFallbacks += 1
    const isAbort = err instanceof Error && err.name === "AbortError"
    return {
      ok: false,
      latencyMs,
      tokPerSec: 0,
      fallbackReason: isAbort ? "timeout" : "network_error"
    }
  } finally {
    clearTimeout(timer)
  }
}

export interface DragoonUiCmdResult {
  readonly ok: boolean
  readonly programJson?: string | undefined
  readonly latencyMs: number
  readonly tokPerSec: number
  readonly fallbackReason?: string | undefined
}

export async function planUiCommandWithDragoon(input: {
  readonly surface: "desktop_3d" | "tui" | "mobile_3d"
  readonly utterance: string
  readonly normalizedUtterance: string
  readonly sceneText: string
  readonly routeHint?: string | undefined
  readonly targetHintIds?: ReadonlyArray<string> | undefined
  readonly baseUrl?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly ffnWidth?: 1408 | 2816 | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<DragoonUiCmdResult> {
  const cfg = resolveDragoonConfig(
    input.baseUrl !== undefined ? { baseUrl: input.baseUrl, ffnWidth: input.ffnWidth } : undefined
  )
  const fetchImpl = input.fetchImpl ?? fetch
  if (!cfg.baseUrl) {
    return { ok: false, latencyMs: 0, tokPerSec: 0, fallbackReason: "disabled" }
  }
  const timeoutMs = input.timeoutMs ?? DEFAULT_DRAGOON_UI_CMD_TIMEOUT_MS
  const t0 = performance.now()
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetchImpl(`${cfg.baseUrl}/v1/dragoon/ui-cmd`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        surface: input.surface,
        utterance: input.utterance,
        normalizedUtterance: input.normalizedUtterance,
        routeHint: input.routeHint ?? "UI_COMMAND",
        targetHintIds: input.targetHintIds ?? [],
        sceneText: input.sceneText,
        maxTokens: 192,
        ffnWidth: input.ffnWidth ?? cfg.ffnWidth
      }),
      signal: ac.signal
    })
    const latencyMs = performance.now() - t0
    if (!res.ok) {
      return { ok: false, latencyMs, tokPerSec: 0, fallbackReason: `http_${res.status}` }
    }
    const payload = (await res.json()) as {
      readonly program?: unknown
      readonly output?: string
      readonly merged?: string
      readonly tokPerSec?: number
    }
    const rawJson =
      typeof payload.program === "object" && payload.program !== null
        ? JSON.stringify(payload.program)
        : typeof payload.output === "string"
          ? payload.output.trim()
          : typeof payload.merged === "string"
            ? payload.merged.trim()
            : ""
    if (rawJson.length === 0 || !checkBalancedDelimiters(rawJson)) {
      return { ok: false, latencyMs, tokPerSec: 0, fallbackReason: "invalid_json" }
    }
    const parsed = JSON.parse(rawJson) as Record<string, unknown>
    if (
      parsed["schema"] !== "oa.ui.cmd.v1" ||
      !Array.isArray(parsed["ops"]) ||
      parsed["ops"].length === 0
    ) {
      return { ok: false, latencyMs, tokPerSec: 0, fallbackReason: "schema_mismatch" }
    }
    return {
      ok: true,
      programJson: JSON.stringify(parsed),
      latencyMs,
      tokPerSec: typeof payload.tokPerSec === "number" ? payload.tokPerSec : 0
    }
  } catch (err) {
    const latencyMs = performance.now() - t0
    const isAbort = err instanceof Error && err.name === "AbortError"
    return {
      ok: false,
      latencyMs,
      tokPerSec: 0,
      fallbackReason: isAbort ? "timeout" : "network_error"
    }
  } finally {
    clearTimeout(timer)
  }
}

export const DEFAULT_DRAGOON_TASSADAR_TIMEOUT_MS = 8_000

export interface DragoonTassadarCompileResult {
  readonly ok: boolean
  readonly execCallXml?: string | undefined
  readonly program?: string | undefined
  readonly raw?: string | undefined
  readonly width?: number | undefined
  readonly latencyMs: number
  readonly tokPerSec: number
  readonly fallbackReason?: string | undefined
}

/**
 * Ask local `Dragoon-Tassadar-300M v4` (`:8095/v1/tassadar`) to compile a deterministic Ch. 226
 * `<exec_call>...</exec_call>` program for a structured Fenix `/bind` or arithmetic/offset task.
 */
export async function dragoonCompileTassadar(input: {
  readonly task: string
  readonly domain?: string | undefined
  readonly bindSummary?: string | undefined
  readonly baseUrl?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly ffnWidth?: 1408 | 2816 | undefined
  readonly maxTokens?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<DragoonTassadarCompileResult> {
  const cfg = resolveDragoonConfig(
    input.baseUrl !== undefined ? { baseUrl: input.baseUrl, ffnWidth: input.ffnWidth } : undefined
  )
  const fetchImpl = input.fetchImpl ?? fetch
  if (!cfg.baseUrl) {
    return { ok: false, latencyMs: 0, tokPerSec: 0, fallbackReason: "disabled" }
  }
  const timeoutMs = input.timeoutMs ?? DEFAULT_DRAGOON_TASSADAR_TIMEOUT_MS
  const t0 = performance.now()
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetchImpl(`${cfg.baseUrl}/v1/tassadar`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: input.task,
        task: input.task,
        ...(input.domain ? { domain: input.domain } : {}),
        bindSummary: input.bindSummary ?? "",
        maxTokens: input.maxTokens ?? 768,
        ffnWidth: input.ffnWidth ?? cfg.ffnWidth
      }),
      signal: ac.signal
    })
    const latencyMs = performance.now() - t0
    if (!res.ok) {
      return { ok: false, latencyMs, tokPerSec: 0, fallbackReason: `http_${res.status}` }
    }
    const payload = (await res.json()) as {
      readonly asm?: string
      readonly raw?: string
      readonly execCallXml?: string
      readonly program?: string
      readonly output?: string
      readonly width?: number
      readonly ffnWidth?: number
      readonly tokPerSec?: number
    }
    const raw = (payload.raw ?? payload.execCallXml ?? payload.output ?? payload.asm ?? payload.program ?? "").trim()
    if (!raw) {
      return { ok: false, latencyMs, tokPerSec: 0, fallbackReason: "empty_output" }
    }
    const innerExec = extractXmlTagInner(raw, "exec_call")
    const program = (payload.asm ?? (innerExec !== undefined ? innerExec : payload.program ?? raw)).trim()
    const execCallXml = innerExec !== undefined ? `<exec_call>${innerExec}</exec_call>` : `<exec_call>${program}</exec_call>`
    if (!program) {
      return { ok: false, latencyMs, tokPerSec: 0, fallbackReason: "empty_program" }
    }
    return {
      ok: true,
      execCallXml,
      program,
      raw,
      width: typeof payload.width === "number" ? payload.width : (payload.ffnWidth ?? cfg.ffnWidth),
      latencyMs,
      tokPerSec: typeof payload.tokPerSec === "number" ? payload.tokPerSec : 0
    }
  } catch (err) {
    const latencyMs = performance.now() - t0
    const isAbort = err instanceof Error && err.name === "AbortError"
    return {
      ok: false,
      latencyMs,
      tokPerSec: 0,
      fallbackReason: isAbort ? "timeout" : "network_error"
    }
  } finally {
    clearTimeout(timer)
  }
}

export interface DragoonEvalCallResult {
  readonly ok: boolean
  readonly testDiff?: string | undefined
  readonly testFile?: string | undefined
  readonly ffnWidth?: number | undefined
  readonly inputTokens?: number | undefined
  readonly outputTokens?: number | undefined
  readonly latencyMs: number
  readonly tokPerSec: number
  readonly fallbackReason?: string | undefined
}

function isExplicitlyDisabledUrlToken(raw: string): boolean {
  const lower = raw.trim().toLowerCase()
  return lower === "0" || lower === "off" || lower === "false" || lower === "none"
}

export function resolveDragoonEvalBaseUrl(
  explicitBaseUrl?: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  if (explicitBaseUrl !== undefined) {
    const trimmed = explicitBaseUrl.trim()
    if (trimmed.length === 0 || isExplicitlyDisabledUrlToken(trimmed)) {
      return undefined
    }
    return stripTrailingSlashes(trimmed)
  }
  const cached = getCachedDragoonBaseUrl()
  if (cached && cached.trim().length > 0 && !isExplicitlyDisabledUrlToken(cached)) {
    return stripTrailingSlashes(cached.trim())
  }
  const envCandidates = [
    env["OA_DRAGOON_BASE_URL"],
    env["OA_DRAGOON_URL"],
    env["PSIONIC_DRAGOON_URL"]
  ]
  for (const cand of envCandidates) {
    if (cand === undefined) continue
    const trimmed = cand.trim()
    if (isExplicitlyDisabledUrlToken(trimmed)) {
      return undefined
    }
    if (trimmed.length > 0) {
      return stripTrailingSlashes(trimmed)
    }
  }
  return DEFAULT_DRAGOON_BASE_URL
}

export async function synthesizeEvalTestWithDragoon(input: {
  readonly testFile: string
  readonly bugSummary: string
  readonly bugFixDiff: string
  readonly baseUrl?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly ffnWidth?: 1408 | 2816 | undefined
  readonly maxTokens?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<DragoonEvalCallResult> {
  const resolvedBaseUrl = resolveDragoonEvalBaseUrl(input.baseUrl)
  const cfg = resolveDragoonConfig({
    baseUrl: resolvedBaseUrl ?? "",
    ffnWidth: input.ffnWidth
  })
  const fetchImpl = input.fetchImpl ?? fetch
  if (!cfg.baseUrl) {
    return { ok: false, latencyMs: 0, tokPerSec: 0, fallbackReason: "disabled" }
  }
  const timeoutMs = input.timeoutMs ?? DEFAULT_DRAGOON_EVAL_TIMEOUT_MS
  const t0 = performance.now()
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  timer.unref?.()
  try {
    const res = await fetchImpl(`${cfg.baseUrl}/v1/dragoon/eval`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        testFile: input.testFile,
        bugSummary: input.bugSummary,
        bugFixDiff: input.bugFixDiff,
        maxTokens: input.maxTokens ?? 512,
        ffnWidth: input.ffnWidth ?? cfg.ffnWidth
      }),
      signal: ac.signal
    })
    const latencyMs = performance.now() - t0
    if (!res.ok) {
      return { ok: false, latencyMs, tokPerSec: 0, fallbackReason: `http_${res.status}` }
    }
    const payload = (await res.json()) as {
      readonly ok?: boolean
      readonly testDiff?: string
      readonly output?: string
      readonly testFile?: string
      readonly ffnWidth?: number
      readonly width?: number
      readonly inputTokens?: number
      readonly outputTokens?: number
      readonly tokPerSec?: number
    }
    const rawDiff = (payload.testDiff ?? payload.output ?? "").trim()
    if (!rawDiff) {
      return { ok: false, latencyMs, tokPerSec: 0, fallbackReason: "empty_output" }
    }
    return {
      ok: true,
      testDiff: rawDiff,
      testFile: payload.testFile ?? input.testFile,
      ffnWidth:
        typeof payload.ffnWidth === "number"
          ? payload.ffnWidth
          : typeof payload.width === "number"
            ? payload.width
            : cfg.ffnWidth,
      ...(typeof payload.inputTokens === "number" ? { inputTokens: payload.inputTokens } : {}),
      ...(typeof payload.outputTokens === "number" ? { outputTokens: payload.outputTokens } : {}),
      latencyMs,
      tokPerSec: typeof payload.tokPerSec === "number" ? payload.tokPerSec : 0
    }
  } catch (err) {
    const latencyMs = performance.now() - t0
    const isAbort = err instanceof Error && err.name === "AbortError"
    return {
      ok: false,
      latencyMs,
      tokPerSec: 0,
      fallbackReason: isAbort ? "timeout" : "network_error"
    }
  } finally {
    clearTimeout(timer)
  }
}
