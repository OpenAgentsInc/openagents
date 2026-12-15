/**
 * Layer 7 — Markdown-highlighted, animated-collapse Thinking Trace block for Psionic Code TUI.
 *
 * Matches OpenAgents Web/Desktop (`packages/ui/src/ai/Reasoning.ts`):
 * - Renders thinking traces through `MarkdownRenderable` with muted Darklit v2 syntax
 *   highlighting (inline code pills, bold/italic, headings, lists, tables, fenced code cards).
 * - Streams expanded (`∴ Thinking… ▾`) while reasoning tokens arrive.
 * - After thinking finishes (`finalize()`), holds open for 2 seconds (`THINKING_AUTO_COLLAPSE_DELAY_MS`)
 *   so the user can read the final thought, then smoothly animates `maxHeight` closed down to `0`
 *   and switches to the compact single-line disclosure (`∴ Thought for 1.9s ▸`).
 * - Historical/resumed thinking blocks mount collapsed by default (`initialOpen: false`).
 * - Clicking the header row (or pressing `Ctrl+O`) cancels auto-collapse and smoothly animates
 *   the block open or closed.
 */
import {
  BoxRenderable,
  MarkdownRenderable,
  TextAttributes,
  TextRenderable,
  type CliRenderer,
  type SyntaxStyle
} from "@opentui/core"
import { PSIONIC_GLYPHS } from "./layout.ts"
import { createPsionicThinkingMarkdownRenderable } from "./markdown.ts"
import { formatElapsedSeconds } from "./metrics.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export const THINKING_AUTO_COLLAPSE_DELAY_MS = 2_000
export const THINKING_ANIMATION_FRAME_MS = 38
export const THINKING_ANIMATION_STEPS = 6
const MAX_ANIMATED_LINES = 24

export const THINKING_CHEVRON_OPEN = "▾"
export const THINKING_CHEVRON_CLOSED = "▸"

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

export function formatThinkingHeaderLabel(options: {
  readonly finalized: boolean
  readonly open: boolean
  readonly elapsedMs?: number | undefined
}): string {
  const chevron = options.open ? THINKING_CHEVRON_OPEN : THINKING_CHEVRON_CLOSED
  if (!options.finalized) {
    return `${PSIONIC_GLYPHS.thinking} Thinking… ${chevron}`
  }
  if (options.elapsedMs !== undefined && options.elapsedMs > 0) {
    return `${PSIONIC_GLYPHS.thinking} Thought for ${formatElapsedSeconds(options.elapsedMs)} ${chevron}`
  }
  return `${PSIONIC_GLYPHS.thinking} Thought ${chevron}`
}

export interface ThinkingBlockOptions {
  readonly idPrefix?: string | undefined
  readonly content?: string | undefined
  readonly streaming?: boolean | undefined
  readonly finalized?: boolean | undefined
  readonly elapsedMs?: number | undefined
  readonly initialOpen?: boolean | undefined
  readonly marginTop?: number | undefined
  readonly autoCollapseDelayMs?: number | undefined
  readonly animationFrameMs?: number | undefined
}

export interface ThinkingBlockHandle {
  readonly box: BoxRenderable
  readonly header: TextRenderable
  readonly bodyWrap: BoxRenderable
  readonly markdown: MarkdownRenderable
  readonly isOpen: () => boolean
  readonly isFinalized: () => boolean
  readonly setContent: (markdown: string) => void
  readonly finalize: (elapsedMs?: number, finalMarkdown?: string) => void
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
  const autoCollapseDelayMs = options.autoCollapseDelayMs ?? THINKING_AUTO_COLLAPSE_DELAY_MS
  const animationFrameMs = options.animationFrameMs ?? THINKING_ANIMATION_FRAME_MS

  let finalized = options.finalized ?? options.streaming === false
  let elapsedMs = options.elapsedMs
  let open = options.initialOpen ?? !finalized
  let userToggled = false
  let disposed = false
  let currentContent = options.content ?? ""

  let holdTimer: ReturnType<typeof setTimeout> | undefined
  let animTimer: ReturnType<typeof setTimeout> | undefined

  const clearTimers = (): void => {
    if (holdTimer !== undefined) {
      clearTimeout(holdTimer)
      holdTimer = undefined
    }
    if (animTimer !== undefined) {
      clearTimeout(animTimer)
      animTimer = undefined
    }
  }

  const box = new BoxRenderable(renderer, {
    ...(options.idPrefix ? { id: options.idPrefix } : {}),
    ...(options.marginTop !== undefined ? { marginTop: options.marginTop } : {}),
    width: "100%",
    flexDirection: "column",
    paddingLeft: 1,
    paddingRight: 1
  })

  const header = new TextRenderable(renderer, {
    ...(options.idPrefix ? { id: `${options.idPrefix}-header` } : {}),
    content: formatThinkingHeaderLabel({ finalized, open, elapsedMs }),
    fg: theme.text.muted,
    attributes: TextAttributes.ITALIC,
    width: "100%",
    height: 1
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

  const syncHeader = (): void => {
    header.content = formatThinkingHeaderLabel({ finalized, open, elapsedMs })
  }

  const measureBodyHeight = (): number => {
    const measured = typeof bodyWrap.height === "number" && bodyWrap.height > 0 ? bodyWrap.height : 0
    if (measured > 0) return Math.min(MAX_ANIMATED_LINES, Math.round(measured))
    const termCols = Math.max(40, (renderer.width || 96) - 6)
    return estimateThinkingBodyLines(currentContent, termCols)
  }

  const runHeightFrames = (
    frames: ReadonlyArray<number>,
    onComplete: () => void
  ): void => {
    if (disposed) return
    if (frames.length === 0 || animationFrameMs <= 0) {
      onComplete()
      renderer.requestRender()
      return
    }
    let idx = 0
    const step = (): void => {
      if (disposed) return
      const nextHeight = frames[idx]
      idx += 1
      if (nextHeight !== undefined) {
        bodyWrap.maxHeight = nextHeight
        renderer.requestRender()
      }
      if (idx >= frames.length) {
        animTimer = undefined
        onComplete()
        renderer.requestRender()
        return
      }
      animTimer = setTimeout(step, animationFrameMs)
    }
    step()
  }

  const applyOpenState = (nextOpen: boolean, animate: boolean): void => {
    if (disposed) return
    clearTimers()
    if (nextOpen === open && bodyWrap.visible === nextOpen) {
      syncHeader()
      renderer.requestRender()
      return
    }
    if (!nextOpen) {
      const startHeight = measureBodyHeight()
      if (!animate || startHeight <= 1 || animationFrameMs <= 0) {
        open = false
        bodyWrap.maxHeight = undefined
        bodyWrap.visible = false
        syncHeader()
        renderer.requestRender()
        return
      }
      const frames = computeCollapseAnimationHeights(startHeight)
      runHeightFrames(frames, () => {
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
    bodyWrap.visible = true
    const targetHeight = estimateThinkingBodyLines(
      currentContent,
      Math.max(40, (renderer.width || 96) - 6)
    )
    if (!animate || targetHeight <= 1 || animationFrameMs <= 0) {
      bodyWrap.maxHeight = undefined
      renderer.requestRender()
      return
    }
    bodyWrap.maxHeight = 1
    renderer.requestRender()
    const frames = computeExpandAnimationHeights(targetHeight)
    runHeightFrames(frames, () => {
      bodyWrap.maxHeight = undefined
    })
  }

  const setOpen = (nextOpen: boolean, animate: boolean = true): void => {
    userToggled = true
    applyOpenState(nextOpen, animate)
  }

  const toggle = (): void => {
    setOpen(!open, true)
  }

  header.onMouseUp = () => {
    toggle()
  }

  const setContent = (nextMarkdown: string): void => {
    currentContent = nextMarkdown
    markdown.content = nextMarkdown
  }

  const finalize = (nextElapsedMs?: number, finalMarkdown?: string): void => {
    if (disposed || finalized) return
    finalized = true
    if (nextElapsedMs !== undefined) {
      elapsedMs = nextElapsedMs
    }
    if (finalMarkdown !== undefined) {
      currentContent = finalMarkdown.trim()
      markdown.content = currentContent
    } else if (currentContent.length > 0) {
      currentContent = currentContent.trim()
      markdown.content = currentContent
    }
    markdown.streaming = false
    syncHeader()
    renderer.requestRender()

    if (userToggled || !open) return
    clearTimers()
    if (autoCollapseDelayMs <= 0) {
      applyOpenState(false, animationFrameMs > 0)
      return
    }
    holdTimer = setTimeout(() => {
      holdTimer = undefined
      if (disposed || userToggled || !open) return
      applyOpenState(false, true)
    }, autoCollapseDelayMs)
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
    setContent,
    finalize,
    setOpen,
    toggle,
    dispose
  }
}
