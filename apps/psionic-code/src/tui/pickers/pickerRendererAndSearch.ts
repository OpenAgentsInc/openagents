/**
 * OpenTUI picker overlay renderer, interactive transcript search (`Ctrl+Shift+F` / `/find`),
 * and footer cache-hit-rate + estimated USD spend formatters.
 */
import {
  BoxRenderable,
  ScrollBoxRenderable,
  StyledText,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import { cloudCapabilities } from "#capabilities/cloud"
import type { ChatMessage } from "../../chat/provider.ts"
import { PSIONIC_GLYPHS } from "../layout.ts"
import { computeResumeWindow } from "../resumePicker.ts"
import type { PsionicThemeTokens } from "../theme.ts"
import {
  computePickerVisibleCount,
  extractPickerPrintableChar,
  filterInteractivePickerItems,
  formatEffortSliderBar,
  type InteractivePickerItem,
  type InteractivePickerState,
  type PickerKeyInput
} from "./corePickerAndOverlays.ts"

export function clearBoxChildren(box: BoxRenderable): void {
  for (const child of [...box.getChildren()]) {
    box.remove(child)
  }
}

export function truncateCols(text: string, maxCols: number): string {
  const normalized = text.replace(/\s+/g, " ").trim()
  if (maxCols <= 0) return ""
  if (normalized.length <= maxCols) return normalized
  if (maxCols === 1) return "…"
  return `${normalized.slice(0, maxCols - 1)}…`
}

export interface RenderInteractivePickerOptions<T> {
  readonly state: InteractivePickerState<T>
  readonly viewportWidth: number
  readonly viewportHeight: number
  readonly onSelectItem: (item: InteractivePickerItem<T>) => void
  readonly onFocusIndex?: ((index: number) => void) | undefined
}

export function renderInteractivePicker<T>(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  options: RenderInteractivePickerOptions<T>
): void {
  clearBoxChildren(container)
  const { state, viewportWidth, viewportHeight } = options
  const filtered = filterInteractivePickerItems(state.items, state.searchQuery)
  const isCompactModelPicker = state.kind === "model"
  const showPreview = state.showPreview && !isCompactModelPicker && viewportHeight >= 18
  const visibleCount = computePickerVisibleCount(viewportHeight, showPreview, isCompactModelPicker)
  const win = computeResumeWindow(
    filtered.length,
    state.selectedIndex,
    state.scrollOffset,
    visibleCount
  )
  const contentWidth = Math.max(24, viewportWidth - 2)
  const hasQuery = state.searchQuery.length > 0

  // 1. Top hairline divider
  container.add(
    new BoxRenderable(renderer, {
      width: "100%",
      height: 1,
      flexShrink: 0,
      border: ["top"],
      borderStyle: "single",
      borderColor: theme.border.subtle
    })
  )

  // 2. OpenCode-style single-row header with inline search-in-title (`1` row total)
  const headerRow = new BoxRenderable(renderer, {
    width: "100%",
    height: 1,
    flexShrink: 0,
    flexDirection: "row",
    justifyContent: "space-between",
    paddingLeft: 1,
    paddingRight: 1
  })
  const countLabel =
    filtered.length > 0 ? ` (${win.selectedIndex + 1}/${filtered.length})` : " (0)"
  const leftHeader = hasQuery
    ? t`${fg(theme.text.accent)("/ ")}${fg(theme.text.primary)(state.searchQuery)}${fg(theme.text.accent)("▏")}${fg(theme.text.muted)(countLabel)}`
    : t`${bold(fg(theme.text.primary)(state.title))}${fg(theme.text.muted)(`${countLabel}  ·  type to search`)}`
  headerRow.add(
    new TextRenderable(renderer, {
      content: leftHeader,
      flexGrow: 1,
      height: 1,
      truncate: true
    })
  )
  headerRow.add(
    new TextRenderable(renderer, {
      content: "esc",
      fg: theme.text.muted,
      flexShrink: 0,
      height: 1
    })
  )
  container.add(headerRow)

  // 2b. Compact 1-line Effort Slider for `/model` picker
  if (state.kind === "model" && state.effortLevel !== undefined) {
    const sliderRow = new BoxRenderable(renderer, {
      width: "100%",
      height: 1,
      flexShrink: 0,
      paddingLeft: 1,
      paddingRight: 1,
      flexDirection: "row"
    })
    sliderRow.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.accent)(formatEffortSliderBar(state.effortLevel))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    container.add(sliderRow)
  }

  // 3. Scrollable item list (guaranteed minimum height, overflow clipped, zero row overlap)
  const listBox = new BoxRenderable(renderer, {
    width: "100%",
    flexGrow: 1,
    minHeight: 3,
    overflow: "hidden",
    flexDirection: "column",
    marginTop: viewportHeight >= 16 ? 1 : 0
  })

  if (filtered.length === 0) {
    const emptyMsg = hasQuery
      ? `No results for "${state.searchQuery}". Press Esc to clear.`
      : state.kind === "mcp"
        ? "No MCP servers discovered. Add `.mcp.json` or `~/.openagents/psionic-code/mcp.json` and press ^R."
        : "No items available."
    listBox.add(
      new TextRenderable(renderer, {
        content: `  ${emptyMsg}`,
        fg: theme.text.muted,
        width: "100%",
        height: 1,
        flexShrink: 0,
        truncate: true
      })
    )
  } else if (isCompactModelPicker) {
    // OpenCode-style single-line model rows with optional category headers
    const endIdx = Math.min(filtered.length, win.scrollOffset + visibleCount)
    const slice = filtered.slice(win.scrollOffset, endIdx)
    const uniqueCats = new Set(slice.map((it) => it.category ?? "").filter(Boolean))
    // Only render category headers when not filtering AND enough rows remain for all visible items
    const canShowHeaders =
      !hasQuery &&
      uniqueCats.size > 0 &&
      slice.length + uniqueCats.size <= Math.max(slice.length, viewportHeight - 5)

    let lastCategory: string | undefined
    for (let i = win.scrollOffset; i < endIdx; i += 1) {
      const item = filtered[i]
      if (!item) continue
      const cat = item.category
      if (canShowHeaders && cat && cat !== lastCategory) {
        lastCategory = cat
        listBox.add(
          new TextRenderable(renderer, {
            content: t`${bold(fg(theme.text.muted)(`  ${cat}`))}`,
            width: "100%",
            height: 1,
            flexShrink: 0,
            truncate: true
          })
        )
      }

      const isSelected = i === win.selectedIndex
      const bar = isSelected ? "┃" : " "
      const activeDot = item.active ? "● " : "  "
      const rightTag = item.badge ?? ""
      const rightCols = rightTag.length > 0 ? rightTag.length + 2 : 0
      const inlineMeta =
        item.subtitle && item.subtitle !== item.title ? item.subtitle : ""
      const leftBudget = Math.max(14, contentWidth - 4 - rightCols)
      const titleText = truncateCols(item.title, leftBudget)
      const remainingForMeta = Math.max(0, leftBudget - titleText.length - 2)
      const metaText =
        remainingForMeta >= 4 && inlineMeta.length > 0
          ? truncateCols(inlineMeta, remainingForMeta)
          : ""

      const row = new BoxRenderable(renderer, {
        width: "100%",
        height: 1,
        flexShrink: 0,
        overflow: "hidden",
        flexDirection: "row",
        justifyContent: "space-between",
        paddingRight: 1,
        ...(isSelected ? { backgroundColor: theme.surface.userMessage } : {}),
        onMouseDown: () => {
          options.onFocusIndex?.(i)
          options.onSelectItem(item)
        }
      })

      const badgeColor =
        item.badge === "active" || item.badge === "live" || item.badge === "connected"
          ? theme.feedback.success
          : item.badge === "error"
            ? theme.feedback.error
            : isSelected
              ? theme.text.secondary
              : theme.text.muted

      const leftContent = metaText.length > 0
        ? t`${fg(isSelected ? theme.text.accent : theme.text.muted)(bar)}${fg(item.active ? theme.feedback.success : theme.text.muted)(activeDot)}${isSelected ? bold(fg(theme.text.primary)(titleText)) : fg(theme.text.primary)(titleText)}  ${fg(theme.text.muted)(metaText)}`
        : t`${fg(isSelected ? theme.text.accent : theme.text.muted)(bar)}${fg(item.active ? theme.feedback.success : theme.text.muted)(activeDot)}${isSelected ? bold(fg(theme.text.primary)(titleText)) : fg(theme.text.primary)(titleText)}`
      row.add(
        new TextRenderable(renderer, {
          content: leftContent,
          flexGrow: 1,
          height: 1,
          truncate: true
        })
      )
      if (rightTag.length > 0) {
        row.add(
          new TextRenderable(renderer, {
            content: t`${fg(badgeColor)(rightTag)}`,
            flexShrink: 0,
            height: 1
          })
        )
      }
      listBox.add(row)
    }
  } else {
    // 2-line rows for non-model pickers (/theme, /mcp) with strict height: 2 + flexShrink: 0 so lines never overlap
    const endIdx = Math.min(filtered.length, win.scrollOffset + visibleCount)
    for (let i = win.scrollOffset; i < endIdx; i += 1) {
      const item = filtered[i]
      if (!item) continue
      const isSelected = i === win.selectedIndex
      const prefix = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : item.active ? "* " : "  "
      const badgePart = item.badge ? ` [${item.badge}]` : ""
      const titleBudget = Math.max(12, contentWidth - prefix.length - badgePart.length - 1)
      const displayTitle = truncateCols(item.title, titleBudget)
      const displaySubtitle = truncateCols(item.subtitle, Math.max(12, contentWidth - 4))

      const row = new BoxRenderable(renderer, {
        width: "100%",
        height: 2,
        flexShrink: 0,
        overflow: "hidden",
        flexDirection: "column",
        ...(isSelected ? { backgroundColor: theme.surface.userMessage } : {}),
        onMouseDown: () => {
          options.onFocusIndex?.(i)
          options.onSelectItem(item)
        }
      })

      const prefixColor = isSelected
        ? theme.text.accent
        : item.active
          ? theme.feedback.success
          : theme.text.muted
      const titleNode = isSelected
        ? bold(fg(theme.text.primary)(displayTitle))
        : fg(theme.text.secondary)(displayTitle)
      const badgeColor =
        item.badge === "connected" || item.badge === "active"
          ? theme.feedback.success
          : item.badge === "error"
            ? theme.feedback.error
            : theme.text.muted

      row.add(
        new TextRenderable(renderer, {
          content: t`${fg(prefixColor)(prefix)}${titleNode}${fg(badgeColor)(badgePart)}`,
          width: "100%",
          height: 1,
          flexShrink: 0,
          truncate: true
        })
      )
      row.add(
        new TextRenderable(renderer, {
          content: `    ${displaySubtitle}`,
          fg: theme.text.muted,
          width: "100%",
          height: 1,
          flexShrink: 0,
          truncate: true
        })
      )
      listBox.add(row)
    }
  }
  container.add(listBox)

  // 4. Optional detail preview pane (strictly skipped for compact model picker & short viewports)
  const focused = filtered[win.selectedIndex]
  if (showPreview && focused && focused.previewLines.length > 0) {
    const previewBox = new BoxRenderable(renderer, {
      width: "100%",
      flexShrink: 0,
      flexDirection: "column",
      border: ["top"],
      borderStyle: "single",
      borderColor: theme.border.subtle,
      paddingTop: 1,
      paddingLeft: 2,
      paddingRight: 1
    })
    for (const line of focused.previewLines.slice(0, 4)) {
      previewBox.add(
        new TextRenderable(renderer, {
          content: truncateCols(line, Math.max(16, contentWidth - 3)),
          fg: theme.text.secondary,
          width: "100%",
          height: 1,
          flexShrink: 0,
          truncate: true
        })
      )
    }
    container.add(previewBox)
  }

  // 5. Compact 1-line footer hints
  container.add(
    new TextRenderable(renderer, {
      content: `  ${state.footerHint}`,
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      flexShrink: 0,
      truncate: true
    })
  )
}

// ============================================================================
// Interactive Transcript Search (`Ctrl+Shift+F` / `/find`)
// ============================================================================

export interface TranscriptSearchMatch {
  readonly messageIndex: number
  readonly turnNumber: number
  readonly role: ChatMessage["role"]
  readonly lineNumber: number
  readonly lineText: string
  readonly matchStart: number
  readonly matchEnd: number
}

export interface HighlightSegment {
  readonly text: string
  readonly matched: boolean
}

export function highlightTranscriptMatch(
  lineText: string,
  query: string
): ReadonlyArray<HighlightSegment> {
  const needle = query.trim()
  if (needle.length === 0) {
    return [{ text: lineText, matched: false }]
  }
  const lowerLine = lineText.toLowerCase()
  const lowerNeedle = needle.toLowerCase()
  const segments: Array<HighlightSegment> = []
  let cursor = 0
  while (cursor < lineText.length) {
    const idx = lowerLine.indexOf(lowerNeedle, cursor)
    if (idx < 0) {
      segments.push({ text: lineText.slice(cursor), matched: false })
      break
    }
    if (idx > cursor) {
      segments.push({ text: lineText.slice(cursor, idx), matched: false })
    }
    segments.push({ text: lineText.slice(idx, idx + needle.length), matched: true })
    cursor = idx + needle.length
  }
  return segments.length > 0 ? segments : [{ text: lineText, matched: false }]
}

export interface TranscriptSearchState {
  readonly active: boolean
  readonly query: string
  readonly matches: ReadonlyArray<TranscriptSearchMatch>
  readonly activeIndex: number
  readonly currentMatch: TranscriptSearchMatch | undefined
}

export class TranscriptSearchController {
  private active = false
  private query = ""
  private messages: ReadonlyArray<ChatMessage> = []
  private matches: Array<TranscriptSearchMatch> = []
  private activeIndex = 0

  isActive(): boolean {
    return this.active
  }

  open(messages: ReadonlyArray<ChatMessage>, initialQuery: string = ""): TranscriptSearchState {
    this.active = true
    this.messages = messages
    this.query = initialQuery
    this.activeIndex = 0
    this.recompute()
    return this.getState()
  }

  updateMessages(messages: ReadonlyArray<ChatMessage>): TranscriptSearchState {
    this.messages = messages
    this.recompute()
    return this.getState()
  }

  setQuery(query: string): TranscriptSearchState {
    this.query = query
    this.activeIndex = 0
    this.recompute()
    return this.getState()
  }

  appendChar(ch: string): TranscriptSearchState {
    return this.setQuery(this.query + ch)
  }

  backspace(): TranscriptSearchState {
    if (this.query.length === 0) return this.getState()
    return this.setQuery(this.query.slice(0, -1))
  }

  next(): TranscriptSearchState {
    if (this.matches.length === 0) return this.getState()
    this.activeIndex = (this.activeIndex + 1) % this.matches.length
    return this.getState()
  }

  prev(): TranscriptSearchState {
    if (this.matches.length === 0) return this.getState()
    this.activeIndex = (this.activeIndex - 1 + this.matches.length) % this.matches.length
    return this.getState()
  }

  close(): TranscriptSearchState {
    this.active = false
    this.query = ""
    this.matches = []
    this.activeIndex = 0
    return this.getState()
  }

  getState(): TranscriptSearchState {
    return {
      active: this.active,
      query: this.query,
      matches: this.matches,
      activeIndex: this.activeIndex,
      currentMatch: this.matches[this.activeIndex]
    }
  }

  formatMatchCounter(): string {
    if (this.query.trim().length === 0) return "type to search"
    if (this.matches.length === 0) return "0 matches"
    return `${this.activeIndex + 1}/${this.matches.length} matches`
  }

  handleKey(key: PickerKeyInput): {
    readonly state: TranscriptSearchState
    readonly action: "none" | "close" | "navigate"
  } {
    if (key.name === "escape" || (key.ctrl && key.name === "c")) {
      return { state: this.close(), action: "close" }
    }
    if (key.name === "return" || key.name === "kpenter") {
      return {
        state: key.shift ? this.prev() : this.next(),
        action: "navigate"
      }
    }
    if (key.name === "down" || (key.ctrl && key.name === "n")) {
      return { state: this.next(), action: "navigate" }
    }
    if (key.name === "up" || (key.ctrl && key.name === "p")) {
      return { state: this.prev(), action: "navigate" }
    }
    if (key.name === "backspace" || key.name === "delete") {
      return { state: this.backspace(), action: "none" }
    }
    if (key.ctrl && key.name === "u") {
      return { state: this.setQuery(""), action: "none" }
    }
    const ch = extractPickerPrintableChar(key)
    if (ch !== undefined) {
      return { state: this.appendChar(ch), action: "none" }
    }
    return { state: this.getState(), action: "none" }
  }

  private recompute(): void {
    const needle = this.query.trim().toLowerCase()
    if (needle.length === 0) {
      this.matches = []
      this.activeIndex = 0
      return
    }
    const found: Array<TranscriptSearchMatch> = []
    let turnNumber = 0
    for (let msgIdx = 0; msgIdx < this.messages.length; msgIdx += 1) {
      const msg = this.messages[msgIdx]!
      if (msg.role === "user") turnNumber += 1
      const lines = msg.content.split("\n")
      for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
        const line = lines[lineIdx] ?? ""
        const idx = line.toLowerCase().indexOf(needle)
        if (idx >= 0) {
          found.push({
            messageIndex: msgIdx,
            turnNumber: Math.max(1, turnNumber),
            role: msg.role,
            lineNumber: lineIdx + 1,
            lineText: line,
            matchStart: idx,
            matchEnd: idx + needle.length
          })
        }
      }
    }
    this.matches = found
    if (this.activeIndex >= found.length) {
      this.activeIndex = 0
    }
  }
}

export function renderTranscriptSearchOverlay(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  controller: TranscriptSearchController,
  viewportWidth: number
): void {
  clearBoxChildren(container)
  const state = controller.getState()
  const contentWidth = Math.max(24, viewportWidth - 2)

  container.add(
    new BoxRenderable(renderer, {
      width: "100%",
      height: 1,
      flexShrink: 0,
      border: ["top"],
      borderStyle: "single",
      borderColor: theme.border.subtle
    })
  )

  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)("Search Transcript"))} ${fg(theme.text.muted)(`(${controller.formatMatchCounter()})`)}`,
      width: "100%",
      height: 1,
      flexShrink: 0,
      truncate: true
    })
  )

  const searchBox = new BoxRenderable(renderer, {
    width: "100%",
    height: 3,
    flexShrink: 0,
    marginTop: 1,
    border: true,
    borderStyle: "rounded",
    borderColor: state.query.length > 0 ? theme.text.accent : theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1,
    flexDirection: "row",
    alignItems: "center"
  })
  searchBox.add(
    new TextRenderable(renderer, {
      content:
        state.query.length > 0
          ? t`${fg(theme.text.accent)("/ ")}${fg(theme.text.primary)(state.query)}${fg(theme.text.accent)("▏")}`
          : t`${fg(theme.text.muted)("/ Type text to search transcript…")}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  container.add(searchBox)

  const resultsBox = new ScrollBoxRenderable(renderer, {
    width: "100%",
    flexGrow: 1,
    scrollY: true,
    flexDirection: "column",
    marginTop: 1
  })

  if (state.query.trim().length === 0) {
    resultsBox.add(
      new TextRenderable(renderer, {
        content: "  Enter a search term to highlight matching transcript lines.",
        fg: theme.text.muted,
        width: "100%"
      })
    )
  } else if (state.matches.length === 0) {
    resultsBox.add(
      new TextRenderable(renderer, {
        content: `  No matches for "${state.query}".`,
        fg: theme.text.muted,
        width: "100%"
      })
    )
  } else {
    const start = Math.max(0, state.activeIndex - 6)
    const end = Math.min(state.matches.length, start + 14)
    for (let i = start; i < end; i += 1) {
      const m = state.matches[i]!
      const isSelected = i === state.activeIndex
      const prefix = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const tag = `#${m.turnNumber} [${m.role}] `
      const budget = Math.max(16, contentWidth - prefix.length - tag.length - 1)
      const snippet = truncateCols(m.lineText, budget)
      const segments = highlightTranscriptMatch(snippet, state.query)
      const renderedParts = segments.map((seg) =>
        seg.matched
          ? bold(fg(theme.feedback.warning)(seg.text))
          : fg(isSelected ? theme.text.primary : theme.text.secondary)(seg.text)
      )
      resultsBox.add(
        new TextRenderable(renderer, {
          content: new StyledText([
            fg(isSelected ? theme.text.accent : theme.text.muted)(prefix),
            fg(theme.text.muted)(tag),
            ...renderedParts
          ]),
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  }
  container.add(resultsBox)

  container.add(
    new TextRenderable(renderer, {
      content: "  Enter/↓ next match · Shift+Enter/↑ prev match · ^U clear · Esc close",
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      flexShrink: 0,
      marginTop: 1,
      truncate: true
    })
  )
}

// ============================================================================
// Footer Cache-Hit-Rate & Estimated USD Spend Readout
// ============================================================================

export interface FooterUsageMetricsInput {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens?: number | undefined
  readonly model?: string | undefined
  readonly provider?: string | undefined
}

interface ModelPricePerMillion {
  readonly inputUsd: number
  readonly cachedInputUsd: number
  readonly outputUsd: number
}

const LOCAL_PROVIDERS = new Set([
  "psionic",
  "psionic-pq4a",
  "psionic-nemochonk",
  "psionic-glimmer",
  "psionic-qwen4",
  "psionic-local",
  "local"
])

function resolveModelPricingPerMillion(
  model?: string,
  provider?: string
): ModelPricePerMillion | undefined {
  if (!cloudCapabilities.cloudEnabled) {
    return undefined
  }
  const prov = (provider ?? "").trim().toLowerCase()
  const mod = (model ?? "").trim().toLowerCase()
  if (LOCAL_PROVIDERS.has(prov) || prov.startsWith("psionic-") || mod.startsWith("local/")) {
    return undefined
  }
  if (mod.includes("neon")) {
    return { inputUsd: 1.25, cachedInputUsd: 0.31, outputUsd: 5.0 }
  }
  if (mod.includes("carbon")) {
    return { inputUsd: 2.5, cachedInputUsd: 0.625, outputUsd: 10.0 }
  }
  if (mod.includes("deepseek")) {
    return { inputUsd: 0.55, cachedInputUsd: 0.14, outputUsd: 2.19 }
  }
  if (mod.includes("opus")) {
    return { inputUsd: 15.0, cachedInputUsd: 1.5, outputUsd: 75.0 }
  }
  if (mod.includes("sonnet")) {
    return { inputUsd: 3.0, cachedInputUsd: 0.3, outputUsd: 15.0 }
  }
  if (mod.includes("haiku")) {
    return { inputUsd: 0.8, cachedInputUsd: 0.08, outputUsd: 4.0 }
  }
  if (mod.includes("gpt-5") || mod.includes("o3") || mod.includes("o4")) {
    return { inputUsd: 2.5, cachedInputUsd: 0.625, outputUsd: 10.0 }
  }
  // Conservative default cloud pricing
  return { inputUsd: 1.5, cachedInputUsd: 0.375, outputUsd: 6.0 }
}

export function computeCacheHitRate(
  inputTokens: number,
  cachedInputTokens: number = 0
): number | undefined {
  if (inputTokens <= 0 || cachedInputTokens <= 0) return undefined
  return Math.max(0, Math.min(1, cachedInputTokens / inputTokens))
}

export function estimateSessionUsdSpend(input: FooterUsageMetricsInput): number | undefined {
  const pricing = resolveModelPricingPerMillion(input.model, input.provider)
  if (!pricing) return undefined
  const totalIn = Math.max(0, input.inputTokens)
  const cachedIn = Math.max(0, Math.min(totalIn, input.cachedInputTokens ?? 0))
  const uncachedIn = Math.max(0, totalIn - cachedIn)
  const totalOut = Math.max(0, input.outputTokens)
  if (totalIn === 0 && totalOut === 0) return 0
  return (
    (uncachedIn * pricing.inputUsd +
      cachedIn * pricing.cachedInputUsd +
      totalOut * pricing.outputUsd) /
    1_000_000
  )
}

export function formatEstimatedUsd(usd: number): string {
  if (usd <= 0) return "$0.00"
  if (usd < 0.01) return `$${usd.toFixed(4)}`
  return `$${usd.toFixed(2)}`
}

export function formatFooterUsageMetrics(input: FooterUsageMetricsInput): string | undefined {
  const parts: Array<string> = []
  const usd = estimateSessionUsdSpend(input)
  if (usd !== undefined && (input.inputTokens > 0 || input.outputTokens > 0)) {
    parts.push(`~${formatEstimatedUsd(usd)}`)
  }
  return parts.length > 0 ? parts.join(" · ") : undefined
}
