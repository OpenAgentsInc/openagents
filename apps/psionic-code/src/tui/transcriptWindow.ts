/**
 * Layer 7 — Virtualized transcript windowing & adaptive stream flush coalescing
 * for Psionic Code's interactive TUI.
 *
 * Keeps an unbounded logical list of structured transcript items in memory while
 * mounting only a bounded viewport window + overscan inside the active scroll
 * container, evicting and destroying off-screen renderables and dynamically
 * remounting earlier items when the user scrolls upward.
 */

export type TranscriptItemKind =
  | "welcome"
  | "prompt"
  | "markdown"
  | "turn"
  | "tool"
  | "thinking"
  | "diff"
  | "notice"

export interface DestroyableRenderableLike {
  destroyRecursively?: (() => void) | undefined
  destroy?: (() => void) | undefined
}

export interface TranscriptItemSpec<TNode> {
  readonly id: string
  readonly kind: TranscriptItemKind
  /** Optional estimated rendered line count for scroll heuristics. */
  readonly estimatedLines?: number | undefined
  /** Materializes a fresh renderable node whenever this item enters the mounted window. */
  readonly createNode: () => TNode
  /** Optional already-created live node mounted immediately on `push`. */
  readonly initialNode?: TNode | undefined
  /** Optional hook invoked right before an item's mounted node is evicted or cleared. */
  readonly onUnmount?: ((node: TNode) => void) | undefined
  /** Pinned items (e.g. an actively streaming turn) are never evicted while pinned. */
  readonly pinned?: boolean | undefined
}

export interface TranscriptContainerAdapter<TNode> {
  readonly add: (node: TNode, index?: number) => void
  readonly remove: (node: TNode) => void
  readonly insertBefore?: ((node: TNode, anchor: TNode) => void) | undefined
  readonly destroyNode?: ((node: TNode) => void) | undefined
}

export interface TranscriptSpacerAdapter<TNode> {
  readonly createSpacer: (hiddenCount: number, direction: "top" | "bottom") => TNode
  readonly updateSpacer: (node: TNode, hiddenCount: number, direction: "top" | "bottom") => void
}

export interface TranscriptScrollViewportAdapter<TNode> {
  readonly getScrollTop: () => number
  readonly setScrollTop: (scrollTop: number) => void
  readonly getScrollHeight?: (() => number) | undefined
  /** Measure a mounted node's rendered row height (falls back to cached/estimated lines). */
  readonly measureNodeHeight?: ((node: TNode) => number | undefined) | undefined
  /** Optional exact vertical offset of a mounted node within scroll content (for anchor pinning). */
  readonly getAnchorOffsetY?: ((node: TNode) => number | undefined) | undefined
}

export interface VirtualizedTranscriptWindowOptions<TNode> {
  readonly container: TranscriptContainerAdapter<TNode>
  readonly spacer?: TranscriptSpacerAdapter<TNode> | undefined
  /** Optional viewport adapter for automatic `scrollTop` preservation on `loadEarlier()` & `remountVisible()`. */
  readonly scrollViewport?: TranscriptScrollViewportAdapter<TNode> | undefined
  /** Rendered line height of the top/bottom spacer bar (default: 1). */
  readonly spacerHeight?: number | undefined
  /** Maximum number of transcript item nodes mounted concurrently (default: 80). */
  readonly maxMountedItems?: number | undefined
  /** Extra items mounted per upward/downward window shift (default: 16). */
  readonly pageLoadStep?: number | undefined
  /** Scroll edge threshold / overscan in terminal rows (default: 8). */
  readonly overscan?: number | undefined
}

export interface TranscriptWindowStats {
  readonly totalItems: number
  readonly mountedCount: number
  readonly maxMountedItems: number
  readonly windowStart: number
  readonly windowEnd: number
  readonly hiddenAbove: number
  readonly hiddenBelow: number
  readonly evictedCount: number
  readonly remountedCount: number
  readonly peakMountedCount: number
  readonly hasTopSpacer: boolean
  readonly hasBottomSpacer: boolean
}

export interface TranscriptScrollPosition {
  readonly scrollTop: number
  readonly scrollHeight: number
  readonly viewportHeight: number
  readonly thresholdLines?: number | undefined
}

export interface TranscriptScrollResult {
  readonly loadedEarlier: number
  readonly loadedLater: number
  readonly scrollTopDelta?: number | undefined
  readonly adjustedScrollTop?: number | undefined
}

export interface LoadEarlierResult {
  readonly loaded: number
  readonly prependedLines: number
  readonly scrollTopDelta: number
  readonly adjustedScrollTop: number
}

export interface RemountVisibleOptions {
  /** Optional predicate restricting which mounted entries are remounted. */
  readonly filter?:
    | ((entry: {
        readonly id: string
        readonly kind: TranscriptItemKind
        readonly pinned: boolean
      }) => boolean)
    | undefined
  /** Whether pinned items (e.g. an actively streaming turn) should also be remounted (default: false). */
  readonly includePinned?: boolean | undefined
  /** Preserve `scrollTop` via the configured `scrollViewport` across remount (default: true). */
  readonly preserveScroll?: boolean | undefined
}

export interface RemountVisibleResult {
  readonly remounted: number
  readonly skippedPinned: number
  readonly preservedScrollTop?: number | undefined
}

export interface TranscriptScrollAdjustment {
  readonly direction: "earlier" | "later" | "remount"
  readonly scrollTopDelta: number
  readonly previousScrollTop?: number | undefined
  readonly adjustedScrollTop?: number | undefined
}

export const DEFAULT_MAX_MOUNTED_TRANSCRIPT_ITEMS = 80
export const DEFAULT_TRANSCRIPT_OVERSCAN = 8
export const DEFAULT_TRANSCRIPT_PAGE_LOAD_STEP = 16

export function formatEarlierItemsIndicator(hiddenCount: number): string {
  const noun = hiddenCount === 1 ? "item" : "items"
  return `↑ ${hiddenCount} earlier ${noun} (scroll up to load)`
}

export function formatLaterItemsIndicator(hiddenCount: number): string {
  const noun = hiddenCount === 1 ? "item" : "items"
  return `↓ ${hiddenCount} newer ${noun} (scroll down to load)`
}

interface InternalTranscriptEntry<TNode> {
  readonly id: string
  readonly kind: TranscriptItemKind
  estimatedLines: number
  measuredLines?: number | undefined
  createNode: () => TNode
  onUnmount?: ((node: TNode) => void) | undefined
  pinned: boolean
  node: TNode | undefined
  hasMountedOnce: boolean
}

function readIntrinsicNodeHeight<TNode>(node: TNode): number | undefined {
  if (typeof node !== "object" || node === null) return undefined
  const candidate = node as {
    readonly height?: unknown
    readonly measuredHeight?: unknown
    readonly estimatedLines?: unknown
  }
  if (
    typeof candidate.measuredHeight === "number" &&
    Number.isFinite(candidate.measuredHeight) &&
    candidate.measuredHeight > 0
  ) {
    return Math.ceil(candidate.measuredHeight)
  }
  if (
    typeof candidate.height === "number" &&
    Number.isFinite(candidate.height) &&
    candidate.height > 0
  ) {
    return Math.ceil(candidate.height)
  }
  if (
    typeof candidate.estimatedLines === "number" &&
    Number.isFinite(candidate.estimatedLines) &&
    candidate.estimatedLines > 0
  ) {
    return Math.ceil(candidate.estimatedLines)
  }
  return undefined
}

function defaultDestroyNode<TNode>(node: TNode): void {
  if (typeof node !== "object" || node === null) return
  const candidate = node as DestroyableRenderableLike
  if (typeof candidate.destroyRecursively === "function") {
    candidate.destroyRecursively()
  } else if (typeof candidate.destroy === "function") {
    candidate.destroy()
  }
}

/**
 * Bounded-viewport virtualized window over an unbounded logical transcript.
 *
 * Maintains the strict invariant:
 *   `0 <= mountedCount <= maxMountedItems` at every point in time,
 * while retaining every logical item so scrolling up remounts earlier turns
 * seamlessly and scrolling back down returns to the live tail.
 */
export class VirtualizedTranscriptWindow<TNode> {
  private readonly container: TranscriptContainerAdapter<TNode>
  private readonly spacer: TranscriptSpacerAdapter<TNode> | undefined
  private readonly scrollViewport: TranscriptScrollViewportAdapter<TNode> | undefined
  private readonly spacerHeight: number
  private readonly maxMountedItems: number
  private readonly pageLoadStep: number
  private readonly overscan: number

  private readonly items: Array<InternalTranscriptEntry<TNode>> = []
  private windowStart = 0
  private windowEnd = 0
  private topSpacer: TNode | undefined
  private bottomSpacer: TNode | undefined

  private evictedCount = 0
  private remountedCount = 0
  private peakMountedCount = 0
  private lastScrollAdjustment: TranscriptScrollAdjustment | undefined

  constructor(options: VirtualizedTranscriptWindowOptions<TNode>) {
    this.container = options.container
    this.spacer = options.spacer
    this.scrollViewport = options.scrollViewport
    this.spacerHeight = Math.max(0, Math.floor(options.spacerHeight ?? 1))
    this.maxMountedItems = Math.max(
      1,
      Math.floor(options.maxMountedItems ?? DEFAULT_MAX_MOUNTED_TRANSCRIPT_ITEMS)
    )
    const defaultStep = Math.max(
      1,
      Math.min(DEFAULT_TRANSCRIPT_PAGE_LOAD_STEP, Math.max(1, Math.floor(this.maxMountedItems / 2)))
    )
    this.pageLoadStep = Math.max(
      1,
      Math.min(this.maxMountedItems, Math.floor(options.pageLoadStep ?? defaultStep))
    )
    this.overscan = Math.max(0, Math.floor(options.overscan ?? DEFAULT_TRANSCRIPT_OVERSCAN))
  }

  getTotalCount(): number {
    return this.items.length
  }

  getMountedCount(): number {
    return Math.max(0, this.windowEnd - this.windowStart)
  }

  getHiddenAboveCount(): number {
    return this.windowStart
  }

  getHiddenBelowCount(): number {
    return Math.max(0, this.items.length - this.windowEnd)
  }

  isFollowingTail(): boolean {
    return this.windowEnd === this.items.length
  }

  getMountedIds(): ReadonlyArray<string> {
    const ids: Array<string> = []
    for (let i = this.windowStart; i < this.windowEnd; i += 1) {
      const entry = this.items[i]
      if (entry) ids.push(entry.id)
    }
    return ids
  }

  getAllIds(): ReadonlyArray<string> {
    return this.items.map((item) => item.id)
  }

  getMountedNode(id: string): TNode | undefined {
    for (let i = this.windowStart; i < this.windowEnd; i += 1) {
      const entry = this.items[i]
      if (entry && entry.id === id) return entry.node
    }
    return undefined
  }

  getStats(): TranscriptWindowStats {
    const mountedCount = this.getMountedCount()
    return {
      totalItems: this.items.length,
      mountedCount,
      maxMountedItems: this.maxMountedItems,
      windowStart: this.windowStart,
      windowEnd: this.windowEnd,
      hiddenAbove: this.getHiddenAboveCount(),
      hiddenBelow: this.getHiddenBelowCount(),
      evictedCount: this.evictedCount,
      remountedCount: this.remountedCount,
      peakMountedCount: this.peakMountedCount,
      hasTopSpacer: this.topSpacer !== undefined,
      hasBottomSpacer: this.bottomSpacer !== undefined
    }
  }

  private measureEntryLines(entry: InternalTranscriptEntry<TNode>, node?: TNode): number {
    const targetNode = node ?? entry.node
    if (targetNode !== undefined) {
      const adapterMeasured = this.scrollViewport?.measureNodeHeight?.(targetNode)
      if (
        typeof adapterMeasured === "number" &&
        Number.isFinite(adapterMeasured) &&
        adapterMeasured > 0
      ) {
        const rounded = Math.ceil(adapterMeasured)
        entry.measuredLines = rounded
        return rounded
      }
      const intrinsic = readIntrinsicNodeHeight(targetNode)
      if (intrinsic !== undefined) {
        entry.measuredLines = intrinsic
        return intrinsic
      }
    }
    return entry.measuredLines ?? entry.estimatedLines
  }

  /** Record a measured rendered row height for an entry (e.g. from Yoga layout). */
  recordMeasuredHeight(id: string, lines: number): boolean {
    if (!Number.isFinite(lines) || lines <= 0) return false
    const entry = this.items.find((item) => item.id === id)
    if (!entry) return false
    entry.measuredLines = Math.ceil(lines)
    return true
  }

  /** Invalidate cached measured heights (e.g. after a terminal column resize). */
  invalidateMeasuredHeights(): void {
    for (const entry of this.items) {
      entry.measuredLines = undefined
    }
  }

  getLastScrollAdjustment(): TranscriptScrollAdjustment | undefined {
    return this.lastScrollAdjustment
  }

  private destroyNode(node: TNode): void {
    if (this.container.destroyNode) {
      this.container.destroyNode(node)
    } else {
      defaultDestroyNode(node)
    }
  }

  /**
   * Capture height before evicting a mounted entry so future upward remounts
   * know the exact rendered height of previously seen items.
   */
  private unmountEntry(entry: InternalTranscriptEntry<TNode>, countEviction: boolean): void {
    const node = entry.node
    if (node === undefined) return
    this.measureEntryLines(entry, node)
    entry.node = undefined
    try {
      entry.onUnmount?.(node)
    } catch {
      // Never abort eviction on cleanup hook error
    }
    this.container.remove(node)
    this.destroyNode(node)
    if (countEviction) {
      this.evictedCount += 1
    }
  }

  private syncSpacers(): void {
    if (!this.spacer) return
    const hiddenAbove = this.getHiddenAboveCount()
    if (hiddenAbove > 0) {
      if (this.topSpacer === undefined) {
        const spacerNode = this.spacer.createSpacer(hiddenAbove, "top")
        this.topSpacer = spacerNode
        const firstMounted = this.items[this.windowStart]?.node
        if (this.container.insertBefore && firstMounted !== undefined) {
          this.container.insertBefore(spacerNode, firstMounted)
        } else {
          this.container.add(spacerNode, 0)
        }
      } else {
        this.spacer.updateSpacer(this.topSpacer, hiddenAbove, "top")
      }
    } else if (this.topSpacer !== undefined) {
      const old = this.topSpacer
      this.topSpacer = undefined
      this.container.remove(old)
      this.destroyNode(old)
    }

    const hiddenBelow = this.getHiddenBelowCount()
    if (hiddenBelow > 0) {
      if (this.bottomSpacer === undefined) {
        const spacerNode = this.spacer.createSpacer(hiddenBelow, "bottom")
        this.bottomSpacer = spacerNode
        this.container.add(spacerNode)
      } else {
        this.spacer.updateSpacer(this.bottomSpacer, hiddenBelow, "bottom")
      }
    } else if (this.bottomSpacer !== undefined) {
      const old = this.bottomSpacer
      this.bottomSpacer = undefined
      this.container.remove(old)
      this.destroyNode(old)
    }
  }

  private recordMountedPeak(): void {
    const mounted = this.getMountedCount()
    if (mounted > this.peakMountedCount) {
      this.peakMountedCount = mounted
    }
  }

  /**
   * Append a new transcript item to the logical history.
   * When following the live tail, mounts the item immediately and evicts the
   * oldest mounted item(s) if mounted count would exceed `maxMountedItems`.
   */
  push(spec: TranscriptItemSpec<TNode>): TNode | undefined {
    const wasFollowingTail = this.windowEnd === this.items.length
    const entry: InternalTranscriptEntry<TNode> = {
      id: spec.id,
      kind: spec.kind,
      estimatedLines: Math.max(1, spec.estimatedLines ?? 3),
      createNode: spec.createNode,
      onUnmount: spec.onUnmount,
      pinned: spec.pinned === true,
      node: undefined,
      hasMountedOnce: false
    }
    this.items.push(entry)

    if (!wasFollowingTail) {
      if (spec.initialNode !== undefined) {
        // User scrolled away from tail; dispose unused pre-created node so nothing leaks.
        this.destroyNode(spec.initialNode)
      }
      this.syncSpacers()
      return undefined
    }

    // Evict from the top BEFORE mounting so mounted count never exceeds maxMountedItems even transiently.
    while (this.windowEnd - this.windowStart >= this.maxMountedItems) {
      const oldest = this.items[this.windowStart]
      if (!oldest) break
      if (oldest.pinned) {
        // Unpin stale oldest item if the window is completely full so bounds always hold.
        oldest.pinned = false
      }
      this.unmountEntry(oldest, true)
      this.windowStart += 1
    }

    const node = spec.initialNode ?? entry.createNode()
    entry.node = node
    entry.hasMountedOnce = true
    this.measureEntryLines(entry, node)
    if (this.bottomSpacer !== undefined && this.container.insertBefore) {
      this.container.insertBefore(node, this.bottomSpacer)
    } else {
      this.container.add(node)
    }
    this.windowEnd = this.items.length
    this.recordMountedPeak()
    this.syncSpacers()
    return node
  }

  /**
   * Update a logical item's factory or pin state (for example, freezing a live
   * streaming turn into a replayable snapshot factory once the turn completes).
   */
  updateItem(
    id: string,
    patch: {
      readonly createNode?: (() => TNode) | undefined
      readonly onUnmount?: ((node: TNode) => void) | undefined
      readonly pinned?: boolean | undefined
      readonly estimatedLines?: number | undefined
    }
  ): boolean {
    const entry = this.items.find((item) => item.id === id)
    if (!entry) return false
    if (patch.createNode !== undefined) entry.createNode = patch.createNode
    if (patch.onUnmount !== undefined) entry.onUnmount = patch.onUnmount
    if (patch.pinned !== undefined) entry.pinned = patch.pinned
    if (patch.estimatedLines !== undefined) {
      entry.estimatedLines = Math.max(1, patch.estimatedLines)
    }
    return true
  }

  /**
   * Remove an item by ID (e.g. discarding an empty failed turn box).
   */
  removeById(id: string): boolean {
    const idx = this.items.findIndex((item) => item.id === id)
    if (idx < 0) return false
    const entry = this.items[idx]!
    if (idx >= this.windowStart && idx < this.windowEnd) {
      this.unmountEntry(entry, false)
      this.items.splice(idx, 1)
      this.windowEnd -= 1
    } else if (idx < this.windowStart) {
      this.items.splice(idx, 1)
      this.windowStart -= 1
      this.windowEnd -= 1
    } else {
      this.items.splice(idx, 1)
    }
    this.syncSpacers()
    return true
  }

  /**
   * Remount up to `step` earlier items above the current viewport window,
   * evicting from the bottom of the mounted window to preserve `maxMountedItems`,
   * and preserving `scrollTop` so prepending earlier content never jumps the viewport.
   */
  loadEarlier(step: number = this.pageLoadStep): number {
    return this.loadEarlierWithScrollAdjustment(step).loaded
  }

  /**
   * Like `loadEarlier()`, returning detailed prepended line count and the
   * exact `scrollTop` adjustment needed to keep the previously visible anchor
   * pinned at the same viewport offset. Automatically updates `scrollViewport`
   * when configured.
   */
  loadEarlierWithScrollAdjustment(
    step: number = this.pageLoadStep,
    currentScrollTop?: number
  ): LoadEarlierResult {
    const baseScrollTop = Math.max(
      0,
      currentScrollTop ?? this.scrollViewport?.getScrollTop() ?? 0
    )
    if (this.windowStart <= 0) {
      return {
        loaded: 0,
        prependedLines: 0,
        scrollTopDelta: 0,
        adjustedScrollTop: baseScrollTop
      }
    }
    const requested = Math.max(1, Math.min(Math.floor(step), this.windowStart, this.maxMountedItems))
    let nextStart = this.windowStart - requested

    const anchorNode = this.items[this.windowStart]?.node
    const beforeAnchorY =
      anchorNode !== undefined ? this.scrollViewport?.getAnchorOffsetY?.(anchorNode) : undefined
    const hadTopSpacer = this.topSpacer !== undefined

    // Evict from bottom first so mounted count never exceeds maxMountedItems.
    // Note: bottom evictions occur below the viewport and do NOT shift the anchor's scrollTop.
    while (this.windowEnd - nextStart > this.maxMountedItems && this.windowEnd > this.windowStart) {
      const bottomEntry = this.items[this.windowEnd - 1]
      if (!bottomEntry || bottomEntry.pinned) break
      this.unmountEntry(bottomEntry, true)
      this.windowEnd -= 1
    }

    // Enforce strict bound even if a pinned live turn sits at the bottom.
    const minAllowedStart = Math.max(0, this.windowEnd - this.maxMountedItems)
    if (nextStart < minAllowedStart) {
      nextStart = minAllowedStart
    }
    const loadCount = this.windowStart - nextStart
    if (loadCount <= 0) {
      return {
        loaded: 0,
        prependedLines: 0,
        scrollTopDelta: 0,
        adjustedScrollTop: baseScrollTop
      }
    }

    const baseInsertIndex = this.topSpacer !== undefined ? 1 : 0
    let prependedLines = 0

    for (let i = nextStart; i < this.windowStart; i += 1) {
      const entry = this.items[i]!
      const node = entry.createNode()
      entry.node = node
      if (entry.hasMountedOnce) {
        this.remountedCount += 1
      }
      entry.hasMountedOnce = true
      if (anchorNode !== undefined && this.container.insertBefore) {
        this.container.insertBefore(node, anchorNode)
      } else {
        this.container.add(node, baseInsertIndex + (i - nextStart))
      }
      prependedLines += this.measureEntryLines(entry, node)
    }

    this.windowStart = nextStart
    this.recordMountedPeak()
    this.syncSpacers()

    const hasTopSpacerAfter = this.topSpacer !== undefined
    const spacerRemovedLines =
      hadTopSpacer && !hasTopSpacerAfter ? this.spacerHeight : 0

    const afterAnchorY =
      anchorNode !== undefined ? this.scrollViewport?.getAnchorOffsetY?.(anchorNode) : undefined
    const scrollTopDelta =
      beforeAnchorY !== undefined &&
      afterAnchorY !== undefined &&
      Number.isFinite(afterAnchorY - beforeAnchorY)
        ? Math.round(afterAnchorY - beforeAnchorY)
        : Math.max(0, prependedLines - spacerRemovedLines)

    const adjustedScrollTop = Math.max(0, baseScrollTop + scrollTopDelta)
    if (this.scrollViewport && scrollTopDelta !== 0) {
      this.scrollViewport.setScrollTop(adjustedScrollTop)
    }
    this.lastScrollAdjustment = {
      direction: "earlier",
      scrollTopDelta,
      previousScrollTop: baseScrollTop,
      adjustedScrollTop
    }

    return {
      loaded: loadCount,
      prependedLines,
      scrollTopDelta,
      adjustedScrollTop
    }
  }

  /**
   * Remount currently visible mounted items in place (e.g. for true `Ctrl+O`
   * verbose transcript toggles or live theme repaints) without breaking node
   * ordering, exceeding `maxMountedItems`, or losing the user's scroll position.
   */
  remountVisible(options: RemountVisibleOptions = {}): RemountVisibleResult {
    const preserveScroll = options.preserveScroll !== false
    const includePinned = options.includePinned === true
    const savedScrollTop =
      preserveScroll && this.scrollViewport ? this.scrollViewport.getScrollTop() : undefined

    let remounted = 0
    let skippedPinned = 0

    for (let i = this.windowStart; i < this.windowEnd; i += 1) {
      const entry = this.items[i]
      if (!entry || entry.node === undefined) continue
      if (entry.pinned && !includePinned) {
        skippedPinned += 1
        continue
      }
      if (
        options.filter &&
        !options.filter({ id: entry.id, kind: entry.kind, pinned: entry.pinned })
      ) {
        continue
      }

      const oldNode = entry.node
      // Capture next mounted sibling (or bottom spacer) BEFORE removing oldNode
      // so removal happens before insertion and `mountedCount <= maxMountedItems`
      // strictly holds even transiently.
      const nextSibling =
        i + 1 < this.windowEnd ? this.items[i + 1]?.node : this.bottomSpacer
      const containerIndex = (this.topSpacer !== undefined ? 1 : 0) + (i - this.windowStart)

      entry.node = undefined
      try {
        entry.onUnmount?.(oldNode)
      } catch {
        // Never abort remount on cleanup hook error
      }
      this.container.remove(oldNode)
      this.destroyNode(oldNode)

      const newNode = entry.createNode()
      entry.node = newNode
      entry.hasMountedOnce = true
      if (nextSibling !== undefined && this.container.insertBefore) {
        this.container.insertBefore(newNode, nextSibling)
      } else {
        this.container.add(newNode, containerIndex)
      }
      this.measureEntryLines(entry, newNode)
      this.remountedCount += 1
      remounted += 1
    }

    if (preserveScroll && this.scrollViewport && savedScrollTop !== undefined) {
      this.scrollViewport.setScrollTop(savedScrollTop)
      this.lastScrollAdjustment = {
        direction: "remount",
        scrollTopDelta: 0,
        previousScrollTop: savedScrollTop,
        adjustedScrollTop: savedScrollTop
      }
    }

    return {
      remounted,
      skippedPinned,
      ...(savedScrollTop !== undefined ? { preservedScrollTop: savedScrollTop } : {})
    }
  }

  /**
   * Remount up to `step` newer items below the current viewport window,
   * evicting from the top of the mounted window to preserve `maxMountedItems`.
   */
  loadLater(step: number = this.pageLoadStep): number {
    const hiddenBelow = this.getHiddenBelowCount()
    if (hiddenBelow <= 0) return 0
    const requested = Math.max(1, Math.min(Math.floor(step), hiddenBelow, this.maxMountedItems))
    const nextEnd = this.windowEnd + requested

    const hadTopSpacer = this.topSpacer !== undefined
    let evictedTopLines = 0
    while (nextEnd - this.windowStart > this.maxMountedItems && this.windowStart < this.windowEnd) {
      const topEntry = this.items[this.windowStart]
      if (!topEntry) break
      if (topEntry.pinned) topEntry.pinned = false
      evictedTopLines += this.measureEntryLines(topEntry)
      this.unmountEntry(topEntry, true)
      this.windowStart += 1
    }

    const oldEnd = this.windowEnd
    for (let i = oldEnd; i < nextEnd; i += 1) {
      const entry = this.items[i]!
      const node = entry.createNode()
      entry.node = node
      if (entry.hasMountedOnce) {
        this.remountedCount += 1
      }
      entry.hasMountedOnce = true
      if (this.bottomSpacer !== undefined && this.container.insertBefore) {
        this.container.insertBefore(node, this.bottomSpacer)
      } else {
        this.container.add(node)
      }
      this.measureEntryLines(entry, node)
    }

    this.windowEnd = nextEnd
    this.recordMountedPeak()
    this.syncSpacers()

    if (evictedTopLines > 0 && this.scrollViewport) {
      const spacerAddedLines = !hadTopSpacer && this.topSpacer !== undefined ? this.spacerHeight : 0
      const prevTop = this.scrollViewport.getScrollTop()
      const delta = -(evictedTopLines - spacerAddedLines)
      const adjusted = Math.max(0, prevTop + delta)
      this.scrollViewport.setScrollTop(adjusted)
      this.lastScrollAdjustment = {
        direction: "later",
        scrollTopDelta: delta,
        previousScrollTop: prevTop,
        adjustedScrollTop: adjusted
      }
    }
    return nextEnd - oldEnd
  }

  /**
   * Snap the mounted window back to the newest `maxMountedItems` items (tail).
   */
  jumpToBottom(): number {
    const targetEnd = this.items.length
    const targetStart = Math.max(0, targetEnd - this.maxMountedItems)
    if (this.windowStart === targetStart && this.windowEnd === targetEnd) {
      this.syncSpacers()
      return 0
    }

    let mountedNew = 0
    if (targetStart >= this.windowEnd || targetEnd <= this.windowStart) {
      // Disjoint windows: unmount old slice completely first.
      for (let i = this.windowStart; i < this.windowEnd; i += 1) {
        const entry = this.items[i]
        if (entry) this.unmountEntry(entry, true)
      }
      this.windowStart = targetStart
      this.windowEnd = targetStart
      for (let i = targetStart; i < targetEnd; i += 1) {
        const entry = this.items[i]!
        const node = entry.createNode()
        entry.node = node
        if (entry.hasMountedOnce) this.remountedCount += 1
        entry.hasMountedOnce = true
        if (this.bottomSpacer !== undefined && this.container.insertBefore) {
          this.container.insertBefore(node, this.bottomSpacer)
        } else {
          this.container.add(node)
        }
        mountedNew += 1
      }
      this.windowEnd = targetEnd
    } else {
      // Overlapping windows: evict above targetStart, then mount tail gap.
      while (this.windowStart < targetStart) {
        const entry = this.items[this.windowStart]
        if (entry) this.unmountEntry(entry, true)
        this.windowStart += 1
      }
      for (let i = this.windowEnd; i < targetEnd; i += 1) {
        const entry = this.items[i]!
        const node = entry.createNode()
        entry.node = node
        if (entry.hasMountedOnce) this.remountedCount += 1
        entry.hasMountedOnce = true
        if (this.bottomSpacer !== undefined && this.container.insertBefore) {
          this.container.insertBefore(node, this.bottomSpacer)
        } else {
          this.container.add(node)
        }
        mountedNew += 1
      }
      this.windowEnd = targetEnd
    }

    this.recordMountedPeak()
    this.syncSpacers()
    return mountedNew
  }

  /**
   * React to scroll viewport changes and dynamically load earlier/later slices
   * when approaching the top or bottom boundary.
   */
  onScrollPosition(pos: TranscriptScrollPosition): TranscriptScrollResult {
    const threshold = Math.max(1, pos.thresholdLines ?? Math.max(2, this.overscan))
    if (pos.scrollTop <= threshold && this.windowStart > 0) {
      const result = this.loadEarlierWithScrollAdjustment(this.pageLoadStep, pos.scrollTop)
      return {
        loadedEarlier: result.loaded,
        loadedLater: 0,
        scrollTopDelta: result.scrollTopDelta,
        adjustedScrollTop: result.adjustedScrollTop
      }
    }
    const distanceFromBottom = pos.scrollHeight - (pos.scrollTop + pos.viewportHeight)
    if (distanceFromBottom <= threshold && this.windowEnd < this.items.length) {
      const loadedLater = this.loadLater()
      const adj =
        this.lastScrollAdjustment?.direction === "later" ? this.lastScrollAdjustment : undefined
      return {
        loadedEarlier: 0,
        loadedLater,
        ...(adj !== undefined
          ? {
              scrollTopDelta: adj.scrollTopDelta,
              adjustedScrollTop: adj.adjustedScrollTop
            }
          : {})
      }
    }
    return { loadedEarlier: 0, loadedLater: 0 }
  }

  /**
   * Unmount and destroy all mounted nodes and spacers, clearing logical history.
   */
  clear(): void {
    for (let i = this.windowStart; i < this.windowEnd; i += 1) {
      const entry = this.items[i]
      if (entry) this.unmountEntry(entry, false)
    }
    if (this.topSpacer !== undefined) {
      const old = this.topSpacer
      this.topSpacer = undefined
      this.container.remove(old)
      this.destroyNode(old)
    }
    if (this.bottomSpacer !== undefined) {
      const old = this.bottomSpacer
      this.bottomSpacer = undefined
      this.container.remove(old)
      this.destroyNode(old)
    }
    this.items.length = 0
    this.windowStart = 0
    this.windowEnd = 0
  }
}

export interface AdaptiveFlushSchedulerOptions {
  /** Callback invoked when buffered stream deltas should be painted. */
  readonly onFlush: () => void
  /** Base flush cadence under normal focused streaming (default: 32ms). */
  readonly baseIntervalMs?: number | undefined
  /** Coalesced cadence under burst token output (default: 80ms). */
  readonly burstIntervalMs?: number | undefined
  /** Maximum cadence under heavy sustained burst output (default: 120ms). */
  readonly heavyBurstIntervalMs?: number | undefined
  /** Coalesced cadence while the terminal window is blurred/unfocused (default: 120ms). */
  readonly blurredIntervalMs?: number | undefined
  /** Rolling window duration for burst detection (default: 500ms). */
  readonly burstWindowMs?: number | undefined
  /** Characters within `burstWindowMs` triggering `burstIntervalMs` (default: 1200). */
  readonly burstCharsThreshold?: number | undefined
  /** Characters within `burstWindowMs` triggering `heavyBurstIntervalMs` (default: 4000). */
  readonly heavyBurstCharsThreshold?: number | undefined
  /** Chunk events within `burstWindowMs` triggering `burstIntervalMs` (default: 24). */
  readonly burstEventsThreshold?: number | undefined
  /** Optional clock override for deterministic tests. */
  readonly now?: (() => number) | undefined
  /** Optional timer scheduler overrides for deterministic tests. */
  readonly setTimer?: ((fn: () => void, ms: number) => unknown) | undefined
  readonly clearTimer?: ((handle: unknown) => void) | undefined
}

export interface AdaptiveFlushStats {
  readonly flushCount: number
  readonly chunkCount: number
  readonly effectiveIntervalMs: number
  readonly focused: boolean
}

/**
 * Adaptive stream flush coalescer.
 *
 * Keeps interactive latency crisp (`32ms`) during normal streaming and
 * automatically backs off (`80ms` -> `120ms`) during high-throughput bursts
 * or when the terminal window loses focus so streaming never pegs CPU.
 */
export class AdaptiveFlushScheduler {
  private readonly onFlush: () => void
  private readonly baseIntervalMs: number
  private readonly burstIntervalMs: number
  private readonly heavyBurstIntervalMs: number
  private readonly blurredIntervalMs: number
  private readonly burstWindowMs: number
  private readonly burstCharsThreshold: number
  private readonly heavyBurstCharsThreshold: number
  private readonly burstEventsThreshold: number
  private readonly nowFn: () => number
  private readonly setTimerFn: (fn: () => void, ms: number) => unknown
  private readonly clearTimerFn: (handle: unknown) => void

  private readonly samples: Array<{ readonly at: number; readonly chars: number }> = []
  private focused = true
  private dirty = false
  private lastFlushAt = 0
  private pendingTimer: unknown
  private flushCount = 0
  private chunkCount = 0

  constructor(options: AdaptiveFlushSchedulerOptions) {
    this.onFlush = options.onFlush
    this.baseIntervalMs = Math.max(8, options.baseIntervalMs ?? 32)
    this.burstIntervalMs = Math.max(this.baseIntervalMs, options.burstIntervalMs ?? 80)
    this.heavyBurstIntervalMs = Math.max(
      this.burstIntervalMs,
      options.heavyBurstIntervalMs ?? 120
    )
    this.blurredIntervalMs = Math.max(this.burstIntervalMs, options.blurredIntervalMs ?? 120)
    this.burstWindowMs = Math.max(100, options.burstWindowMs ?? 500)
    this.burstCharsThreshold = Math.max(100, options.burstCharsThreshold ?? 1_200)
    this.heavyBurstCharsThreshold = Math.max(
      this.burstCharsThreshold,
      options.heavyBurstCharsThreshold ?? 4_000
    )
    this.burstEventsThreshold = Math.max(4, options.burstEventsThreshold ?? 24)
    this.nowFn = options.now ?? (() => Date.now())
    this.setTimerFn = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimerFn =
      options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  }

  setTerminalFocused(focused: boolean): void {
    this.focused = focused
  }

  isTerminalFocused(): boolean {
    return this.focused
  }

  private pruneSamples(now: number): void {
    const cutoff = now - this.burstWindowMs
    while (this.samples.length > 0 && this.samples[0]!.at < cutoff) {
      this.samples.shift()
    }
  }

  getEffectiveIntervalMs(now: number = this.nowFn()): number {
    this.pruneSamples(now)
    if (!this.focused) {
      return this.blurredIntervalMs
    }
    let totalChars = 0
    for (const s of this.samples) {
      totalChars += s.chars
    }
    const events = this.samples.length
    if (totalChars >= this.heavyBurstCharsThreshold || events >= this.burstEventsThreshold * 2) {
      return this.heavyBurstIntervalMs
    }
    if (totalChars >= this.burstCharsThreshold || events >= this.burstEventsThreshold) {
      return this.burstIntervalMs
    }
    return this.baseIntervalMs
  }

  notifyChunk(chars: number, immediate: boolean = false): void {
    const now = this.nowFn()
    this.chunkCount += 1
    this.samples.push({ at: now, chars: Math.max(0, chars) })
    this.dirty = true

    const intervalMs = this.getEffectiveIntervalMs(now)
    const elapsed = this.lastFlushAt === 0 ? intervalMs : now - this.lastFlushAt
    if (immediate || elapsed >= intervalMs) {
      this.flushNow()
      return
    }
    if (this.pendingTimer === undefined) {
      const waitMs = Math.max(1, intervalMs - elapsed)
      this.pendingTimer = this.setTimerFn(() => {
        this.pendingTimer = undefined
        this.flushNow()
      }, waitMs)
    }
  }

  flushNow(): void {
    if (this.pendingTimer !== undefined) {
      this.clearTimerFn(this.pendingTimer)
      this.pendingTimer = undefined
    }
    if (!this.dirty) return
    this.dirty = false
    this.lastFlushAt = this.nowFn()
    this.flushCount += 1
    this.onFlush()
  }

  cancel(): void {
    if (this.pendingTimer !== undefined) {
      this.clearTimerFn(this.pendingTimer)
      this.pendingTimer = undefined
    }
    this.dirty = false
  }

  dispose(): void {
    this.cancel()
    this.samples.length = 0
  }

  getStats(): AdaptiveFlushStats {
    return {
      flushCount: this.flushCount,
      chunkCount: this.chunkCount,
      effectiveIntervalMs: this.getEffectiveIntervalMs(),
      focused: this.focused
    }
  }
}
