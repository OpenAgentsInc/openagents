/**
 * Layer 7 — Interactive `/stats` Cross-Session Local Psionic Analytics Modal (`R2-30`).
 *
 * Aggregates strictly LOCAL Psionic usage across saved JSONL sessions under
 * `~/.openagents/psionic-code/sessions/*.jsonl` (zero cloud billing or USD columns):
 * - 12-week / 52-week Unicode activity heatmap (` `, `░`, `▒`, `▓`, `█`)
 * - Daily token & turn sparklines (`▁▂▃▄▅▆▇█`)
 * - Current & longest active-day streak counters
 * - Prompt cache hit rate & average local decode throughput (`tok/s`)
 * - Top local Psionic models & workspace breakdown
 *
 * Built on `modalPrimitives.ts` (`TabbedModalFrame`, `ModalOverlayDescriptor`) and `theme.ts`.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  BoxRenderable,
  StyledText,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer,
  type TextChunk
} from "@opentui/core"
import { resolveSessionsDir } from "../chat/transcript.ts"
import { PSIONIC_GLYPHS, formatCompactTokenCount } from "./layout.ts"
import {
  cycleModalTab,
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor,
  type ModalTabSpec,
  type TabbedModalFrame
} from "./modalPrimitives.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export type StatsModalTabId = "overview" | "models" | "workspaces"
export type StatsHeatmapRange = "12w" | "52w"
export type StatsSparklineMetric = "tokens" | "turns"

export const HEATMAP_BLOCKS = [" ", "░", "▒", "▓", "█"] as const
export const SPARKLINE_BARS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"] as const

export interface SessionStatsSample {
  readonly sessionId: string
  readonly cwd: string
  readonly model: string
  readonly provider: string
  readonly startedAt: string
  readonly updatedAt: string
  readonly turns: number
  readonly toolCalls: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens: number
  readonly totalDurationMs: number
  readonly tokensPerSecondSamples?: ReadonlyArray<number> | undefined
  /** Optional per-day turn/token timestamps for multi-day sessions. */
  readonly dailyActivity?: ReadonlyArray<{
    readonly dateKey: string
    readonly turns: number
    readonly tokens: number
    readonly toolCalls?: number | undefined
  }> | undefined
}

export interface DailyStatsBucket {
  readonly dateKey: string
  readonly sessions: number
  readonly turns: number
  readonly toolCalls: number
  readonly tokens: number
}

export interface ModelStatsEntry {
  readonly model: string
  readonly provider: string
  readonly sessions: number
  readonly turns: number
  readonly toolCalls: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens: number
  readonly totalTokens: number
  readonly cacheHitRate: number
  readonly avgTokensPerSecond: number
  readonly lastUsedAt: string
}

export interface WorkspaceStatsEntry {
  readonly cwd: string
  readonly label: string
  readonly sessions: number
  readonly turns: number
  readonly toolCalls: number
  readonly totalTokens: number
  readonly lastActiveAt: string
}

export interface LocalStatsReport {
  readonly generatedAt: string
  readonly referenceDateKey: string
  readonly totalSessions: number
  readonly totalTurns: number
  readonly totalToolCalls: number
  readonly totalInputTokens: number
  readonly totalOutputTokens: number
  readonly totalCachedInputTokens: number
  readonly totalTokens: number
  readonly cacheHitRate: number
  readonly totalDurationMs: number
  readonly avgTokensPerSecond: number
  readonly currentStreakDays: number
  readonly longestStreakDays: number
  readonly activeDays: number
  readonly dailyBuckets: ReadonlyArray<DailyStatsBucket>
  readonly models: ReadonlyArray<ModelStatsEntry>
  readonly workspaces: ReadonlyArray<WorkspaceStatsEntry>
}

export interface AggregateLocalStatsOptions {
  readonly homeDir?: string | undefined
  readonly sessionsDir?: string | undefined
  /** Optional in-memory session samples (skips filesystem scan when provided). */
  readonly samples?: ReadonlyArray<SessionStatsSample> | undefined
  /** Reference "today" timestamp (default: `new Date()`). */
  readonly now?: Date | undefined
  /** Use UTC dates instead of local timezone dates for deterministic tests (default: `true`). */
  readonly useUtc?: boolean | undefined
  /** Max session JSONL files scanned from disk (default: 500). */
  readonly maxFiles?: number | undefined
}

export function toDateKey(date: Date, useUtc = true): string {
  const year = useUtc ? date.getUTCFullYear() : date.getFullYear()
  const month = (useUtc ? date.getUTCMonth() : date.getMonth()) + 1
  const day = useUtc ? date.getUTCDate() : date.getDate()
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
}

function parseDateKeyToUtcDay(dateKey: string): number {
  const [y, m, d] = dateKey.split("-").map((part) => Number.parseInt(part, 10))
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return 0
  return Math.floor(Date.UTC(y!, (m ?? 1) - 1, d ?? 1) / 86_400_000)
}

function utcDayToDateKey(dayNum: number): string {
  return toDateKey(new Date(dayNum * 86_400_000), true)
}

function parseIsoDateKey(iso: string | undefined, useUtc: boolean): string | undefined {
  if (!iso || iso.trim().length === 0) return undefined
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return undefined
  return toDateKey(parsed, useUtc)
}

/**
 * Fast, fault-tolerant parser extracting local token, cache-hit, tool-call,
 * model, workspace, and per-day turn stats from one saved session `.jsonl` file.
 */
export function extractSessionStatsFromJsonl(
  filePath: string,
  useUtc = true
): SessionStatsSample | undefined {
  let raw: string
  try {
    raw = fs.readFileSync(filePath, "utf8")
  } catch {
    return undefined
  }
  if (raw.trim().length === 0) return undefined

  let sessionId = path.basename(filePath, ".jsonl")
  let cwd = ""
  let model = "unknown"
  let provider = "psionic-local"
  let startedAt = ""
  let updatedAt = ""
  let turns = 0
  let toolCalls = 0
  let inputTokens = 0
  let outputTokens = 0
  let cachedInputTokens = 0
  let totalDurationMs = 0
  const tpsSamples: Array<number> = []
  const dailyMap = new Map<string, { turns: number; tokens: number; toolCalls: number }>()

  const bumpDay = (
    ts: string | undefined,
    delta: { readonly turns?: number; readonly tokens?: number; readonly toolCalls?: number }
  ): void => {
    const key = parseIsoDateKey(ts, useUtc)
    if (!key) return
    const prev = dailyMap.get(key) ?? { turns: 0, tokens: 0, toolCalls: 0 }
    dailyMap.set(key, {
      turns: prev.turns + (delta.turns ?? 0),
      tokens: prev.tokens + (delta.tokens ?? 0),
      toolCalls: prev.toolCalls + (delta.toolCalls ?? 0)
    })
  }

  let validCount = 0
  for (const rawLine of raw.split("\n")) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0) continue
    let rec: Record<string, unknown>
    try {
      const parsed = JSON.parse(trimmed)
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue
      rec = parsed as Record<string, unknown>
    } catch {
      continue
    }
    validCount += 1
    const ts = typeof rec["ts"] === "string" ? rec["ts"] : undefined
    if (ts) {
      if (!startedAt) startedAt = ts
      updatedAt = ts
    }

    const type = rec["type"]
    if (type === "session_start") {
      if (typeof rec["sessionId"] === "string" && rec["sessionId"].trim().length > 0) {
        sessionId = rec["sessionId"].trim()
      }
      if (typeof rec["cwd"] === "string") cwd = rec["cwd"]
      if (typeof rec["model"] === "string" && rec["model"].trim().length > 0) {
        model = rec["model"].trim()
      }
      if (typeof rec["provider"] === "string" && rec["provider"].trim().length > 0) {
        provider = rec["provider"].trim()
      }
      if (ts) startedAt = ts
    } else if (type === "tool_call") {
      toolCalls += 1
      bumpDay(ts, { toolCalls: 1 })
    } else if (type === "assistant_turn") {
      turns += 1
      let turnTokens = 0
      const usage =
        typeof rec["usage"] === "object" && rec["usage"] !== null
          ? (rec["usage"] as Record<string, unknown>)
          : undefined
      if (usage) {
        const inp = typeof usage["inputTokens"] === "number" ? Math.max(0, usage["inputTokens"]) : 0
        const out = typeof usage["outputTokens"] === "number" ? Math.max(0, usage["outputTokens"]) : 0
        const cached =
          typeof usage["cachedInputTokens"] === "number"
            ? Math.max(0, usage["cachedInputTokens"])
            : 0
        inputTokens += inp
        outputTokens += out
        cachedInputTokens += cached
        turnTokens = inp + out
      }
      const metrics =
        typeof rec["metrics"] === "object" && rec["metrics"] !== null
          ? (rec["metrics"] as Record<string, unknown>)
          : undefined
      if (metrics) {
        if (typeof metrics["elapsedMs"] === "number" && metrics["elapsedMs"] > 0) {
          totalDurationMs += metrics["elapsedMs"]
        }
        if (
          typeof metrics["tokensPerSecond"] === "number" &&
          Number.isFinite(metrics["tokensPerSecond"]) &&
          metrics["tokensPerSecond"] > 0
        ) {
          tpsSamples.push(metrics["tokensPerSecond"])
        }
      }
      bumpDay(ts, { turns: 1, tokens: turnTokens })
    }
  }

  if (validCount === 0) return undefined
  if (!startedAt) {
    try {
      startedAt = new Date(fs.statSync(filePath).mtimeMs).toISOString()
    } catch {
      startedAt = new Date().toISOString()
    }
  }
  if (!updatedAt) updatedAt = startedAt

  const dailyActivity = [...dailyMap.entries()].map(([dateKey, d]) => ({
    dateKey,
    turns: d.turns,
    tokens: d.tokens,
    toolCalls: d.toolCalls
  }))

  return {
    sessionId,
    cwd: cwd || "(unknown)",
    model,
    provider,
    startedAt,
    updatedAt,
    turns,
    toolCalls,
    inputTokens,
    outputTokens,
    cachedInputTokens,
    totalDurationMs,
    tokensPerSecondSamples: tpsSamples,
    ...(dailyActivity.length > 0 ? { dailyActivity } : {})
  }
}

/**
 * Compute current active streak and longest historical streak from sorted `YYYY-MM-DD` date keys.
 */
export function computeActivityStreaks(
  activeDateKeys: ReadonlySet<string>,
  referenceDateKey: string
): { readonly currentStreakDays: number; readonly longestStreakDays: number } {
  if (activeDateKeys.size === 0) {
    return { currentStreakDays: 0, longestStreakDays: 0 }
  }

  const sortedDays = [...activeDateKeys]
    .map(parseDateKeyToUtcDay)
    .filter((d) => d > 0)
    .sort((a, b) => a - b)

  if (sortedDays.length === 0) {
    return { currentStreakDays: 0, longestStreakDays: 0 }
  }

  let longest = 1
  let run = 1
  for (let i = 1; i < sortedDays.length; i += 1) {
    if (sortedDays[i] === sortedDays[i - 1]! + 1) {
      run += 1
      if (run > longest) longest = run
    } else if (sortedDays[i] !== sortedDays[i - 1]) {
      run = 1
    }
  }

  const daySet = new Set(sortedDays)
  const refDay = parseDateKeyToUtcDay(referenceDateKey)
  // Current streak counts consecutive active days ending today OR yesterday
  let anchor = daySet.has(refDay) ? refDay : daySet.has(refDay - 1) ? refDay - 1 : -1
  let current = 0
  while (anchor > 0 && daySet.has(anchor)) {
    current += 1
    anchor -= 1
  }

  return { currentStreakDays: current, longestStreakDays: longest }
}

/**
 * Aggregate cross-session local Psionic stats across disk transcripts or injected samples.
 */
export function aggregateLocalStats(options: AggregateLocalStatsOptions = {}): LocalStatsReport {
  const now = options.now ?? new Date()
  const useUtc = options.useUtc ?? true
  const referenceDateKey = toDateKey(now, useUtc)

  let samples: ReadonlyArray<SessionStatsSample>
  if (options.samples) {
    samples = options.samples
  } else {
    const dir = options.sessionsDir ?? resolveSessionsDir(options.homeDir ?? os.homedir())
    const loaded: Array<SessionStatsSample> = []
    if (fs.existsSync(dir)) {
      try {
        const files = fs
          .readdirSync(dir)
          .filter((name) => name.endsWith(".jsonl"))
          .map((name) => {
            const full = path.join(dir, name)
            try {
              const stat = fs.statSync(full)
              return stat.isFile() && stat.size > 0 ? { full, mtimeMs: stat.mtimeMs } : undefined
            } catch {
              return undefined
            }
          })
          .filter((entry): entry is { full: string; mtimeMs: number } => entry !== undefined)
          .sort((a, b) => b.mtimeMs - a.mtimeMs)
          .slice(0, options.maxFiles ?? 500)

        for (const item of files) {
          const parsed = extractSessionStatsFromJsonl(item.full, useUtc)
          if (parsed) loaded.push(parsed)
        }
      } catch {
        // Ignore directory scan errors
      }
    }
    samples = loaded
  }

  let totalSessions = 0
  let totalTurns = 0
  let totalToolCalls = 0
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let totalCachedInputTokens = 0
  let totalDurationMs = 0
  let tpsSum = 0
  let tpsCount = 0

  const dailyTotals = new Map<
    string,
    { sessions: Set<string>; turns: number; toolCalls: number; tokens: number }
  >()
  const modelTotals = new Map<
    string,
    {
      model: string
      provider: string
      sessions: number
      turns: number
      toolCalls: number
      inputTokens: number
      outputTokens: number
      cachedInputTokens: number
      tpsSum: number
      tpsCount: number
      lastUsedAt: string
    }
  >()
  const workspaceTotals = new Map<
    string,
    {
      cwd: string
      sessions: number
      turns: number
      toolCalls: number
      totalTokens: number
      lastActiveAt: string
    }
  >()

  const getOrCreateDay = (dateKey: string) => {
    let bucket = dailyTotals.get(dateKey)
    if (!bucket) {
      bucket = { sessions: new Set<string>(), turns: 0, toolCalls: 0, tokens: 0 }
      dailyTotals.set(dateKey, bucket)
    }
    return bucket
  }

  for (const sample of samples) {
    totalSessions += 1
    totalTurns += sample.turns
    totalToolCalls += sample.toolCalls
    totalInputTokens += sample.inputTokens
    totalOutputTokens += sample.outputTokens
    totalCachedInputTokens += sample.cachedInputTokens
    totalDurationMs += sample.totalDurationMs

    const sampleTokens = sample.inputTokens + sample.outputTokens
    const tpsList = sample.tokensPerSecondSamples ?? []
    for (const v of tpsList) {
      if (Number.isFinite(v) && v > 0) {
        tpsSum += v
        tpsCount += 1
      }
    }

    if (sample.dailyActivity && sample.dailyActivity.length > 0) {
      for (const act of sample.dailyActivity) {
        const bucket = getOrCreateDay(act.dateKey)
        bucket.sessions.add(sample.sessionId)
        bucket.turns += act.turns
        bucket.toolCalls += act.toolCalls ?? 0
        bucket.tokens += act.tokens
      }
    } else {
      const dateKey =
        parseIsoDateKey(sample.updatedAt, useUtc) ??
        parseIsoDateKey(sample.startedAt, useUtc) ??
        referenceDateKey
      const bucket = getOrCreateDay(dateKey)
      bucket.sessions.add(sample.sessionId)
      bucket.turns += sample.turns
      bucket.toolCalls += sample.toolCalls
      bucket.tokens += sampleTokens
    }

    const modelKey = `${sample.provider}::${sample.model}`
    const prevModel = modelTotals.get(modelKey) ?? {
      model: sample.model,
      provider: sample.provider,
      sessions: 0,
      turns: 0,
      toolCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      tpsSum: 0,
      tpsCount: 0,
      lastUsedAt: sample.updatedAt
    }
    prevModel.sessions += 1
    prevModel.turns += sample.turns
    prevModel.toolCalls += sample.toolCalls
    prevModel.inputTokens += sample.inputTokens
    prevModel.outputTokens += sample.outputTokens
    prevModel.cachedInputTokens += sample.cachedInputTokens
    for (const v of tpsList) {
      if (Number.isFinite(v) && v > 0) {
        prevModel.tpsSum += v
        prevModel.tpsCount += 1
      }
    }
    if (sample.updatedAt > prevModel.lastUsedAt) {
      prevModel.lastUsedAt = sample.updatedAt
    }
    modelTotals.set(modelKey, prevModel)

    const wsKey = sample.cwd || "(unknown)"
    const prevWs = workspaceTotals.get(wsKey) ?? {
      cwd: wsKey,
      sessions: 0,
      turns: 0,
      toolCalls: 0,
      totalTokens: 0,
      lastActiveAt: sample.updatedAt
    }
    prevWs.sessions += 1
    prevWs.turns += sample.turns
    prevWs.toolCalls += sample.toolCalls
    prevWs.totalTokens += sampleTokens
    if (sample.updatedAt > prevWs.lastActiveAt) {
      prevWs.lastActiveAt = sample.updatedAt
    }
    workspaceTotals.set(wsKey, prevWs)
  }

  // Build contiguous 364-day (52-week) daily buckets ending on referenceDateKey
  const refDay = parseDateKeyToUtcDay(referenceDateKey)
  const startDay = refDay - 363
  const dailyBuckets: Array<DailyStatsBucket> = []
  const activeDates = new Set<string>()
  for (const [dateKey, data] of dailyTotals.entries()) {
    if (data.turns > 0 || data.tokens > 0 || data.sessions.size > 0) {
      activeDates.add(dateKey)
    }
  }
  for (let day = startDay; day <= refDay; day += 1) {
    const dateKey = utcDayToDateKey(day)
    const entry = dailyTotals.get(dateKey)
    dailyBuckets.push({
      dateKey,
      sessions: entry ? entry.sessions.size : 0,
      turns: entry ? entry.turns : 0,
      toolCalls: entry ? entry.toolCalls : 0,
      tokens: entry ? entry.tokens : 0
    })
  }

  const streaks = computeActivityStreaks(activeDates, referenceDateKey)

  const models: Array<ModelStatsEntry> = [...modelTotals.values()]
    .map((m) => ({
      model: m.model,
      provider: m.provider,
      sessions: m.sessions,
      turns: m.turns,
      toolCalls: m.toolCalls,
      inputTokens: m.inputTokens,
      outputTokens: m.outputTokens,
      cachedInputTokens: m.cachedInputTokens,
      totalTokens: m.inputTokens + m.outputTokens,
      cacheHitRate:
        m.inputTokens > 0 ? Math.min(1, m.cachedInputTokens / m.inputTokens) : 0,
      avgTokensPerSecond: m.tpsCount > 0 ? m.tpsSum / m.tpsCount : 0,
      lastUsedAt: m.lastUsedAt
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens || b.turns - a.turns)

  const workspaces: Array<WorkspaceStatsEntry> = [...workspaceTotals.values()]
    .map((ws) => ({
      cwd: ws.cwd,
      label: ws.cwd === "(unknown)" ? "(unknown)" : path.basename(ws.cwd) || ws.cwd,
      sessions: ws.sessions,
      turns: ws.turns,
      toolCalls: ws.toolCalls,
      totalTokens: ws.totalTokens,
      lastActiveAt: ws.lastActiveAt
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens || b.sessions - a.sessions)

  const totalTokens = totalInputTokens + totalOutputTokens
  const cacheHitRate =
    totalInputTokens > 0 ? Math.min(1, totalCachedInputTokens / totalInputTokens) : 0
  const avgTokensPerSecond = tpsCount > 0 ? tpsSum / tpsCount : 0

  return {
    generatedAt: now.toISOString(),
    referenceDateKey,
    totalSessions,
    totalTurns,
    totalToolCalls,
    totalInputTokens,
    totalOutputTokens,
    totalCachedInputTokens,
    totalTokens,
    cacheHitRate,
    totalDurationMs,
    avgTokensPerSecond,
    currentStreakDays: streaks.currentStreakDays,
    longestStreakDays: streaks.longestStreakDays,
    activeDays: activeDates.size,
    dailyBuckets,
    models,
    workspaces
  }
}

// --- Unicode Sparkline & Activity Heatmap Renderers ---

/**
 * Render a numeric series as a Unicode sparkline (`▁▂▃▄▅▆▇█`).
 * Downsamples or averages buckets if `width` is smaller than `values.length`.
 */
export function renderSparkline(
  values: ReadonlyArray<number>,
  width?: number | undefined
): string {
  if (values.length === 0) return ""
  let series: ReadonlyArray<number> = values
  if (width !== undefined && width > 0 && values.length > width) {
    const resampled: Array<number> = []
    for (let i = 0; i < width; i += 1) {
      const start = Math.floor((i * values.length) / width)
      const end = Math.max(start + 1, Math.floor(((i + 1) * values.length) / width))
      let sum = 0
      for (let j = start; j < end; j += 1) {
        sum += Math.max(0, values[j] ?? 0)
      }
      resampled.push(sum / (end - start))
    }
    series = resampled
  }

  let maxVal = 0
  for (const v of series) {
    if (v > maxVal) maxVal = v
  }
  if (maxVal <= 0) {
    return SPARKLINE_BARS[0].repeat(series.length)
  }

  const maxIdx = SPARKLINE_BARS.length - 1
  return series
    .map((v) => {
      if (v <= 0) return SPARKLINE_BARS[0]
      const ratio = Math.min(1, v / maxVal)
      const idx = Math.max(1, Math.min(maxIdx, Math.ceil(ratio * maxIdx)))
      return SPARKLINE_BARS[idx]!
    })
    .join("")
}

export interface RenderedHeatmapGrid {
  readonly range: StatsHeatmapRange
  readonly weeks: number
  readonly metric: StatsSparklineMetric
  readonly monthHeader: string
  readonly rows: ReadonlyArray<{
    readonly dayLabel: string
    readonly cells: ReadonlyArray<{
      readonly dateKey: string
      readonly value: number
      readonly level: 0 | 1 | 2 | 3 | 4
      readonly glyph: (typeof HEATMAP_BLOCKS)[number]
    }>
    readonly line: string
  }>
  readonly legend: string
}

const DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const

/**
 * Render a 7-row (Mon..Sun) × 12-week or 52-week Unicode activity heatmap (`░▒▓█`).
 */
export function renderActivityHeatmap(
  dailyBuckets: ReadonlyArray<DailyStatsBucket>,
  options: {
    readonly range?: StatsHeatmapRange | undefined
    readonly metric?: StatsSparklineMetric | undefined
  } = {}
): RenderedHeatmapGrid {
  const range: StatsHeatmapRange = options.range ?? "12w"
  const metric: StatsSparklineMetric = options.metric ?? "tokens"
  const weeks = range === "52w" ? 52 : 12
  const totalDays = weeks * 7
  const slice = dailyBuckets.slice(-totalDays)

  const nonZeroValues = slice
    .map((b) => (metric === "turns" ? b.turns : b.tokens))
    .filter((v) => v > 0)
    .sort((a, b) => a - b)

  const quantile = (q: number): number => {
    if (nonZeroValues.length === 0) return 0
    const idx = Math.min(nonZeroValues.length - 1, Math.floor(q * (nonZeroValues.length - 1)))
    return nonZeroValues[idx]!
  }
  const q1 = quantile(0.25)
  const q2 = quantile(0.5)
  const q3 = quantile(0.75)

  const classify = (val: number): 0 | 1 | 2 | 3 | 4 => {
    if (val <= 0) return 0
    if (val <= q1) return 1
    if (val <= q2) return 2
    if (val <= q3) return 3
    return 4
  }

  // Pad leading cells so columns align Mon (0) .. Sun (6)
  const columns: Array<Array<DailyStatsBucket | undefined>> = []
  let currentCol: Array<DailyStatsBucket | undefined> = []
  for (let i = 0; i < slice.length; i += 1) {
    const bucket = slice[i]!
    const utcDay = parseDateKeyToUtcDay(bucket.dateKey)
    const dow = (new Date(utcDay * 86_400_000).getUTCDay() + 6) % 7 // Mon=0 .. Sun=6
    if (i === 0 && dow > 0) {
      for (let pad = 0; pad < dow; pad += 1) {
        currentCol.push(undefined)
      }
    }
    currentCol.push(bucket)
    if (currentCol.length === 7) {
      columns.push(currentCol)
      currentCol = []
    }
  }
  if (currentCol.length > 0) {
    while (currentCol.length < 7) currentCol.push(undefined)
    columns.push(currentCol)
  }

  // Build compact month header above columns
  const headerChars = new Array<string>(columns.length).fill(" ")
  let prevMonth = -1
  for (let colIdx = 0; colIdx < columns.length; colIdx += 1) {
    const firstValid = columns[colIdx]!.find((b) => b !== undefined)
    if (!firstValid) continue
    const month = Number.parseInt(firstValid.dateKey.slice(5, 7), 10) - 1
    if (month !== prevMonth && month >= 0 && month < 12) {
      const label = MONTH_NAMES[month]!
      for (let k = 0; k < label.length && colIdx + k < headerChars.length; k += 1) {
        headerChars[colIdx + k] = label[k]!
      }
      prevMonth = month
    }
  }
  const monthHeader = `    ${headerChars.join("")}`

  const rows = DAY_LABELS.map((dayLabel, rowIdx) => {
    const cells = columns.map((col) => {
      const bucket = col[rowIdx]
      const value = bucket ? (metric === "turns" ? bucket.turns : bucket.tokens) : 0
      const level = classify(value)
      return {
        dateKey: bucket?.dateKey ?? "",
        value,
        level,
        glyph: HEATMAP_BLOCKS[level]!
      }
    })
    const displayLabel = rowIdx === 0 || rowIdx === 2 || rowIdx === 4 ? dayLabel : "   "
    const line = `${displayLabel} ${cells.map((c) => c.glyph).join("")}`
    return { dayLabel, cells, line }
  })

  return {
    range,
    weeks: columns.length,
    metric,
    monthHeader,
    rows,
    legend: "Less  ░▒▓█  More"
  }
}

export function formatDurationCompact(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s"
  const totalSec = Math.round(ms / 1000)
  if (totalSec < 60) return `${totalSec}s`
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
  const hrs = Math.floor(mins / 60)
  const remMins = mins % 60
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`
}

// --- Interactive `/stats` Modal Controller & OpenTUI View ---

export interface StatsModalResult {
  readonly action: "close"
  readonly report: LocalStatsReport
}

export interface StatsModalState {
  readonly report: LocalStatsReport
  readonly activeTabId: StatsModalTabId
  readonly tabs: ReadonlyArray<ModalTabSpec<StatsModalTabId>>
  readonly heatmapRange: StatsHeatmapRange
  readonly metric: StatsSparklineMetric
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly maxVisibleRows: number
  readonly cols: number
  readonly rows: number
  readonly notice?: string | undefined
}

export interface CreateStatsModalOptions {
  readonly report?: LocalStatsReport | undefined
  readonly aggregateOptions?: AggregateLocalStatsOptions | undefined
  readonly initialTab?: StatsModalTabId | undefined
  readonly initialRange?: StatsHeatmapRange | undefined
  readonly initialMetric?: StatsSparklineMetric | undefined
  readonly maxVisibleRows?: number | undefined
  readonly cols?: number | undefined
  readonly rows?: number | undefined
  readonly onRefresh?: (() => LocalStatsReport) | undefined
  readonly onChange?: (() => void) | undefined
  readonly onClose?: ((result: StatsModalResult) => void) | undefined
}

const STATS_MODAL_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "Tab/←→", label: "tab" },
  { key: "w", label: "12w/52w" },
  { key: "m", label: "tokens/turns" },
  { key: "↑↓/jk", label: "scroll" },
  { key: "r", label: "refresh" },
  { key: "Esc/q", label: "close" }
]

function buildStatsTabs(report: LocalStatsReport): ReadonlyArray<ModalTabSpec<StatsModalTabId>> {
  return [
    { id: "overview", label: "Overview" },
    { id: "models", label: "Models", badge: String(report.models.length) },
    { id: "workspaces", label: "Workspaces", badge: String(report.workspaces.length) }
  ]
}

export function createStatsModalState(options: CreateStatsModalOptions = {}): StatsModalState {
  const report = options.report ?? aggregateLocalStats(options.aggregateOptions)
  return {
    report,
    activeTabId: options.initialTab ?? "overview",
    tabs: buildStatsTabs(report),
    heatmapRange: options.initialRange ?? "12w",
    metric: options.initialMetric ?? "tokens",
    selectedIndex: 0,
    scrollOffset: 0,
    maxVisibleRows: Math.max(3, options.maxVisibleRows ?? 10),
    cols: Math.max(52, options.cols ?? 96),
    rows: Math.max(18, options.rows ?? 30),
    notice: undefined
  }
}

export class StatsModalController {
  private state: StatsModalState
  private readonly onRefresh?: (() => LocalStatsReport) | undefined
  private readonly aggregateOptions?: AggregateLocalStatsOptions | undefined
  private readonly onChange?: (() => void) | undefined
  private readonly onClose?: ((result: StatsModalResult) => void) | undefined

  constructor(options: CreateStatsModalOptions = {}) {
    this.aggregateOptions = options.aggregateOptions
    this.onRefresh = options.onRefresh
    this.onChange = options.onChange
    this.onClose = options.onClose
    this.state = createStatsModalState(options)
  }

  getState(): StatsModalState {
    return this.state
  }

  getFrame(): TabbedModalFrame<StatsModalTabId> {
    return {
      title: "Psionic Code Local Stats",
      subtitle: `${this.state.report.totalSessions} sessions · ${this.state.report.totalTurns} turns · ${formatCompactTokenCount(this.state.report.totalTokens)} local tokens`,
      tabs: this.state.tabs,
      activeTabId: this.state.activeTabId,
      hints: STATS_MODAL_HINTS,
      width: this.state.cols,
      height: this.state.rows,
      scrollOffset: this.state.scrollOffset
    }
  }

  getHeatmap(): RenderedHeatmapGrid {
    return renderActivityHeatmap(this.state.report.dailyBuckets, {
      range: this.state.heatmapRange,
      metric: this.state.metric
    })
  }

  getDailyTokenSparkline(width = 30): string {
    const days = this.state.heatmapRange === "52w" ? 90 : 30
    const slice = this.state.report.dailyBuckets.slice(-days)
    return renderSparkline(
      slice.map((b) => b.tokens),
      width
    )
  }

  getDailyTurnSparkline(width = 30): string {
    const days = this.state.heatmapRange === "52w" ? 90 : 30
    const slice = this.state.report.dailyBuckets.slice(-days)
    return renderSparkline(
      slice.map((b) => b.turns),
      width
    )
  }

  refresh(): LocalStatsReport {
    const report = this.onRefresh
      ? this.onRefresh()
      : aggregateLocalStats(this.aggregateOptions)
    this.state = {
      ...this.state,
      report,
      tabs: buildStatsTabs(report),
      selectedIndex: 0,
      scrollOffset: 0,
      notice: "Local session stats refreshed"
    }
    this.onChange?.()
    return report
  }

  resize(cols: number, rows: number): void {
    this.state = {
      ...this.state,
      cols: Math.max(52, Math.floor(cols)),
      rows: Math.max(18, Math.floor(rows))
    }
    this.onChange?.()
  }

  private getCurrentListLength(): number {
    if (this.state.activeTabId === "models") return this.state.report.models.length
    if (this.state.activeTabId === "workspaces") return this.state.report.workspaces.length
    return 0
  }

  private moveSelection(delta: number): void {
    const total = this.getCurrentListLength()
    if (total === 0) return
    const next = Math.max(0, Math.min(total - 1, this.state.selectedIndex + delta))
    const visible = this.state.maxVisibleRows
    let offset = this.state.scrollOffset
    if (next < offset) offset = next
    else if (next >= offset + visible) offset = next - visible + 1
    this.state = { ...this.state, selectedIndex: next, scrollOffset: Math.max(0, offset) }
    this.onChange?.()
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<StatsModalResult> {
    const name = (key.name ?? "").toLowerCase()
    const seq = key.sequence ?? ""

    if (name === "escape" || seq === "q" || (key.ctrl && name === "c")) {
      const result: StatsModalResult = { action: "close", report: this.state.report }
      this.onClose?.(result)
      return { handled: true, close: true, result }
    }

    if (name === "tab" || name === "right" || seq === "l") {
      const dir: 1 | -1 = name === "tab" && key.shift ? -1 : 1
      const activeTabId = cycleModalTab(this.state.tabs, this.state.activeTabId, dir)
      this.state = { ...this.state, activeTabId, selectedIndex: 0, scrollOffset: 0, notice: undefined }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (name === "left" || seq === "h") {
      const activeTabId = cycleModalTab(this.state.tabs, this.state.activeTabId, -1)
      this.state = { ...this.state, activeTabId, selectedIndex: 0, scrollOffset: 0, notice: undefined }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (seq === "1" || seq === "2" || seq === "3") {
      const idx = Number.parseInt(seq, 10) - 1
      const target = this.state.tabs[idx]
      if (target) {
        this.state = { ...this.state, activeTabId: target.id, selectedIndex: 0, scrollOffset: 0 }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
    }

    if (seq === "w") {
      const nextRange: StatsHeatmapRange = this.state.heatmapRange === "12w" ? "52w" : "12w"
      this.state = { ...this.state, heatmapRange: nextRange, notice: `Heatmap range: ${nextRange}` }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (seq === "m") {
      const nextMetric: StatsSparklineMetric = this.state.metric === "tokens" ? "turns" : "tokens"
      this.state = { ...this.state, metric: nextMetric, notice: `Metric: ${nextMetric}` }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (seq === "r") {
      this.refresh()
      return { handled: true, redraw: true }
    }

    if (name === "down" || seq === "j") {
      this.moveSelection(1)
      return { handled: true, redraw: true }
    }

    if (name === "up" || seq === "k") {
      this.moveSelection(-1)
      return { handled: true, redraw: true }
    }

    return { handled: false }
  }

  toOverlayDescriptor(id = "stats-modal"): ModalOverlayDescriptor<StatsModalState, StatsModalResult> {
    return {
      id,
      kind: "stats",
      title: "Psionic Code Local Stats",
      priority: "modal",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => {
        if (result) this.onClose?.(result)
      },
      onResize: (cols, rows) => this.resize(cols, rows)
    }
  }
}

export function buildStatsModalSummaryText(
  report: LocalStatsReport,
  options: {
    readonly range?: StatsHeatmapRange | undefined
    readonly metric?: StatsSparklineMetric | undefined
  } = {}
): string {
  const range = options.range ?? "12w"
  const metric = options.metric ?? "tokens"
  const heatmap = renderActivityHeatmap(report.dailyBuckets, { range, metric })
  const tokenSpark = renderSparkline(
    report.dailyBuckets.slice(-30).map((b) => b.tokens),
    30
  )
  const turnSpark = renderSparkline(
    report.dailyBuckets.slice(-30).map((b) => b.turns),
    30
  )
  const cachePct = `${(report.cacheHitRate * 100).toFixed(1)}%`
  const tpsText =
    report.avgTokensPerSecond > 0 ? `${report.avgTokensPerSecond.toFixed(1)} tok/s` : "—"

  const lines: Array<string> = [
    `Psionic Code Local Stats (${report.totalSessions} sessions · ${report.totalTurns} turns · ${report.totalToolCalls} tools)`,
    `Tokens: ${formatCompactTokenCount(report.totalTokens)} (${formatCompactTokenCount(report.totalInputTokens)} in / ${formatCompactTokenCount(report.totalOutputTokens)} out) · Cache: ${cachePct} · Speed: ${tpsText}`,
    `Streaks: ${report.currentStreakDays}d current · ${report.longestStreakDays}d longest · ${report.activeDays} active days · Active time: ${formatDurationCompact(report.totalDurationMs)}`,
    "",
    `Activity Heatmap (${range}, ${metric}):`,
    heatmap.monthHeader,
    ...heatmap.rows.map((r) => r.line),
    `    ${heatmap.legend}`,
    "",
    `Daily tokens (30d): ${tokenSpark}`,
    `Daily turns  (30d): ${turnSpark}`
  ]

  if (report.models.length > 0) {
    lines.push("", "Top Local Models:")
    for (const m of report.models.slice(0, 5)) {
      lines.push(
        `  ${m.model} (${m.provider}) — ${formatCompactTokenCount(m.totalTokens)} tok · ${m.turns} turns · cache ${(m.cacheHitRate * 100).toFixed(0)}%`
      )
    }
  }

  if (report.workspaces.length > 0) {
    lines.push("", "Top Workspaces:")
    for (const ws of report.workspaces.slice(0, 5)) {
      lines.push(
        `  ${ws.label} — ${ws.sessions} sessions · ${ws.turns} turns · ${formatCompactTokenCount(ws.totalTokens)} tok`
      )
    }
  }

  return lines.join("\n")
}

function buildHeatmapRowStyledText(
  row: RenderedHeatmapGrid["rows"][number],
  theme: PsionicThemeTokens
): StyledText {
  const chunks: Array<TextChunk> = [
    fg(theme.text.muted)(`${row.line.slice(0, 4)}`)
  ]
  for (const cell of row.cells) {
    const color =
      cell.level === 0
        ? theme.text.subtle
        : cell.level === 1
          ? theme.text.muted
          : cell.level === 2
            ? theme.feedback.info
            : cell.level === 3
              ? theme.text.accent
              : theme.feedback.success
    chunks.push(fg(color)(cell.glyph))
  }
  return new StyledText(chunks)
}

/**
 * Mount the interactive `/stats` modal inside an OpenTUI `CliRenderer` container.
 */
export function mountStatsModal(
  renderer: CliRenderer,
  controller: StatsModalController,
  theme: PsionicThemeTokens
): { readonly root: BoxRenderable; readonly rerender: () => void } {
  const root = new BoxRenderable(renderer, {
    id: "psionic-stats-modal",
    flexDirection: "column",
    border: true,
    borderStyle: "rounded",
    borderColor: theme.border.promptActive,
    backgroundColor: theme.surface.ground,
    paddingLeft: 1,
    paddingRight: 1,
    paddingTop: 1,
    paddingBottom: 1,
    gap: 1
  })

  const rerender = (): void => {
    for (const child of [...root.getChildren()]) {
      root.remove(child)
    }

    const state = controller.getState()
    const frame = controller.getFrame()
    const { report } = state

    const tabChunks: Array<TextChunk> = []
    for (let i = 0; i < frame.tabs.length; i += 1) {
      const tab = frame.tabs[i]!
      const label = tab.badge ? `${tab.label} (${tab.badge})` : tab.label
      if (tab.id === frame.activeTabId) {
        tabChunks.push(bold(fg(theme.text.accent)(`[${label}]`)))
      } else {
        tabChunks.push(fg(theme.text.muted)(` ${label} `))
      }
      if (i < frame.tabs.length - 1) {
        tabChunks.push(fg(theme.text.subtle)(" │ "))
      }
    }

    root.add(
      new TextRenderable(renderer, {
        id: "stats-header",
        content: t`${bold(fg(theme.text.primary)(`${PSIONIC_GLYPHS.bullet} ${frame.title}`))}  ${fg(theme.text.secondary)(frame.subtitle ?? "")}`
      })
    )
    root.add(
      new TextRenderable(renderer, {
        id: "stats-tabs",
        content: new StyledText(tabChunks)
      })
    )

    if (state.activeTabId === "overview") {
      const cachePct = `${(report.cacheHitRate * 100).toFixed(1)}%`
      const speedText =
        report.avgTokensPerSecond > 0 ? `${report.avgTokensPerSecond.toFixed(1)} tok/s` : "—"

      root.add(
        new TextRenderable(renderer, {
          id: "stats-kpi-1",
          content: t`${fg(theme.text.muted)("Tokens:")} ${bold(fg(theme.text.primary)(formatCompactTokenCount(report.totalTokens)))} ${fg(theme.text.secondary)(`(${formatCompactTokenCount(report.totalInputTokens)} in · ${formatCompactTokenCount(report.totalOutputTokens)} out)`)}  ${fg(theme.text.muted)("Cache:")} ${fg(theme.feedback.success)(cachePct)}  ${fg(theme.text.muted)("Speed:")} ${fg(theme.text.accent)(speedText)}`
        })
      )
      root.add(
        new TextRenderable(renderer, {
          id: "stats-kpi-2",
          content: t`${fg(theme.text.muted)("Streak:")} ${bold(fg(theme.feedback.success)(`${report.currentStreakDays}d`))} ${fg(theme.text.secondary)(`(longest ${report.longestStreakDays}d · ${report.activeDays} active days)`)}  ${fg(theme.text.muted)("Tools:")} ${fg(theme.text.primary)(String(report.totalToolCalls))}  ${fg(theme.text.muted)("Time:")} ${fg(theme.text.secondary)(formatDurationCompact(report.totalDurationMs))}`
        })
      )

      const heatmap = controller.getHeatmap()
      root.add(
        new TextRenderable(renderer, {
          id: "stats-heatmap-title",
          content: t`${bold(fg(theme.text.primary)(`Activity Heatmap (${state.heatmapRange} · ${state.metric})`))}  ${fg(theme.text.muted)(heatmap.legend)}`
        })
      )
      root.add(
        new TextRenderable(renderer, {
          id: "stats-heatmap-months",
          content: t`${fg(theme.text.muted)(heatmap.monthHeader)}`
        })
      )
      for (let i = 0; i < heatmap.rows.length; i += 1) {
        root.add(
          new TextRenderable(renderer, {
            id: `stats-heatmap-row-${i}`,
            content: buildHeatmapRowStyledText(heatmap.rows[i]!, theme)
          })
        )
      }

      const tokenSpark = controller.getDailyTokenSparkline(32)
      const turnSpark = controller.getDailyTurnSparkline(32)
      root.add(
        new TextRenderable(renderer, {
          id: "stats-spark-tokens",
          content: t`${fg(theme.text.muted)("Tokens:")} ${fg(theme.text.accent)(tokenSpark)}`
        })
      )
      root.add(
        new TextRenderable(renderer, {
          id: "stats-spark-turns",
          content: t`${fg(theme.text.muted)("Turns: ")} ${fg(theme.feedback.success)(turnSpark)}`
        })
      )
    } else if (state.activeTabId === "models") {
      if (report.models.length === 0) {
        root.add(
          new TextRenderable(renderer, {
            id: "stats-models-empty",
            content: t`${fg(theme.text.muted)("No local Psionic sessions recorded yet.")}`
          })
        )
      } else {
        const slice = report.models.slice(
          state.scrollOffset,
          state.scrollOffset + state.maxVisibleRows
        )
        slice.forEach((m, i) => {
          const absIdx = state.scrollOffset + i
          const selected = absIdx === state.selectedIndex
          const marker = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
          const color = selected ? theme.text.accent : theme.text.primary
          root.add(
            new TextRenderable(renderer, {
              id: `stats-model-${absIdx}`,
              content: t`${fg(color)(`${marker}${m.model}`)} ${fg(theme.text.muted)(`(${m.provider})`)} · ${fg(theme.text.primary)(formatCompactTokenCount(m.totalTokens))} tok · ${fg(theme.text.secondary)(`${m.turns} turns`)} · ${fg(theme.feedback.success)(`cache ${(m.cacheHitRate * 100).toFixed(0)}%`)}`
            })
          )
        })
      }
    } else {
      if (report.workspaces.length === 0) {
        root.add(
          new TextRenderable(renderer, {
            id: "stats-ws-empty",
            content: t`${fg(theme.text.muted)("No workspaces recorded yet.")}`
          })
        )
      } else {
        const slice = report.workspaces.slice(
          state.scrollOffset,
          state.scrollOffset + state.maxVisibleRows
        )
        slice.forEach((ws, i) => {
          const absIdx = state.scrollOffset + i
          const selected = absIdx === state.selectedIndex
          const marker = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
          const color = selected ? theme.text.accent : theme.text.primary
          root.add(
            new TextRenderable(renderer, {
              id: `stats-ws-${absIdx}`,
              content: t`${fg(color)(`${marker}${ws.label}`)} ${fg(theme.text.muted)(ws.cwd)} · ${fg(theme.text.primary)(`${ws.sessions} sess`)} · ${fg(theme.text.secondary)(`${formatCompactTokenCount(ws.totalTokens)} tok`)}`
            })
          )
        })
      }
    }

    if (state.notice) {
      root.add(
        new TextRenderable(renderer, {
          id: "stats-notice",
          content: t`${fg(theme.feedback.info)(state.notice)}`
        })
      )
    }

    root.add(
      new TextRenderable(renderer, {
        id: "stats-hints",
        content: t`${fg(theme.text.muted)(formatModalActionHints(frame.hints))}`
      })
    )
  }

  rerender()
  return { root, rerender }
}
