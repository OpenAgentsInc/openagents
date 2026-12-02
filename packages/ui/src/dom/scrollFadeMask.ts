/**
 * Scrollable overflow edge detection for fade masks.
 * Stamps `data-scroll-fade-{top,bottom,left,right}` attributes onto a scroll container
 * whenever content extends past the respective viewport edge.
 */

export interface ScrollFadeEdges {
  readonly top: boolean
  readonly bottom: boolean
  readonly left: boolean
  readonly right: boolean
}

export interface ScrollMetrics {
  readonly scrollTop: number
  readonly scrollHeight: number
  readonly clientHeight: number
  readonly scrollLeft: number
  readonly scrollWidth: number
  readonly clientWidth: number
}

export function computeScrollFadeEdges(metrics: ScrollMetrics, thresholdPx = 2): ScrollFadeEdges {
  const maxY = Math.max(0, metrics.scrollHeight - metrics.clientHeight)
  const maxX = Math.max(0, metrics.scrollWidth - metrics.clientWidth)
  return {
    top: metrics.scrollTop > thresholdPx,
    bottom: maxY - metrics.scrollTop > thresholdPx,
    left: metrics.scrollLeft > thresholdPx,
    right: maxX - metrics.scrollLeft > thresholdPx
  }
}

export function attachScrollFadeMask(element: HTMLElement, thresholdPx = 2): () => void {
  const update = () => {
    const edges = computeScrollFadeEdges(
      {
        scrollTop: element.scrollTop,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        scrollLeft: element.scrollLeft,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth
      },
      thresholdPx
    )
    element.toggleAttribute("data-scroll-fade-top", edges.top)
    element.toggleAttribute("data-scroll-fade-bottom", edges.bottom)
    element.toggleAttribute("data-scroll-fade-left", edges.left)
    element.toggleAttribute("data-scroll-fade-right", edges.right)
  }

  update()
  element.addEventListener("scroll", update, { passive: true })
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null
  ro?.observe(element)

  return () => {
    element.removeEventListener("scroll", update)
    ro?.disconnect()
  }
}
