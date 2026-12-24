/**
 * Production Mobile UX Polish (`Wave A` — OpenCode + T3 synthesis):
 *  1. Unified `OnePicker` bottom sheet (`Model` + `Low / Med / High` reasoning effort + `Ask / Auto / Plan` mode)
 *  2. Actionable error parser & recovery card (`Retry`, `Dismiss`, `Archive`, expandable raw detail)
 *  3. `SessionContextRing` compact SVG thread header gauge + breakdown/compact drawer
 *  4. `Catch Up (N)` 1-thumb swipeable triage card deck (`0.92x` stacked cards)
 *
 * Pure-OLED `psionic` Darklit v2 discipline: zero hex literals, Psionic Sans chrome,
 * Psionic Mono strictly for metrics/code, >= 44px touch targets.
 */
import type { Html } from "effect/ui/html"
import {
  ArcadeButton,
  Drawer,
  InlinePair,
  RingGlyph,
  Row,
  RowList
} from "@openagentsinc/ui"
import type { ModelPickerOption } from "@openagentsinc/ui/ai"
import {
  COMPOSER_MODE_OPTIONS,
  formatComposerModeLabel,
  formatEffortShortLabel
} from "./composerBar.ts"
import { renderUiModeToggle, type MobileUiMode } from "./zeratulMode.ts"
import {
  isNeedsInputRow,
  resolveNeedsInputTag,
  resolveRowUpdatedAtMs,
  rowStableKey,
  type InboxNeedsInputTag,
  type InboxRowTelemetry
} from "./inboxShelves.ts"
import {
  normalizeReasoningEffort,
  uiPermissionToWire,
  wirePermissionToUi,
  type MobileReasoningEffort,
  type MobileUiPermissionMode,
  type MobileWirePermissionMode
} from "./workspaceControls.ts"

// ---------------------------------------------------------------------------
// 1. Unified OnePicker Sheet (Model + Reasoning Effort + Permission Mode)
// ---------------------------------------------------------------------------

export const ONE_PICKER_EFFORT_OPTIONS: ReadonlyArray<{
  readonly id: MobileReasoningEffort
  readonly label: string
}> = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Med" },
  { id: "high", label: "High" }
]

export interface OnePickerSheetOptions<Msg> {
  readonly open: boolean
  readonly selectedModel: string
  readonly modelOptions: ReadonlyArray<ModelPickerOption>
  readonly favoriteModels: ReadonlyArray<string>
  readonly recentModels: ReadonlyArray<string>
  readonly reasoningEffort: string | undefined
  readonly permissionMode: string | undefined
  readonly searchQuery: string
  readonly onClose: Msg
  readonly onSearchChange: (query: string) => Msg
  readonly onSelectModel: (modelId: string) => Msg
  readonly onToggleFavorite: (modelId: string) => Msg
  readonly onSelectEffort: (effort: MobileReasoningEffort) => Msg
  readonly onSelectPermissionMode: (
    nextUi: MobileUiPermissionMode,
    nextWire: MobileWirePermissionMode
  ) => Msg
}

export function filterOnePickerModels(
  options: ReadonlyArray<ModelPickerOption>,
  query: string,
  favoriteModels: ReadonlyArray<string>,
  recentModels: ReadonlyArray<string>,
  selectedModel: string
): ReadonlyArray<ModelPickerOption> {
  const q = query.trim().toLowerCase()
  const filtered = q
    ? options.filter((opt) => {
        const hay = `${opt.name} ${opt.shortLabel ?? ""} ${opt.id} ${opt.providerName ?? ""}`.toLowerCase()
        return hay.includes(q)
      })
    : [...options]

  const favSet = new Set(favoriteModels)
  const recentRank = new Map<string, number>()
  recentModels.forEach((id, idx) => recentRank.set(id, idx))
  const originalRank = new Map<string, number>()
  options.forEach((opt, idx) => originalRank.set(opt.id, idx))

  return filtered.sort((a, b) => {
    const aSel = a.id === selectedModel ? 0 : 1
    const bSel = b.id === selectedModel ? 0 : 1
    if (aSel !== bSel) return aSel - bSel
    const aFav = favSet.has(a.id) ? 0 : 1
    const bFav = favSet.has(b.id) ? 0 : 1
    if (aFav !== bFav) return aFav - bFav
    const aRec = recentRank.get(a.id) ?? 99
    const bRec = recentRank.get(b.id) ?? 99
    if (aRec !== bRec) return aRec - bRec
    const aZeratul = a.id === "psionic/zeratul" ? 0 : 1
    const bZeratul = b.id === "psionic/zeratul" ? 0 : 1
    if (aZeratul !== bZeratul) return aZeratul - bZeratul
    const aOrig = originalRank.get(a.id) ?? 999
    const bOrig = originalRank.get(b.id) ?? 999
    if (aOrig !== bOrig) return aOrig - bOrig
    return a.name.localeCompare(b.name)
  })
}

export function renderOnePickerSheet<Msg>(
  h: Html.H<Msg>,
  opts: OnePickerSheetOptions<Msg>
) {
  const activeEffort = normalizeReasoningEffort(opts.reasoningEffort)
  const activeMode = wirePermissionToUi(opts.permissionMode)
  const favSet = new Set(opts.favoriteModels)
  const sortedModels = filterOnePickerModels(
    opts.modelOptions,
    opts.searchQuery,
    opts.favoriteModels,
    opts.recentModels,
    opts.selectedModel
  )

  return Drawer(h, {
    key: "mobile-one-picker-drawer",
    open: opts.open,
    onClose: opts.onClose,
    title: "Model & Reasoning",
    swipeDirection: "down",
    className: "pm-onepicker-drawer",
    testId: "one-picker-sheet",
    children: h.div.class("pm-onepicker-stack").children(
      h.div.class("pm-onepicker-controls").children(
        h.div.class("pm-onepicker-control-group").children(
          h.span.class("pm-onepicker-label").children("Effort"),
          h.div
            .class("pm-onepicker-segmented")
            .attrs({ role: "group", "aria-label": "Reasoning effort", "data-testid": "one-picker-effort-group" })
            .children(
              ...ONE_PICKER_EFFORT_OPTIONS.map((item) => {
                const active = activeEffort === item.id
                return h.button
                  .key(`op-eff-${item.id}`)
                  .class(active ? "pm-onepicker-seg-btn is-active" : "pm-onepicker-seg-btn")
                  .attrs({
                    type: "button",
                    "aria-pressed": active ? "true" : "false",
                    "data-testid": `one-picker-effort-${item.id}`
                  })
                  .on("click", opts.onSelectEffort(item.id))
                  .children(item.label)
              })
            )
        ),
        h.div.class("pm-onepicker-control-group").children(
          h.span.class("pm-onepicker-label").children("Mode"),
          h.div
            .class("pm-onepicker-segmented")
            .attrs({ role: "group", "aria-label": "Permission mode", "data-testid": "one-picker-mode-group" })
            .children(
              ...COMPOSER_MODE_OPTIONS.map((item) => {
                const active = activeMode === item.ui
                return h.button
                  .key(`op-mode-${item.ui}`)
                  .class(active ? "pm-onepicker-seg-btn is-active" : "pm-onepicker-seg-btn")
                  .attrs({
                    type: "button",
                    "aria-pressed": active ? "true" : "false",
                    "data-testid": `one-picker-mode-${item.ui}`
                  })
                  .on("click", opts.onSelectPermissionMode(item.ui, uiPermissionToWire(item.ui)))
                  .children(formatComposerModeLabel(item.ui))
              })
            )
        )
      ),
      h.input
        .id("pm-onepicker-search")
        .class("pm-pair-input pm-onepicker-search")
        .attrs({
          type: "search",
          placeholder: "Filter models",
          "aria-label": "Filter models",
          "data-testid": "one-picker-search"
        })
        .prop("value", opts.searchQuery)
        .on("input", (ev) => opts.onSearchChange(ev.value)),
      h.div
        .class("pm-onepicker-model-list")
        .attrs({ "data-testid": "one-picker-model-list" })
        .children(
          ...sortedModels.map((model) => {
            const isSelected = model.id === opts.selectedModel
            const isFav = favSet.has(model.id)
            return h.div
              .key(`op-model-${model.id}`)
              .class(isSelected ? "pm-onepicker-model-row is-selected" : "pm-onepicker-model-row")
              .attrs({
                "data-selected": isSelected ? "true" : "false"
              })
              .children(
                h.button
                  .class("pm-onepicker-model-main")
                  .attrs({
                    type: "button",
                    "data-testid": `one-picker-model-${model.id}`
                  })
                  .on("click", opts.onSelectModel(model.id))
                  .children(
                    RingGlyph(h, {
                      state: isSelected ? "active" : "idle",
                      size: 10,
                      decorative: true
                    }),
                    h.div.class("pm-onepicker-model-text").children(
                      h.span.class("pm-onepicker-model-name").children(model.name),
                      h.span
                        .class("pm-onepicker-model-sub")
                        .children(
                          model.providerName
                            ? `${model.providerName} · ${model.id}`
                            : model.id
                        )
                    ),
                    isSelected
                      ? h.span
                          .class("pm-onepicker-check")
                          .attrs({ "aria-hidden": "true" })
                          .children("✓")
                      : null
                  ),
                h.button
                  .class(isFav ? "pm-onepicker-star is-fav" : "pm-onepicker-star")
                  .attrs({
                    type: "button",
                    "aria-label": isFav ? `Unpin ${model.name}` : `Pin ${model.name}`,
                    "data-testid": `one-picker-fav-${model.id}`
                  })
                  .on("click", opts.onToggleFavorite(model.id))
                  .children(isFav ? "★" : "☆")
              )
          })
        ),
      h.div.class("pm-onepicker-footer").children(
        h.span.class("pm-onepicker-armed").children(
          (() => {
            const armedOpt = opts.modelOptions.find((m) => m.id === opts.selectedModel)
            const armedLabel =
              armedOpt?.shortLabel ??
              armedOpt?.name ??
              opts.selectedModel.split("/").pop() ??
              opts.selectedModel
            return `Armed: ${armedLabel} · ${formatEffortShortLabel(activeEffort)} · ${formatComposerModeLabel(activeMode)}`
          })()
        )
      )
    )
  })
}

// ---------------------------------------------------------------------------
// 2. Actionable Error Parsing & Recovery Cards
// ---------------------------------------------------------------------------

export interface ParsedMobileError {
  readonly title: string
  readonly summary: string
  readonly rawDetail?: string | undefined
  readonly statusCode?: number | undefined
  readonly retryable: boolean
}

export function parseHumanErrorSummary(rawInput: string): ParsedMobileError {
  const clean = (rawInput ?? "").trim()
  if (!clean) {
    return {
      title: "Request failed",
      summary: "An unexpected error occurred.",
      retryable: true
    }
  }

  const httpMatch = clean.match(/\bHTTP\s+(\d{3})\b/i)
  const statusCode = httpMatch ? Number(httpMatch[1]) : undefined

  // Attempt to extract structured JSON error message (e.g. `returned HTTP 400: {"error":{"message":"..."}}`)
  let extractedMessage: string | undefined
  const jsonStart = clean.indexOf("{")
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(clean.slice(jsonStart)) as Record<string, unknown>
      const errObj =
        typeof parsed["error"] === "object" && parsed["error"] !== null
          ? (parsed["error"] as Record<string, unknown>)
          : parsed
      if (typeof errObj["message"] === "string" && errObj["message"].trim().length > 0) {
        extractedMessage = errObj["message"].trim()
      }
    } catch {
      // Fall back to regex extraction below
    }
  }
  if (!extractedMessage) {
    const msgMatch = clean.match(/"message"\s*:\s*"([^"]+)"/)
    if (msgMatch?.[1]) {
      extractedMessage = msgMatch[1].trim()
    }
  }

  if (/invalid base64 image|image payload|unsupported image/i.test(clean)) {
    return {
      title: "Image rejected by model",
      summary:
        "The attached image could not be decoded by the selected model. Remove or re-attach the photo and retry.",
      rawDetail: clean,
      statusCode,
      retryable: true
    }
  }
  if (/rate limit|429|quota|too many requests/i.test(clean)) {
    return {
      title: "Rate limit reached",
      summary: extractedMessage ?? "Provider rate limit hit. Wait a moment or switch models in OnePicker.",
      rawDetail: extractedMessage && extractedMessage !== clean ? clean : undefined,
      statusCode: statusCode ?? 429,
      retryable: true
    }
  }
  if (/context length|maximum context|too many tokens|413/i.test(clean)) {
    return {
      title: "Context window full",
      summary: "This thread exceeded the model context limit. Compact context or start a fresh thread.",
      rawDetail: clean,
      statusCode: statusCode ?? 413,
      retryable: false
    }
  }
  if (/401|403|unauthorized|forbidden|auth/i.test(clean)) {
    return {
      title: "Authentication required",
      summary: extractedMessage ?? "Host or provider credentials expired. Check Hosts or re-pair.",
      rawDetail: extractedMessage && extractedMessage !== clean ? clean : undefined,
      statusCode,
      retryable: false
    }
  }
  if (/timed out|timeout|network|ECONNREFUSED|unreachable|fetch failed|502|503|504/i.test(clean)) {
    return {
      title: "Host unreachable",
      summary: extractedMessage ?? "Lost contact with the paired host. Retry once the connection returns.",
      rawDetail: extractedMessage && extractedMessage !== clean ? clean : undefined,
      statusCode,
      retryable: true
    }
  }
  if (statusCode !== undefined) {
    const providerPrefix = clean.slice(0, Math.max(0, clean.indexOf("returned"))).trim()
    const title = providerPrefix
      ? `${providerPrefix} error (${statusCode})`
      : `Request failed (HTTP ${statusCode})`
    return {
      title,
      summary: extractedMessage ?? clean,
      rawDetail: extractedMessage && extractedMessage !== clean ? clean : undefined,
      statusCode,
      retryable: statusCode >= 500 || statusCode === 408 || statusCode === 400
    }
  }

  return {
    title: "Turn error",
    summary: extractedMessage ?? clean,
    rawDetail: extractedMessage && extractedMessage !== clean ? clean : undefined,
    retryable: true
  }
}

export interface ActionableErrorCardOptions<Msg> {
  readonly key: string
  readonly rawText: string
  readonly detailsExpanded?: boolean | undefined
  readonly onToggleDetails?: Msg | undefined
  readonly onRetry?: Msg | undefined
  readonly onDismiss?: Msg | undefined
  readonly onArchive?: Msg | undefined
  readonly testId?: string | undefined
}

export function renderActionableErrorCard<Msg>(
  h: Html.H<Msg>,
  opts: ActionableErrorCardOptions<Msg>
) {
  const parsed = parseHumanErrorSummary(opts.rawText)
  return h.div
    .key(opts.key)
    .class("pm-error-card")
    .attrs({
      role: "alert",
      "data-testid": opts.testId ?? "turn-error-card"
    })
    .children(
      h.div.class("pm-error-card-head").children(
        h.div.class("pm-error-card-title-row").children(
          RingGlyph(h, { state: "semantic", tone: "alert", size: 10, decorative: true }),
          h.span.class("pm-error-card-title").children(parsed.title)
        ),
        parsed.rawDetail && opts.onToggleDetails
          ? h.button
              .class("pm-error-card-detail-btn")
              .attrs({
                type: "button",
                "aria-expanded": opts.detailsExpanded ? "true" : "false",
                "data-testid": `${opts.testId ?? "turn-error-card"}-details-btn`
              })
              .on("click", opts.onToggleDetails)
              .children(opts.detailsExpanded ? "Hide ▾" : "Details ▸")
          : null
      ),
      h.p.class("pm-error-card-summary").children(parsed.summary),
      opts.detailsExpanded && parsed.rawDetail
        ? h.pre
            .class("pm-error-card-raw")
            .attrs({ "data-testid": `${opts.testId ?? "turn-error-card"}-raw` })
            .children(parsed.rawDetail)
        : null,
      opts.onRetry || opts.onDismiss || opts.onArchive
        ? h.div.class("pm-error-card-actions").children(
            opts.onRetry
              ? h.button
                  .class("pm-error-action-btn is-primary")
                  .attrs({
                    type: "button",
                    "data-testid": `${opts.testId ?? "turn-error-card"}-retry`
                  })
                  .on("click", opts.onRetry)
                  .children("Retry")
              : null,
            opts.onDismiss
              ? h.button
                  .class("pm-error-action-btn")
                  .attrs({
                    type: "button",
                    "data-testid": `${opts.testId ?? "turn-error-card"}-dismiss`
                  })
                  .on("click", opts.onDismiss)
                  .children("Dismiss")
              : null,
            opts.onArchive
              ? h.button
                  .class("pm-error-action-btn")
                  .attrs({
                    type: "button",
                    "data-testid": `${opts.testId ?? "turn-error-card"}-archive`
                  })
                  .on("click", opts.onArchive)
                  .children("Archive")
              : null
          )
        : null
    )
}

// ---------------------------------------------------------------------------
// 3. SessionContextRing Header Gauge & Breakdown Sheet
// ---------------------------------------------------------------------------

export interface ThreadContextEstimate {
  readonly usedTokens: number
  readonly windowTokens: number
  readonly percent: number
  readonly tone: "ok" | "warn" | "alert"
  readonly userTokens: number
  readonly assistantTokens: number
  readonly toolTokens: number
  readonly turnCount: number
  readonly toolCount: number
}

export function resolveModelContextWindow(modelId: string): number {
  const lower = (modelId ?? "").toLowerCase()
  if (/gemini-4|gemini-helium|gemini-3\.8|gemini-3\.5|gemini-2\.5/.test(lower)) return 1_000_000
  if (/claude|opus|sonnet|haiku|muse|gpt-5|codex/.test(lower)) return 200_000
  if (/zeratul|pq4a|qwen|deepseek|llama/.test(lower)) return 131_072
  return 200_000
}

export function estimateThreadContextUsage(
  items: ReadonlyArray<{
    readonly kind: string
    readonly text: string
    readonly systemKind?: string | undefined
    readonly toolInput?: string | undefined
    readonly toolOutput?: string | undefined
    readonly toolSummary?: string | undefined
  }>,
  modelId: string
): ThreadContextEstimate {
  const windowTokens = resolveModelContextWindow(modelId)
  // Start counting after the most recent compaction divider so the ring resets after /compact.
  let startIndex = 0
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (items[i]?.kind === "system" && items[i]?.systemKind === "compaction") {
      startIndex = i
      break
    }
  }

  let userChars = 0
  let assistantChars = 0
  let toolChars = 0
  let turnCount = 0
  let toolCount = 0

  for (let i = startIndex; i < items.length; i += 1) {
    const it = items[i]!
    const len = it.text?.length ?? 0
    if (it.kind === "user") {
      userChars += len
      turnCount += 1
    } else if (it.kind === "tool") {
      toolChars +=
        len +
        (it.toolInput?.length ?? 0) +
        (it.toolOutput?.length ?? 0) +
        (it.toolSummary?.length ?? 0)
      toolCount += 1
    } else {
      assistantChars += len
    }
  }

  const baseOverhead = items.length > 0 ? 4_200 : 0
  const userTokens = Math.ceil(userChars / 4)
  const assistantTokens = Math.ceil(assistantChars / 4)
  const toolTokens = Math.ceil(toolChars / 4)
  const usedTokens = baseOverhead + userTokens + assistantTokens + toolTokens
  const rawPct = windowTokens > 0 ? Math.round((usedTokens / windowTokens) * 100) : 0
  const percent = Math.max(0, Math.min(100, rawPct))
  const tone: "ok" | "warn" | "alert" =
    percent >= 85 ? "alert" : percent >= 65 ? "warn" : "ok"

  return {
    usedTokens,
    windowTokens,
    percent,
    tone,
    userTokens,
    assistantTokens,
    toolTokens,
    turnCount,
    toolCount
  }
}

export function formatCompactTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`
  return String(tokens)
}

export function renderSessionContextRing<Msg>(
  h: Html.H<Msg>,
  opts: {
    readonly estimate: ThreadContextEstimate
    readonly onClick: Msg
  }
) {
  const { percent, tone } = opts.estimate
  const radius = 8
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference * (1 - Math.max(0.04, percent / 100))

  return h.button
    .class(`pm-appbar-icon-btn pm-context-ring-btn is-${tone}`)
    .attrs({
      type: "button",
      "aria-label": `Context usage ${percent}%`,
      "data-testid": "thread-context-ring",
      "data-context-percent": String(percent),
      "data-tone": tone
    })
    .on("click", opts.onClick)
    .children(
      h.svg
        .attrs({
          width: "20",
          height: "20",
          viewBox: "0 0 22 22",
          fill: "none",
          "aria-hidden": "true"
        })
        .children(
          h.circle.attrs({
            cx: "11",
            cy: "11",
            r: String(radius),
            stroke: "currentColor",
            "stroke-opacity": "0.22",
            "stroke-width": "2.2"
          }),
          h.circle.attrs({
            cx: "11",
            cy: "11",
            r: String(radius),
            stroke: "currentColor",
            "stroke-width": "2.2",
            "stroke-linecap": "round",
            "stroke-dasharray": circumference.toFixed(2),
            "stroke-dashoffset": dashOffset.toFixed(2),
            transform: "rotate(-90 11 11)"
          })
        )
    )
}

export function renderContextBreakdownDrawer<Msg>(
  h: Html.H<Msg>,
  opts: {
    readonly open: boolean
    readonly modelId: string
    readonly estimate: ThreadContextEstimate
    readonly canCompact: boolean
    readonly onClose: Msg
    readonly onCompactNow: Msg
  }
) {
  const { estimate } = opts
  return Drawer(h, {
    key: "mobile-context-breakdown-drawer",
    open: opts.open,
    onClose: opts.onClose,
    title: "Context window",
    swipeDirection: "down",
    className: "pm-diff-drawer",
    testId: "context-breakdown-drawer",
    children: h.div.class("pm-context-drawer-stack").children(
      h.div.class("pm-context-meter-card").children(
        h.div.class("pm-context-meter-head").children(
          InlinePair(h, {
            primary: `${estimate.percent}% used`,
            muted: `${formatCompactTokenCount(estimate.usedTokens)} / ${formatCompactTokenCount(estimate.windowTokens)} tok`
          }),
          RingGlyph(h, {
            state: "semantic",
            tone: estimate.tone,
            size: 10,
            decorative: true
          })
        ),
        h.div.class("pm-context-meter-track").children(
          h.div
            .class(`pm-context-meter-fill is-${estimate.tone}`)
            .attrs({ style: `width:${Math.max(3, estimate.percent)}%` })
        )
      ),
      RowList(h, {
        label: "Token breakdown",
        dividers: true,
        children: [
          Row(h, {
            key: "ctx-model",
            size: "settings",
            pair: { primary: "Model", muted: opts.modelId.split("/").pop() ?? opts.modelId }
          }),
          Row(h, {
            key: "ctx-user",
            size: "settings",
            pair: {
              primary: "User prompts",
              muted: `${formatCompactTokenCount(estimate.userTokens)} tok · ${estimate.turnCount} turns`
            }
          }),
          Row(h, {
            key: "ctx-assistant",
            size: "settings",
            pair: {
              primary: "Assistant replies",
              muted: `${formatCompactTokenCount(estimate.assistantTokens)} tok`
            }
          }),
          Row(h, {
            key: "ctx-tools",
            size: "settings",
            pair: {
              primary: "Tool activity",
              muted: `${formatCompactTokenCount(estimate.toolTokens)} tok · ${estimate.toolCount} calls`
            }
          })
        ]
      }),
      h.div.class("pm-actions-row").children(
        opts.canCompact
          ? ArcadeButton(h, {
              size: "sm",
              onClick: opts.onCompactNow,
              attrs: { "data-testid": "context-compact-now-btn" },
              children: "Compact now"
            })
          : null,
        ArcadeButton(h, {
          size: "sm",
          onClick: opts.onClose,
          attrs: { "data-testid": "context-close-btn" },
          children: "Done"
        })
      )
    )
  })
}

// ---------------------------------------------------------------------------
// 4. Catch Up (N) 1-Thumb Swipeable Triage Card Deck
// ---------------------------------------------------------------------------

export interface CatchUpCardItem {
  readonly key: string
  readonly hostId: string
  readonly hostName: string
  readonly sessionId: string
  readonly title: string
  readonly status: InboxRowTelemetry["status"]
  readonly tag: InboxNeedsInputTag | "Ready" | "Working"
  readonly summary: string
  readonly repoName?: string | undefined
  readonly gitBranch?: string | undefined
  readonly diffAdditions?: number | undefined
  readonly diffDeletions?: number | undefined
  readonly updatedAtMs: number
  readonly pendingApprovalId?: string | undefined
}

export function buildCatchUpQueue(
  rows: ReadonlyArray<InboxRowTelemetry>,
  dismissedKeys: ReadonlySet<string> = new Set()
): ReadonlyArray<CatchUpCardItem> {
  const candidates: Array<CatchUpCardItem> = []
  for (const row of rows) {
    if (row.triageState === "archived" || row.triageState === "snoozed") continue
    const key = rowStableKey(row)
    if (dismissedKeys.has(key)) continue
    const needsInput = isNeedsInputRow(row)
    const isRecentlyFinished =
      row.status === "idle" &&
      row.turns > 0 &&
      (row.lastVisitedAtMs === undefined ||
        resolveRowUpdatedAtMs(row) > row.lastVisitedAtMs)
    if (!needsInput && !isRecentlyFinished && row.status !== "running") continue

    const tag = resolveNeedsInputTag(row) ?? (row.status === "running" ? "Working" : "Ready")
    const firstApproval = row.pendingApprovals[0]
    const summary =
      firstApproval?.summary ||
      (row.status === "error"
        ? "This thread stopped with an error and needs review or cleanup."
        : row.status === "running"
          ? `Working on ${row.repoName ?? "workspace"} (${row.turns} turns).`
          : `Finished ${row.turns} turn${row.turns === 1 ? "" : "s"} — ready for your review.`)

    candidates.push({
      key,
      hostId: row.hostId,
      hostName: row.hostName,
      sessionId: row.sessionId,
      title: row.title,
      status: row.status,
      tag,
      summary,
      repoName: row.repoName,
      gitBranch: row.gitBranch,
      diffAdditions: row.diffAdditions,
      diffDeletions: row.diffDeletions,
      updatedAtMs: resolveRowUpdatedAtMs(row),
      pendingApprovalId: firstApproval?.approvalId
    })
  }

  // Needs input first (Approval/Question/Plan/Error), then Ready, then Working, newest first
  const priority = (tag: CatchUpCardItem["tag"]): number => {
    if (tag === "Approval" || tag === "Question" || tag === "Plan") return 0
    if (tag === "Error") return 1
    if (tag === "Ready") return 2
    return 3
  }
  return candidates.sort((a, b) => {
    const pDiff = priority(a.tag) - priority(b.tag)
    if (pDiff !== 0) return pDiff
    return b.updatedAtMs - a.updatedAtMs
  })
}

export function formatCatchUpRelativeAge(updatedAtMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - updatedAtMs) / 1_000))
  if (diffSec < 60) return `${diffSec}s ago`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  return `${Math.floor(diffHr / 24)}d ago`
}

export interface CatchUpDeckOptions<Msg> {
  readonly open: boolean
  readonly items: ReadonlyArray<CatchUpCardItem>
  readonly index: number
  readonly nowMs: number
  readonly onClose: Msg
  readonly onArchive: (item: CatchUpCardItem) => Msg
  readonly onKeep: (item: CatchUpCardItem) => Msg
  readonly onOpenSession: (item: CatchUpCardItem) => Msg
}

export function renderCatchUpDeckModal<Msg>(
  h: Html.H<Msg>,
  opts: CatchUpDeckOptions<Msg>
) {
  if (!opts.open) return null
  const clampedIdx =
    opts.items.length > 0 ? Math.min(opts.index, opts.items.length - 1) : 0
  const current = opts.items[clampedIdx]

  return h.div
    .key("mobile-catchup-modal")
    .class("pm-catchup-overlay")
    .attrs({
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "Catch Up",
      "data-testid": "catchup-deck-modal"
    })
    .children(
      h.div.class("pm-catchup-header").children(
        h.button
          .class("pm-appbar-icon-btn")
          .attrs({
            type: "button",
            "aria-label": "Close Catch Up",
            "data-testid": "catchup-close-btn"
          })
          .on("click", opts.onClose)
          .children("✕"),
        h.div.class("pm-catchup-title-stack").children(
          h.span.class("pm-catchup-title").children("Catch Up"),
          h.span.class("pm-catchup-sub").children(
            current
              ? `${clampedIdx + 1} of ${opts.items.length} ready to review`
              : "All caught up"
          )
        ),
        current
          ? h.button
              .class("pm-appbar-icon-btn pm-appbar-pill-label")
              .attrs({
                type: "button",
                "data-testid": "catchup-skip-btn"
              })
              .on("click", opts.onKeep(current))
              .children("Skip")
          : h.span.attrs({ style: "width:34px;" })
      ),
      h.div.class("pm-catchup-stage").children(
        current
          ? h.div.class("pm-catchup-stack-wrap").children(
              opts.items.length - clampedIdx > 1
                ? h.div.class("pm-catchup-ghost-card").attrs({ "aria-hidden": "true" })
                : null,
              h.div
                .key(`cu-card-${current.key}`)
                .class("pm-catchup-card")
                .attrs({
                  "data-testid": "catchup-active-card",
                  "data-tag": current.tag.toLowerCase()
                })
                .children(
                  h.div.class("pm-catchup-card-top").children(
                    h.div.class("pm-catchup-card-title-col").children(
                      h.h3.class("pm-catchup-card-title").children(current.title),
                      h.div.class("pm-catchup-card-meta").children(
                        [
                          current.hostName.replace(/\.local$/i, ""),
                          current.repoName,
                          current.gitBranch,
                          formatCatchUpRelativeAge(current.updatedAtMs, opts.nowMs)
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      )
                    ),
                    h.span
                      .class(`pm-catchup-tag is-${current.tag.toLowerCase()}`)
                      .children(current.tag)
                  ),
                  h.p.class("pm-catchup-card-summary").children(current.summary),
                  (current.diffAdditions ?? 0) > 0 || (current.diffDeletions ?? 0) > 0
                    ? h.div.class("pm-catchup-diff-row").children(
                        h.span.class("pm-diff-add").children(`+${current.diffAdditions ?? 0}`),
                        h.span.class("pm-diff-del").children(`-${current.diffDeletions ?? 0}`),
                        current.gitBranch
                          ? h.span.class("pm-catchup-branch").children(current.gitBranch)
                          : null
                      )
                    : null,
                  h.div.class("pm-catchup-card-actions").children(
                    h.button
                      .class("pm-catchup-btn is-archive")
                      .attrs({
                        type: "button",
                        "data-testid": "catchup-archive-btn"
                      })
                      .on("click", opts.onArchive(current))
                      .children("Archive"),
                    h.button
                      .class("pm-catchup-btn is-keep")
                      .attrs({
                        type: "button",
                        "data-testid": "catchup-keep-btn"
                      })
                      .on("click", opts.onKeep(current))
                      .children("Keep"),
                    h.button
                      .class("pm-catchup-btn is-open")
                      .attrs({
                        type: "button",
                        "data-testid": "catchup-open-btn"
                      })
                      .on("click", opts.onOpenSession(current))
                      .children("Open")
                  )
                )
            )
          : h.div
              .class("pm-catchup-empty")
              .attrs({ "data-testid": "catchup-empty" })
              .children(
                RingGlyph(h, { state: "semantic", tone: "ok", size: 12, decorative: true }),
                h.div.class("pm-catchup-empty-title").children("All caught up"),
                h.div.class("pm-catchup-empty-sub").children("No remaining threads need attention."),
                ArcadeButton(h, {
                  size: "sm",
                  onClick: opts.onClose,
                  attrs: { "data-testid": "catchup-done-btn" },
                  children: "Back to Inbox"
                })
              )
      )
    )
}

// ---------------------------------------------------------------------------
// 5. Thread Actions Overflow Sheet (`⋯` menu)
// ---------------------------------------------------------------------------

export interface ThreadActionsDrawerOptions<Msg> {
  readonly open: boolean
  readonly selectionKind: "none" | "live" | "catalog" | "cloud_mirror" | "cloud_sandbox"
  readonly isCatalogObservedActive: boolean
  readonly continuingCatalog: boolean
  readonly hasDiffs: boolean
  readonly diffSummary: string
  readonly contextPercent: number
  readonly onClose: Msg
  readonly onForkCatalog?: Msg | undefined
  readonly onResumeCatalog?: Msg | undefined
  readonly onContinueInCloud?: Msg | undefined
  readonly onOpenChanges?: Msg | undefined
  readonly onOpenContext?: Msg | undefined
  readonly onOpenVoice?: Msg | undefined
  readonly onNewThread?: Msg | undefined
  readonly onArchiveThread?: Msg | undefined
  readonly uiMode?: MobileUiMode | undefined
  readonly onSelectUiMode?: ((mode: MobileUiMode) => Msg) | undefined
}

export function renderThreadActionsDrawer<Msg>(
  h: Html.H<Msg>,
  opts: ThreadActionsDrawerOptions<Msg>
) {
  const rows: Array<ReturnType<typeof Row<Msg>>> = []

  if (opts.selectionKind === "catalog") {
    if (opts.onForkCatalog) {
      rows.push(
        Row(h, {
          key: "act-fork",
          size: "settings",
          ring: { state: "active", size: 10 },
          pair: {
            primary: "Fork into Psionic",
            muted: opts.continuingCatalog ? "Forking…" : "Reply from mobile"
          },
          onSelect: opts.onForkCatalog,
          mainTestId: "thread-action-fork"
        })
      )
    }
    if (opts.onResumeCatalog) {
      rows.push(
        Row(h, {
          key: "act-resume",
          size: "settings",
          disabled: opts.isCatalogObservedActive || opts.continuingCatalog,
          ring: { state: "idle", size: 10 },
          pair: {
            primary: "Resume natively",
            muted: opts.isCatalogObservedActive ? "Running on Mac · use Fork" : "Continue CLI session"
          },
          onSelect: opts.onResumeCatalog,
          mainTestId: "external-resume-btn"
        })
      )
    }
  }

  if (opts.selectionKind === "cloud_mirror" && opts.onContinueInCloud) {
    rows.push(
      Row(h, {
        key: "act-cloud",
        size: "settings",
        ring: { state: "active", size: 10 },
        pair: { primary: "Continue in Cloud", muted: "Open sandbox" },
        onSelect: opts.onContinueInCloud,
        mainTestId: "thread-action-cloud"
      })
    )
  }

  if ((opts.selectionKind === "live" || opts.hasDiffs) && opts.onOpenChanges) {
    rows.push(
      Row(h, {
        key: "act-diff",
        size: "settings",
        ring: { state: opts.hasDiffs ? "semantic" : "idle", tone: opts.hasDiffs ? "info" : undefined, size: 10 },
        pair: { primary: "Changes", muted: opts.diffSummary },
        onSelect: opts.onOpenChanges,
        mainTestId: "thread-action-changes"
      })
    )
  }

  if (opts.selectionKind === "live") {
    if (opts.onOpenContext) {
      rows.push(
        Row(h, {
          key: "act-ctx",
          size: "settings",
          ring: { state: "idle", size: 10 },
          pair: { primary: "Context window", muted: `${opts.contextPercent}% used` },
          onSelect: opts.onOpenContext,
          mainTestId: "thread-action-context"
        })
      )
    }
    if (opts.onOpenVoice) {
      rows.push(
        Row(h, {
          key: "act-voice",
          size: "settings",
          ring: { state: "idle", size: 10 },
          pair: { primary: "Voice call", muted: "Hands-free AEC" },
          onSelect: opts.onOpenVoice,
          mainTestId: "thread-action-voice"
        })
      )
    }
    if (opts.onNewThread) {
      rows.push(
        Row(h, {
          key: "act-new",
          size: "settings",
          ring: { state: "idle", size: 10 },
          pair: { primary: "New thread", muted: "Start fresh" },
          onSelect: opts.onNewThread,
          mainTestId: "thread-action-new"
        })
      )
    }
  }

  if (opts.onArchiveThread) {
    rows.push(
      Row(h, {
        key: "act-archive",
        size: "settings",
        ring: { state: "idle", size: 10 },
        pair: { primary: "Archive thread", muted: "Move out of Inbox" },
        onSelect: opts.onArchiveThread,
        mainTestId: "thread-action-archive"
      })
    )
  }

  return Drawer(h, {
    key: "mobile-thread-actions-drawer",
    open: opts.open,
    onClose: opts.onClose,
    title: "Thread",
    swipeDirection: "down",
    className: "pm-diff-drawer",
    testId: "thread-actions-drawer",
    children: h.div.class("pm-diff-drawer-stack").children(
      opts.uiMode && opts.onSelectUiMode
        ? h.div
            .class("pm-zmode-drawer-section")
            .attrs({ "data-testid": "thread-actions-ui-mode" })
            .children(
              h.div.class("pm-zmode-section-label").children("Interface mode"),
              renderUiModeToggle(h, {
                mode: opts.uiMode,
                onSelectMode: opts.onSelectUiMode,
                testId: "thread-actions-ui-mode-toggle"
              })
            )
        : null,
      RowList(h, {
        label: "Thread actions",
        dividers: true,
        children: rows
      })
    )
  })
}
