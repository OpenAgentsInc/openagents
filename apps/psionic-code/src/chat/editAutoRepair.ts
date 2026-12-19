/**
 * Post-edit parse-failure localization & single-shot auto-repair (`OMP-03` / `#14886`).
 *
 * When an applied `edit` turns a previously parseable `.ts`/`.tsx`/`.mts`/`.cts`/`.json`/`.py`/`.coax`
 * file (`preParsed === true`) into a syntax error (`postParsed === false`):
 * 1. Runs a bounded Myers line diff (`MAX_DIFF_EDITS = 1_024`) to localize the minimal failing
 *    culprit hunk + 6 context lines (`<= 150` lines).
 * 2. Executes a bounded single-shot repair request (`timeout <= 15s`, max 1 retry):
 *    - Cloud mode: strictly via OpenAgents API (`buildOpenAgentsCloudEndpoint` -> `${origin}/api/v1`;
 *      NEVER direct Google/Vertex/GEMINI_API_KEY).
 *    - Local mode (`--local` / `local-psionic` bundle): strictly via loopback local Psionic endpoint
 *      (`assertLocalPsionicEndpointUrl`), with zero cloud imports or literals.
 * 3. Enforces 3 fail-closed acceptance gates:
 *    - Gate 1 (Localized): candidate splices ONLY the localized `[hunkStart .. hunkEnd]` region.
 *    - Gate 2 (Revert Rejection): candidate MUST NOT equal the pre-edit file or pre-edit hunk.
 *    - Gate 3 (Clean Parse): full repaired file MUST parse with zero syntax errors.
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { computeFileContentHash, type FileStateCache } from "@openagentsinc/agent/tools/fileStateCache.ts"
import {
  formatHashlineSlice,
  hasUtf8Bom,
  joinUtf8Bom,
  splitUtf8Bom
} from "@openagentsinc/agent/tools/workspaceTools.ts"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import ts from "typescript"
import { cloudCapabilities } from "#capabilities/cloud"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"
import {
  OPENAGENTS_CARBON_MODEL_ID,
  buildOpenAgentsCloudEndpoint,
  isLocalPsionicQwen4Endpoint,
  type ChatEndpoint,
  type ExecutionMode
} from "./provider.ts"

export const MAX_DIFF_EDITS = 1_024
export const MAX_CULPRIT_HUNK_LINES = 150
export const AUTO_REPAIR_CONTEXT_LINES = 6
export const MAX_AUTO_REPAIR_TIMEOUT_MS = 15_000
export const MAX_AUTO_REPAIR_ATTEMPTS = 2
const MAX_REPAIRABLE_FILE_BYTES = 524_288
const MAX_REPAIRABLE_LINES = 10_000

export interface InMemorySyntaxResult {
  readonly supported: boolean
  readonly ok: boolean
  readonly error?: string | undefined
  /** 1-based line number of the first syntax diagnostic when available. */
  readonly line?: number | undefined
}

export interface LocalizedCulpritHunk {
  /** 0-based inclusive start index in `postLines`. */
  readonly postStartIdx: number
  /** 0-based inclusive end index in `postLines`. */
  readonly postEndIdx: number
  readonly preHunkLines: ReadonlyArray<string>
  readonly postHunkLines: ReadonlyArray<string>
  readonly postLines: ReadonlyArray<string>
  readonly newline: string
}

export interface EditAutoRepairCallerInput {
  readonly filePath: string
  readonly syntaxError: string
  readonly preHunk: string
  readonly brokenHunk: string
  readonly hunkStartLine: number
  readonly hunkEndLine: number
  readonly attempt: number
}

export type EditAutoRepairCaller = (
  input: EditAutoRepairCallerInput
) => Promise<string | undefined> | string | undefined

export interface AttemptPostEditAutoRepairOptions {
  readonly cwd: string
  readonly resolvedFilePath: string
  readonly displayPath: string
  readonly preEditContent: string
  readonly toolOutputContent: string
  readonly fileStateCache?: FileStateCache | undefined
  readonly mode: ExecutionMode
  readonly activeEndpoint: ChatEndpoint
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  readonly enableEditAutoRepair?: boolean | undefined
  readonly caller?: EditAutoRepairCaller | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly signal?: AbortSignal | undefined
  readonly timeoutMs?: number | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export interface PostEditAutoRepairOutcome {
  readonly repaired: boolean
  readonly content: string
  readonly startLine?: number | undefined
  readonly endLine?: number | undefined
  readonly endpointUsed?: string | undefined
  readonly rejectedReason?: string | undefined
}

const OpenAiRepairResponseJson = Schema.fromJsonString(
  Schema.Struct({
    choices: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          message: Schema.optionalKey(
            Schema.Struct({
              content: Schema.optionalKey(Schema.NullOr(Schema.String))
            })
          ),
          text: Schema.optionalKey(Schema.NullOr(Schema.String))
        })
      )
    )
  })
)

const AnthropicRepairResponseJson = Schema.fromJsonString(
  Schema.Struct({
    content: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          type: Schema.String,
          text: Schema.optionalKey(Schema.String)
        })
      )
    )
  })
)

function detectConflictMarkerLine(body: string): number | undefined {
  const lines = body.split(/\r?\n/)
  const idx = lines.findIndex(
    (ln) => ln.startsWith("<<<<<<< ") || ln.startsWith("=======") || ln.startsWith(">>>>>>> ")
  )
  return idx >= 0 ? idx + 1 : undefined
}

/**
 * Fast in-memory syntax/parse check mirroring `checkEditIntegrity` (`#14267`) so we can
 * verify both `preEditContent` (`preParsed === true`) and candidate repairs without disk churn.
 */
export function checkInMemorySyntax(
  filePath: string,
  body: string,
  cwd: string
): InMemorySyntaxResult {
  const ext = path.extname(filePath).toLowerCase()
  const isTsSyntaxFile = ext === ".ts" || ext === ".tsx" || ext === ".mts" || ext === ".cts"
  if (ext !== ".json" && ext !== ".py" && !isTsSyntaxFile && ext !== ".coax") {
    return { supported: false, ok: true }
  }
  const byteLen = Buffer.byteLength(body, "utf8")
  if (byteLen === 0 || byteLen > MAX_REPAIRABLE_FILE_BYTES) {
    return { supported: false, ok: true }
  }

  const conflictLine = detectConflictMarkerLine(body)
  if (conflictLine !== undefined) {
    return {
      supported: true,
      ok: false,
      line: conflictLine,
      error: `line ${conflictLine}: unresolved git conflict marker`
    }
  }

  if (ext === ".json") {
    if (byteLen > 65_536) return { supported: false, ok: true }
    try {
      JSON.parse(body)
      return { supported: true, ok: true }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const lineMatch = /line\s+(\d+)/i.exec(msg)
      const line = lineMatch ? Number.parseInt(lineMatch[1]!, 10) : undefined
      return { supported: true, ok: false, error: msg, line }
    }
  }

  if (isTsSyntaxFile) {
    try {
      const transpiled = ts.transpileModule(body, {
        fileName: filePath,
        reportDiagnostics: true,
        compilerOptions: {
          target: ts.ScriptTarget.ESNext,
          module: ts.ModuleKind.ESNext,
          jsx: ext === ".tsx" ? ts.JsxEmit.ReactJSX : ts.JsxEmit.Preserve
        }
      })
      const firstErr = (transpiled.diagnostics ?? []).find(
        (d) => d.category === ts.DiagnosticCategory.Error
      )
      if (!firstErr) {
        return { supported: true, ok: true }
      }
      let line: number | undefined
      let loc = ""
      if (firstErr.file && typeof firstErr.start === "number") {
        const lc = firstErr.file.getLineAndCharacterOfPosition(firstErr.start)
        line = lc.line + 1
        loc = `line ${lc.line + 1}:${lc.character + 1} `
      }
      const msg = ts.flattenDiagnosticMessageText(firstErr.messageText, " ")
      return {
        supported: true,
        ok: false,
        line,
        error: `${loc}TS${firstErr.code}: ${msg}`
      }
    } catch {
      return { supported: false, ok: true }
    }
  }

  if (ext === ".coax") {
    return { supported: true, ok: true }
  }

  // Python AST syntax check via stdin (zero temporary files, bounded 1.5s timeout)
  const pyCheck =
    "import ast,sys\ntry:\n ast.parse(sys.stdin.read(),sys.argv[1])\nexcept SyntaxError as e:\n print(f'SyntaxError line {e.lineno}: {e.msg}')\n sys.exit(1)\n"
  try {
    execFileSync("python3", ["-c", pyCheck, filePath], {
      cwd,
      input: body,
      encoding: "utf8",
      timeout: 1_500,
      maxBuffer: 8_192,
      stdio: ["pipe", "pipe", "pipe"]
    })
    return { supported: true, ok: true }
  } catch (err) {
    const e = err as {
      readonly status?: number | null
      readonly stdout?: string | Buffer
      readonly stderr?: string | Buffer
      readonly code?: string
    }
    if (e.code === "ENOENT") return { supported: false, ok: true }
    if (e.status && e.status !== 0) {
      const msg = `${String(e.stdout ?? "")} ${String(e.stderr ?? "")}`.trim().replace(/\s+/g, " ")
      const lineMatch = /line\s+(\d+)/i.exec(msg)
      const line = lineMatch ? Number.parseInt(lineMatch[1]!, 10) : undefined
      return { supported: true, ok: false, error: msg, line }
    }
    return { supported: false, ok: true }
  }
}

function detectDominantNewline(text: string): string {
  if (!text.includes("\r\n")) return "\n"
  const crlf = text.split("\r\n").length - 1
  const lf = text.split("\n").length - 1 - crlf
  return crlf >= lf ? "\r\n" : "\n"
}

/**
 * Compute Myers edit distance up to `maxEdits` (`MAX_DIFF_EDITS = 1_024`).
 * Returns `undefined` when edit distance exceeds `maxEdits`.
 */
export function computeBoundedLineEditDistance(
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
  maxEdits = MAX_DIFF_EDITS
): number | undefined {
  const n = before.length
  const m = after.length
  if (Math.abs(n - m) > maxEdits) return undefined
  let prefix = 0
  while (prefix < n && prefix < m && before[prefix] === after[prefix]) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    before[n - 1 - suffix] === after[m - 1 - suffix]
  ) {
    suffix += 1
  }
  const nTrim = n - prefix - suffix
  const mTrim = m - prefix - suffix
  if (nTrim === 0 && mTrim === 0) return 0
  if (nTrim === 0) return mTrim <= maxEdits ? mTrim : undefined
  if (mTrim === 0) return nTrim <= maxEdits ? nTrim : undefined

  const offset = maxEdits + 1
  const v = new Int32Array(2 * offset + 1).fill(-1)
  v[offset + 1] = 0
  for (let d = 0; d <= maxEdits; d += 1) {
    const kMin = -d
    const kMax = d
    for (let k = kMin; k <= kMax; k += 2) {
      const idx = k + offset
      let x: number
      if (k === -d || (k !== d && (v[idx - 1] ?? -1) < (v[idx + 1] ?? -1))) {
        x = v[idx + 1] ?? 0
      } else {
        x = (v[idx - 1] ?? 0) + 1
      }
      let y = x - k
      while (x < nTrim && y < mTrim && before[prefix + x] === after[prefix + y]) {
        x += 1
        y += 1
      }
      v[idx] = x
      if (x >= nTrim && y >= mTrim) {
        return d
      }
    }
  }
  return undefined
}

/**
 * Localize the minimal culprit hunk (`<= 150` lines, including `±6` context lines) between
 * `preContent` and `postContent`.
 */
export function localizeCulpritHunk(
  preContent: string,
  postContent: string,
  errorLine?: number
): LocalizedCulpritHunk | undefined {
  const newline = detectDominantNewline(postContent)
  const preLines = preContent.replaceAll("\r\n", "\n").split("\n")
  const postLines = postContent.replaceAll("\r\n", "\n").split("\n")
  if (preLines.length > MAX_REPAIRABLE_LINES || postLines.length > MAX_REPAIRABLE_LINES) {
    return undefined
  }
  const editDistance = computeBoundedLineEditDistance(preLines, postLines, MAX_DIFF_EDITS)
  if (editDistance === undefined || editDistance === 0) {
    return undefined
  }

  let commonPrefix = 0
  while (
    commonPrefix < preLines.length &&
    commonPrefix < postLines.length &&
    preLines[commonPrefix] === postLines[commonPrefix]
  ) {
    commonPrefix += 1
  }

  let commonSuffix = 0
  while (
    commonSuffix < preLines.length - commonPrefix &&
    commonSuffix < postLines.length - commonPrefix &&
    preLines[preLines.length - 1 - commonSuffix] === postLines[postLines.length - 1 - commonSuffix]
  ) {
    commonSuffix += 1
  }

  let postMin = commonPrefix
  let postMax = Math.max(commonPrefix, postLines.length - 1 - commonSuffix)

  if (errorLine !== undefined && errorLine >= 1 && errorLine <= postLines.length) {
    const errIdx = errorLine - 1
    if (Math.abs(errIdx - postMin) <= 25 || Math.abs(errIdx - postMax) <= 25) {
      postMin = Math.min(postMin, errIdx)
      postMax = Math.max(postMax, errIdx)
    }
  }

  const postStartIdx = Math.max(0, postMin - AUTO_REPAIR_CONTEXT_LINES)
  const postEndIdx = Math.min(postLines.length - 1, postMax + AUTO_REPAIR_CONTEXT_LINES)
  const postSpanLen = postEndIdx - postStartIdx + 1
  if (postSpanLen > MAX_CULPRIT_HUNK_LINES) {
    return undefined
  }

  const trailingUnchanged = postLines.length - 1 - postEndIdx
  const preStartIdx = Math.min(preLines.length, postStartIdx)
  const preEndExclusive = Math.max(preStartIdx, preLines.length - trailingUnchanged)
  const preHunkLines = preLines.slice(preStartIdx, preEndExclusive)
  if (preHunkLines.length > MAX_CULPRIT_HUNK_LINES) {
    return undefined
  }

  return {
    postStartIdx,
    postEndIdx,
    preHunkLines,
    postHunkLines: postLines.slice(postStartIdx, postEndIdx + 1),
    postLines,
    newline
  }
}

export function selectEditAutoRepairEndpoint(options: {
  readonly mode: ExecutionMode
  readonly activeEndpoint: ChatEndpoint
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  readonly enableEditAutoRepair?: boolean | undefined
  readonly hasCustomFetchImpl: boolean
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}): ChatEndpoint | undefined {
  if (options.enableEditAutoRepair === false) {
    return undefined
  }

  if (cloudCapabilities.cloudEnabled && options.mode !== "local" && options.cloudAuth?.accessToken) {
    return buildOpenAgentsCloudEndpoint(
      options.cloudAuth,
      OPENAGENTS_CARBON_MODEL_ID,
      options.env
    )
  }

  // In local / unauthenticated mode, do not consume scripted mock `fetchImpl` queues in
  // unit tests unless `enableEditAutoRepair: true` was explicitly opted into.
  if (options.hasCustomFetchImpl && options.enableEditAutoRepair !== true) {
    return undefined
  }

  if (!cloudCapabilities.cloudEnabled || options.mode === "local") {
    assertLocalPsionicEndpointUrl(options.activeEndpoint.baseUrl, {
      context: "editAutoRepair",
      enforceLocalOnly: true
    })
    return options.activeEndpoint
  }

  // Non-local custom/self-hosted endpoint without OpenAgents Cloud session: only use if
  // explicitly enabled and never allow direct Google API URLs.
  if (options.enableEditAutoRepair === true && options.activeEndpoint.provider === "openagents") {
    return options.activeEndpoint
  }
  return undefined
}

function normalizeComparableText(text: string): string {
  return text
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((ln) => ln.trimEnd())
    .join("\n")
    .trim()
}

export function extractRepairedHunkText(rawResponse: string): string | undefined {
  const withoutThink = rawResponse
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .trim()
  if (withoutThink.length === 0) return undefined

  const tagged = /<repaired_hunk>\r?\n?([\s\S]*?)\r?\n?<\/repaired_hunk>/i.exec(withoutThink)
  if (tagged) {
    return tagged[1]!
  }

  const fenced = /^```[a-z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/i.exec(withoutThink)
  if (fenced) {
    return fenced[1]!
  }
  return undefined
}

async function callEndpointForRepair(options: {
  readonly endpoint: ChatEndpoint
  readonly filePath: string
  readonly syntaxError: string
  readonly preHunk: string
  readonly brokenHunk: string
  readonly hunkStartLine: number
  readonly hunkEndLine: number
  readonly attempt: number
  readonly previousRejection?: string | undefined
  readonly timeoutMs: number
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<string | undefined> {
  const fetchImpl = options.fetchImpl ?? fetch
  const isLocalQwen4 = isLocalPsionicQwen4Endpoint(options.endpoint)
  const controller = new AbortController()
  const onParentAbort = (): void => controller.abort()
  if (options.signal) {
    if (options.signal.aborted) return undefined
    options.signal.addEventListener("abort", onParentAbort, { once: true })
  }
  const timer = setTimeout(() => controller.abort(), options.timeoutMs)

  try {
    const baseUrl = options.endpoint.baseUrl.replace(/\/+$/, "")
    const isAnthropic = options.endpoint.protocol === "anthropic"
    const url = isAnthropic ? `${baseUrl}/messages` : `${baseUrl}/chat/completions`

    const headers = new Headers({
      "content-type": "application/json",
      accept: "application/json"
    })
    if (isAnthropic) {
      if (options.endpoint.apiKey) headers.set("x-api-key", options.endpoint.apiKey)
      headers.set("anthropic-version", "2023-06-01")
    } else if (options.endpoint.apiKey) {
      headers.set("authorization", `Bearer ${options.endpoint.apiKey}`)
    }

    const systemPrompt = [
      "You are a surgical syntax auto-repair helper.",
      "An edit to a valid source file introduced a syntax error inside a localized hunk.",
      "Fix ONLY the syntax error inside <broken_hunk> while preserving the intended change relative to <original_valid_hunk>.",
      "NEVER revert the hunk back to <original_valid_hunk>.",
      "Preserve exact indentation of surrounding context lines.",
      "Output ONLY <repaired_hunk>\\n...exact replacement lines...\\n</repaired_hunk> with no prose or markdown fences."
    ].join("\n")

    const retryNote = options.previousRejection
      ? `\nPrevious repair attempt was rejected (${options.previousRejection}). Fix the syntax while keeping the new behavior.`
      : ""
    const userPrompt = [
      `File: ${options.filePath} (lines ${options.hunkStartLine}-${options.hunkEndLine})`,
      `Syntax error: ${options.syntaxError}${retryNote}`,
      "",
      "<original_valid_hunk>",
      options.preHunk,
      "</original_valid_hunk>",
      "",
      "<broken_hunk>",
      options.brokenHunk,
      "</broken_hunk>"
    ].join("\n")

    let body: string
    if (isAnthropic) {
      body = JSON.stringify({
        model: options.endpoint.model,
        max_tokens: 1_200,
        temperature: 0,
        stream: false,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }]
      })
    } else {
      const payload: Record<string, unknown> = {
        model: options.endpoint.model,
        stream: false,
        max_tokens: 1_200,
        temperature: 0,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt }
        ]
      }
      if (isLocalQwen4) {
        payload.cache_prompt = false
        payload.reasoning_effort = "off"
      } else if (options.endpoint.provider === "openagents") {
        payload.reasoning_effort = "off"
      }
      body = JSON.stringify(payload)
    }

    const res = await fetchImpl(url, {
      method: "POST",
      headers,
      body,
      signal: controller.signal
    })
    if (!res.ok) return undefined
    const rawText = await res.text()

    if (isAnthropic) {
      const parsed = Schema.decodeOption(AnthropicRepairResponseJson)(rawText)
      if (Option.isSome(parsed)) {
        return (
          parsed.value.content
            ?.filter((b) => b.type === "text" && typeof b.text === "string")
            .map((b) => b.text ?? "")
            .join("\n") ?? undefined
        )
      }
      return undefined
    }

    const parsed = Schema.decodeOption(OpenAiRepairResponseJson)(rawText)
    if (Option.isSome(parsed)) {
      const first = parsed.value.choices?.[0]
      return first?.message?.content ?? first?.text ?? undefined
    }
    return undefined
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
    if (options.signal) {
      options.signal.removeEventListener("abort", onParentAbort)
    }
  }
}

function writeAtomicallySync(targetPath: string, payload: Buffer): void {
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.autorepair.tmp`
  try {
    fs.writeFileSync(tmpPath, payload)
    fs.renameSync(tmpPath, targetPath)
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true })
    } catch {
      // Best-effort cleanup
    }
    throw err
  }
}

function stripEditIntegrityWarningLines(toolOutputContent: string): string {
  return toolOutputContent
    .split("\n")
    .filter((ln) => !ln.startsWith("[Edit Integrity WARNING:"))
    .join("\n")
    .trimEnd()
}

/**
 * Attempt a bounded post-edit syntax auto-repair when an `edit` introduced a parse failure
 * into a previously valid file. Fails open (leaving disk & original warning intact) whenever
 * any precondition or acceptance gate does not hold.
 */
export async function attemptPostEditAutoRepair(
  options: AttemptPostEditAutoRepairOptions
): Promise<PostEditAutoRepairOutcome> {
  if (options.enableEditAutoRepair === false) {
    return { repaired: false, content: options.toolOutputContent, rejectedReason: "disabled" }
  }

  let rawDiskBuf: Buffer
  try {
    rawDiskBuf = fs.readFileSync(options.resolvedFilePath)
  } catch {
    return { repaired: false, content: options.toolOutputContent, rejectedReason: "unreadable" }
  }
  if (rawDiskBuf.byteLength === 0 || rawDiskBuf.byteLength > MAX_REPAIRABLE_FILE_BYTES) {
    return { repaired: false, content: options.toolOutputContent, rejectedReason: "size_limit" }
  }

  const hadBom = hasUtf8Bom(rawDiskBuf)
  const preClean = splitUtf8Bom(options.preEditContent).text
  const postClean = splitUtf8Bom(rawDiskBuf.toString("utf8")).text

  const preSyntax = checkInMemorySyntax(options.resolvedFilePath, preClean, options.cwd)
  if (!preSyntax.supported || !preSyntax.ok) {
    return { repaired: false, content: options.toolOutputContent, rejectedReason: "pre_not_valid" }
  }

  const postSyntax = checkInMemorySyntax(options.resolvedFilePath, postClean, options.cwd)
  if (!postSyntax.supported || postSyntax.ok) {
    return { repaired: false, content: options.toolOutputContent, rejectedReason: "post_already_valid" }
  }

  const localized = localizeCulpritHunk(preClean, postClean, postSyntax.line)
  if (!localized) {
    return { repaired: false, content: options.toolOutputContent, rejectedReason: "unlocalizable" }
  }

  const endpoint =
    options.caller !== undefined
      ? undefined
      : selectEditAutoRepairEndpoint({
          mode: options.mode,
          activeEndpoint: options.activeEndpoint,
          cloudAuth: options.cloudAuth,
          enableEditAutoRepair: options.enableEditAutoRepair,
          hasCustomFetchImpl: options.fetchImpl !== undefined,
          env: options.env
        })

  if (!options.caller && !endpoint) {
    return { repaired: false, content: options.toolOutputContent, rejectedReason: "no_endpoint" }
  }

  const totalBudgetMs = Math.min(
    MAX_AUTO_REPAIR_TIMEOUT_MS,
    Math.max(1_000, options.timeoutMs ?? MAX_AUTO_REPAIR_TIMEOUT_MS)
  )
  const deadline = Date.now() + totalBudgetMs
  const hunkStartLine = localized.postStartIdx + 1
  const hunkEndLine = localized.postEndIdx + 1
  const preHunkText = localized.preHunkLines.join("\n")
  const brokenHunkText = localized.postHunkLines.join("\n")
  const comparablePreFull = normalizeComparableText(preClean)
  const comparablePreHunk = normalizeComparableText(preHunkText)
  const comparableBrokenFull = normalizeComparableText(postClean)

  let lastRejectReason = "empty_response"

  for (let attempt = 1; attempt <= MAX_AUTO_REPAIR_ATTEMPTS; attempt += 1) {
    const remainingMs = deadline - Date.now()
    if (remainingMs < (attempt === 1 ? 500 : 2_000)) break

    let rawCandidate: string | undefined
    if (options.caller) {
      rawCandidate = await options.caller({
        filePath: options.displayPath,
        syntaxError: postSyntax.error ?? "syntax error",
        preHunk: preHunkText,
        brokenHunk: brokenHunkText,
        hunkStartLine,
        hunkEndLine,
        attempt
      })
    } else if (endpoint) {
      rawCandidate = await callEndpointForRepair({
        endpoint,
        filePath: options.displayPath,
        syntaxError: postSyntax.error ?? "syntax error",
        preHunk: preHunkText,
        brokenHunk: brokenHunkText,
        hunkStartLine,
        hunkEndLine,
        attempt,
        previousRejection: attempt > 1 ? lastRejectReason : undefined,
        timeoutMs: remainingMs,
        signal: options.signal,
        fetchImpl: options.fetchImpl
      })
    }

    if (!rawCandidate) {
      lastRejectReason = "empty_response"
      continue
    }

    const extracted = extractRepairedHunkText(rawCandidate)
    if (extracted === undefined) {
      lastRejectReason = "missing_repaired_hunk_tags"
      continue
    }

    const candidateHunkLines = extracted.replaceAll("\r\n", "\n").split("\n")
    if (candidateHunkLines.length > MAX_CULPRIT_HUNK_LINES + 20) {
      lastRejectReason = "candidate_hunk_too_large"
      continue
    }

    // Gate 1 (Localized): splice strictly inside `[postStartIdx .. postEndIdx]`, keeping
    // prefix (`0 .. postStartIdx - 1`) and suffix (`postEndIdx + 1 .. end`) 100% untouched.
    const candidateFullLines = [
      ...localized.postLines.slice(0, localized.postStartIdx),
      ...candidateHunkLines,
      ...localized.postLines.slice(localized.postEndIdx + 1)
    ]
    const candidateFullText = candidateFullLines.join(localized.newline)
    const comparableCandidateFull = normalizeComparableText(candidateFullText)
    const comparableCandidateHunk = normalizeComparableText(candidateHunkLines.join("\n"))

    if (comparableCandidateFull === comparableBrokenFull) {
      lastRejectReason = "unchanged_broken_hunk"
      continue
    }

    // Gate 2 (Explicit Revert Rejection): reject plain revert to pre-edit file or pre-edit hunk.
    if (
      comparableCandidateFull === comparablePreFull ||
      comparableCandidateHunk === comparablePreHunk
    ) {
      lastRejectReason = "reverted_to_pre_image"
      continue
    }

    // Gate 3 (Clean Parse): full spliced file MUST parse with zero syntax errors.
    const candidateSyntax = checkInMemorySyntax(
      options.resolvedFilePath,
      candidateFullText,
      options.cwd
    )
    if (!candidateSyntax.ok) {
      lastRejectReason = `still_unparseable (${candidateSyntax.error ?? "syntax error"})`
      continue
    }

    // Accepted! Write atomically and refresh FileStateCache + tool result annotation.
    const finalDiskText = hadBom ? joinUtf8Bom(candidateFullText, true) : candidateFullText
    const postBuf = Buffer.from(finalDiskText, "utf8")
    writeAtomicallySync(options.resolvedFilePath, postBuf)

    if (options.fileStateCache) {
      const postStat = fs.statSync(options.resolvedFilePath)
      options.fileStateCache.recordWrite({
        path: options.resolvedFilePath,
        mtimeMs: postStat.mtimeMs,
        size: postStat.size,
        contentHash: computeFileContentHash(postBuf),
        byteLength: postBuf.byteLength,
        readAtMs: Date.now(),
        lastOp: "edit",
        lineCount: candidateFullLines.length
      })
    }

    const repairedEndLine = localized.postStartIdx + candidateHunkLines.length
    const hashlinePreview = formatHashlineSlice(
      candidateFullLines,
      hunkStartLine,
      Math.max(hunkStartLine, repairedEndLine)
    )
    const cleanedBase = stripEditIntegrityWarningLines(options.toolOutputContent)
    const annotatedContent = [
      cleanedBase,
      `[auto-repaired syntax error at lines ${hunkStartLine}–${Math.max(hunkStartLine, repairedEndLine)}]`,
      hashlinePreview
    ].join("\n")

    return {
      repaired: true,
      content: annotatedContent,
      startLine: hunkStartLine,
      endLine: Math.max(hunkStartLine, repairedEndLine),
      endpointUsed: endpoint?.baseUrl ?? "custom-caller"
    }
  }

  return {
    repaired: false,
    content: options.toolOutputContent,
    rejectedReason: lastRejectReason
  }
}
