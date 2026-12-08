import { Data, Context, Effect, Layer, Redacted, Schema } from "effect"
import {
  indexDiffFilesForReviewGuide,
  normalizeReviewGuide,
  PullRequestReviewGuide,
  ReviewGuideGeneratedPayload,
  type PullRequestDetail,
  type PullRequestDiffFile,
  type PullRequestReviewGuideResult,
  type ReviewGuideAttention,
  type ReviewGuideExcerpt,
  type ReviewGuideStop,
  type SourceControlProviderKind
} from "@openagentsinc/shared/source-control.ts"
import { MANAGED_PROVIDER_ACCOUNT_ID } from "@openagentsinc/shared/provider-accounts.ts"
import {
  ProviderAccountService,
  type ProviderAccountServiceApi,
  type ResolvedExecutionCredentials
} from "../ProviderAccountService.ts"

export type PullRequestReviewGuideErrorCode =
  | "no_provider"
  | "unauthenticated"
  | "rate_limited"
  | "invalid_output"
  | "upstream_error"

export class PullRequestReviewGuideError extends Data.TaggedError("PullRequestReviewGuideError")<{
  readonly code: PullRequestReviewGuideErrorCode
  readonly status: number
  readonly message: string
}> {
  constructor(code: PullRequestReviewGuideErrorCode, message: string, status?: number) {
    super({
      code,
      message,
      status:
        status ??
        (code === "no_provider"
          ? 412
          : code === "unauthenticated"
            ? 401
            : code === "rate_limited"
              ? 429
              : code === "invalid_output"
                ? 422
                : 502)
    })
  }
}

export type ReviewGuideLlmProvider = "anthropic" | "openai" | "google" | "heuristic"

export interface GetPullRequestReviewGuideInput {
  readonly provider: SourceControlProviderKind
  readonly repoSlug: string
  readonly prNumber: number
  readonly currentHeadSha: string | null
}

export interface GeneratePullRequestReviewGuideInput {
  readonly accountId: string
  readonly detail: PullRequestDetail
  readonly providerAccountId?: string | undefined
  readonly provider?: ReviewGuideLlmProvider | undefined
  readonly model?: string | undefined
  readonly instructions?: string | undefined
  readonly allowHeuristicFallback?: boolean | undefined
}

export interface PullRequestReviewGuideServiceOptions {
  readonly providerAccounts?: ProviderAccountServiceApi | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly env?: Record<string, string | undefined> | undefined
  readonly now?: (() => number) | undefined
}

export interface PullRequestReviewGuideServiceApi {
  readonly get: (
    input: GetPullRequestReviewGuideInput
  ) => Effect.Effect<PullRequestReviewGuideResult>
  readonly generate: (
    input: GeneratePullRequestReviewGuideInput
  ) => Effect.Effect<PullRequestReviewGuideResult, PullRequestReviewGuideError>
  readonly invalidate: (input: {
    readonly provider: SourceControlProviderKind
    readonly repoSlug: string
    readonly prNumber: number
  }) => Effect.Effect<boolean>
}

export class PullRequestReviewGuideService extends Context.Service<
  PullRequestReviewGuideService,
  PullRequestReviewGuideServiceApi
>()("openagents/PullRequestReviewGuideService") {
  static readonly layer: Layer.Layer<
    PullRequestReviewGuideService,
    never,
    ProviderAccountService
  > = Layer.effect(
    PullRequestReviewGuideService,
    Effect.gen(function*() {
      const providerAccounts = yield* ProviderAccountService
      return makePullRequestReviewGuideService({ providerAccounts })
    })
  )

  static readonly layerStandalone = (
    opts?: PullRequestReviewGuideServiceOptions
  ): Layer.Layer<PullRequestReviewGuideService> =>
    Layer.succeed(PullRequestReviewGuideService, makePullRequestReviewGuideService(opts))
}

const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-4-5"
const DEFAULT_OPENAI_MODEL = "gpt-5.1-codex"
const DEFAULT_GOOGLE_MODEL = "gemini-2.5-pro"

const REVIEW_GUIDE_SYSTEM_PROMPT = `You are a principal software engineer preparing an ordered, high-signal Pull Request Review Guide for a human reviewer.
Group related file changes into logical review stops ordered from architectural/entry points to supporting implementation and tests.
Call out subtle bugs, security/auth/tenant boundary issues, backwards-compatibility contracts, data migrations, race conditions, or UX tradeoffs under "attention" ("Look closely").

Return ONLY a single valid JSON object matching this exact schema (no markdown commentary outside JSON):
{
  "overview": "1-3 concise sentences explaining what this PR changes and why.",
  "stops": [
    {
      "title": "Short stop heading",
      "summary": "2-4 sentences explaining this group of changes.",
      "attention": { "kind": "risk" | "tradeoff" | "contract" | "product" | "accessibility", "note": "Specific thing the reviewer should scrutinize carefully." } | null,
      "excerpts": [
        { "path": "exact/changed/file.ts", "side": "new" | "old", "start": 10, "end": 28, "caption": "Optional brief caption" }
      ],
      "files": [
        { "path": "exact/changed/file.ts", "note": "Optional brief file note" }
      ],
      "notes": [
        { "path": "exact/changed/file.ts", "line": 14, "title": "Short note title", "body": "Specific line-level observation" }
      ],
      "questions": ["Optional concrete question for the author or reviewer"]
    }
  ]
}

Rules:
- Only reference exact file paths present in the PR diff.
- Line numbers in excerpts and notes must lie inside the shown diff hunks.
- Keep excerpts compact (<= 25 lines each).
- Prefer 2 to 6 ordered stops; omit "attention" (null) when a stop is purely mechanical.`

const formatDiffForPrompt = (files: ReadonlyArray<PullRequestDiffFile>): string => {
  const MAX_TOTAL_CHARS = 36_000
  const MAX_PER_FILE_CHARS = 5_000
  const chunks: Array<string> = []
  let total = 0

  for (const file of files) {
    const header = `### ${file.path} (${file.status}, +${file.additions}/-${file.deletions})${
      file.previousPath ? ` [from ${file.previousPath}]` : ""
    }`
    const patch = file.binary
      ? "[binary file]"
      : file.patch.length > MAX_PER_FILE_CHARS
        ? `${file.patch.slice(0, MAX_PER_FILE_CHARS)}\n... [truncated]`
        : file.patch
    const block = `${header}\n\`\`\`diff\n${patch}\n\`\`\``
    if (total + block.length > MAX_TOTAL_CHARS) {
      chunks.push(header + "\n[patch omitted for prompt length budget]")
      continue
    }
    chunks.push(block)
    total += block.length
  }

  return chunks.join("\n\n")
}

export const buildReviewGuidePrompt = (
  detail: PullRequestDetail,
  instructions?: string | undefined
): { readonly system: string; readonly user: string } => {
  const refPrefix = detail.provider === "gitlab" ? "!" : "#"
  const sections: Array<string> = [
    `Pull Request: ${detail.repoSlug} ${refPrefix}${detail.prNumber} — ${detail.title}`,
    `Branch: ${detail.headBranch} -> ${detail.baseBranch} (head SHA: ${detail.headSha})`,
    `Stats: ${detail.files.length} files, +${detail.additions} / -${detail.deletions}`
  ]

  if (detail.body.trim().length > 0) {
    sections.push(`Description:\n${detail.body.trim().slice(0, 3000)}`)
  }

  if (detail.commits.length > 0) {
    const commitLines = detail.commits
      .slice(0, 15)
      .map((c) => `- ${c.oid.slice(0, 7)} ${c.message.split("\n")[0]}`)
    sections.push(`Commits:\n${commitLines.join("\n")}`)
  }

  const failingChecks = detail.checks.filter(
    (c) => c.status === "failure" || c.status === "timed_out" || c.status === "action_required"
  )
  if (failingChecks.length > 0) {
    sections.push(
      `Failing checks:\n${failingChecks.map((c) => `- ${c.name} (${c.status})`).join("\n")}`
    )
  }

  const unresolvedThreads = detail.reviewThreads.filter((t) => !t.isResolved)
  if (unresolvedThreads.length > 0) {
    sections.push(
      `Unresolved review threads (${unresolvedThreads.length}):\n${unresolvedThreads
        .slice(0, 8)
        .map((t) => `- ${t.path}:${t.line ?? "?"}: ${(t.comments[0]?.body ?? "").slice(0, 160)}`)
        .join("\n")}`
    )
  }

  if (instructions && instructions.trim().length > 0) {
    sections.push(`Additional reviewer focus:\n${instructions.trim().slice(0, 1000)}`)
  }

  sections.push(`Changed files & unified diffs:\n\n${formatDiffForPrompt(detail.files)}`)

  return {
    system: REVIEW_GUIDE_SYSTEM_PROMPT,
    user: sections.join("\n\n")
  }
}

/**
 * Extracts a JSON object string from an LLM response (handling optional markdown code fences).
 */
export const extractJsonPayload = (rawText: string): string => {
  const trimmed = rawText.trim()
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenceMatch ? fenceMatch[1]!.trim() : trimmed
  const firstBrace = candidate.indexOf("{")
  const lastBrace = candidate.lastIndexOf("}")
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return candidate.slice(firstBrace, lastBrace + 1)
  }
  return candidate
}

const isTestFile = (path: string): boolean =>
  /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(path)

const isSecurityOrAuthFile = (path: string): boolean =>
  /(?:auth|security|guard|policy|permission|webhook|route|token|crypto|secret)/i.test(path)

const isContractOrSchemaFile = (path: string): boolean =>
  /(?:schema|contract|shared\/|types?\.|migration|confect\/|convex\/|api)/i.test(path)

const isUiFile = (path: string): boolean =>
  /(?:^|\/)(?:ui|components?|pages?|styles?|client)\//i.test(path)

const firstExcerptForFile = (
  file: PullRequestDiffFile,
  index: ReturnType<typeof indexDiffFilesForReviewGuide>
): ReviewGuideExcerpt | null => {
  const hunk = index.hunks.get(file.path)
  const newRange = hunk?.new[0]
  if (newRange) {
    return {
      path: file.path,
      side: "new",
      start: newRange.start,
      end: Math.min(newRange.end, newRange.start + 18),
      caption: `${file.status} (+${file.additions}/-${file.deletions})`
    }
  }
  const oldRange = hunk?.old[0]
  if (oldRange) {
    return {
      path: file.path,
      side: "old",
      start: oldRange.start,
      end: Math.min(oldRange.end, oldRange.start + 18),
      caption: `Removed lines (${file.status})`
    }
  }
  return null
}

/**
 * Deterministic fallback review guide builder used when no live LLM credential is configured
 * or when explicitly requested (`provider: "heuristic"`). Always validated through the exact
 * `ReviewGuideGeneratedPayload` schema and `normalizeReviewGuide`.
 */
export const buildHeuristicReviewGuide = (
  detail: PullRequestDetail
): ReviewGuideGeneratedPayload => {
  const index = indexDiffFilesForReviewGuide(detail.files)

  const securityFiles: Array<PullRequestDiffFile> = []
  const contractFiles: Array<PullRequestDiffFile> = []
  const uiFiles: Array<PullRequestDiffFile> = []
  const testFiles: Array<PullRequestDiffFile> = []
  const coreFiles: Array<PullRequestDiffFile> = []

  for (const file of detail.files) {
    if (isTestFile(file.path)) {
      testFiles.push(file)
    } else if (isSecurityOrAuthFile(file.path)) {
      securityFiles.push(file)
    } else if (isContractOrSchemaFile(file.path)) {
      contractFiles.push(file)
    } else if (isUiFile(file.path)) {
      uiFiles.push(file)
    } else {
      coreFiles.push(file)
    }
  }

  const buildStop = (
    title: string,
    summary: string,
    files: ReadonlyArray<PullRequestDiffFile>,
    attention: ReviewGuideAttention | null,
    questions: ReadonlyArray<string>
  ): ReviewGuideStop => {
    const excerpts = files
      .slice(0, 3)
      .flatMap((file) => {
        const ex = firstExcerptForFile(file, index)
        return ex ? [ex] : []
      })
    const excerptPaths = new Set(excerpts.map((e) => e.path))
    return {
      title,
      summary,
      attention,
      excerpts,
      files: files
        .filter((f) => !excerptPaths.has(f.path))
        .map((f) => ({
          path: f.path,
          note: `${f.status} (+${f.additions}/-${f.deletions})`
        })),
      notes: [],
      questions: [...questions]
    }
  }

  const stops: Array<ReviewGuideStop> = []

  if (securityFiles.length > 0) {
    stops.push(
      buildStop(
        "Authorization, routes & boundary checks",
        `Changes touching ${securityFiles.length} route/auth/policy file${securityFiles.length === 1 ? "" : "s"}. Review these first to verify tenant boundaries, input validation, and fail-closed guards.`,
        securityFiles,
        {
          kind: "risk",
          note: "Verify every new route or mutation enforces tenant authorization, validates inputs, and fails closed on missing credentials or disallowed paths."
        },
        [
          "Are unauthenticated or cross-tenant callers blocked before any state mutation occurs?",
          "Do failure paths return structured status codes without leaking secrets?"
        ]
      )
    )
  }

  if (contractFiles.length > 0) {
    stops.push(
      buildStop(
        "Shared schemas & data contracts",
        `Updates ${contractFiles.length} shared schema or API contract file${contractFiles.length === 1 ? "" : "s"} defining wire payloads and domain invariants.`,
        contractFiles,
        {
          kind: "contract",
          note: "Confirm schema changes remain backwards-compatible with persisted records and existing clients."
        },
        ["Are optional fields handled cleanly for older payloads without breaking strict decoding?"]
      )
    )
  }

  if (coreFiles.length > 0) {
    const largeDelta = coreFiles.reduce((acc, f) => acc + f.additions + f.deletions, 0) > 250
    stops.push(
      buildStop(
        "Core implementation",
        `Implements the primary logic across ${coreFiles.length} source file${coreFiles.length === 1 ? "" : "s"}.`,
        coreFiles,
        largeDelta
          ? {
              kind: "tradeoff",
              note: "This change spans over 250 diff lines in core logic; trace error propagation, edge cases, and concurrency behavior carefully."
            }
          : null,
        detail.ciFailed > 0
          ? [`${detail.ciFailed} CI check(s) are currently failing — confirm whether they stem from this stop.`]
          : []
      )
    )
  }

  if (uiFiles.length > 0) {
    stops.push(
      buildStop(
        "UI components & interactive flows",
        `Updates ${uiFiles.length} UI file${uiFiles.length === 1 ? "" : "s"} covering rendering, interaction state, and keyboard/accessibility semantics.`,
        uiFiles,
        {
          kind: "accessibility",
          note: "Check loading/empty/error states, monochrome semantic token usage, and keyboard accessibility across interactive controls."
        },
        ["Do interactive states recover cleanly if a network request fails or returns stale data?"]
      )
    )
  }

  if (testFiles.length > 0) {
    stops.push(
      buildStop(
        "Verification & test coverage",
        `Adds or updates ${testFiles.length} test file${testFiles.length === 1 ? "" : "s"} exercising the modified behavior.`,
        testFiles,
        null,
        ["Do the tests cover both happy paths and failure/boundary conditions?"]
      )
    )
  }

  if (stops.length === 0) {
    stops.push({
      title: "Overview of changes",
      summary: "No file diffs were available for this pull request yet.",
      attention: null,
      excerpts: [],
      files: [],
      notes: [],
      questions: []
    })
  }

  const refPrefix = detail.provider === "gitlab" ? "!" : "#"
  const overview = `${detail.title} (${refPrefix}${detail.prNumber}, ${detail.files.length} files, +${detail.additions}/-${detail.deletions}). Start with boundary and contract changes before reviewing implementation and verification tests.`

  return normalizeReviewGuide({ overview, stops }, index)
}

interface ResolvedLlmTarget {
  readonly provider: "anthropic" | "openai" | "google"
  readonly model: string
  readonly authHeaderName: string
  readonly authHeaderValue: string
  readonly baseUrl: string
  readonly organizationId?: string | undefined
}

const mapUpstreamStatusError = (
  provider: string,
  status: number,
  bodyText: string
): PullRequestReviewGuideError => {
  const snippet = bodyText.trim().slice(0, 260)
  if (status === 401 || status === 403) {
    return new PullRequestReviewGuideError(
      "unauthenticated",
      `${provider} rejected review guide request (${status}): ${snippet || "unauthorized"}`,
      status
    )
  }
  if (status === 429) {
    return new PullRequestReviewGuideError(
      "rate_limited",
      `${provider} rate-limited review guide generation: ${snippet || "too many requests"}`,
      429
    )
  }
  return new PullRequestReviewGuideError(
    "upstream_error",
    `${provider} returned HTTP ${status}: ${snippet || "upstream error"}`,
    status >= 400 ? status : 502
  )
}

const callAnthropicReviewGuide = (
  fetchImpl: typeof fetch,
  target: ResolvedLlmTarget,
  prompt: { readonly system: string; readonly user: string }
): Effect.Effect<string, PullRequestReviewGuideError> =>
  Effect.tryPromise({
    try: async () => {
      const base = target.baseUrl.replace(/\/+$/, "")
      const url = base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "anthropic-version": "2023-06-01",
        [target.authHeaderName]: target.authHeaderValue
      }
      const res = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: target.model,
          max_tokens: 4096,
          temperature: 0.2,
          system: prompt.system,
          messages: [{ role: "user", content: prompt.user }]
        })
      })
      const raw = await res.text()
      if (!res.ok) {
        throw mapUpstreamStatusError("Anthropic", res.status, raw)
      }
      const parsed = JSON.parse(raw) as {
        content?: ReadonlyArray<{ type?: string; text?: string }>
      }
      const text = (parsed.content ?? [])
        .filter((block) => block.type === "text" && typeof block.text === "string")
        .map((block) => block.text!)
        .join("\n")
      if (!text.trim()) {
        throw new PullRequestReviewGuideError(
          "invalid_output",
          "Anthropic returned an empty review guide response."
        )
      }
      return text
    },
    catch: (err) =>
      err instanceof PullRequestReviewGuideError
        ? err
        : new PullRequestReviewGuideError(
            "upstream_error",
            `Anthropic review guide request failed: ${String(err)}`
          )
  })

const callOpenAiReviewGuide = (
  fetchImpl: typeof fetch,
  target: ResolvedLlmTarget,
  prompt: { readonly system: string; readonly user: string }
): Effect.Effect<string, PullRequestReviewGuideError> =>
  Effect.tryPromise({
    try: async () => {
      const base = target.baseUrl.replace(/\/+$/, "")
      const url = base.endsWith("/v1") ? `${base}/chat/completions` : `${base}/v1/chat/completions`
      const headers: Record<string, string> = {
        "content-type": "application/json",
        [target.authHeaderName]: target.authHeaderValue,
        ...(target.organizationId ? { "openai-organization": target.organizationId } : {})
      }
      const res = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: target.model,
          temperature: 0.2,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: prompt.system },
            { role: "user", content: prompt.user }
          ]
        })
      })
      const raw = await res.text()
      if (!res.ok) {
        throw mapUpstreamStatusError("OpenAI", res.status, raw)
      }
      const parsed = JSON.parse(raw) as {
        choices?: ReadonlyArray<{ message?: { content?: string } }>
      }
      const text = parsed.choices?.[0]?.message?.content ?? ""
      if (!text.trim()) {
        throw new PullRequestReviewGuideError(
          "invalid_output",
          "OpenAI returned an empty review guide response."
        )
      }
      return text
    },
    catch: (err) =>
      err instanceof PullRequestReviewGuideError
        ? err
        : new PullRequestReviewGuideError(
            "upstream_error",
            `OpenAI review guide request failed: ${String(err)}`
          )
  })

const callGoogleReviewGuide = (
  fetchImpl: typeof fetch,
  target: ResolvedLlmTarget,
  prompt: { readonly system: string; readonly user: string }
): Effect.Effect<string, PullRequestReviewGuideError> =>
  Effect.tryPromise({
    try: async () => {
      const base = target.baseUrl.replace(/\/+$/, "")
      const cleanModel = target.model.replace(/^models\//, "")
      const url = `${base}/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`
      const headers: Record<string, string> = {
        "content-type": "application/json",
        [target.authHeaderName]: target.authHeaderValue
      }
      const res = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: prompt.system }]
          },
          contents: [
            {
              role: "user",
              parts: [{ text: prompt.user }]
            }
          ],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: "application/json"
          }
        })
      })
      const raw = await res.text()
      if (!res.ok) {
        throw mapUpstreamStatusError("Gemini", res.status, raw)
      }
      const parsed = JSON.parse(raw) as {
        candidates?: ReadonlyArray<{
          content?: { parts?: ReadonlyArray<{ text?: string }> }
        }>
      }
      const text = (parsed.candidates?.[0]?.content?.parts ?? [])
        .map((p) => (typeof p.text === "string" ? p.text : ""))
        .join("\n")
      if (!text.trim()) {
        throw new PullRequestReviewGuideError(
          "invalid_output",
          "Gemini returned an empty review guide response."
        )
      }
      return text
    },
    catch: (err) =>
      err instanceof PullRequestReviewGuideError
        ? err
        : new PullRequestReviewGuideError(
            "upstream_error",
            `Gemini review guide request failed: ${String(err)}`
          )
  })

const targetFromResolvedCredentials = (
  creds: ResolvedExecutionCredentials,
  requestedModel?: string | undefined
): ResolvedLlmTarget | null => {
  const firstModel =
    requestedModel?.trim() || creds.account.availableModels[0]?.id || undefined
  switch (creds.kind) {
    case "api_key": {
      const secret = Redacted.value(creds.apiKey).trim()
      if (!secret) return null
      if (creds.provider === "anthropic") {
        return {
          provider: "anthropic",
          model: firstModel || DEFAULT_ANTHROPIC_MODEL,
          authHeaderName: "x-api-key",
          authHeaderValue: secret,
          baseUrl: creds.baseUrl || "https://api.anthropic.com"
        }
      }
      if (creds.provider === "openai") {
        return {
          provider: "openai",
          model: firstModel || DEFAULT_OPENAI_MODEL,
          authHeaderName: "authorization",
          authHeaderValue: `Bearer ${secret}`,
          baseUrl: creds.baseUrl || "https://api.openai.com/v1",
          ...(creds.organizationId ? { organizationId: creds.organizationId } : {})
        }
      }
      return {
        provider: "google",
        model: firstModel || DEFAULT_GOOGLE_MODEL,
        authHeaderName: "x-goog-api-key",
        authHeaderValue: secret,
        baseUrl: creds.baseUrl || "https://generativelanguage.googleapis.com"
      }
    }
    case "setup_token": {
      const secret = Redacted.value(creds.accessToken).trim()
      if (!secret) return null
      return {
        provider: "anthropic",
        model: firstModel || DEFAULT_ANTHROPIC_MODEL,
        authHeaderName: "authorization",
        authHeaderValue: `Bearer ${secret}`,
        baseUrl: creds.baseUrl || "https://api.anthropic.com"
      }
    }
    case "oauth_subscription": {
      const secret = Redacted.value(creds.accessToken).trim()
      if (!secret) return null
      if (creds.provider === "openai") {
        return {
          provider: "openai",
          model: firstModel || DEFAULT_OPENAI_MODEL,
          authHeaderName: "authorization",
          authHeaderValue: `Bearer ${secret}`,
          baseUrl: "https://api.openai.com/v1"
        }
      }
      return {
        provider: "google",
        model: firstModel || DEFAULT_GOOGLE_MODEL,
        authHeaderName: "authorization",
        authHeaderValue: `Bearer ${secret}`,
        baseUrl: "https://generativelanguage.googleapis.com"
      }
    }
    case "managed_credits":
    case "bedrock":
    case "vertex_adc":
      return null
  }
}

const targetFromEnv = (
  env: Record<string, string | undefined>,
  preferredProvider?: ReviewGuideLlmProvider | undefined,
  requestedModel?: string | undefined
): ResolvedLlmTarget | null => {
  const candidates: Array<"anthropic" | "openai" | "google"> =
    preferredProvider && preferredProvider !== "heuristic"
      ? [preferredProvider]
      : ["anthropic", "openai", "google"]

  for (const provider of candidates) {
    if (provider === "anthropic") {
      const key = (env["ANTHROPIC_API_KEY"] ?? "").trim()
      if (key) {
        return {
          provider: "anthropic",
          model: requestedModel?.trim() || DEFAULT_ANTHROPIC_MODEL,
          authHeaderName: "x-api-key",
          authHeaderValue: key,
          baseUrl: (env["ANTHROPIC_BASE_URL"] ?? "").trim() || "https://api.anthropic.com"
        }
      }
    } else if (provider === "openai") {
      const key = (env["OPENAI_API_KEY"] ?? "").trim()
      if (key) {
        return {
          provider: "openai",
          model: requestedModel?.trim() || DEFAULT_OPENAI_MODEL,
          authHeaderName: "authorization",
          authHeaderValue: `Bearer ${key}`,
          baseUrl: (env["OPENAI_BASE_URL"] ?? "").trim() || "https://api.openai.com/v1"
        }
      }
    } else if (provider === "google") {
      const key = (env["GEMINI_API_KEY"] ?? env["GOOGLE_API_KEY"] ?? "").trim()
      if (key) {
        return {
          provider: "google",
          model: requestedModel?.trim() || DEFAULT_GOOGLE_MODEL,
          authHeaderName: "x-goog-api-key",
          authHeaderValue: key,
          baseUrl: "https://generativelanguage.googleapis.com"
        }
      }
    }
  }
  return null
}

const decodeReviewGuidePayload = (
  rawText: string
): Effect.Effect<ReviewGuideGeneratedPayload, PullRequestReviewGuideError> =>
  Effect.try({
    try: () => {
      const jsonStr = extractJsonPayload(rawText)
      const parsed: unknown = JSON.parse(jsonStr)
      return Schema.decodeUnknownSync(ReviewGuideGeneratedPayload)(parsed)
    },
    catch: (err) =>
      new PullRequestReviewGuideError(
        "invalid_output",
        `Review guide output did not match the expected schema: ${String(err)}`
      )
  })

const cacheKeyFor = (input: {
  readonly provider: SourceControlProviderKind
  readonly repoSlug: string
  readonly prNumber: number
}): string => `${input.provider}::${input.repoSlug.trim().toLowerCase()}::${input.prNumber}`

export const makePullRequestReviewGuideService = (
  opts?: PullRequestReviewGuideServiceOptions
): PullRequestReviewGuideServiceApi => {
  const fetchImpl = opts?.fetchImpl ?? fetch
  const env = opts?.env ?? process.env
  const now = opts?.now ?? (() => Date.now())
  const cache = new Map<string, PullRequestReviewGuide>()

  const resolveLlmTarget = (
    input: GeneratePullRequestReviewGuideInput
  ): Effect.Effect<ResolvedLlmTarget | null, PullRequestReviewGuideError> =>
    Effect.gen(function*() {
      if (input.provider === "heuristic") {
        return null
      }

      const accountsSvc = opts?.providerAccounts
      if (accountsSvc) {
        if (
          input.providerAccountId &&
          input.providerAccountId.trim().length > 0 &&
          input.providerAccountId.trim() !== MANAGED_PROVIDER_ACCOUNT_ID
        ) {
          const creds = yield* accountsSvc
            .resolveCredentialsForExecution(input.accountId, input.providerAccountId.trim(), {
              target: "cloud"
            })
            .pipe(
              Effect.catch((err) =>
                Effect.fail(
                  new PullRequestReviewGuideError(
                    err.code === "needs_reauth" ? "unauthenticated" : "upstream_error",
                    err.message,
                    err.status
                  )
                )
              )
            )
          const target = targetFromResolvedCredentials(creds, input.model)
          if (target) return target
        } else {
          const listed = yield* accountsSvc
            .listAccounts(input.accountId, { includeManagedDefault: false })
            .pipe(Effect.catch(() => Effect.succeed([])))
          const priority: ReadonlyArray<string> =
            input.provider ? [input.provider] : ["anthropic", "openai", "google"]
          for (const wanted of priority) {
            const match = listed.find(
              (acc) =>
                acc.provider === wanted &&
                acc.status === "connected" &&
                acc.executionScope !== "local_only"
            )
            if (!match) continue
            const creds = yield* accountsSvc
              .resolveCredentialsForExecution(input.accountId, match.providerAccountId, { target: "cloud" })
              .pipe(Effect.catch(() => Effect.succeed(null)))
            if (creds) {
              const target = targetFromResolvedCredentials(creds, input.model)
              if (target) return target
            }
          }
        }
      }

      return targetFromEnv(env, input.provider, input.model)
    })

  return PullRequestReviewGuideService.of({
    get: (input) =>
      Effect.sync(() => {
        const guide = cache.get(cacheKeyFor(input)) ?? null
        const stale =
          guide !== null &&
          input.currentHeadSha !== null &&
          guide.headSha !== input.currentHeadSha
        return {
          guide,
          stale,
          currentHeadSha: input.currentHeadSha
        }
      }),

    invalidate: (input) =>
      Effect.sync(() => cache.delete(cacheKeyFor(input))),

    generate: (input) =>
      Effect.gen(function*() {
        const target = yield* resolveLlmTarget(input)
        const diffIndex = indexDiffFilesForReviewGuide(input.detail.files)
        let normalized: ReviewGuideGeneratedPayload
        let modelProvider: string
        let modelName: string

        if (target !== null) {
          const prompt = buildReviewGuidePrompt(input.detail, input.instructions)
          const rawOutput =
            target.provider === "anthropic"
              ? yield* callAnthropicReviewGuide(fetchImpl, target, prompt)
              : target.provider === "openai"
                ? yield* callOpenAiReviewGuide(fetchImpl, target, prompt)
                : yield* callGoogleReviewGuide(fetchImpl, target, prompt)
          const decoded = yield* decodeReviewGuidePayload(rawOutput)
          normalized = normalizeReviewGuide(decoded, diffIndex)
          modelProvider = target.provider
          modelName = target.model
        } else if (input.allowHeuristicFallback !== false) {
          normalized = buildHeuristicReviewGuide(input.detail)
          modelProvider = "heuristic"
          modelName = "openagents-diff-tour-v1"
        } else {
          return yield* Effect.fail(
            new PullRequestReviewGuideError(
              "no_provider",
              "No connected Claude, Codex/OpenAI, or Gemini provider account or API key is configured for AI PR review guides.",
              412
            )
          )
        }

        const guide = yield* Effect.try({
          try: () =>
            Schema.decodeUnknownSync(PullRequestReviewGuide)({
              provider: input.detail.provider,
              repoSlug: input.detail.repoSlug,
              prNumber: input.detail.prNumber,
              headSha: input.detail.headSha,
              generatedAt: new Date(now()).toISOString(),
              modelProvider,
              model: modelName,
              overview: normalized.overview,
              stops: normalized.stops
            }),
          catch: (err) =>
            new PullRequestReviewGuideError(
              "invalid_output",
              `Failed to encode validated pull request review guide: ${String(err)}`
            )
        })

        cache.set(
          cacheKeyFor({
            provider: input.detail.provider,
            repoSlug: input.detail.repoSlug,
            prNumber: input.detail.prNumber
          }),
          guide
        )

        return {
          guide,
          stale: false,
          currentHeadSha: input.detail.headSha
        }
      })
  })
}
