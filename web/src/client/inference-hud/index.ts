import {
  type InferencePhase,
  type InferenceTelemetryFrame,
  type InferenceViewerAccent,
  type InferenceViewerPrefs,
  type InferenceViewerTier,
  normalizeInferenceViewerTier
} from "../../shared/inference-telemetry.ts"

/**
 * Stable host contract between `BareApp.ts` and the lazy-loaded 3D Inference HUD module.
 * #14218 upgrades `mountInferenceHud` in-place to the full 5-tier `@openagentsinc/effect-3d`
 * WebGPU scene graph while preserving this exact interface.
 */
export interface InferenceHudBridge {
  readonly getLatestFrame: () => InferenceTelemetryFrame | null
  readonly subscribeFrames: (listener: (frame: InferenceTelemetryFrame) => void) => () => void
  readonly getPrefs: () => InferenceViewerPrefs
  readonly updatePrefs: (patch: Partial<InferenceViewerPrefs>) => void
  readonly onOpenSubagentTranscript?: (subagentId: string) => void
  readonly onToggleExpand?: () => void
  readonly onClose?: () => void
}

export interface MountedInferenceHud {
  readonly dispose: () => Promise<void>
  readonly getActiveTier: () => 1 | 2 | 3 | 4 | 5
  readonly setTier: (tier: 1 | 2 | 3 | 4 | 5) => void
}

interface TierSpec {
  readonly id: InferenceViewerTier
  readonly shortLabel: string
  readonly title: string
  readonly subtitle: string
}

const TIER_SPECS: ReadonlyArray<TierSpec> = [
  {
    id: 1,
    shortLabel: "1 GRID",
    title: "MACRO GRID TOPOLOGY",
    subtitle: "Hardware Pylon · Psionic Core · OpenCode Hub · Renderer"
  },
  {
    id: 2,
    shortLabel: "2 LOOP",
    title: "LOOPED MOE TOWER",
    subtitle: "6 Prelude · 12×3 Recurrent Core · 6 Postlude · 5:1 SWA/Full KV"
  },
  {
    id: 3,
    shortLabel: "3 TENSOR",
    title: "SILICON MICROSCOPE",
    subtitle: "128-Expert Sparse MoE · DSpark Verify · Logits Telescope"
  },
  {
    id: 4,
    shortLabel: "4 PIPE",
    title: "SDK → IPC PIPELINE",
    subtitle: "SSE Channel · Provider · Harness 65% Gate · Electron IPC"
  },
  {
    id: 5,
    shortLabel: "5 SWARM",
    title: "CONSTELLATION",
    subtitle: "Coordinator · Subagent Satellites · Hybrid Local/Cloud Route"
  }
]

const PHASE_LABELS: Record<InferencePhase, string> = {
  idle: "IDLE",
  booting: "BOOTING",
  prefill: "PREFILL",
  reasoning: "THINKING",
  tool_call: "TOOL CALL",
  tool_exec: "TOOL EXEC",
  streaming: "STREAMING",
  verifying: "VERIFYING",
  aborted: "ABORTED",
  error: "ERROR"
}

const TOKEN_WHITE = "#f0f0f0"
const TOKEN_LIGHT = "#c7c7c7"
const TOKEN_MID = "#999999"
const TOKEN_DIM = "#6b6b6b"
const TOKEN_OUTLINE = "#4d4d4d"
const TOKEN_CYAN = "#37d9d9"
const TOKEN_FAULT = "#f23326"
const TRACE_CAPACITY = 96

const isEditableElement = (el: Element | null): boolean => {
  if (!el) return false
  const tag = el.tagName
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true
  return (el as HTMLElement).isContentEditable === true
}

const prefersReducedMotion = (): boolean => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches
  } catch {
    return false
  }
}

const formatModelHeadline = (frame: InferenceTelemetryFrame | null): string => {
  if (!frame) return "AWAITING INFERENCE STREAM"
  const rawModel = frame.modelId.trim()
  const modelName = rawModel.includes("/") ? rawModel.split("/").slice(1).join("/") : rawModel
  const backend = frame.hardware.backend.trim() || frame.providerId.trim() || "runtime"
  return `${modelName || "MODEL"} · ${backend}`.toUpperCase()
}

const resolveProvenanceBadge = (
  frame: InferenceTelemetryFrame | null,
  tier: InferenceViewerTier
): { readonly label: string; readonly kind: "probe" | "runtime" | "schematic" | "idle" } => {
  if (!frame) {
    return { label: "AWAITING TELEMETRY", kind: "idle" }
  }
  if (frame.tensorProbe !== null && frame.provenance === "live_tensor_probe") {
    return { label: "LIVE TENSOR PROBE", kind: "probe" }
  }
  if (tier === 2 || tier === 3) {
    return { label: "SCHEMATIC · TELEMETRY-DRIVEN", kind: "schematic" }
  }
  if (frame.provenance === "architectural_schematic") {
    return { label: "SCHEMATIC · TELEMETRY-DRIVEN", kind: "schematic" }
  }
  return { label: "LIVE RUNTIME TELEMETRY", kind: "runtime" }
}

const formatTokensCompact = (value: number): string => {
  if (!Number.isFinite(value) || value <= 0) return "0"
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return String(Math.round(value))
}

const formatCostLabel = (frame: InferenceTelemetryFrame | null): string => {
  if (!frame) return "—"
  if (frame.providerId === "psionic") return "$0.00 LOCAL"
  if (frame.runtime.costUsd <= 0) return "$0.00"
  if (frame.runtime.costUsd < 0.01) return `$${frame.runtime.costUsd.toFixed(4)}`
  return `$${frame.runtime.costUsd.toFixed(2)}`
}

const drawCutCornerBox = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  cut: number,
  strokeStyle: string,
  fillStyle?: string
): void => {
  const c = Math.max(0, Math.min(cut, Math.min(w, h) * 0.35))
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(x + w - c, y)
  ctx.lineTo(x + w, y + c)
  ctx.lineTo(x + w, y + h)
  ctx.lineTo(x + c, y + h)
  ctx.lineTo(x, y + h - c)
  ctx.closePath()
  if (fillStyle) {
    ctx.fillStyle = fillStyle
    ctx.fill()
  }
  ctx.strokeStyle = strokeStyle
  ctx.stroke()
}

export async function mountInferenceHud(
  container: HTMLElement,
  bridge: InferenceHudBridge
): Promise<MountedInferenceHud> {
  const initialPrefs = bridge.getPrefs()
  let activeTier: InferenceViewerTier = normalizeInferenceViewerTier(initialPrefs.defaultTier, 1)
  let accentMode: InferenceViewerAccent = initialPrefs.accentMode === "mono" ? "mono" : "cyan"
  let frozen = false
  let disposed = false
  let rafId: number | null = null
  let latestFrame: InferenceTelemetryFrame | null = bridge.getLatestFrame()
  let displayFrame: InferenceTelemetryFrame | null = latestFrame
  let pulsePhase = 0
  let lastDrawMs = 0

  // Fixed-capacity ring buffer for zero-allocation sparkline rendering.
  const tokHistory = new Float32Array(TRACE_CAPACITY)
  const itlHistory = new Float32Array(TRACE_CAPACITY)
  let historyHead = 0
  let historyCount = 0

  const recordTraceSample = (frame: InferenceTelemetryFrame): void => {
    tokHistory[historyHead] = Math.max(0, frame.runtime.instantTokPerSec)
    itlHistory[historyHead] = Math.max(0, frame.runtime.lastItlMs)
    historyHead = (historyHead + 1) % TRACE_CAPACITY
    if (historyCount < TRACE_CAPACITY) historyCount += 1
  }

  if (latestFrame) {
    recordTraceSample(latestFrame)
  }

  // Build crisp Institute Noir container DOM (never steals focus).
  const root = document.createElement("div")
  root.className = "oa-ihud-root"
  root.setAttribute("data-testid", "inference-hud-host")
  root.setAttribute("data-tier", String(activeTier))
  root.setAttribute("data-accent", accentMode)
  root.setAttribute("data-frozen", "false")

  const canvas = document.createElement("canvas")
  canvas.className = "oa-ihud-canvas"
  canvas.setAttribute("data-testid", "inference-hud-canvas")
  canvas.setAttribute("aria-label", "Live 3D inference telemetry visualization")
  root.appendChild(canvas)

  // Top HUD rail: model/phase/provenance on left, tier & accent controls on right.
  const topRail = document.createElement("div")
  topRail.className = "oa-ihud-top-rail"

  const titleCard = document.createElement("div")
  titleCard.className = "oa-ihud-card oa-ihud-title-card"

  const headlineEl = document.createElement("div")
  headlineEl.className = "oa-ihud-headline"
  headlineEl.setAttribute("data-testid", "inference-hud-headline")

  const badgeRow = document.createElement("div")
  badgeRow.className = "oa-ihud-badge-row"

  const phasePill = document.createElement("span")
  phasePill.className = "oa-ihud-phase-pill"
  phasePill.setAttribute("data-testid", "inference-hud-phase")

  const provenanceChip = document.createElement("span")
  provenanceChip.className = "oa-ihud-provenance"
  provenanceChip.setAttribute("data-testid", "inference-hud-provenance")

  badgeRow.append(phasePill, provenanceChip)
  titleCard.append(headlineEl, badgeRow)

  const controlsBar = document.createElement("div")
  controlsBar.className = "oa-ihud-controls"

  const tierButtons = new Map<InferenceViewerTier, HTMLButtonElement>()
  for (const spec of TIER_SPECS) {
    const btn = document.createElement("button")
    btn.type = "button"
    btn.className = "oa-ihud-chip-btn"
    btn.textContent = spec.shortLabel
    btn.title = `${spec.title} (${spec.id})`
    btn.setAttribute("data-testid", `inference-hud-tier-${spec.id}`)
    btn.addEventListener("click", () => {
      applyTier(spec.id, true)
    })
    tierButtons.set(spec.id, btn)
    controlsBar.appendChild(btn)
  }

  const accentBtn = document.createElement("button")
  accentBtn.type = "button"
  accentBtn.className = "oa-ihud-chip-btn"
  accentBtn.setAttribute("data-testid", "inference-hud-accent-toggle")
  accentBtn.title = "Toggle Monochrome / Grid Cyan accent (M)"
  accentBtn.addEventListener("click", () => {
    toggleAccent(true)
  })

  const freezeBtn = document.createElement("button")
  freezeBtn.type = "button"
  freezeBtn.className = "oa-ihud-chip-btn"
  freezeBtn.setAttribute("data-testid", "inference-hud-freeze-toggle")
  freezeBtn.title = "Freeze / resume live telemetry (Space)"
  freezeBtn.addEventListener("click", () => {
    toggleFreeze()
  })

  controlsBar.append(accentBtn, freezeBtn)
  topRail.append(titleCard, controlsBar)
  root.appendChild(topRail)

  // Bottom HUD instrumentation strip.
  const bottomRail = document.createElement("div")
  bottomRail.className = "oa-ihud-bottom-rail"

  const tierCaption = document.createElement("div")
  tierCaption.className = "oa-ihud-tier-caption"
  tierCaption.setAttribute("data-testid", "inference-hud-tier-caption")

  const metricsGrid = document.createElement("div")
  metricsGrid.className = "oa-ihud-metrics-grid"

  const makeMetricCell = (label: string, testId: string) => {
    const cell = document.createElement("div")
    cell.className = "oa-ihud-metric-cell"
    const lbl = document.createElement("span")
    lbl.className = "oa-ihud-metric-label"
    lbl.textContent = label
    const val = document.createElement("span")
    val.className = "oa-ihud-metric-value"
    val.setAttribute("data-testid", testId)
    val.textContent = "—"
    cell.append(lbl, val)
    metricsGrid.appendChild(cell)
    return val
  }

  const tokVal = makeMetricCell("DECODE", "inference-hud-metric-tok")
  const kvVal = makeMetricCell("KV PREFIX", "inference-hud-metric-kv")
  const ctxVal = makeMetricCell("CONTEXT", "inference-hud-metric-ctx")
  const memVal = makeMetricCell("MEMORY / COST", "inference-hud-metric-mem")

  const subagentsRow = document.createElement("div")
  subagentsRow.className = "oa-ihud-subagents-row"
  subagentsRow.setAttribute("data-testid", "inference-hud-subagents")

  bottomRail.append(tierCaption, metricsGrid, subagentsRow)
  root.appendChild(bottomRail)
  container.appendChild(root)

  const syncDom = (): void => {
    if (disposed) return
    const frame = displayFrame
    const tierSpec = TIER_SPECS.find((t) => t.id === activeTier) ?? TIER_SPECS[0]!
    const phase: InferencePhase = frame?.phase ?? "idle"
    const provenance = resolveProvenanceBadge(frame, activeTier)

    root.setAttribute("data-tier", String(activeTier))
    root.setAttribute("data-accent", accentMode)
    root.setAttribute("data-frozen", frozen ? "true" : "false")
    root.setAttribute("data-phase", phase)

    headlineEl.textContent = formatModelHeadline(frame)
    phasePill.textContent = PHASE_LABELS[phase]
    phasePill.setAttribute("data-phase", phase)
    provenanceChip.textContent = provenance.label
    provenanceChip.setAttribute("data-provenance-kind", provenance.kind)

    for (const [id, btn] of tierButtons) {
      const selected = id === activeTier
      btn.setAttribute("data-active", selected ? "true" : "false")
      btn.setAttribute("aria-pressed", String(selected))
    }

    accentBtn.textContent = accentMode === "cyan" ? "CYAN" : "MONO"
    accentBtn.setAttribute("data-active", accentMode === "cyan" ? "true" : "false")

    freezeBtn.textContent = frozen ? "FROZEN" : "LIVE"
    freezeBtn.setAttribute("data-active", frozen ? "true" : "false")

    tierCaption.textContent = `${tierSpec.title} — ${tierSpec.subtitle}`

    if (!frame) {
      tokVal.textContent = "—"
      kvVal.textContent = "—"
      ctxVal.textContent = "—"
      memVal.textContent = "—"
    } else {
      const tps = frame.runtime.instantTokPerSec
      const itl = frame.runtime.lastItlMs
      tokVal.textContent =
        tps > 0
          ? `${tps.toFixed(1)} t/s${itl > 0 ? ` · ${Math.round(itl)}ms` : ""}`
          : frame.runtime.prefillMs > 0
            ? `PF ${Math.round(frame.runtime.prefillMs)}ms`
            : "IDLE"

      const kvPct = Math.round(Math.max(0, Math.min(1, frame.runtime.cacheHitRate)) * 100)
      kvVal.textContent =
        frame.runtime.promptTokens > 0
          ? `${kvPct}% (${formatTokensCompact(frame.runtime.cachedTokens)})`
          : "—"

      const ctxPct =
        frame.runtime.ctxLimit > 0
          ? Math.round((frame.runtime.promptTokens / frame.runtime.ctxLimit) * 100)
          : 0
      ctxVal.textContent =
        frame.runtime.ctxLimit > 0
          ? `${formatTokensCompact(frame.runtime.promptTokens)} / ${formatTokensCompact(frame.runtime.ctxLimit)} (${ctxPct}%)`
          : "—"

      const usedMb = Math.round(
        frame.hardware.weightsMb + frame.hardware.kvCacheMb + frame.hardware.scratchMb
      )
      const memPart =
        frame.hardware.totalMb > 0
          ? `${(usedMb / 1024).toFixed(1)}/${(frame.hardware.totalMb / 1024).toFixed(0)}GB`
          : frame.hardware.archetype.toUpperCase()
      const dsparkPart = frame.runtime.dsparkActive ? " · DSPARK" : ""
      memVal.textContent = `${memPart} · ${formatCostLabel(frame)}${dsparkPart}`
    }

    // Update subagent quick-jump chips if subagents are present in telemetry.
    const subs = frame?.pipeline.subagents ?? []
    subagentsRow.replaceChildren()
    if (subs.length > 0) {
      subagentsRow.style.display = "flex"
      for (const sub of subs.slice(0, 6)) {
        const chip = document.createElement("button")
        chip.type = "button"
        chip.className = "oa-ihud-subagent-chip"
        chip.setAttribute("data-testid", `inference-hud-subagent-${sub.id}`)
        chip.setAttribute("data-status", sub.status)
        chip.textContent = `${sub.label} · ${sub.status.toUpperCase()}`
        chip.addEventListener("click", () => {
          bridge.onOpenSubagentTranscript?.(sub.id)
        })
        subagentsRow.appendChild(chip)
      }
    } else {
      subagentsRow.style.display = "none"
    }
  }

  let cssWidth = 0
  let cssHeight = 0

  const resizeCanvas = (): void => {
    if (disposed) return
    const rect = container.getBoundingClientRect()
    const w = Math.max(240, Math.round(rect.width || container.clientWidth || 460))
    const h = Math.max(240, Math.round(rect.height || container.clientHeight || 640))
    // Cap DPR to 1.5x during active inference per spec §8 GPU contention budget.
    const rawDpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1
    const isActive = (displayFrame?.phase ?? "idle") !== "idle"
    const dpr = Math.min(rawDpr, isActive ? 1.5 : 2)
    cssWidth = w
    cssHeight = h
    const targetW = Math.round(w * dpr)
    const targetH = Math.round(h * dpr)
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW
      canvas.height = targetH
    }
  }

  const drawFrame = (nowMs: number): void => {
    if (disposed) return
    let ctx: CanvasRenderingContext2D | null = null
    try {
      ctx = canvas.getContext("2d")
    } catch {
      return
    }
    if (!ctx || cssWidth <= 0 || cssHeight <= 0) return

    const dpr = canvas.width / cssWidth
    ctx.save()
    ctx.scale(dpr, dpr)

    const w = cssWidth
    const h = cssHeight
    const frame = displayFrame
    const phase: InferencePhase = frame?.phase ?? "idle"
    const isActive = phase !== "idle" && phase !== "aborted"
    const activeAccent = accentMode === "cyan" ? TOKEN_CYAN : TOKEN_WHITE
    const faultColor = accentMode === "cyan" ? TOKEN_FAULT : TOKEN_WHITE
    const reduced = prefersReducedMotion()

    if (!frozen && !reduced) {
      const dt = lastDrawMs > 0 ? Math.min(0.1, (nowMs - lastDrawMs) / 1000) : 0.016
      const speed = isActive
        ? Math.max(0.7, Math.min(5.0, (frame?.runtime.instantTokPerSec ?? 18) / 18))
        : 0.25
      pulsePhase = (pulsePhase + dt * speed) % 1
    }
    lastDrawMs = nowMs

    // 1. Pure black void ground (#000000) matching The Grid.
    ctx.fillStyle = "#000000"
    ctx.fillRect(0, 0, w, h)

    // 2. Perspective floor grid fading smoothly into the horizon void.
    const horizonY = Math.round(h * 0.44)
    const floorBottom = h - 76
    const vanishX = w * 0.5
    ctx.lineWidth = 1
    for (let row = 1; row <= 10; row += 1) {
      const t = row / 10
      const y = horizonY + t * t * (floorBottom - horizonY)
      const alpha = Math.max(0.05, Math.min(0.38, t * 0.42))
      ctx.strokeStyle = row % 3 === 0 ? `rgba(210, 210, 210, ${alpha})` : `rgba(120, 120, 120, ${alpha * 0.7})`
      ctx.beginPath()
      ctx.moveTo(16, y)
      ctx.lineTo(w - 16, y)
      ctx.stroke()
    }
    for (let col = -6; col <= 6; col += 1) {
      const spread = col / 6
      const bx = vanishX + spread * w * 0.72
      const tx = vanishX + spread * w * 0.16
      const isMajor = col % 3 === 0
      ctx.strokeStyle = isMajor ? "rgba(180, 180, 180, 0.24)" : "rgba(105, 105, 105, 0.13)"
      ctx.beginPath()
      ctx.moveTo(tx, horizonY)
      ctx.lineTo(bx, floorBottom)
      ctx.stroke()
    }

    // 3. Tier-specific monochrome schematic scene.
    const midY = Math.round(h * 0.5)
    const stageLeft = Math.round(w * 0.11)
    const stageRight = Math.round(w * 0.89)
    const spanW = stageRight - stageLeft

    if (activeTier === 1) {
      // Tier 1: Macro Grid Pipeline Topology (4 stations + conduit + traveling packets)
      const stations = [
        { x: stageLeft + spanW * 0.08, label: (frame?.hardware.archetype ?? "HW").toUpperCase(), sub: frame?.hardware.backend ?? "GPU" },
        { x: stageLeft + spanW * 0.36, label: "PSIONIC", sub: frame?.runtime.dsparkActive ? "48S·DSPARK" : "48-SLOT" },
        { x: stageLeft + spanW * 0.65, label: "OPENCODE", sub: `${frame?.pipeline.activeTools.length ?? 0} TOOLS` },
        { x: stageLeft + spanW * 0.92, label: "RENDERER", sub: "IPC" }
      ]

      // Conduit spine
      ctx.strokeStyle = isActive ? activeAccent : TOKEN_OUTLINE
      ctx.lineWidth = isActive ? 1.5 : 1
      ctx.beginPath()
      ctx.moveTo(stations[0]!.x, midY)
      ctx.lineTo(stations[3]!.x, midY)
      ctx.stroke()

      // Traveling signal diamonds along conduit
      if (isActive) {
        for (let k = 0; k < 4; k += 1) {
          const p = (pulsePhase + k * 0.25) % 1
          const px = stations[0]!.x + p * (stations[3]!.x - stations[0]!.x)
          ctx.fillStyle = activeAccent
          ctx.beginPath()
          ctx.moveTo(px, midY - 4)
          ctx.lineTo(px + 4, midY)
          ctx.lineTo(px, midY + 4)
          ctx.lineTo(px - 4, midY)
          ctx.closePath()
          ctx.fill()
        }
      }

      // Dark-core bright-edge station pylons
      for (let i = 0; i < stations.length; i += 1) {
        const st = stations[i]!
        const loadBoost = isActive ? 22 + Math.sin((pulsePhase + i * 0.22) * Math.PI * 2) * 8 : 0
        const towerH = (i === 1 ? 74 : 52) + loadBoost * 0.5
        const towerW = i === 1 ? 34 : 26
        const topY = midY - towerH * 0.65

        // Vertical load beam
        ctx.strokeStyle = phase === "error" ? faultColor : isActive ? activeAccent : TOKEN_DIM
        ctx.lineWidth = 1.25
        ctx.beginPath()
        ctx.moveTo(st.x, topY)
        ctx.lineTo(st.x, topY - (isActive ? 26 + loadBoost * 0.45 : 10))
        ctx.stroke()

        // Monolith body
        ctx.lineWidth = 1.1
        drawCutCornerBox(
          ctx,
          st.x - towerW / 2,
          topY,
          towerW,
          towerH,
          6,
          isActive && i <= 2 ? TOKEN_WHITE : TOKEN_LIGHT,
          "#060607"
        )

        // Labels
        ctx.fillStyle = TOKEN_WHITE
        ctx.font = "600 9px ui-monospace, SFMono-Regular, Menlo, monospace"
        ctx.textAlign = "center"
        ctx.fillText(st.label, st.x, topY + towerH + 14)
        ctx.fillStyle = TOKEN_MID
        ctx.font = "500 8px ui-monospace, SFMono-Regular, Menlo, monospace"
        ctx.fillText(st.sub, st.x, topY + towerH + 25)
      }
    } else if (activeTier === 2) {
      // Tier 2: 48-Slot Looped MoE Tower (6 Prelude -> 12x3 Loop Core -> 6 Postlude)
      const stackW = Math.min(180, spanW * 0.48)
      const stackX = w * 0.5 - stackW * 0.5
      const stackTop = Math.max(92, h * 0.22)
      const stackH = Math.max(120, floorBottom - stackTop - 68)
      const slotCount = frame?.tensorProbe?.slotCount ?? 48
      const activeSlot =
        frame?.tensorProbe?.activeSlot ?? (isActive ? Math.floor(pulsePhase * slotCount) : -1)
      const rowH = stackH / slotCount

      for (let s = 0; s < slotCount; s += 1) {
        const y = stackTop + (slotCount - 1 - s) * rowH
        const isLoop = s >= 6 && s < 42
        const isHot = s === activeSlot
        ctx.fillStyle = isHot
          ? activeAccent
          : isLoop
            ? "rgba(240, 240, 240, 0.22)"
            : "rgba(153, 153, 153, 0.15)"
        const barW = isLoop ? stackW : stackW * 0.72
        const bx = w * 0.5 - barW * 0.5
        ctx.fillRect(bx, y, barW, Math.max(1.5, rowH - 1))
      }

      // Helical 3-pass loop brackets on sides
      ctx.strokeStyle = isActive ? activeAccent : TOKEN_DIM
      ctx.lineWidth = 1
      for (let pass = 1; pass <= 3; pass += 1) {
        const inset = pass * 10
        ctx.strokeRect(
          stackX - inset,
          stackTop + stackH * 0.14,
          stackW + inset * 2,
          stackH * 0.72
        )
      }
    } else if (activeTier === 3) {
      // Tier 3: 16x8 = 128-Expert Sparse MoE Router Field
      const cols = 16
      const rows = 8
      const fieldW = Math.min(340, spanW)
      const fieldH = Math.min(168, h * 0.34)
      const ox = (w - fieldW) * 0.5
      const oy = Math.max(108, midY - fieldH * 0.55)
      const cellW = fieldW / cols
      const cellH = fieldH / rows

      const probeExperts = frame?.tensorProbe?.moeSample?.expertIds ?? null
      const activeExperts = new Set<number>()
      if (probeExperts && probeExperts.length > 0) {
        for (const id of probeExperts) activeExperts.add(id)
      } else if (isActive) {
        const seed = Math.floor(pulsePhase * 16)
        for (let k = 0; k < 8; k += 1) {
          activeExperts.add((seed * 7 + k * 17) % 128)
        }
      }

      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          const idx = r * cols + c
          const hot = activeExperts.has(idx)
          const x = ox + c * cellW + 1.5
          const y = oy + r * cellH + 1.5
          ctx.fillStyle = hot ? activeAccent : "#0c0c0e"
          ctx.strokeStyle = hot ? TOKEN_WHITE : TOKEN_OUTLINE
          ctx.lineWidth = hot ? 1.2 : 0.7
          ctx.fillRect(x, y, cellW - 3, cellH - 3)
          ctx.strokeRect(x, y, cellW - 3, cellH - 3)
        }
      }
    } else if (activeTier === 4) {
      // Tier 4: SDK -> IPC Stage Latency Waterfall
      const lat = frame?.pipeline.stageLatencyMs
      const stages = [
        { label: "GPU STEP", ms: lat?.gpuStepMs ?? 0 },
        { label: "SSE PARSE", ms: lat?.sseParseMs ?? 0 },
        { label: "SDK DISPATCH", ms: lat?.sdkDispatchMs ?? 0 },
        { label: "IPC HOP", ms: lat?.ipcHopMs ?? 0 }
      ]
      const maxMs = Math.max(10, ...stages.map((s) => s.ms))
      const topY = Math.max(114, midY - 64)
      const barMaxW = Math.min(240, spanW * 0.62)
      const labelX = stageLeft + 4
      const barX = labelX + 94

      for (let i = 0; i < stages.length; i += 1) {
        const st = stages[i]!
        const y = topY + i * 32
        ctx.fillStyle = TOKEN_LIGHT
        ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace"
        ctx.textAlign = "left"
        ctx.fillText(st.label, labelX, y + 12)

        ctx.fillStyle = "#111114"
        ctx.strokeStyle = TOKEN_OUTLINE
        ctx.lineWidth = 1
        ctx.fillRect(barX, y, barMaxW, 16)
        ctx.strokeRect(barX, y, barMaxW, 16)

        const frac = Math.max(0, Math.min(1, st.ms / maxMs))
        if (frac > 0) {
          ctx.fillStyle = i === 0 ? activeAccent : TOKEN_LIGHT
          ctx.fillRect(barX + 1, y + 1, Math.max(2, (barMaxW - 2) * frac), 14)
        }

        ctx.fillStyle = TOKEN_MID
        ctx.textAlign = "right"
        ctx.fillText(st.ms > 0 ? `${st.ms.toFixed(1)}ms` : "—", barX + barMaxW, y - 3)
      }
    } else {
      // Tier 5: Constellation (Coordinator + Orbiting Subagent Satellites + Local/Cloud Nodes)
      const cx = w * 0.5
      const cy = midY - 6
      const orbitR = Math.min(w * 0.28, h * 0.17, 108)
      const subs = frame?.pipeline.subagents ?? []

      ctx.strokeStyle = TOKEN_OUTLINE
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.arc(cx, cy, orbitR, 0, Math.PI * 2)
      ctx.stroke()

      drawCutCornerBox(ctx, cx - 22, cy - 22, 44, 44, 8, isActive ? activeAccent : TOKEN_WHITE, "#08080a")
      ctx.fillStyle = TOKEN_WHITE
      ctx.font = "600 9px ui-monospace, SFMono-Regular, Menlo, monospace"
      ctx.textAlign = "center"
      ctx.fillText("ROOT", cx, cy + 3)

      const count = Math.max(1, subs.length)
      for (let i = 0; i < subs.length; i += 1) {
        const sub = subs[i]!
        const angle = (i / count) * Math.PI * 2 - Math.PI / 2 + pulsePhase * 0.25
        const sx = cx + Math.cos(angle) * orbitR
        const sy = cy + Math.sin(angle) * orbitR
        ctx.strokeStyle = sub.status === "running" ? activeAccent : TOKEN_DIM
        ctx.beginPath()
        ctx.moveTo(cx, cy)
        ctx.lineTo(sx, sy)
        ctx.stroke()
        drawCutCornerBox(
          ctx,
          sx - 12,
          sy - 12,
          24,
          24,
          5,
          sub.status === "failed" ? faultColor : sub.status === "running" ? activeAccent : TOKEN_LIGHT,
          "#08080a"
        )
        ctx.fillStyle = TOKEN_LIGHT
        ctx.font = "500 8px ui-monospace, SFMono-Regular, Menlo, monospace"
        ctx.fillText(sub.label.slice(0, 10), sx, sy + 22)
      }
    }

    // 4. Compact scrolling tok/s oscilloscope sparkline just above the bottom HUD rail.
    const traceH = 34
    const traceW = Math.min(220, w - 32)
    const traceX = 16
    const traceY = Math.max(horizonY + 12, floorBottom - traceH - 10)
    ctx.lineWidth = 1
    drawCutCornerBox(ctx, traceX, traceY, traceW, traceH, 6, TOKEN_OUTLINE, "rgba(0,0,0,0.72)")

    if (historyCount > 1) {
      let peak = 20
      for (let i = 0; i < historyCount; i += 1) {
        const idx = (historyHead - historyCount + i + TRACE_CAPACITY) % TRACE_CAPACITY
        const v = tokHistory[idx] ?? 0
        if (v > peak) peak = v
      }
      ctx.strokeStyle = activeAccent
      ctx.lineWidth = 1.4
      ctx.beginPath()
      for (let i = 0; i < historyCount; i += 1) {
        const idx = (historyHead - historyCount + i + TRACE_CAPACITY) % TRACE_CAPACITY
        const v = tokHistory[idx] ?? 0
        const px = traceX + 4 + (i / (TRACE_CAPACITY - 1)) * (traceW - 8)
        const py = traceY + traceH - 4 - (v / peak) * (traceH - 10)
        if (i === 0) ctx.moveTo(px, py)
        else ctx.lineTo(px, py)
      }
      ctx.stroke()
    }

    ctx.restore()
  }

  const scheduleFrame = (): void => {
    if (disposed || rafId !== null) return
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return
    if (typeof requestAnimationFrame !== "function") return
    rafId = requestAnimationFrame((nowMs) => {
      rafId = null
      drawFrame(nowMs)
      if (!disposed && !frozen && (typeof document === "undefined" || document.visibilityState !== "hidden")) {
        scheduleFrame()
      }
    })
  }

  const applyTier = (tier: InferenceViewerTier, persist: boolean): void => {
    const next = normalizeInferenceViewerTier(tier, activeTier)
    if (next === activeTier && !persist) return
    activeTier = next
    if (persist) {
      bridge.updatePrefs({ defaultTier: next })
    }
    syncDom()
    drawFrame(typeof performance !== "undefined" ? performance.now() : Date.now())
  }

  const toggleAccent = (persist: boolean): void => {
    accentMode = accentMode === "cyan" ? "mono" : "cyan"
    if (persist) {
      bridge.updatePrefs({ accentMode })
    }
    syncDom()
    drawFrame(typeof performance !== "undefined" ? performance.now() : Date.now())
  }

  const toggleFreeze = (): void => {
    frozen = !frozen
    if (!frozen) {
      displayFrame = latestFrame
      scheduleFrame()
    }
    syncDom()
    drawFrame(typeof performance !== "undefined" ? performance.now() : Date.now())
  }

  const unsubFrames = bridge.subscribeFrames((frame) => {
    if (disposed) return
    latestFrame = frame
    recordTraceSample(frame)
    if (!frozen) {
      displayFrame = frame
      syncDom()
      if (rafId === null) {
        drawFrame(typeof performance !== "undefined" ? performance.now() : Date.now())
        scheduleFrame()
      }
    }
  })

  const onVisibilityChange = (): void => {
    if (disposed) return
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId)
        rafId = null
      }
    } else if (!frozen) {
      scheduleFrame()
    }
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (disposed || event.metaKey || event.ctrlKey || event.altKey) return
    if (isEditableElement(typeof document !== "undefined" ? document.activeElement : null)) return
    if (event.key >= "1" && event.key <= "5") {
      const next = Number.parseInt(event.key, 10) as InferenceViewerTier
      applyTier(next, true)
      return
    }
    if (event.key === "m" || event.key === "M") {
      toggleAccent(true)
      return
    }
    if (event.key === " ") {
      event.preventDefault()
      toggleFreeze()
    }
  }

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange)
    document.addEventListener("keydown", onKeyDown)
  }

  let resizeObserver: ResizeObserver | null = null
  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => {
      resizeCanvas()
      drawFrame(typeof performance !== "undefined" ? performance.now() : Date.now())
    })
    resizeObserver.observe(container)
  }

  resizeCanvas()
  syncDom()
  drawFrame(typeof performance !== "undefined" ? performance.now() : Date.now())
  scheduleFrame()

  return {
    getActiveTier: () => activeTier,
    setTier: (tier) => {
      applyTier(tier, false)
    },
    dispose: async () => {
      if (disposed) return
      disposed = true
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId)
        rafId = null
      }
      if (resizeObserver !== null) {
        resizeObserver.disconnect()
        resizeObserver = null
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange)
        document.removeEventListener("keydown", onKeyDown)
      }
      unsubFrames()
      canvas.width = 0
      canvas.height = 0
      root.remove()
    }
  }
}
