/**
 * Loopback HTTP routes for Live Analysis Mode:
 *   GET  /api/sessions/:id/analysis
 *   POST /api/sessions/:id/analysis/config
 *   POST /api/sessions/:id/analysis/run
 *   POST /api/sessions/:id/analysis/fix-session
 *   POST /api/sessions/:id/analysis/file-issue
 *   POST /api/sessions/:id/analysis/pin-golden
 *   POST /api/sessions/:id/analysis/mark-fucked
 *
 * Also accepts `/api/session/:id/analysis*` aliases and `:id = "active"` to resolve the
 * most recently active session cleanly.
 */
import { execFile } from "node:child_process"
import * as Effect from "effect/Effect"
import type { SessionHostShape } from "@openagentsinc/agent/server/index.ts"
import {
  appendAnalysisJsonlRecordEffect,
  buildFuckedRunReceiptV1,
  buildGoldenTraceEntryV1,
  buildSanitizedTraceExcerpt,
  readLatestTurnFromTranscriptJsonl,
  redactAnalysisText,
  resolveEvalCorpusPath,
  type AnalysisReportV1,
  type AnalysisTurnSnapshotInput,
  type DaemonAnalysisService
} from "./analysisMode.ts"

export interface GitHubIssueCreateInput {
  readonly repo: string
  readonly title: string
  readonly body: string
}

export interface GitHubIssueCreateResult {
  readonly issueNumber: number
  readonly issueUrl: string
}

export type GitHubIssueRunner = (
  input: GitHubIssueCreateInput
) => Effect.Effect<GitHubIssueCreateResult, Error>

export interface DaemonAnalysisRouteOptions {
  readonly analysis: DaemonAnalysisService
  readonly getSessionHost: () => SessionHostShape | undefined
  readonly defaultCwd: string
  readonly githubRepo?: string | undefined
  readonly createGitHubIssueEffect?: GitHubIssueRunner | undefined
  readonly goldenCorpusPath?: string | undefined
  readonly fuckedCorpusPath?: string | undefined
}

const ANALYSIS_ROUTE_RE =
  /^\/api\/sessions?\/([^/]+)\/analysis(?:\/(config|run|fix-session|file-issue|pin-golden|mark-fucked))?\/?$/

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  })
}

export function defaultCreateGitHubIssueEffect(
  input: GitHubIssueCreateInput
): Effect.Effect<GitHubIssueCreateResult, Error> {
  return Effect.tryPromise({
    try: () =>
      new Promise<GitHubIssueCreateResult>((resolve, reject) => {
        execFile(
          "gh",
          [
            "issue",
            "create",
            "--repo",
            input.repo,
            "--title",
            input.title,
            "--body",
            input.body
          ],
          {
            timeout: 20_000,
            maxBuffer: 256 * 1024,
            env: {
              ...process.env,
              SSH_CONNECTION: "1"
            }
          },
          (err, stdout, stderr) => {
            if (err) {
              const detail = (stderr || err.message || "gh issue create failed").trim()
              reject(new Error(redactAnalysisText(detail).slice(0, 260)))
              return
            }
            const out = stdout.trim()
            const urlMatch = /https:\/\/github\.com\/[^\s]+\/issues\/(\d+)/.exec(out)
            if (!urlMatch) {
              reject(new Error(`Unexpected gh issue create output: ${out.slice(0, 140)}`))
              return
            }
            resolve({
              issueUrl: urlMatch[0],
              issueNumber: Number(urlMatch[1])
            })
          }
        )
      }),
    catch: (err) => (err instanceof Error ? err : new Error(String(err)))
  })
}

function resolveEffectiveSessionIdEffect(
  rawId: string,
  options: DaemonAnalysisRouteOptions
): Effect.Effect<{ readonly sessionId: string; readonly cwd: string; readonly transcriptPath?: string | undefined }> {
  return Effect.gen(function* () {
    const decoded = (() => {
      try {
        return decodeURIComponent(rawId)
      } catch {
        return rawId
      }
    })()
    const host = options.getSessionHost()
    let sessionId = decoded
    if (decoded === "active" || decoded === "latest" || decoded === "default") {
      const fromService = options.analysis.getLatestSessionId()
      if (fromService) {
        sessionId = fromService
      } else if (host) {
        const list = yield* host.listSessions().pipe(Effect.orElseSucceed(() => []))
        if (list.length > 0) {
          sessionId = list[0]!.id
        }
      }
    }
    let cwd = options.defaultCwd
    let transcriptPath: string | undefined
    if (host && sessionId !== "active") {
      const info = yield* host.getSession(sessionId).pipe(Effect.option)
      if (info._tag === "Some") {
        if (info.value.cwd && info.value.cwd.trim().length > 0) cwd = info.value.cwd
      }
      const snap = yield* host.getSessionSnapshot(sessionId).pipe(Effect.option)
      if (snap._tag === "Some" && typeof snap.value.transcriptPath === "string") {
        transcriptPath = snap.value.transcriptPath
      }
    }
    return { sessionId, cwd, transcriptPath }
  })
}

function buildFixSessionPrompt(
  sessionId: string,
  report: AnalysisReportV1,
  traceExcerpt: string
): string {
  const parts: Array<string> = [
    `Fix the root cause of the Psionic Code turn anomaly detected by Analysis Mode in session \`${sessionId}\` (turn ${report.turnNumber}, severity: ${report.severity}, score: ${report.score}/100).`
  ]
  if (report.critique) {
    parts.push("", `## Critique Summary`, report.critique.summary)
    parts.push("", `## Root Cause`, report.critique.rootCause)
    if (report.critique.suspectedFiles.length > 0) {
      parts.push(
        "",
        `## Suspected Files`,
        ...report.critique.suspectedFiles.map((f) => `- \`${f}\``)
      )
    }
    parts.push("", `## Concrete Fix Plan`, report.critique.fixPrompt)
  } else if (report.findings.length > 0) {
    parts.push(
      "",
      `## Deterministic Findings`,
      ...report.findings.map((f) => `- [${f.severity}] ${f.title}: ${f.detail}`)
    )
  }
  parts.push("", `## Redacted Trace Excerpt`, "```text", traceExcerpt, "```")
  return redactAnalysisText(parts.join("\n"))
}

function buildGitHubIssueDraft(
  sessionId: string,
  report: AnalysisReportV1,
  traceExcerpt: string
): { readonly title: string; readonly body: string } {
  const rawTitle =
    report.critique?.issueTitle ||
    (report.findings.length > 0
      ? `[Analysis] ${report.findings[0]!.title} (${report.metrics.model})`
      : `[Analysis] Session turn ${report.turnNumber} report (${report.metrics.model})`)
  const title = redactAnalysisText(rawTitle).replace(/[\r\n]+/g, " ").trim().slice(0, 140)

  const bodyLines: Array<string> = [
    `Filed from **Psionic Code Desktop Analysis Mode** (session \`${sessionId}\`, turn ${report.turnNumber}).`,
    "",
    `- **Severity:** \`${report.severity}\` (score \`${report.score}/100\`)`,
    `- **Model:** \`${report.metrics.model}\``,
    `- **TTFT / Total:** \`${report.metrics.ttftMs} ms\` / \`${report.metrics.totalMs} ms\``,
    `- **KV Cache Hit:** \`${report.metrics.cacheHitPct}%\` (\`${report.metrics.rounds}\` rounds, \`${report.metrics.midTurnCompacts}\` compacts)`,
    `- **Tools:** \`${report.metrics.toolCalls}\` calls (\`${report.metrics.toolErrors}\` errors, \`${report.metrics.duplicateToolCalls}\` duplicates)`,
    `- **Zeratul:** zone \`${report.metrics.actionZone}\`, S2 escalations \`${report.metrics.s2Escalations}\`, GA list cost \`$${report.metrics.gaCostUsd.toFixed(4)}\``
  ]
  if (report.critique) {
    bodyLines.push("", "## Deep Critique", report.critique.issueBody || report.critique.rootCause)
    if (report.critique.suspectedFiles.length > 0) {
      bodyLines.push(
        "",
        "## Suspected Files",
        ...report.critique.suspectedFiles.map((f) => `- \`${f}\``)
      )
    }
  } else if (report.findings.length > 0) {
    bodyLines.push(
      "",
      "## Deterministic Findings",
      ...report.findings.map((f) => `- **[${f.severity}]** ${f.title}: ${f.detail}`)
    )
  }
  bodyLines.push("", "## Redacted Trace Excerpt", "```text", traceExcerpt.slice(0, 3200), "```")
  return {
    title,
    body: redactAnalysisText(bodyLines.join("\n"))
  }
}

function readShortGitHeadEffect(cwd: string): Effect.Effect<string> {
  return Effect.tryPromise({
    try: () =>
      new Promise<string>((resolve) => {
        execFile(
          "git",
          ["rev-parse", "--short=10", "HEAD"],
          { cwd, timeout: 2_000, maxBuffer: 16 * 1024 },
          (err, stdout) => {
            if (err) {
              resolve("unknown")
              return
            }
            const trimmed = stdout.trim()
            resolve(trimmed.length > 0 ? trimmed : "unknown")
          }
        )
      }),
    catch: () => "unknown"
  }).pipe(Effect.orElseSucceed(() => "unknown"))
}

function hydrateSnapshotForCapture(
  sessionId: string,
  report: AnalysisReportV1,
  existing: AnalysisTurnSnapshotInput | undefined,
  transcriptPath: string | undefined
): AnalysisTurnSnapshotInput {
  if (existing && (existing.prompt.length > 0 || existing.assistantText.length > 0)) {
    return existing
  }
  const sup = transcriptPath
    ? readLatestTurnFromTranscriptJsonl(transcriptPath, report.turnNumber > 0 ? report.turnNumber : undefined)
    : undefined
  return {
    sessionId,
    turnNumber: report.turnNumber > 0 ? report.turnNumber : (sup?.turnNumber ?? 0),
    prompt: existing?.prompt || sup?.prompt || "",
    assistantText: existing?.assistantText || sup?.assistantText || "",
    model: existing?.model ?? sup?.model ?? report.metrics.model,
    provider: existing?.provider ?? sup?.provider,
    ttftMs: existing?.ttftMs ?? sup?.ttftMs ?? report.metrics.ttftMs,
    totalMs: existing?.totalMs ?? sup?.totalMs ?? report.metrics.totalMs,
    inputTokens: existing?.inputTokens ?? sup?.inputTokens,
    cachedInputTokens: existing?.cachedInputTokens ?? sup?.cachedInputTokens,
    outputTokens: existing?.outputTokens ?? sup?.outputTokens,
    rounds: existing?.rounds ?? sup?.rounds ?? report.metrics.rounds,
    midTurnCompacts: existing?.midTurnCompacts ?? sup?.midTurnCompacts ?? report.metrics.midTurnCompacts,
    toolCalls:
      existing?.toolCalls && existing.toolCalls.length > 0
        ? existing.toolCalls
        : (sup?.toolCalls ?? []),
    roundUsages:
      existing?.roundUsages && existing.roundUsages.length > 0
        ? existing.roundUsages
        : (sup?.roundUsages ?? []),
    zeratulTraces:
      existing?.zeratulTraces && existing.zeratulTraces.length > 0
        ? existing.zeratulTraces
        : (sup?.zeratulTraces ?? []),
    transcriptPath
  }
}

function readJsonBodyEffect(req: Request): Effect.Effect<Record<string, unknown>> {
  return Effect.tryPromise({
    try: async () => {
      const text = await req.text()
      if (!text.trim()) return {}
      const parsed = JSON.parse(text) as unknown
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {}
    },
    catch: () => ({})
  }).pipe(Effect.orElseSucceed(() => ({})))
}

export const handleDaemonAnalysisRequestEffect = (
  req: Request,
  options: DaemonAnalysisRouteOptions
): Effect.Effect<Response | null> =>
  Effect.gen(function* () {
    const url = new URL(req.url, "http://127.0.0.1")
    const match = ANALYSIS_ROUTE_RE.exec(url.pathname)
    if (!match) return null

    const rawId = match[1]!
    const action = match[2] ?? ""
    const { sessionId, cwd, transcriptPath } = yield* resolveEffectiveSessionIdEffect(rawId, options)

    if (req.method === "GET" && action === "") {
      const report = options.analysis.getReport(sessionId, transcriptPath)
      return jsonResponse(report, 200)
    }

    if (req.method === "POST" && action === "config") {
      const body = yield* readJsonBodyEffect(req)
      const updated = options.analysis.updateConfig(sessionId, {
        enabled: typeof body["enabled"] === "boolean" ? body["enabled"] : undefined,
        model: body["model"],
        autoOnAnomaly: typeof body["autoOnAnomaly"] === "boolean" ? body["autoOnAnomaly"] : undefined
      })
      return jsonResponse(updated, 200)
    }

    if (req.method === "POST" && action === "run") {
      const body = yield* readJsonBodyEffect(req)
      const updated = yield* options.analysis.runDeepCritiqueEffect(
        sessionId,
        body["model"],
        transcriptPath
      )
      return jsonResponse(updated, 200)
    }

    if (req.method === "POST" && action === "fix-session") {
      const host = options.getSessionHost()
      if (!host) {
        return jsonResponse({ ok: false, error: "SessionHost not ready" }, 503)
      }
      const report = options.analysis.getReport(sessionId, transcriptPath)
      const snapshot = options.analysis.getSnapshot(sessionId) ?? {
        sessionId,
        turnNumber: report.turnNumber,
        prompt: "",
        assistantText: "",
        model: report.metrics.model,
        transcriptPath
      }
      const traceExcerpt = buildSanitizedTraceExcerpt(snapshot, report)
      const fixPrompt = buildFixSessionPrompt(sessionId, report, traceExcerpt)
      const fixTitle =
        report.findings.length > 0
          ? `Fix: ${report.findings[0]!.title}`.slice(0, 48)
          : `Fix turn ${report.turnNumber}`

      const created = yield* host
        .createSession(
          {
            cwd,
            title: fixTitle,
            permissionMode: "bypassPermissions",
            executionStrategy: "zeratul-crafted"
          },
          cwd
        )
        .pipe(
          Effect.match({
            onSuccess: (right) => ({ _tag: "Right" as const, right }),
            onFailure: (left) => ({ _tag: "Left" as const, left })
          })
        )

      if (created._tag === "Left") {
        return jsonResponse(
          { ok: false, error: String((created.left as { message?: string }).message ?? created.left) },
          500
        )
      }
      const newSessionId = created.right.id
      options.analysis.markFixSession(newSessionId)
      yield* host
        .promptSession(newSessionId, {
          prompt: fixPrompt,
          wait: false,
          metadata: {
            isAnalysisFixSession: true,
            sourceSessionId: sessionId,
            sourceTurnNumber: report.turnNumber
          }
        })
        .pipe(Effect.ignore)

      const updatedReport = options.analysis.recordFixSession(sessionId, newSessionId)
      return jsonResponse(
        {
          ok: true,
          sessionId: newSessionId,
          fixPrompt,
          report: updatedReport
        },
        200
      )
    }

    if (req.method === "POST" && action === "file-issue") {
      const report = options.analysis.getReport(sessionId, transcriptPath)
      const snapshot = options.analysis.getSnapshot(sessionId) ?? {
        sessionId,
        turnNumber: report.turnNumber,
        prompt: "",
        assistantText: "",
        model: report.metrics.model,
        transcriptPath
      }
      const traceExcerpt = buildSanitizedTraceExcerpt(snapshot, report)
      const draft = buildGitHubIssueDraft(sessionId, report, traceExcerpt)
      const runner = options.createGitHubIssueEffect ?? defaultCreateGitHubIssueEffect
      const created = yield* runner({
        repo: options.githubRepo ?? "OpenAgentsInc/openagents",
        title: draft.title,
        body: draft.body
      }).pipe(
        Effect.match({
          onSuccess: (right) => ({ _tag: "Right" as const, right }),
          onFailure: (left) => ({ _tag: "Left" as const, left })
        })
      )

      if (created._tag === "Left") {
        return jsonResponse({ ok: false, error: created.left.message }, 502)
      }

      const updatedReport = options.analysis.recordFiledIssue(
        sessionId,
        created.right.issueNumber,
        created.right.issueUrl
      )
      return jsonResponse(
        {
          ok: true,
          issueNumber: created.right.issueNumber,
          issueUrl: created.right.issueUrl,
          report: updatedReport
        },
        200
      )
    }

    if (req.method === "POST" && action === "pin-golden") {
      const body = yield* readJsonBodyEffect(req)
      const report = options.analysis.getReport(sessionId, transcriptPath)
      const snapshot = hydrateSnapshotForCapture(
        sessionId,
        report,
        options.analysis.getSnapshot(sessionId),
        transcriptPath
      )
      const repoCommit = yield* readShortGitHeadEffect(cwd)
      const expectedFiles = Array.isArray(body["expectedFiles"])
        ? body["expectedFiles"].filter((x): x is string => typeof x === "string")
        : undefined
      const requiredSubstrings = Array.isArray(body["requiredSubstrings"])
        ? body["requiredSubstrings"].filter((x): x is string => typeof x === "string")
        : undefined
      const entry = buildGoldenTraceEntryV1(snapshot, report, {
        cwd,
        repoCommit,
        explicitId: typeof body["id"] === "string" ? body["id"] : undefined,
        expectedFiles,
        requiredSubstrings
      })
      const targetPath = resolveEvalCorpusPath("golden", cwd, options.goldenCorpusPath)
      const written = yield* appendAnalysisJsonlRecordEffect(targetPath, entry).pipe(
        Effect.match({
          onSuccess: () => ({ _tag: "Right" as const }),
          onFailure: (left) => ({ _tag: "Left" as const, left })
        })
      )
      if (written._tag === "Left") {
        return jsonResponse({ ok: false, error: redactAnalysisText(written.left.message) }, 500)
      }
      const updatedReport = options.analysis.recordGoldenPin(sessionId, entry.id)
      return jsonResponse(
        {
          ok: true,
          entryId: entry.id,
          path: targetPath,
          entry,
          report: updatedReport
        },
        200
      )
    }

    if (req.method === "POST" && action === "mark-fucked") {
      const body = yield* readJsonBodyEffect(req)
      const baseReport = options.analysis.getReport(sessionId, transcriptPath)
      const critiquedReport = yield* options.analysis.runDeepCritiqueEffect(
        sessionId,
        body["model"],
        transcriptPath
      )
      const effectiveReport =
        critiquedReport.turnNumber > 0 || baseReport.turnNumber === 0 ? critiquedReport : baseReport
      const snapshot = hydrateSnapshotForCapture(
        sessionId,
        effectiveReport,
        options.analysis.getSnapshot(sessionId),
        transcriptPath
      )
      const trigger =
        body["trigger"] === "auto_contract_gate_fail"
          ? ("auto_contract_gate_fail" as const)
          : ("user_mark_fucked" as const)
      const receipt = buildFuckedRunReceiptV1(snapshot, effectiveReport, {
        cwd,
        trigger,
        note: typeof body["note"] === "string" ? body["note"] : undefined
      })
      const targetPath = resolveEvalCorpusPath("fucked", cwd, options.fuckedCorpusPath)
      const written = yield* appendAnalysisJsonlRecordEffect(targetPath, receipt).pipe(
        Effect.match({
          onSuccess: () => ({ _tag: "Right" as const }),
          onFailure: (left) => ({ _tag: "Left" as const, left })
        })
      )
      if (written._tag === "Left") {
        return jsonResponse({ ok: false, error: redactAnalysisText(written.left.message) }, 500)
      }
      const updatedReport = options.analysis.recordFuckedRun(sessionId, receipt.id)
      return jsonResponse(
        {
          ok: true,
          receiptId: receipt.id,
          path: targetPath,
          receipt,
          report: updatedReport
        },
        200
      )
    }

    return jsonResponse({ ok: false, error: "Method not allowed" }, 405)
  })
