/**
 * Live Zeratul S1/S2 HUD state, `SystemOneNotice` telemetry parser, and `z1`-style
 * per-round stream formatter for Psionic Code TUI (`#15171`).
 *
 * Pure formatting & state logic (zero cloud imports, zero network calls).
 * All dollar figures strictly reflect published vendor GA On-Demand list rates
 * (`Neon`: $3.00/$0.15/$15.00, `Carbon`: $4.00/$0.20/$20.00 per 1M tokens).
 */

export type DayToDayProfileName = "frugal" | "balanced" | "max-speed"
export type ZeratulBudgetBand = "OK" | "WARN" | "CAPPED"
export type ZeratulBackendLabel = "S1" | "S2 Neon" | "S2 Carbon" | "S2 Cloud"

export interface ZeratulHudState {
  readonly backend: ZeratulBackendLabel
  readonly sessionGaCostUsd: number
  readonly profile: DayToDayProfileName
  readonly budgetBand: ZeratulBudgetBand
  readonly budgetCapUsd?: number | undefined
  readonly s2Active: boolean
  readonly lastStatusSummary?: string | undefined
  readonly lastActionGate?: string | undefined
  readonly analysisEnabled?: boolean | undefined
  readonly analysisScore?: number | undefined
  readonly analysisGatesPassed?: number | undefined
  readonly analysisGatesTotal?: number | undefined
}

export const DEFAULT_ZERATUL_HUD_STATE: ZeratulHudState = Object.freeze({
  backend: "S1",
  sessionGaCostUsd: 0,
  profile: "balanced",
  budgetBand: "OK",
  s2Active: false
})

export function normalizeDayToDayProfileName(
  raw: unknown,
  fallback: DayToDayProfileName = "balanced"
): DayToDayProfileName {
  if (typeof raw !== "string") return fallback
  const lower = raw.trim().toLowerCase()
  if (lower === "frugal" || lower === "low" || lower === "local") return "frugal"
  if (lower === "balanced" || lower === "default" || lower === "med" || lower === "medium") {
    return "balanced"
  }
  if (
    lower === "max-speed" ||
    lower === "max_speed" ||
    lower === "maxspeed" ||
    lower === "fast" ||
    lower === "max"
  ) {
    return "max-speed"
  }
  return fallback
}

export function isValidDayToDayProfileInput(raw: string): boolean {
  const lower = raw.trim().toLowerCase()
  return (
    lower === "frugal" ||
    lower === "balanced" ||
    lower === "max-speed" ||
    lower === "max_speed" ||
    lower === "maxspeed"
  )
}

export function formatDayToDayProfileLabel(profile: DayToDayProfileName): string {
  switch (profile) {
    case "frugal":
      return "Frugal"
    case "balanced":
      return "Balanced"
    case "max-speed":
      return "Max-Speed"
  }
}

export function classifyS2BackendFromModel(rawModel?: string | undefined): ZeratulBackendLabel {
  const lower = (rawModel ?? "").trim().toLowerCase()
  if (lower.includes("carbon")) return "S2 Carbon"
  if (lower.includes("neon")) return "S2 Neon"
  if (lower.length > 0 && !lower.includes("pq4a") && !lower.includes("zeratul")) {
    return "S2 Cloud"
  }
  return "S2 Neon"
}

export function formatPublishedGaUsd(usd: number): string {
  const safe = Number.isFinite(usd) && usd >= 0 ? usd : 0
  if (safe === 0) return "$0.00"
  if (safe < 0.01) return `$${safe.toFixed(4)}`
  return `$${safe.toFixed(2)}`
}

export function formatZeratulHudBadge(state: ZeratulHudState): string {
  const costStr = formatPublishedGaUsd(state.sessionGaCostUsd)
  const activeMark = state.s2Active ? "…" : ""
  const backendChip = `${state.backend} ${costStr}${activeMark}`
  const profileLabel = formatDayToDayProfileLabel(state.profile)
  const bandSuffix =
    state.budgetBand === "CAPPED"
      ? " [CAPPED]"
      : state.budgetBand === "WARN"
        ? " [WARN]"
        : ""
  const analysisSuffix =
    state.analysisEnabled && state.analysisScore !== undefined
      ? state.analysisGatesPassed !== undefined && state.analysisGatesTotal !== undefined
        ? ` · J=${Math.round(state.analysisScore)} (${state.analysisGatesPassed}/${state.analysisGatesTotal})`
        : ` · J=${Math.round(state.analysisScore)}`
      : state.analysisEnabled
        ? " · Analysis"
        : ""
  return `${backendChip} · ${profileLabel}${bandSuffix}${analysisSuffix}`
}

export interface ParsedZeratulNotice {
  readonly handled: boolean
  readonly hudPatch?: Partial<ZeratulHudState> | undefined
  readonly streamLine?: string | undefined
  readonly promptDetail?: string | undefined
  readonly spinnerVerb?: string | undefined
  readonly tone?: "muted" | "subtle" | "accent" | "success" | "warning" | "error" | undefined
}

function parseKeyValueTokens(summary: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([A-Za-z0-9_]+)=([^\s]+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(summary)) !== null) {
    out[m[1]!] = m[2]!
  }
  return out
}

function parseFiniteNum(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const n = Number.parseFloat(raw.replace(/%$/, ""))
  return Number.isFinite(n) ? n : undefined
}

function formatLatencyTag(latencyMs?: number | undefined): string {
  if (latencyMs === undefined || !Number.isFinite(latencyMs) || latencyMs <= 0) return ""
  if (latencyMs >= 1000) return ` (${(latencyMs / 1000).toFixed(1)}s)`
  return ` (${Math.round(latencyMs)}ms)`
}

/**
 * Format a `zeratul:action_gate` notice into a concise `z1`-style line:
 *   - `S1 gate · zone1 FORCE_ANSWER (p=0.94, Δ=0.61)`
 *   - `S1 gate · zone2 LOCK read (p=0.91, Δ=0.84)`
 *   - `S1 gate · zone3 ABSTAIN [read,grep,bash] (p=0.52, Δ=0.14)`
 */
export function formatActionGateNotice(
  summary: string,
  latencyMs?: number | undefined
): { readonly line: string; readonly shortBadge: string } {
  const trimmed = summary.trim()
  const kv = parseKeyValueTokens(trimmed)
  const rawZone = (kv["zone"] ?? "").toLowerCase()
  const tool = kv["tool"]
  const toolsCount = kv["tools"]
  const pAns = parseFiniteNum(kv["pAns"])
  const pTop = parseFiniteNum(kv["pTop"])
  const margin = parseFiniteNum(kv["margin"])
  const latTag = formatLatencyTag(latencyMs)

  // Already formatted in z1 style? Preserve and prefix concisely.
  if (/^zone[123]\s+(?:FORCE_ANSWER|LOCK|ABSTAIN)/i.test(trimmed)) {
    return {
      line: `S1 gate · ${trimmed}${latTag}`,
      shortBadge: trimmed
    }
  }

  const scoreParts: Array<string> = []
  const prob = rawZone === "zone1" ? (pAns ?? pTop) : (pTop ?? pAns)
  if (prob !== undefined) scoreParts.push(`p=${prob.toFixed(2)}`)
  if (margin !== undefined) scoreParts.push(`Δ=${margin.toFixed(2)}`)
  const scoreSuffix = scoreParts.length > 0 ? ` (${scoreParts.join(", ")})` : ""

  if (
    rawZone.startsWith("zone1") ||
    rawZone === "1" ||
    rawZone.includes("force_answer")
  ) {
    const body = `zone1 FORCE_ANSWER${scoreSuffix}`
    return { line: `S1 gate · ${body}${latTag}`, shortBadge: body }
  }
  if (
    rawZone.startsWith("zone2") ||
    rawZone === "2" ||
    rawZone.includes("lock") ||
    rawZone.includes("single_tool")
  ) {
    const target = tool ? ` ${tool}` : ""
    const body = `zone2 LOCK${target}${scoreSuffix}`
    return { line: `S1 gate · ${body}${latTag}`, shortBadge: body }
  }
  if (
    rawZone.startsWith("zone3") ||
    rawZone === "3" ||
    rawZone.includes("abstain") ||
    rawZone.includes("pruned")
  ) {
    const candMatch = /\[([^\]]+)\]/.exec(trimmed)
    const candPart = candMatch
      ? ` [${candMatch[1]}]`
      : toolsCount
        ? ` [${toolsCount} tools]`
        : ""
    const body = `zone3 ABSTAIN${candPart}${scoreSuffix}`
    return { line: `S1 gate · ${body}${latTag}`, shortBadge: body }
  }

  const fallbackBody = trimmed.length > 0 ? trimmed : "action_gate"
  return { line: `S1 gate · ${fallbackBody}${latTag}`, shortBadge: fallbackBody }
}

export function parseZeratulSystemOneNotice(
  component: string,
  summary: string,
  latencyMs?: number | undefined,
  fallback?: boolean | undefined
): ParsedZeratulNotice {
  const trimmed = summary.trim()
  const latTag = formatLatencyTag(latencyMs)

  if (component === "zeratul:action_gate") {
    const formatted = formatActionGateNotice(trimmed, latencyMs)
    return {
      handled: true,
      hudPatch: { lastActionGate: formatted.shortBadge },
      streamLine: formatted.line,
      tone: "subtle"
    }
  }

  if (component === "zeratul:prefetch") {
    const line =
      trimmed.length > 0
        ? `S1 prefetch · ${trimmed}${latTag}`
        : `S1 prefetch · evidence.v3.7${latTag}`
    return {
      handled: true,
      streamLine: line,
      spinnerVerb: "S1 prefetch…",
      tone: "subtle"
    }
  }

  if (component === "zeratul:compact") {
    const line =
      trimmed.length > 0
        ? `Dragoon-Compact · ${trimmed}${latTag}`
        : `Dragoon-Compact · compacted output${latTag}`
    return {
      handled: true,
      streamLine: line,
      tone: "subtle"
    }
  }

  if (component === "zeratul:escalate") {
    // Format from zeratulEscalation.ts:
    // `${decision.trigger} -> ${specialistModel ?? selectedTarget.harness} (${specialistEffort}): ${decision.reason}`
    const arrowMatch = /^([^\s]+)\s*->\s*([^\s(]+)(?:\s*\(([^)]+)\))?(?::\s*([\s\S]*))?$/.exec(trimmed)
    const trigger = arrowMatch?.[1] ?? "escalate"
    const targetModel = arrowMatch?.[2] ?? ""
    const effort = arrowMatch?.[3]
    const reason = arrowMatch?.[4]?.trim() ?? trimmed
    const backend = classifyS2BackendFromModel(targetModel)
    const effortPart = effort ? ` (${effort})` : ""
    const reasonPart = reason && reason !== trimmed ? `: ${reason}` : ""
    return {
      handled: true,
      hudPatch: {
        backend,
        s2Active: true
      },
      streamLine: `↑ ${backend}${effortPart} · ${trigger}${reasonPart}${latTag}`,
      spinnerVerb: `Escalating to ${backend}…`,
      tone: "accent"
    }
  }

  if (component === "zeratul:escalate_done") {
    // Format from zeratulEscalation.ts:
    // `ok=${outcome.ok} model=${resolvedS2Model} usd=${spentDelta} session_usd=${spentAfterUsd} cap_usd=${effectiveCapUsd} profile=${profile} band=${postBand} [cached_tok=... cache_hit_pct=...%] duration_ms=${durationMs}`
    const kv = parseKeyValueTokens(trimmed)
    const ok = kv["ok"] !== "false"
    const model = kv["model"] ?? ""
    const backend = classifyS2BackendFromModel(model)
    const turnUsd = parseFiniteNum(kv["usd"]) ?? 0
    const sessionUsd = parseFiniteNum(kv["session_usd"])
    const capUsd = parseFiniteNum(kv["cap_usd"])
    const profile = kv["profile"] ? normalizeDayToDayProfileName(kv["profile"]) : undefined
    const rawBand = (kv["band"] ?? "").toUpperCase()
    const budgetBand: ZeratulBudgetBand | undefined =
      rawBand === "OK" || rawBand === "WARN" || rawBand === "CAPPED" ? rawBand : undefined
    const durMs = parseFiniteNum(kv["duration_ms"]) ?? latencyMs
    const cachePct = parseFiniteNum(kv["cache_hit_pct"])

    const details: Array<string> = [`${formatPublishedGaUsd(turnUsd)} GA`]
    if (sessionUsd !== undefined) details.push(`session ${formatPublishedGaUsd(sessionUsd)}`)
    if (profile) details.push(formatDayToDayProfileLabel(profile))
    if (cachePct !== undefined) details.push(`cache ${Math.round(cachePct)}%`)
    if (durMs !== undefined && durMs > 0) {
      details.push(durMs >= 1000 ? `${(durMs / 1000).toFixed(1)}s` : `${Math.round(durMs)}ms`)
    }
    const glyph = ok ? "✓" : "×"
    const effectiveCost = sessionUsd ?? turnUsd
    return {
      handled: true,
      hudPatch: {
        backend: effectiveCost > 0 ? backend : "S1",
        s2Active: false,
        ...(sessionUsd !== undefined ? { sessionGaCostUsd: sessionUsd } : {}),
        ...(capUsd !== undefined ? { budgetCapUsd: capUsd } : {}),
        ...(profile !== undefined ? { profile } : {}),
        ...(budgetBand !== undefined ? { budgetBand } : {})
      },
      streamLine: `${glyph} ${backend} · ${details.join(" · ")}`,
      spinnerVerb: ok ? "Synthesizing…" : "Recovering…",
      tone: ok ? "success" : "warning"
    }
  }

  if (component === "zeratul:verify") {
    const line =
      trimmed.length > 0
        ? `S1 verify · ${trimmed}${latTag}`
        : `S1 verify · checking${latTag}`
    return {
      handled: true,
      streamLine: line,
      promptDetail: trimmed.length > 0 ? trimmed : undefined,
      spinnerVerb: "Verifying…",
      tone: fallback ? "muted" : "subtle"
    }
  }

  if (component === "zeratul:status") {
    const kv = parseKeyValueTokens(trimmed)
    const profile = kv["profile"] ? normalizeDayToDayProfileName(kv["profile"]) : undefined
    const sessionUsd = parseFiniteNum(kv["session_usd"])
    return {
      handled: true,
      hudPatch: {
        ...(trimmed.length > 0 ? { lastStatusSummary: trimmed } : {}),
        ...(profile !== undefined ? { profile } : {}),
        ...(sessionUsd !== undefined ? { sessionGaCostUsd: sessionUsd } : {})
      }
    }
  }

  if (component === "zeratul:loop_guard" || component === "zeratul:xml_guard") {
    const label = component === "zeratul:loop_guard" ? "S1 loop-guard" : "S1 xml-guard"
    return {
      handled: true,
      streamLine: trimmed.length > 0 ? `${label} · ${trimmed}` : label,
      tone: "warning"
    }
  }

  return { handled: false }
}
