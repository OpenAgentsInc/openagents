/**
 * Pure `fetch` + Node `fs` daemon client for Zeratul Day-to-Day Profile configuration
 * (`/api/plugins/daytoday` with `/api/daytoday/config` fallback) and Live Analysis Mode +
 * Golden Trace Contract (`/api/sessions/:id/analysis*`) (`#15171`).
 *
 * Thin-core & `local-psionic` purity invariants:
 *   - Zero imports from `src/server/*` or `@openagentsinc/agent/psionic-engine`.
 *   - Zero cloud-only imports or hardcoded cloud hostnames.
 *   - Zero `Effect.run*` escapes.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  resolveActiveDaemonEndpoint,
  type DaemonSetupEndpoint
} from "./daemonSetupClient.ts"
import {
  formatDayToDayProfileLabel,
  formatPublishedGaUsd,
  normalizeDayToDayProfileName,
  type DayToDayProfileName
} from "./zeratulHud.ts"

export interface TuiDayToDayState {
  readonly enabled: boolean
  readonly profile: DayToDayProfileName
  readonly budgetUsd: number
  readonly updatedAtMs: number
  readonly escalateS2Threshold?: number | undefined
  readonly artifactDigest?: string | null | undefined
  readonly source: "daemon" | "local-file" | "default"
}

export interface TuiTrajectoryGateResult {
  readonly id: string
  readonly passed: boolean
  readonly severity?: "critical" | "warn" | "ok" | string | undefined
  readonly detail?: string | undefined
}

export interface TuiTrajectoryContract {
  readonly gatesPassed: number
  readonly gatesTotal: number
  readonly scoreJ: number
  readonly gates: ReadonlyArray<TuiTrajectoryGateResult>
  readonly failedGates: ReadonlyArray<string>
  readonly bucket?: string | undefined
}

export interface TuiAnalysisFinding {
  readonly id: string
  readonly code: string
  readonly severity: "warn" | "critical" | string
  readonly title: string
  readonly detail: string
}

export interface TuiAnalysisMetrics {
  readonly ttftMs: number
  readonly totalMs: number
  readonly decodeTokPerSec: number
  readonly cacheHitPct: number
  readonly midTurnCompacts: number
  readonly rounds: number
  readonly toolCalls: number
  readonly toolErrors: number
  readonly duplicateToolCalls: number
  readonly s1LatencyMs: number
  readonly s2Escalations: number
  readonly gaCostUsd: number
  readonly actionZone: string
  readonly lockedTool: string
  readonly model: string
  readonly wmPeakTokens?: number | undefined
  readonly localToolP95Ms?: number | undefined
}

export interface TuiAnalysisCritique {
  readonly summary: string
  readonly rootCause: string
  readonly suspectedFiles: ReadonlyArray<string>
  readonly fixPrompt: string
  readonly issueTitle: string
  readonly issueBody: string
  readonly gaCostUsd: number
  readonly generatedAt: string
  readonly bucket?: string | undefined
}

export interface TuiAnalysisReport {
  readonly sessionId: string
  readonly turnNumber: number
  readonly severity: "ok" | "warn" | "critical" | string
  readonly score: number
  readonly metrics: TuiAnalysisMetrics
  readonly findings: ReadonlyArray<TuiAnalysisFinding>
  readonly critiqueStatus: "idle" | "running" | "ready" | "error" | string
  readonly critiqueModel: string
  readonly critiqueError?: string | undefined
  readonly critique?: TuiAnalysisCritique | undefined
  readonly config: {
    readonly enabled: boolean
    readonly model: string
    readonly autoOnAnomaly: boolean
  }
  readonly contract?: TuiTrajectoryContract | undefined
  readonly bucket?: string | undefined
  readonly pinnedGoldenId?: string | undefined
  readonly fuckedRunId?: string | undefined
  readonly lastFixSessionId?: string | undefined
  readonly lastIssueNumber?: number | undefined
  readonly lastIssueUrl?: string | undefined
  readonly updatedAt: string
}

export interface DaemonZeratulClientOptions {
  readonly homeDir?: string | undefined
  readonly daemonDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly endpoint?: DaemonSetupEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

const DEFAULT_DAYTODAY_BUDGET_USD = 5.0

function resolveDayToDayStateFilePath(options: DaemonZeratulClientOptions = {}): string {
  const homeDir = options.homeDir ?? os.homedir()
  const configDir =
    options.env?.["PSIONIC_CONFIG_DIR"]?.trim() ||
    path.join(homeDir, ".openagents", "psionic-code")
  return path.join(configDir, "plugins", "daytoday-state.json")
}

export function readLocalDayToDayState(options: DaemonZeratulClientOptions = {}): TuiDayToDayState {
  const filePath = resolveDayToDayStateFilePath(options)
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>
    const profile = normalizeDayToDayProfileName(parsed["profile"], "balanced")
    const budgetUsd =
      typeof parsed["budgetUsd"] === "number" && Number.isFinite(parsed["budgetUsd"]) && parsed["budgetUsd"] >= 0
        ? parsed["budgetUsd"]
        : DEFAULT_DAYTODAY_BUDGET_USD
    const updatedAtMs =
      typeof parsed["updatedAtMs"] === "number" && Number.isFinite(parsed["updatedAtMs"])
        ? parsed["updatedAtMs"]
        : 0
    return {
      enabled: true,
      profile,
      budgetUsd,
      updatedAtMs,
      source: "local-file"
    }
  } catch {
    return {
      enabled: true,
      profile: "balanced",
      budgetUsd: DEFAULT_DAYTODAY_BUDGET_USD,
      updatedAtMs: 0,
      source: "default"
    }
  }
}

export function writeLocalDayToDayState(
  patch: {
    readonly profile?: DayToDayProfileName | undefined
    readonly budgetUsd?: number | undefined
  },
  options: DaemonZeratulClientOptions = {}
): TuiDayToDayState {
  const prev = readLocalDayToDayState(options)
  const next: TuiDayToDayState = {
    enabled: true,
    profile: patch.profile ?? prev.profile,
    budgetUsd:
      patch.budgetUsd !== undefined && Number.isFinite(patch.budgetUsd) && patch.budgetUsd >= 0
        ? patch.budgetUsd
        : prev.budgetUsd,
    updatedAtMs: Date.now(),
    source: "local-file"
  }
  const filePath = resolveDayToDayStateFilePath(options)
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(
      filePath,
      `${JSON.stringify({ profile: next.profile, budgetUsd: next.budgetUsd, updatedAtMs: next.updatedAtMs }, null, 2)}\n`,
      "utf8"
    )
  } catch {
    // Best-effort local persistence
  }
  return next
}

async function resolveEndpoint(
  options: DaemonZeratulClientOptions = {}
): Promise<DaemonSetupEndpoint | undefined> {
  if (options.endpoint) return options.endpoint
  return resolveActiveDaemonEndpoint({
    homeDir: options.homeDir,
    daemonDir: options.daemonDir,
    env: options.env,
    fetchImpl: options.fetchImpl
  })
}

async function requestDaemonJson<T>(
  ep: DaemonSetupEndpoint,
  method: "GET" | "POST",
  routePath: string,
  body?: Record<string, unknown>,
  timeoutMs = 8_000,
  fetchImpl: typeof fetch = fetch
): Promise<{
  readonly ok: boolean
  readonly status: number
  readonly data?: T | undefined
  readonly error?: string | undefined
}> {
  try {
    const headers: Record<string, string> = { ...ep.headers }
    let payload: string | undefined
    if (body !== undefined) {
      headers["Content-Type"] = "application/json"
      payload = JSON.stringify(body)
    }
    const res = await fetchImpl(`${ep.url}${routePath}`, {
      method,
      headers,
      ...(payload !== undefined ? { body: payload } : {}),
      signal: AbortSignal.timeout(timeoutMs)
    })
    const json = (await res.json().catch(() => undefined)) as Record<string, unknown> | undefined
    if (!res.ok) {
      const msg =
        (typeof json?.["message"] === "string" && json["message"]) ||
        (typeof json?.["error"] === "string" && json["error"]) ||
        `HTTP ${res.status}`
      return { ok: false, status: res.status, error: msg }
    }
    return { ok: true, status: res.status, data: json as T }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

function normalizeDayToDayResponse(raw: Record<string, unknown>): TuiDayToDayState {
  return {
    enabled: raw["enabled"] !== false,
    profile: normalizeDayToDayProfileName(raw["profile"], "balanced"),
    budgetUsd:
      typeof raw["budgetUsd"] === "number" && Number.isFinite(raw["budgetUsd"])
        ? raw["budgetUsd"]
        : DEFAULT_DAYTODAY_BUDGET_USD,
    updatedAtMs:
      typeof raw["updatedAtMs"] === "number" && Number.isFinite(raw["updatedAtMs"])
        ? raw["updatedAtMs"]
        : Date.now(),
    ...(typeof raw["escalateS2Threshold"] === "number"
      ? { escalateS2Threshold: raw["escalateS2Threshold"] }
      : {}),
    ...(raw["artifactDigest"] === null || typeof raw["artifactDigest"] === "string"
      ? { artifactDigest: raw["artifactDigest"] as string | null }
      : {}),
    source: "daemon"
  }
}

export async function fetchDaemonDayToDayConfig(
  options: DaemonZeratulClientOptions = {}
): Promise<TuiDayToDayState> {
  const fetchFn = options.fetchImpl ?? fetch
  const ep = await resolveEndpoint(options)
  if (ep) {
    for (const route of ["/api/plugins/daytoday", "/api/daytoday/config"]) {
      const res = await requestDaemonJson<Record<string, unknown>>(
        ep,
        "GET",
        route,
        undefined,
        3_000,
        fetchFn
      )
      if (res.ok && res.data) {
        return normalizeDayToDayResponse(res.data)
      }
      if (res.status !== 404) break
    }
  }
  return readLocalDayToDayState(options)
}

export async function updateDaemonDayToDayConfig(
  patch: {
    readonly profile?: DayToDayProfileName | undefined
    readonly budgetUsd?: number | undefined
    readonly enabled?: boolean | undefined
  },
  options: DaemonZeratulClientOptions = {}
): Promise<{ readonly ok: boolean; readonly state: TuiDayToDayState; readonly error?: string | undefined }> {
  const fetchFn = options.fetchImpl ?? fetch
  const ep = await resolveEndpoint(options)
  const body: Record<string, unknown> = {
    ...(patch.profile !== undefined ? { profile: patch.profile } : {}),
    ...(patch.budgetUsd !== undefined ? { budgetUsd: patch.budgetUsd } : {}),
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {})
  }
  if (ep) {
    for (const route of ["/api/plugins/daytoday", "/api/daytoday/config"]) {
      const res = await requestDaemonJson<Record<string, unknown>>(
        ep,
        "POST",
        route,
        body,
        4_000,
        fetchFn
      )
      if (res.ok && res.data) {
        return { ok: true, state: normalizeDayToDayResponse(res.data) }
      }
      if (res.status !== 404) {
        const fallbackState = writeLocalDayToDayState(patch, options)
        return { ok: false, state: fallbackState, error: res.error }
      }
    }
  }
  const localState = writeLocalDayToDayState(patch, options)
  return { ok: true, state: localState }
}

/**
 * Normalizes both current `AnalysisReportV1` and `#15168`'s `ZeratulTrajectoryContractV1`
 * payloads into a uniform `TuiAnalysisReport`.
 */
export function normalizeAnalysisReportPayload(raw: unknown): TuiAnalysisReport | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  const metricsRaw = (obj["metrics"] ?? {}) as Record<string, unknown>
  const configRaw = (obj["config"] ?? {}) as Record<string, unknown>
  const critiqueRaw =
    obj["critique"] && typeof obj["critique"] === "object"
      ? (obj["critique"] as Record<string, unknown>)
      : undefined

  const rawContract = (obj["contract"] ?? obj["trajectoryContract"]) as
    | Record<string, unknown>
    | undefined

  let contract: TuiTrajectoryContract | undefined
  if (rawContract && typeof rawContract === "object") {
    const rawGates = Array.isArray(rawContract["gates"]) ? rawContract["gates"] : []
    const gates: Array<TuiTrajectoryGateResult> = rawGates
      .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === "object"))
      .map((g) => ({
        id: String(g["id"] ?? g["gateId"] ?? "gate"),
        passed: g["passed"] === true || g["pass"] === true || g["status"] === "pass",
        ...(typeof g["severity"] === "string" ? { severity: g["severity"] } : {}),
        ...(typeof g["detail"] === "string" ? { detail: g["detail"] } : {})
      }))
    const failedGates = Array.isArray(rawContract["failedGates"])
      ? rawContract["failedGates"].map((x) => String(x))
      : gates.filter((g) => !g.passed).map((g) => g.id)
    const gatesTotal =
      typeof rawContract["gatesTotal"] === "number"
        ? rawContract["gatesTotal"]
        : gates.length > 0
          ? gates.length
          : 6
    const gatesPassed =
      typeof rawContract["gatesPassed"] === "number"
        ? rawContract["gatesPassed"]
        : gates.length > 0
          ? gates.filter((g) => g.passed).length
          : Math.max(0, gatesTotal - failedGates.length)
    const scoreJ =
      typeof rawContract["scoreJ"] === "number"
        ? rawContract["scoreJ"]
        : typeof rawContract["score"] === "number"
          ? rawContract["score"]
          : typeof obj["score"] === "number"
            ? obj["score"]
            : 100
    contract = {
      gatesPassed,
      gatesTotal,
      scoreJ,
      gates,
      failedGates,
      ...(typeof rawContract["bucket"] === "string" ? { bucket: rawContract["bucket"] } : {})
    }
  }

  const bucket =
    (typeof obj["bucket"] === "string" && obj["bucket"]) ||
    (typeof critiqueRaw?.["bucket"] === "string" && (critiqueRaw["bucket"] as string)) ||
    contract?.bucket ||
    undefined

  const findings: Array<TuiAnalysisFinding> = Array.isArray(obj["findings"])
    ? obj["findings"]
        .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === "object"))
        .map((f) => ({
          id: String(f["id"] ?? ""),
          code: String(f["code"] ?? ""),
          severity: String(f["severity"] ?? "warn"),
          title: String(f["title"] ?? ""),
          detail: String(f["detail"] ?? "")
        }))
    : []

  const num = (v: unknown, def = 0): number =>
    typeof v === "number" && Number.isFinite(v) ? v : def

  return {
    sessionId: String(obj["sessionId"] ?? ""),
    turnNumber: num(obj["turnNumber"], 0),
    severity: String(obj["severity"] ?? "ok"),
    score: num(obj["score"], contract?.scoreJ ?? 100),
    metrics: {
      ttftMs: num(metricsRaw["ttftMs"]),
      totalMs: num(metricsRaw["totalMs"]),
      decodeTokPerSec: num(metricsRaw["decodeTokPerSec"]),
      cacheHitPct: num(metricsRaw["cacheHitPct"]),
      midTurnCompacts: num(metricsRaw["midTurnCompacts"]),
      rounds: num(metricsRaw["rounds"]),
      toolCalls: num(metricsRaw["toolCalls"]),
      toolErrors: num(metricsRaw["toolErrors"]),
      duplicateToolCalls: num(metricsRaw["duplicateToolCalls"]),
      s1LatencyMs: num(metricsRaw["s1LatencyMs"]),
      s2Escalations: num(metricsRaw["s2Escalations"]),
      gaCostUsd: num(metricsRaw["gaCostUsd"]),
      actionZone: String(metricsRaw["actionZone"] ?? "unknown"),
      lockedTool: String(metricsRaw["lockedTool"] ?? ""),
      model: String(metricsRaw["model"] ?? ""),
      ...(typeof metricsRaw["wmPeakTokens"] === "number"
        ? { wmPeakTokens: metricsRaw["wmPeakTokens"] }
        : {}),
      ...(typeof metricsRaw["localToolP95Ms"] === "number"
        ? { localToolP95Ms: metricsRaw["localToolP95Ms"] }
        : {})
    },
    findings,
    critiqueStatus: String(obj["critiqueStatus"] ?? "idle"),
    critiqueModel: String(obj["critiqueModel"] ?? "google/gemini-4-neon"),
    ...(typeof obj["critiqueError"] === "string" ? { critiqueError: obj["critiqueError"] } : {}),
    ...(critiqueRaw
      ? {
          critique: {
            summary: String(critiqueRaw["summary"] ?? ""),
            rootCause: String(critiqueRaw["rootCause"] ?? ""),
            suspectedFiles: Array.isArray(critiqueRaw["suspectedFiles"])
              ? critiqueRaw["suspectedFiles"].map((x) => String(x))
              : [],
            fixPrompt: String(critiqueRaw["fixPrompt"] ?? ""),
            issueTitle: String(critiqueRaw["issueTitle"] ?? ""),
            issueBody: String(critiqueRaw["issueBody"] ?? ""),
            gaCostUsd: num(critiqueRaw["gaCostUsd"]),
            generatedAt: String(critiqueRaw["generatedAt"] ?? ""),
            ...(typeof critiqueRaw["bucket"] === "string"
              ? { bucket: critiqueRaw["bucket"] }
              : {})
          }
        }
      : {}),
    config: {
      enabled: configRaw["enabled"] === true,
      model: String(configRaw["model"] ?? "google/gemini-4-neon"),
      autoOnAnomaly: configRaw["autoOnAnomaly"] === true
    },
    ...(contract ? { contract } : {}),
    ...(bucket ? { bucket } : {}),
    ...(typeof obj["lastGoldenEntryId"] === "string"
      ? { pinnedGoldenId: obj["lastGoldenEntryId"] }
      : typeof obj["pinnedGoldenId"] === "string"
        ? { pinnedGoldenId: obj["pinnedGoldenId"] }
        : {}),
    ...(typeof obj["lastFuckedReceiptId"] === "string"
      ? { fuckedRunId: obj["lastFuckedReceiptId"] }
      : typeof obj["fuckedRunId"] === "string"
        ? { fuckedRunId: obj["fuckedRunId"] }
        : {}),
    ...(typeof obj["lastFixSessionId"] === "string"
      ? { lastFixSessionId: obj["lastFixSessionId"] }
      : {}),
    ...(typeof obj["lastIssueNumber"] === "number"
      ? { lastIssueNumber: obj["lastIssueNumber"] }
      : {}),
    ...(typeof obj["lastIssueUrl"] === "string" ? { lastIssueUrl: obj["lastIssueUrl"] } : {}),
    updatedAt: String(obj["updatedAt"] ?? new Date().toISOString())
  }
}

export async function fetchSessionAnalysis(
  sessionId: string,
  options: DaemonZeratulClientOptions = {}
): Promise<{ readonly ok: boolean; readonly report?: TuiAnalysisReport | undefined; readonly error?: string | undefined }> {
  const ep = await resolveEndpoint(options)
  if (!ep) return { ok: false, error: "Canonical daemon is not reachable." }
  const sid = encodeURIComponent(sessionId || "active")
  const res = await requestDaemonJson<unknown>(
    ep,
    "GET",
    `/api/sessions/${sid}/analysis`,
    undefined,
    6_000,
    options.fetchImpl ?? fetch
  )
  if (!res.ok) return { ok: false, error: res.error }
  return { ok: true, report: normalizeAnalysisReportPayload(res.data) }
}

export async function updateSessionAnalysisConfig(
  sessionId: string,
  patch: {
    readonly enabled?: boolean | undefined
    readonly model?: "google/gemini-4-neon" | "google/gemini-4-carbon" | string | undefined
    readonly autoOnAnomaly?: boolean | undefined
  },
  options: DaemonZeratulClientOptions = {}
): Promise<{ readonly ok: boolean; readonly report?: TuiAnalysisReport | undefined; readonly error?: string | undefined }> {
  const ep = await resolveEndpoint(options)
  if (!ep) return { ok: false, error: "Canonical daemon is not reachable." }
  const sid = encodeURIComponent(sessionId || "active")
  const res = await requestDaemonJson<unknown>(
    ep,
    "POST",
    `/api/sessions/${sid}/analysis/config`,
    {
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.model !== undefined ? { model: patch.model } : {}),
      ...(patch.autoOnAnomaly !== undefined ? { autoOnAnomaly: patch.autoOnAnomaly } : {})
    },
    6_000,
    options.fetchImpl ?? fetch
  )
  if (!res.ok) return { ok: false, error: res.error }
  return { ok: true, report: normalizeAnalysisReportPayload(res.data) }
}

export async function runSessionAnalysisCritique(
  sessionId: string,
  model?: string | undefined,
  options: DaemonZeratulClientOptions = {}
): Promise<{ readonly ok: boolean; readonly report?: TuiAnalysisReport | undefined; readonly error?: string | undefined }> {
  const ep = await resolveEndpoint(options)
  if (!ep) return { ok: false, error: "Canonical daemon is not reachable." }
  const sid = encodeURIComponent(sessionId || "active")
  const res = await requestDaemonJson<unknown>(
    ep,
    "POST",
    `/api/sessions/${sid}/analysis/run`,
    model ? { model } : {},
    90_000,
    options.fetchImpl ?? fetch
  )
  if (!res.ok) return { ok: false, error: res.error }
  return { ok: true, report: normalizeAnalysisReportPayload(res.data) }
}

export async function pinSessionGoldenTrace(
  sessionId: string,
  note?: string | undefined,
  options: DaemonZeratulClientOptions = {}
): Promise<{
  readonly ok: boolean
  readonly id?: string | undefined
  readonly corpusPath?: string | undefined
  readonly report?: TuiAnalysisReport | undefined
  readonly error?: string | undefined
}> {
  const ep = await resolveEndpoint(options)
  if (!ep) return { ok: false, error: "Canonical daemon is not reachable." }
  const sid = encodeURIComponent(sessionId || "active")
  const res = await requestDaemonJson<Record<string, unknown>>(
    ep,
    "POST",
    `/api/sessions/${sid}/analysis/pin-golden`,
    note ? { note } : {},
    10_000,
    options.fetchImpl ?? fetch
  )
  if (!res.ok) return { ok: false, error: res.error }
  const entry = res.data?.["entry"] as Record<string, unknown> | undefined
  const id =
    (typeof res.data?.["entryId"] === "string" && res.data["entryId"]) ||
    (typeof res.data?.["id"] === "string" && res.data["id"]) ||
    (typeof entry?.["id"] === "string" && entry["id"]) ||
    undefined
  const corpusPath =
    (typeof res.data?.["corpusPath"] === "string" && res.data["corpusPath"]) ||
    (typeof res.data?.["path"] === "string" && res.data["path"]) ||
    undefined
  const report = normalizeAnalysisReportPayload(res.data?.["report"] ?? res.data)
  return { ok: true, id, corpusPath, report }
}

export async function markSessionFuckedRun(
  sessionId: string,
  reason?: string | undefined,
  options: DaemonZeratulClientOptions = {}
): Promise<{
  readonly ok: boolean
  readonly id?: string | undefined
  readonly bucket?: string | undefined
  readonly report?: TuiAnalysisReport | undefined
  readonly error?: string | undefined
}> {
  const ep = await resolveEndpoint(options)
  if (!ep) return { ok: false, error: "Canonical daemon is not reachable." }
  const sid = encodeURIComponent(sessionId || "active")
  const res = await requestDaemonJson<Record<string, unknown>>(
    ep,
    "POST",
    `/api/sessions/${sid}/analysis/mark-fucked`,
    reason ? { reason } : {},
    25_000,
    options.fetchImpl ?? fetch
  )
  if (!res.ok) return { ok: false, error: res.error }
  const receipt = res.data?.["receipt"] as Record<string, unknown> | undefined
  const id =
    (typeof res.data?.["receiptId"] === "string" && res.data["receiptId"]) ||
    (typeof res.data?.["id"] === "string" && res.data["id"]) ||
    (typeof receipt?.["id"] === "string" && receipt["id"]) ||
    undefined
  const bucket =
    (typeof res.data?.["bucket"] === "string" && res.data["bucket"]) ||
    (typeof receipt?.["bucket"] === "string" && receipt["bucket"]) ||
    undefined
  const report = normalizeAnalysisReportPayload(res.data?.["report"] ?? res.data)
  return { ok: true, id, bucket, report }
}

export async function createSessionAnalysisFix(
  sessionId: string,
  options: DaemonZeratulClientOptions = {}
): Promise<{
  readonly ok: boolean
  readonly newSessionId?: string | undefined
  readonly report?: TuiAnalysisReport | undefined
  readonly error?: string | undefined
}> {
  const ep = await resolveEndpoint(options)
  if (!ep) return { ok: false, error: "Canonical daemon is not reachable." }
  const sid = encodeURIComponent(sessionId || "active")
  const res = await requestDaemonJson<Record<string, unknown>>(
    ep,
    "POST",
    `/api/sessions/${sid}/analysis/fix-session`,
    {},
    15_000,
    options.fetchImpl ?? fetch
  )
  if (!res.ok) return { ok: false, error: res.error }
  return {
    ok: true,
    newSessionId: typeof res.data?.["sessionId"] === "string" ? res.data["sessionId"] : undefined,
    report: normalizeAnalysisReportPayload(res.data?.["report"])
  }
}

export async function fileSessionAnalysisIssue(
  sessionId: string,
  options: DaemonZeratulClientOptions = {}
): Promise<{
  readonly ok: boolean
  readonly issueNumber?: number | undefined
  readonly issueUrl?: string | undefined
  readonly report?: TuiAnalysisReport | undefined
  readonly error?: string | undefined
}> {
  const ep = await resolveEndpoint(options)
  if (!ep) return { ok: false, error: "Canonical daemon is not reachable." }
  const sid = encodeURIComponent(sessionId || "active")
  const res = await requestDaemonJson<Record<string, unknown>>(
    ep,
    "POST",
    `/api/sessions/${sid}/analysis/file-issue`,
    {},
    25_000,
    options.fetchImpl ?? fetch
  )
  if (!res.ok) return { ok: false, error: res.error }
  return {
    ok: true,
    issueNumber:
      typeof res.data?.["issueNumber"] === "number" ? res.data["issueNumber"] : undefined,
    issueUrl: typeof res.data?.["issueUrl"] === "string" ? res.data["issueUrl"] : undefined,
    report: normalizeAnalysisReportPayload(res.data?.["report"])
  }
}

export function formatDayToDayProfileStatusText(
  state: TuiDayToDayState,
  sessionGaCostUsd = 0
): string {
  const label = formatDayToDayProfileLabel(state.profile)
  const threshold =
    state.escalateS2Threshold !== undefined
      ? ` · S2 threshold=${state.escalateS2Threshold.toFixed(2)}`
      : ""
  return [
    `Day-to-Day Profile: ${label} (${state.profile})`,
    `GA Budget Cap:      ${formatPublishedGaUsd(state.budgetUsd)} · Session GA spend: ${formatPublishedGaUsd(sessionGaCostUsd)}${threshold}`,
    `Source:             ${state.source}`,
    "Usage: /profile frugal | /profile balanced | /profile max-speed | /profile status"
  ].join("\n")
}

export function formatAnalysisSummaryText(report: TuiAnalysisReport): string {
  const m = report.metrics
  const modelShort = report.critiqueModel.includes("carbon") ? "Carbon" : "Neon"
  const gatesPart = report.contract
    ? ` · Gates ${report.contract.gatesPassed}/${report.contract.gatesTotal} (J=${Math.round(report.contract.scoreJ)})`
    : ""
  const bucketPart = report.bucket ? ` · Bucket: ${report.bucket}` : ""
  const lines: Array<string> = [
    `Analysis (turn ${report.turnNumber} · ${report.severity} · score ${Math.round(report.score)}/100${gatesPart}${bucketPart})`,
    `Model: ${m.model || "unknown"} · TTFT ${Math.round(m.ttftMs)}ms · Total ${Math.round(m.totalMs)}ms · Cache ${Math.round(m.cacheHitPct)}% · Rounds ${m.rounds} · Tools ${m.toolCalls} (${m.toolErrors} err, ${m.duplicateToolCalls} dup) · GA ${formatPublishedGaUsd(m.gaCostUsd)}`,
    `Critique (${modelShort}): ${report.critiqueStatus}${report.critiqueError ? ` — ${report.critiqueError}` : ""}`
  ]
  if (report.contract && report.contract.failedGates.length > 0) {
    lines.push(`Failed gates: ${report.contract.failedGates.join(", ")}`)
  }
  if (report.critique) {
    if (report.critique.summary) lines.push(`Summary: ${report.critique.summary}`)
    if (report.critique.rootCause) lines.push(`Root cause: ${report.critique.rootCause}`)
    if (report.critique.suspectedFiles.length > 0) {
      lines.push(`Suspected files: ${report.critique.suspectedFiles.join(", ")}`)
    }
    lines.push(`Critique GA cost: ${formatPublishedGaUsd(report.critique.gaCostUsd)}`)
  } else if (report.findings.length > 0) {
    lines.push(
      `Findings: ${report.findings.map((f) => `[${f.severity}] ${f.title}`).join("; ")}`
    )
  }
  return lines.join("\n")
}
