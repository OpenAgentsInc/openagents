/**
 * Full-screen image viewer lightbox with cursor-anchored zoom, click-and-drag
 * panning, touch pinch-to-zoom, 1:1 native pixel view, and gallery navigation.
 *
 * Framework-free DOM overlay so ProseMirror node views, static renders and
 * effect/ui components all share the exact same viewer.
 */

export interface ImageLightboxItem {
  readonly src: string
  readonly alt?: string | undefined
  readonly caption?: string | undefined
}

export interface ImageLightboxOptions {
  readonly items: ReadonlyArray<ImageLightboxItem>
  readonly initialIndex?: number | undefined
  readonly onClose?: (() => void) | undefined
}

export interface ImageLightboxState {
  readonly index: number
  readonly scale: number
  readonly x: number
  readonly y: number
}

export interface ImageLightboxHandle {
  readonly close: () => void
  readonly setScale: (scale: number) => void
  readonly zoomToActualSize: () => void
  readonly goTo: (index: number) => void
  readonly getState: () => ImageLightboxState
}

const MIN_SCALE = 0.5
const MAX_SCALE = 8
const CLICK_ZOOM_SCALE = 2.5
const STEP_ZOOM_FACTOR = 1.35
const DRAG_THRESHOLD_PX = 5
const STAGE_PAD_X = 48
const STAGE_PAD_TOP = 48
const STAGE_PAD_BOTTOM = 96

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

const svgIcon = (paths: ReadonlyArray<string>, size = 16): SVGSVGElement => {
  const ns = "http://www.w3.org/2000/svg"
  const svg = document.createElementNS(ns, "svg")
  svg.setAttribute("viewBox", "0 0 24 24")
  svg.setAttribute("width", String(size))
  svg.setAttribute("height", String(size))
  svg.setAttribute("fill", "none")
  svg.setAttribute("stroke", "currentColor")
  svg.setAttribute("stroke-width", "1.75")
  svg.setAttribute("stroke-linecap", "round")
  svg.setAttribute("stroke-linejoin", "round")
  svg.setAttribute("aria-hidden", "true")
  for (const d of paths) {
    const path = document.createElementNS(ns, "path")
    path.setAttribute("d", d)
    svg.appendChild(path)
  }
  return svg
}

let activeHandle: ImageLightboxHandle | null = null

/** Opens the full-screen zoom/pan lightbox for one or more images. */
export const openImageLightbox = (options: ImageLightboxOptions): ImageLightboxHandle => {
  activeHandle?.close()

  const items = options.items.filter((item) => item.src.trim().length > 0)
  if (items.length === 0 || typeof document === "undefined") {
    return {
      close: () => {},
      setScale: () => {},
      zoomToActualSize: () => {},
      goTo: () => {},
      getState: () => ({ index: 0, scale: 1, x: 0, y: 0 })
    }
  }

  let index = clamp(options.initialIndex ?? 0, 0, items.length - 1)
  let scale = 1
  let tx = 0
  let ty = 0
  let baseWidth = 0
  let baseHeight = 0
  let closed = false

  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const prevOverflow = document.body.style.overflow
  document.body.style.overflow = "hidden"

  // Root dialog overlay
  const root = document.createElement("div")
  root.className = "oa-image-viewer"
  root.setAttribute("role", "dialog")
  root.setAttribute("aria-modal", "true")
  root.setAttribute("tabindex", "-1")
  root.setAttribute("data-testid", "image-viewer")

  // Interactive viewport stage
  const stage = document.createElement("div")
  stage.className = "oa-image-viewer-stage"
  stage.setAttribute("data-testid", "image-viewer-stage")

  const img = document.createElement("img")
  img.className = "oa-image-viewer-img"
  img.draggable = false
  img.setAttribute("data-testid", "image-viewer-img")
  stage.appendChild(img)

  // Close button (top right)
  const closeBtn = document.createElement("button")
  closeBtn.type = "button"
  closeBtn.className = "oa-image-viewer-close"
  closeBtn.setAttribute("aria-label", "Close image viewer")
  closeBtn.setAttribute("title", "Close (Esc)")
  closeBtn.setAttribute("data-testid", "image-viewer-close")
  closeBtn.appendChild(svgIcon(["M18 6L6 18", "M6 6l12 12"], 18))

  // Bottom HUD: caption + floating control pill
  const footer = document.createElement("div")
  footer.className = "oa-image-viewer-footer"

  const captionEl = document.createElement("p")
  captionEl.className = "oa-image-viewer-caption"
  captionEl.setAttribute("data-testid", "image-viewer-caption")
  captionEl.hidden = true

  const bar = document.createElement("div")
  bar.className = "oa-image-viewer-bar"
  bar.setAttribute("role", "toolbar")
  bar.setAttribute("aria-label", "Image viewer controls")

  const makeBtn = (
    label: string,
    title: string,
    testId: string,
    content: Node | string,
    onClick: () => void
  ): HTMLButtonElement => {
    const btn = document.createElement("button")
    btn.type = "button"
    btn.className = "oa-image-viewer-btn"
    btn.setAttribute("aria-label", label)
    btn.setAttribute("title", title)
    btn.setAttribute("data-testid", testId)
    btn.append(content)
    btn.addEventListener("click", (event) => {
      event.stopPropagation()
      onClick()
    })
    return btn
  }

  let prevBtn: HTMLButtonElement | null = null
  let nextBtn: HTMLButtonElement | null = null
  let countEl: HTMLSpanElement | null = null

  if (items.length > 1) {
    prevBtn = makeBtn(
      "Previous image",
      "Previous (Left arrow)",
      "image-viewer-prev",
      svgIcon(["M15 18l-6-6 6-6"]),
      () => goTo((index - 1 + items.length) % items.length)
    )
    countEl = document.createElement("span")
    countEl.className = "oa-image-viewer-count"
    countEl.setAttribute("data-testid", "image-viewer-count")
    nextBtn = makeBtn(
      "Next image",
      "Next (Right arrow)",
      "image-viewer-next",
      svgIcon(["M9 18l6-6-6-6"]),
      () => goTo((index + 1) % items.length)
    )
    const sep = document.createElement("span")
    sep.className = "oa-image-viewer-sep"
    sep.setAttribute("aria-hidden", "true")
    bar.append(prevBtn, countEl, nextBtn, sep)
  }

  const zoomOutBtn = makeBtn(
    "Zoom out",
    "Zoom out (-)",
    "image-viewer-zoom-out",
    svgIcon(["M5 12h14"]),
    () => zoomBy(1 / STEP_ZOOM_FACTOR)
  )

  const scaleBtn = makeBtn(
    "Reset zoom to fit",
    "Reset to fit (0)",
    "image-viewer-reset",
    "100%",
    () => resetTransform()
  )
  scaleBtn.classList.add("oa-image-viewer-scale")
  scaleBtn.setAttribute("data-testid", "image-viewer-scale")

  const zoomInBtn = makeBtn(
    "Zoom in",
    "Zoom in (+)",
    "image-viewer-zoom-in",
    svgIcon(["M12 5v14", "M5 12h14"]),
    () => zoomBy(STEP_ZOOM_FACTOR)
  )

  const actualBtn = makeBtn(
    "Actual size (1:1)",
    "Actual size 1:1 (1)",
    "image-viewer-actual",
    "1:1",
    () => zoomToActualSize()
  )
  actualBtn.classList.add("oa-image-viewer-text-btn")

  bar.append(zoomOutBtn, scaleBtn, zoomInBtn, actualBtn)
  footer.append(captionEl, bar)
  root.append(stage, closeBtn, footer)

  const measureBaseSize = (): void => {
    const natW = img.naturalWidth
    const natH = img.naturalHeight
    if (natW <= 0 || natH <= 0) {
      baseWidth = 0
      baseHeight = 0
      return
    }
    const stageRect = stage.getBoundingClientRect()
    const availW = stageRect.width - STAGE_PAD_X
    const availH = stageRect.height - STAGE_PAD_TOP - STAGE_PAD_BOTTOM
    if (availW <= 0 || availH <= 0) {
      baseWidth = 0
      baseHeight = 0
      return
    }
    const fit = Math.min(availW / natW, availH / natH, 1)
    baseWidth = Math.max(1, natW * fit)
    baseHeight = Math.max(1, natH * fit)
  }

  const applyTransform = (animate = false): void => {
    img.dataset["animate"] = animate ? "true" : "false"
    const roundedTx = Math.round(tx)
    const roundedTy = Math.round(ty)
    if (baseWidth > 0 && baseHeight > 0) {
      // Size via layout width/height instead of CSS transform: scale() so
      // browsers rasterize directly from full-resolution source pixels at
      // native display DPR rather than stretching a cached 1x texture.
      img.dataset["sized"] = "true"
      img.style.width = `${Math.round(baseWidth * scale)}px`
      img.style.height = `${Math.round(baseHeight * scale)}px`
      img.style.transform =
        roundedTx === 0 && roundedTy === 0 ? "" : `translate(${roundedTx}px, ${roundedTy}px)`
    } else {
      delete img.dataset["sized"]
      img.style.width = ""
      img.style.height = ""
      img.style.transform = `translate(${roundedTx}px, ${roundedTy}px) scale(${scale})`
    }
    scaleBtn.textContent = `${Math.round(scale * 100)}%`
    root.dataset["zoomed"] = scale > 1.01 ? "true" : "false"
    zoomOutBtn.disabled = scale <= MIN_SCALE + 0.001
    zoomInBtn.disabled = scale >= MAX_SCALE - 0.001
  }

  const clampTranslation = (): void => {
    if (scale <= 1) {
      tx = 0
      ty = 0
      return
    }
    const stageRect = stage.getBoundingClientRect()
    const scaledW = baseWidth > 0 ? baseWidth * scale : (img.offsetWidth || stageRect.width * 0.8) * scale
    const scaledH = baseHeight > 0 ? baseHeight * scale : (img.offsetHeight || stageRect.height * 0.8) * scale
    const maxX = Math.max(0, (scaledW - stageRect.width) / 2 + 80)
    const maxY = Math.max(0, (scaledH - stageRect.height) / 2 + 80)
    tx = clamp(tx, -maxX, maxX)
    ty = clamp(ty, -maxY, maxY)
  }

  const resetTransform = (animate = true): void => {
    scale = 1
    tx = 0
    ty = 0
    applyTransform(animate)
  }

  const setScaleAt = (nextScaleRaw: number, clientX?: number, clientY?: number, animate = false): void => {
    const nextScale = clamp(nextScaleRaw, MIN_SCALE, MAX_SCALE)
    if (nextScale <= 1) {
      scale = nextScale
      tx = 0
      ty = 0
      applyTransform(animate)
      return
    }
    if (clientX !== undefined && clientY !== undefined) {
      const rect = stage.getBoundingClientRect()
      const cx = rect.left + rect.width / 2
      const cy = rect.top + STAGE_PAD_TOP + Math.max(0, rect.height - STAGE_PAD_TOP - STAGE_PAD_BOTTOM) / 2
      const dx = clientX - cx
      const dy = clientY - cy
      const ratio = nextScale / scale
      tx = dx - (dx - tx) * ratio
      ty = dy - (dy - ty) * ratio
    } else {
      const ratio = nextScale / scale
      tx *= ratio
      ty *= ratio
    }
    scale = nextScale
    clampTranslation()
    applyTransform(animate)
  }

  const zoomBy = (factor: number, clientX?: number, clientY?: number): void => {
    setScaleAt(scale * factor, clientX, clientY, clientX === undefined)
  }

  const zoomToActualSize = (): void => {
    const naturalW = img.naturalWidth
    const fittedW = baseWidth > 0 ? baseWidth : img.offsetWidth
    if (naturalW > 0 && fittedW > 0) {
      const ratio = naturalW / fittedW
      const target = ratio > 1.05 ? clamp(ratio, 1, MAX_SCALE) : CLICK_ZOOM_SCALE
      setScaleAt(Math.abs(scale - target) < 0.08 ? 1 : target, undefined, undefined, true)
      return
    }
    setScaleAt(scale > 1.05 ? 1 : CLICK_ZOOM_SCALE, undefined, undefined, true)
  }

  const syncItem = (): void => {
    const current = items[index]!
    baseWidth = 0
    baseHeight = 0
    img.src = current.src
    const alt = current.alt?.trim() ?? ""
    const caption = current.caption?.trim() ?? ""
    img.alt = alt || caption || "Image"
    root.setAttribute("aria-label", caption || alt || "Image viewer")
    const shownCaption = caption || alt
    if (shownCaption.length > 0) {
      captionEl.textContent = shownCaption
      captionEl.hidden = false
    } else {
      captionEl.textContent = ""
      captionEl.hidden = true
    }
    if (countEl !== null) {
      countEl.textContent = `${index + 1} / ${items.length}`
    }
    if (img.complete && img.naturalWidth > 0) {
      measureBaseSize()
    }
    resetTransform(false)
  }

  const goTo = (nextIndex: number): void => {
    index = clamp(nextIndex, 0, items.length - 1)
    syncItem()
  }

  // Pointer panning, click-to-zoom, and two-finger touch pinch
  const activePointers = new Map<number, { x: number; y: number }>()
  let dragging = false
  let dragPointerId: number | null = null
  let dragStartX = 0
  let dragStartY = 0
  let dragOriginTx = 0
  let dragOriginTy = 0
  let movedDistance = 0
  let pointerDownOnImg = false
  let pinchStartDist = 0
  let pinchStartScale = 1

  const pointerDistance = (): number => {
    const pts = Array.from(activePointers.values())
    if (pts.length < 2) return 0
    return Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y)
  }

  const pointerMidpoint = (): { x: number; y: number } => {
    const pts = Array.from(activePointers.values())
    return {
      x: (pts[0]!.x + pts[1]!.x) / 2,
      y: (pts[0]!.y + pts[1]!.y) / 2
    }
  }

  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 && event.pointerType === "mouse") return
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (activePointers.size === 2) {
      dragging = false
      dragPointerId = null
      pinchStartDist = pointerDistance()
      pinchStartScale = scale
      return
    }
    pointerDownOnImg = event.target === img
    dragPointerId = event.pointerId
    dragStartX = event.clientX
    dragStartY = event.clientY
    dragOriginTx = tx
    dragOriginTy = ty
    movedDistance = 0
    if (scale > 1.01 && pointerDownOnImg) {
      dragging = true
      root.dataset["dragging"] = "true"
      try {
        stage.setPointerCapture(event.pointerId)
      } catch {
        // Synthetic events in tests may not have an active pointer id.
      }
    }
  }

  const onPointerMove = (event: PointerEvent): void => {
    if (!activePointers.has(event.pointerId)) return
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY })

    if (activePointers.size === 2 && pinchStartDist > 0) {
      const dist = pointerDistance()
      const mid = pointerMidpoint()
      setScaleAt(pinchStartScale * (dist / pinchStartDist), mid.x, mid.y, false)
      return
    }

    if (dragPointerId !== event.pointerId) return
    const dx = event.clientX - dragStartX
    const dy = event.clientY - dragStartY
    movedDistance = Math.max(movedDistance, Math.hypot(dx, dy))
    if (!dragging && scale > 1.01 && pointerDownOnImg && movedDistance >= DRAG_THRESHOLD_PX) {
      dragging = true
      root.dataset["dragging"] = "true"
    }
    if (dragging) {
      tx = dragOriginTx + dx
      ty = dragOriginTy + dy
      clampTranslation()
      applyTransform(false)
    }
  }

  const onPointerUp = (event: PointerEvent): void => {
    const wasClick = dragPointerId === event.pointerId && movedDistance < DRAG_THRESHOLD_PX && activePointers.size === 1
    activePointers.delete(event.pointerId)
    if (dragPointerId === event.pointerId) {
      dragPointerId = null
      dragging = false
      root.dataset["dragging"] = "false"
      try {
        if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId)
      } catch {
        // Ignore if not captured.
      }
    }
    if (activePointers.size < 2) {
      pinchStartDist = 0
    }
    if (!wasClick) return

    if (pointerDownOnImg && event.target === img) {
      // Single click on image toggles Fit <-> Zoomed right around the clicked pixel.
      if (scale > 1.05) resetTransform(true)
      else setScaleAt(CLICK_ZOOM_SCALE, event.clientX, event.clientY, true)
    } else if (event.target === stage || event.target === root) {
      close()
    }
  }

  const onWheel = (event: WheelEvent): void => {
    event.preventDefault()
    // Trackpad pinch sets ctrlKey; mouse wheel zooms smoothly too.
    const sensitivity = event.ctrlKey ? 0.01 : 0.0025
    const factor = Math.exp(-event.deltaY * sensitivity)
    setScaleAt(scale * factor, event.clientX, event.clientY, false)
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (event.key === "+" || event.key === "=") {
      event.preventDefault()
      zoomBy(STEP_ZOOM_FACTOR)
    } else if (event.key === "-" || event.key === "_") {
      event.preventDefault()
      zoomBy(1 / STEP_ZOOM_FACTOR)
    } else if (event.key === "0") {
      event.preventDefault()
      resetTransform(true)
    } else if (event.key === "1") {
      event.preventDefault()
      zoomToActualSize()
    } else if (event.key === "ArrowLeft" && items.length > 1) {
      event.preventDefault()
      goTo((index - 1 + items.length) % items.length)
    } else if (event.key === "ArrowRight" && items.length > 1) {
      event.preventDefault()
      goTo((index + 1) % items.length)
    }
  }

  const onImageLoad = (): void => {
    if (closed) return
    measureBaseSize()
    clampTranslation()
    applyTransform(false)
  }

  const onResize = (): void => {
    if (closed) return
    measureBaseSize()
    clampTranslation()
    applyTransform(false)
  }

  const close = (): void => {
    if (closed) return
    closed = true
    window.removeEventListener("keydown", onKeyDown, true)
    window.removeEventListener("resize", onResize)
    img.removeEventListener("load", onImageLoad)
    stage.removeEventListener("wheel", onWheel)
    root.remove()
    document.body.style.overflow = prevOverflow
    if (activeHandle === handle) activeHandle = null
    if (prevFocus !== null && prevFocus.isConnected) prevFocus.focus()
    options.onClose?.()
  }

  closeBtn.addEventListener("click", (event) => {
    event.stopPropagation()
    close()
  })
  img.addEventListener("load", onImageLoad)
  stage.addEventListener("pointerdown", onPointerDown)
  stage.addEventListener("pointermove", onPointerMove)
  stage.addEventListener("pointerup", onPointerUp)
  stage.addEventListener("pointercancel", onPointerUp)
  stage.addEventListener("wheel", onWheel, { passive: false })
  window.addEventListener("resize", onResize)
  window.addEventListener("keydown", onKeyDown, true)

  const handle: ImageLightboxHandle = {
    close,
    setScale: (next) => setScaleAt(next, undefined, undefined, false),
    zoomToActualSize,
    goTo,
    getState: () => ({ index, scale, x: tx, y: ty })
  }

  activeHandle = handle
  document.body.appendChild(root)
  syncItem()
  root.focus()
  return handle
}
