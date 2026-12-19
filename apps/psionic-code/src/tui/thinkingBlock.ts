/**
 * Layer 7 — Markdown-highlighted, click-to-toggle Thinking Trace block for Psionic Code TUI.
 *
 * - Renders thinking traces through `MarkdownRenderable` with muted Psionic Dark syntax
 *   highlighting (inline code pills, bold/italic, headings, lists, tables, fenced code cards).
 * - Mounts collapsed (contracted) by default throughout streaming (`· Thinking… ▸`) and after
 *   completion (`· Thought for 1.9s ▸`). Never auto-expands during streaming and never
 *   auto-collapses after finalization.
 * - Only expands or collapses when the user explicitly clicks the header row (or explicitly
 *   toggles via `Ctrl+O` / `setOpen` / `toggle`).
 */
import {
  BoxRenderable,
  MarkdownRenderable,
  TextAttributes,
  TextRenderable,
  type CliRenderer,
  type SyntaxStyle
} from "@opentui/core"
import {
  PSIONIC_GLYPHS,
  formatCompactTokenCount,
  formatDurationHuman
} from "./layout.ts"
import { createPsionicThinkingMarkdownRenderable } from "./markdown.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export const THINKING_AUTO_COLLAPSE_DELAY_MS = 2_000
export const THINKING_ANIMATION_FRAME_MS = 18
export const THINKING_ANIMATION_STEPS = 6
export const THINKING_LIVE_TIMER_INTERVAL_MS = 250
const MAX_ANIMATED_LINES = 24

export const THINKING_CHEVRON_OPEN = "▾"
export const THINKING_CHEVRON_CLOSED = "▸"

const STRAY_THINKING_PREFIX_RE = /^\s*(?:t?urn:\s*)?<{1,2}(?:think|thinking|thought|antml:thinking)>\s*/i
const STRAY_THINKING_PROTOCOL_TAG_RE =
  /<{1,2}\/?(?:think|thinking|thought|antml:thinking|tool_call|function|parameter)\b[^>]*>|<function=[^\s>]+/gi

const MAX_THINKING_HEADER_LENGTH = 80
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/
const ATX_HEADING_RE = /^#{1,6}\s+(.+?)\s*#*$/
const STANDALONE_BOLD_ASTERISK_RE = /^\*\*(.+?)\*\*\s*:?$/
const STANDALONE_BOLD_UNDERSCORE_RE = /^__(.+?)__\s*:?$/

export function sanitizeThinkingDisplayContent(text: string): string {
  let out = text
  if (STRAY_THINKING_PREFIX_RE.test(out)) {
    out = out.replace(STRAY_THINKING_PREFIX_RE, "")
  }
  if (!STRAY_THINKING_PROTOCOL_TAG_RE.test(out)) return out
  STRAY_THINKING_PROTOCOL_TAG_RE.lastIndex = 0
  return out.replace(STRAY_THINKING_PROTOCOL_TAG_RE, "").replace(/\n{3,}/g, "\n\n")
}

function cleanThinkingHeaderText(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s),.:;!?]|$)/g, "$1$2")
    .replace(/(^|[\s(])_([^_\n]+)_(?=[\s),.:;!?]|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[:.]+$/, "")
    .trim()
}

/**
 * Extracts standalone section headlines from a thinking trace (e.g. Gemini's
 * `**Analyzing Investigation Threads**` headers or Markdown `#` headings),
 * ignoring inline bold text in prose and lines inside fenced code blocks.
 */
export function extractThinkingHeaders(markdown: string): ReadonlyArray<string> {
  const sanitized = sanitizeThinkingDisplayContent(markdown)
  if (sanitized.trim().length === 0) return []

  const headers: Array<string> = []
  let activeFenceChar: string | undefined
  let activeFenceLen = 0

  for (const rawLine of sanitized.split(/\r?\n/)) {
    const fenceMatch = rawLine.match(FENCE_RE)
    if (fenceMatch) {
      const marker = fenceMatch[1]!
      const char = marker[0]!
      if (activeFenceChar === undefined) {
        activeFenceChar = char
        activeFenceLen = marker.length
      } else if (char === activeFenceChar && marker.length >= activeFenceLen && rawLine.trim() === marker) {
        activeFenceChar = undefined
        activeFenceLen = 0
      }
      continue
    }
    if (activeFenceChar !== undefined) continue

    const trimmed = rawLine.trim()
    if (trimmed.length === 0) continue

    let candidate: string | undefined
    let isAtxHeading = false

    const atxMatch = trimmed.match(ATX_HEADING_RE)
    if (atxMatch?.[1]) {
      candidate = atxMatch[1]
      isAtxHeading = true
    } else {
      const boldAsterisk = trimmed.match(STANDALONE_BOLD_ASTERISK_RE)
      if (boldAsterisk?.[1] && !boldAsterisk[1].includes("**")) {
        candidate = boldAsterisk[1]
      } else {
        const boldUnderscore = trimmed.match(STANDALONE_BOLD_UNDERSCORE_RE)
        if (boldUnderscore?.[1] && !boldUnderscore[1].includes("__")) {
          candidate = boldUnderscore[1]
        }
      }
    }

    if (!candidate) continue

    const cleaned = cleanThinkingHeaderText(candidate)
    if (cleaned.length < 2 || !/[a-zA-Z0-9]/.test(cleaned)) continue
    if (cleaned.length > MAX_THINKING_HEADER_LENGTH) continue
    if (!isAtxHeading && /[.!?]\s+\S/.test(cleaned)) continue

    const prev = headers[headers.length - 1]
    if (prev !== undefined && prev.toLowerCase() === cleaned.toLowerCase()) continue
    headers.push(cleaned)
  }

  return headers
}

function headersEqual(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

/**
 * Pure ease-out height sequence for smoothly collapsing a thinking block from `startHeight` to `0`.
 * Always deduplicates consecutive equal heights and terminates at `0`.
 */
export function computeCollapseAnimationHeights(
  startHeight: number,
  steps: number = THINKING_ANIMATION_STEPS
): ReadonlyArray<number> {
  const clampedStart = Math.max(0, Math.min(MAX_ANIMATED_LINES, Math.round(startHeight)))
  if (clampedStart <= 0) return [0]
  if (clampedStart === 1) return [0]
  const totalSteps = Math.max(2, Math.min(12, Math.round(steps)))
  const heights: Array<number> = []
  let prev = clampedStart
  for (let i = 1; i <= totalSteps; i += 1) {
    const t = i / totalSteps
    const remaining = Math.pow(1 - t, 1.65)
    const next = i === totalSteps ? 0 : Math.max(0, Math.round(clampedStart * remaining))
    if (next < prev) {
      heights.push(next)
      prev = next
    }
  }
  if (heights[heights.length - 1] !== 0) {
    heights.push(0)
  }
  return heights
}

/**
 * Pure ease-out height sequence for smoothly expanding a thinking block from `0` up to `targetHeight`.
 */
export function computeExpandAnimationHeights(
  targetHeight: number,
  steps: number = THINKING_ANIMATION_STEPS
): ReadonlyArray<number> {
  const clampedTarget = Math.max(1, Math.min(MAX_ANIMATED_LINES, Math.round(targetHeight)))
  if (clampedTarget <= 1) return [1]
  const totalSteps = Math.max(2, Math.min(12, Math.round(steps)))
  const heights: Array<number> = []
  let prev = 0
  for (let i = 1; i <= totalSteps; i += 1) {
    const t = i / totalSteps
    const eased = 1 - Math.pow(1 - t, 1.65)
    const next =
      i === totalSteps ? clampedTarget : Math.max(1, Math.min(clampedTarget, Math.round(clampedTarget * eased)))
    if (next > prev) {
      heights.push(next)
      prev = next
    }
  }
  if (heights[heights.length - 1] !== clampedTarget) {
    heights.push(clampedTarget)
  }
  return heights
}

/**
 * Estimates rendered terminal line count for a Markdown thinking trace when the layout engine
 * has not yet measured `bodyWrap.height` (or when animating open from collapsed `visible = false`).
 */
export function estimateThinkingBodyLines(markdown: string, wrapWidth: number = 88): number {
  const trimmed = markdown.trim()
  if (trimmed.length === 0) return 1
  const width = Math.max(24, wrapWidth)
  let total = 0
  for (const line of trimmed.split("\n")) {
    total += Math.max(1, Math.ceil(line.length / width))
  }
  return Math.max(1, Math.min(MAX_ANIMATED_LINES, total))
}

/**
 * Estimate reasoning token count from a Markdown thinking trace when the
 * inference server does not emit explicit reasoning-token accounting.
 */
export function estimateReasoningTokens(markdown: string): number {
  const trimmed = markdown.trim()
  if (trimmed.length === 0) return 0
  return Math.max(1, Math.ceil(trimmed.length / 4))
}

export function formatThinkingHeaderLabel(options: {
  readonly finalized: boolean
  readonly open: boolean
  readonly elapsedMs?: number | undefined
  readonly reasoningTokens?: number | undefined
  readonly redacted?: boolean | undefined
  readonly headers?: ReadonlyArray<string> | undefined
  readonly maxWidth?: number | undefined
}): string {
  const hasElapsed =
    options.elapsedMs !== undefined && Number.isFinite(options.elapsedMs) && options.elapsedMs > 0
  const hasTokens =
    options.reasoningTokens !== undefined &&
    Number.isFinite(options.reasoningTokens) &&
    options.reasoningTokens > 0
  const tokenPart = hasTokens ? ` · ~${formatCompactTokenCount(options.reasoningTokens!)} tok` : ""

  if (options.redacted) {
    if (!options.finalized) {
      return hasElapsed
        ? `${PSIONIC_GLYPHS.thinking} Thinking (redacted) · ${formatDurationHuman(options.elapsedMs!)}`
        : `${PSIONIC_GLYPHS.thinking} Thinking (redacted)`
    }
    if (hasElapsed) {
      return `${PSIONIC_GLYPHS.thinking} Thought (redacted · ${formatDurationHuman(options.elapsedMs!)}${tokenPart})`
    }
    return hasTokens
      ? `${PSIONIC_GLYPHS.thinking} Thought (redacted${tokenPart})`
      : `${PSIONIC_GLYPHS.thinking} Thought (redacted)`
  }

  const chevron = options.open ? THINKING_CHEVRON_OPEN : THINKING_CHEVRON_CLOSED
  const cleanHeaders = (options.headers ?? [])
    .map((header) => header.trim())
    .filter((header) => header.length > 0)

  let prefix: string
  if (!options.finalized) {
    const elapsedPart = hasElapsed ? ` ${formatDurationHuman(options.elapsedMs!)}` : ""
    prefix =
      cleanHeaders.length > 0 && !hasElapsed && !hasTokens
        ? `${PSIONIC_GLYPHS.thinking} Thinking`
        : `${PSIONIC_GLYPHS.thinking} Thinking…${elapsedPart}${tokenPart}`
  } else if (hasElapsed) {
    prefix = `${PSIONIC_GLYPHS.thinking} Thought for ${formatDurationHuman(options.elapsedMs!)}${tokenPart}`
  } else {
    prefix = `${PSIONIC_GLYPHS.thinking} Thought${tokenPart}`
  }

  const suffix = ` ${chevron}`
  if (cleanHeaders.length === 0) {
    return `${prefix}${suffix}`
  }

  const joined = cleanHeaders.join(", ")
  const full = `${prefix}: ${joined}${suffix}`
  const maxWidth =
    options.maxWidth !== undefined && Number.isFinite(options.maxWidth) && options.maxWidth > 0
      ? Math.floor(options.maxWidth)
      : undefined
  if (maxWidth === undefined || full.length <= maxWidth) {
    return full
  }

  const availableForSummary = maxWidth - prefix.length - 2 - suffix.length
  if (availableForSummary < 4) {
    return `${prefix}${suffix}`
  }

  const sliceBudget = availableForSummary - 1
  const rawSlice = joined.slice(0, sliceBudget)
  const nextChar = joined[sliceBudget]
  let trimmed = rawSlice
  if (nextChar !== undefined && !/[\s,]/.test(nextChar)) {
    const lastSpace = rawSlice.lastIndexOf(" ")
    if (lastSpace >= Math.floor(sliceBudget * 0.6)) {
      trimmed = rawSlice.slice(0, lastSpace)
    }
  }
  const clipped = trimmed.replace(/[\s,;:-]+$/, "")
  if (clipped.length === 0) {
    return `${prefix}${suffix}`
  }
  return `${prefix}: ${clipped}…${suffix}`
}

export interface ThinkingBlockOptions {
  readonly idPrefix?: string | undefined
  readonly content?: string | undefined
  readonly streaming?: boolean | undefined
  readonly finalized?: boolean | undefined
  readonly elapsedMs?: number | undefined
  readonly reasoningTokens?: number | undefined
  readonly redacted?: boolean | undefined
  readonly initialOpen?: boolean | undefined
  readonly marginTop?: number | undefined
  readonly autoCollapseDelayMs?: number | undefined
  readonly animationFrameMs?: number | undefined
  /** Live elapsed timer interval while streaming (default: `250ms`; `0` disables). */
  readonly liveTimerIntervalMs?: number | undefined
  /** Optional wall-clock start timestamp (`ms`) for live elapsed timer. */
  readonly startedAt?: number | undefined
  /** Injectable clock for deterministic testing (defaults to `Date.now`). */
  readonly now?: (() => number) | undefined
  /** Automatically estimate reasoning tokens from markdown length when not explicitly supplied. */
  readonly autoEstimateTokens?: boolean | undefined
}

export interface ThinkingBlockHandle {
  readonly box: BoxRenderable
  readonly header: TextRenderable
  readonly bodyWrap: BoxRenderable
  readonly markdown: MarkdownRenderable
  readonly isOpen: () => boolean
  readonly isFinalized: () => boolean
  readonly isRedacted: () => boolean
  readonly getElapsedMs: () => number | undefined
  readonly getReasoningTokens: () => number | undefined
  readonly getHeaders: () => ReadonlyArray<string>
  readonly refreshHeader: (maxWidth?: number) => void
  readonly setContent: (markdown: string, reasoningTokens?: number) => void
  readonly setReasoningTokens: (tokens: number | undefined) => void
  readonly setFocused: (focused: boolean) => void
  readonly finalize: (elapsedMs?: number, finalMarkdown?: string, reasoningTokens?: number) => void
  readonly setOpen: (open: boolean, animate?: boolean) => void
  readonly toggle: () => void
  readonly dispose: () => void
}

export function createPsionicThinkingBlock(
  renderer: CliRenderer,
  thinkingSyntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens,
  options: ThinkingBlockOptions = {}
): ThinkingBlockHandle {
  const animationFrameMs = options.animationFrameMs ?? THINKING_ANIMATION_FRAME_MS
  const liveTimerIntervalMs = Math.max(
    0,
    Math.floor(options.liveTimerIntervalMs ?? THINKING_LIVE_TIMER_INTERVAL_MS)
  )
  const clock = options.now ?? Date.now
  const redacted = Boolean(options.redacted)
  const autoEstimateTokens = options.autoEstimateTokens ?? false

  let finalized = options.finalized ?? options.streaming === false
  let elapsedMs = options.elapsedMs
  let explicitTokens = options.reasoningTokens !== undefined
  let reasoningTokens =
    options.reasoningTokens ??
    (autoEstimateTokens && options.content ? estimateReasoningTokens(options.content) : undefined)
  let open = redacted ? false : (options.initialOpen ?? false)
  let disposed = false
  let focused = true
  let currentContent = redacted ? "" : sanitizeThinkingDisplayContent(options.content ?? "")
  let currentHeaders: ReadonlyArray<string> = redacted ? [] : extractThinkingHeaders(currentContent)
  const startedAt = options.startedAt ?? clock()

  let animTimer: ReturnType<typeof setTimeout> | undefined
  let liveTimer: ReturnType<typeof setInterval> | undefined

  const clearAnimTimer = (): void => {
    if (animTimer !== undefined) {
      clearTimeout(animTimer)
      animTimer = undefined
    }
  }

  const clearLiveTimer = (): void => {
    if (liveTimer !== undefined) {
      clearInterval(liveTimer)
      liveTimer = undefined
    }
  }

  const clearTimers = (): void => {
    clearAnimTimer()
    clearLiveTimer()
  }

  const box = new BoxRenderable(renderer, {
    ...(options.idPrefix ? { id: options.idPrefix } : {}),
    ...(options.marginTop !== undefined ? { marginTop: options.marginTop } : {}),
    width: "100%",
    flexDirection: "column",
    paddingLeft: 1,
    paddingRight: 1
  })

  const initialMaxWidth =
    typeof renderer.width === "number" && renderer.width > 0
      ? Math.max(20, Math.floor(renderer.width) - 4)
      : undefined

  const header = new TextRenderable(renderer, {
    ...(options.idPrefix ? { id: `${options.idPrefix}-header` } : {}),
    content: formatThinkingHeaderLabel({
      finalized,
      open,
      elapsedMs,
      reasoningTokens,
      redacted,
      headers: currentHeaders,
      maxWidth: initialMaxWidth
    }),
    fg: theme.text.muted,
    attributes: TextAttributes.ITALIC,
    width: "100%",
    height: 1,
    truncate: true
  })

  const bodyWrap = new BoxRenderable(renderer, {
    width: "100%",
    paddingLeft: 2,
    flexDirection: "column",
    overflow: "hidden",
    visible: open
  })

  const markdown = createPsionicThinkingMarkdownRenderable(renderer, thinkingSyntaxStyle, theme, {
    ...(options.idPrefix ? { id: `${options.idPrefix}-body` } : {}),
    content: currentContent,
    streaming: options.streaming ?? !finalized
  })

  bodyWrap.add(markdown)
  box.add(header)
  box.add(bodyWrap)

  const isAlive = (): boolean =>
    !disposed &&
    !renderer.isDestroyed &&
    !box.isDestroyed &&
    !header.isDestroyed &&
    !bodyWrap.isDestroyed &&
    !markdown.isDestroyed

  const ensureAlive = (): boolean => {
    if (isAlive()) return true
    dispose()
    return false
  }

  const resolveHeaderMaxWidth = (overrideWidth?: number): number | undefined => {
    if (overrideWidth !== undefined && Number.isFinite(overrideWidth) && overrideWidth > 0) {
      return Math.max(20, Math.floor(overrideWidth))
    }
    const rendererCols =
      typeof renderer.width === "number" && renderer.width > 0 ? Math.floor(renderer.width) : 0
    const measuredHeader =
      typeof header.width === "number" && header.width > 0 ? Math.floor(header.width) : 0
    if (measuredHeader > 0 && rendererCols > 0) {
      return Math.max(20, Math.min(measuredHeader, rendererCols - 4))
    }
    if (measuredHeader > 0) return Math.max(20, measuredHeader)
    if (rendererCols > 0) return Math.max(20, rendererCols - 4)
    return undefined
  }

  const syncHeader = (overrideWidth?: number): void => {
    if (!ensureAlive()) return
    header.content = formatThinkingHeaderLabel({
      finalized,
      open,
      elapsedMs,
      reasoningTokens,
      redacted,
      headers: currentHeaders,
      maxWidth: resolveHeaderMaxWidth(overrideWidth)
    })
  }

  const syncLiveTimer = (): void => {
    const shouldTick = isAlive() && !finalized && focused && liveTimerIntervalMs > 0
    if (shouldTick && liveTimer === undefined) {
      liveTimer = setInterval(() => {
        if (!ensureAlive() || finalized || !focused) {
          clearLiveTimer()
          return
        }
        elapsedMs = Math.max(0, clock() - startedAt)
        syncHeader()
        if (isAlive()) renderer.requestRender()
      }, liveTimerIntervalMs)
      liveTimer.unref?.()
    } else if (!shouldTick && liveTimer !== undefined) {
      clearLiveTimer()
    }
  }

  syncLiveTimer()

  const measureBodyHeight = (): number => {
    if (!ensureAlive()) return 0
    const measured = typeof bodyWrap.height === "number" && bodyWrap.height > 0 ? bodyWrap.height : 0
    if (measured > 0) return Math.min(MAX_ANIMATED_LINES, Math.round(measured))
    const termCols = Math.max(40, (renderer.width || 96) - 6)
    return estimateThinkingBodyLines(currentContent, termCols)
  }

  const runHeightFrames = (
    frames: ReadonlyArray<number>,
    onComplete: () => void
  ): void => {
    if (!ensureAlive()) return
    if (frames.length === 0 || animationFrameMs <= 0) {
      onComplete()
      if (isAlive()) renderer.requestRender()
      return
    }
    let idx = 0
    const step = (): void => {
      if (!ensureAlive()) return
      const nextHeight = frames[idx]
      idx += 1
      if (nextHeight !== undefined) {
        bodyWrap.maxHeight = nextHeight
        renderer.requestRender()
      }
      if (idx >= frames.length) {
        animTimer = undefined
        if (!ensureAlive()) return
        onComplete()
        if (isAlive()) renderer.requestRender()
        return
      }
      animTimer = setTimeout(step, animationFrameMs)
    }
    step()
  }

  const applyOpenState = (nextOpen: boolean, animate: boolean): void => {
    if (!ensureAlive()) return
    clearAnimTimer()
    if (nextOpen === open && bodyWrap.visible === nextOpen) {
      syncHeader()
      if (isAlive()) renderer.requestRender()
      return
    }
    if (!nextOpen) {
      const startHeight = measureBodyHeight()
      if (!animate || startHeight <= 1 || animationFrameMs <= 0) {
        if (!ensureAlive()) return
        open = false
        bodyWrap.maxHeight = undefined
        bodyWrap.visible = false
        syncHeader()
        if (isAlive()) renderer.requestRender()
        return
      }
      const frames = computeCollapseAnimationHeights(startHeight)
      runHeightFrames(frames, () => {
        if (!ensureAlive()) return
        open = false
        bodyWrap.maxHeight = undefined
        bodyWrap.visible = false
        syncHeader()
      })
      return
    }

    // Expanding open
    open = true
    syncHeader()
    if (!ensureAlive()) return
    bodyWrap.visible = true
    const targetHeight = estimateThinkingBodyLines(
      currentContent,
      Math.max(40, (renderer.width || 96) - 6)
    )
    if (!animate || targetHeight <= 1 || animationFrameMs <= 0) {
      bodyWrap.maxHeight = undefined
      if (isAlive()) renderer.requestRender()
      return
    }
    bodyWrap.maxHeight = 1
    renderer.requestRender()
    const frames = computeExpandAnimationHeights(targetHeight)
    runHeightFrames(frames, () => {
      if (!ensureAlive()) return
      bodyWrap.maxHeight = undefined
    })
  }

  const setOpen = (nextOpen: boolean, animate: boolean = true): void => {
    if (redacted || !ensureAlive()) return
    applyOpenState(nextOpen, animate)
  }

  const toggle = (): void => {
    if (redacted || !ensureAlive()) return
    setOpen(!open, true)
  }

  header.onMouseUp = (event) => {
    if (event && typeof event.button === "number" && event.button !== 0) return
    toggle()
  }

  const setReasoningTokens = (tokens: number | undefined): void => {
    if (!ensureAlive()) return
    explicitTokens = tokens !== undefined
    reasoningTokens = tokens
    syncHeader()
    if (isAlive()) renderer.requestRender()
  }

  const setFocused = (nextFocused: boolean): void => {
    if (!ensureAlive()) return
    focused = nextFocused
    syncLiveTimer()
  }

  const setContent = (nextMarkdown: string, nextTokens?: number): void => {
    if (!ensureAlive()) return
    if (redacted) {
      if (nextTokens !== undefined) {
        explicitTokens = true
        reasoningTokens = nextTokens
        syncHeader()
      }
      return
    }
    const cleanMarkdown = sanitizeThinkingDisplayContent(nextMarkdown)
    currentContent = cleanMarkdown
    markdown.content = cleanMarkdown
    const nextHeaders = extractThinkingHeaders(cleanMarkdown)
    const headersChanged = !headersEqual(currentHeaders, nextHeaders)
    if (headersChanged) {
      currentHeaders = nextHeaders
    }
    let shouldSyncHeader = headersChanged
    if (nextTokens !== undefined) {
      explicitTokens = true
      reasoningTokens = nextTokens
      shouldSyncHeader = true
    } else if (!explicitTokens && autoEstimateTokens) {
      reasoningTokens = estimateReasoningTokens(cleanMarkdown)
      shouldSyncHeader = true
    }
    if (shouldSyncHeader) {
      syncHeader()
    }
  }

  const finalize = (
    nextElapsedMs?: number,
    finalMarkdown?: string,
    nextReasoningTokens?: number
  ): void => {
    if (!ensureAlive() || finalized) return
    finalized = true
    clearLiveTimer()
    if (nextElapsedMs !== undefined) {
      elapsedMs = nextElapsedMs
    } else if (elapsedMs === undefined) {
      const measured = clock() - startedAt
      if (measured > 0) elapsedMs = measured
    }
    if (!redacted) {
      if (finalMarkdown !== undefined) {
        currentContent = sanitizeThinkingDisplayContent(finalMarkdown).trim()
        markdown.content = currentContent
      } else if (currentContent.length > 0) {
        currentContent = sanitizeThinkingDisplayContent(currentContent).trim()
        markdown.content = currentContent
      }
      currentHeaders = extractThinkingHeaders(currentContent)
    }
    if (nextReasoningTokens !== undefined) {
      explicitTokens = true
      reasoningTokens = nextReasoningTokens
    } else if (!explicitTokens && autoEstimateTokens && currentContent.length > 0) {
      reasoningTokens = estimateReasoningTokens(currentContent)
    }
    markdown.streaming = false
    syncHeader()
    if (isAlive()) renderer.requestRender()
  }

  const dispose = (): void => {
    disposed = true
    clearTimers()
  }

  return {
    box,
    header,
    bodyWrap,
    markdown,
    isOpen: () => open,
    isFinalized: () => finalized,
    isRedacted: () => redacted,
    getElapsedMs: () => elapsedMs,
    getReasoningTokens: () => reasoningTokens,
    getHeaders: () => currentHeaders,
    refreshHeader: (maxWidth?: number) => {
      syncHeader(maxWidth)
    },
    setContent,
    setReasoningTokens,
    setFocused,
    finalize,
    setOpen,
    toggle,
    dispose
  }
}

/**
 * Convenience factory for non-expandable `redacted_thinking` placeholders.
 */
export function createPsionicRedactedThinkingBlock(
  renderer: CliRenderer,
  thinkingSyntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens,
  options: Omit<ThinkingBlockOptions, "redacted" | "content" | "initialOpen"> = {}
): ThinkingBlockHandle {
  return createPsionicThinkingBlock(renderer, thinkingSyntaxStyle, theme, {
    ...options,
    redacted: true,
    initialOpen: false
  })
}
