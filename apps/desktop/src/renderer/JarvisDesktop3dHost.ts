/**
 * OpenAgents Desktop Coalesce 3D Floor-Grid Workspace & JARVIS UI Navigation Host
 * (`apps/desktop/src/renderer/JarvisDesktop3dHost.ts`, GitHub `#15092`).
 *
 * Darklit v2 compliant (`#000000` void ground, `Psionic Sans` chrome, `0` ALL-CAPS labels,
 * `<= 3` words/button, `<= 4` words/heading, `<= 35` words/inspector, Ring state grammar):
 *   - Full `oa.ui.cmd.v1` executor across Desktop panes, Browser pane, Docs, Voice, Hand-Tracking,
 *     and Theme accents (`pink`, `ice`, `amber`, `emerald`, `violet`, `coral`).
 *   - Interactive 3D Perspective Floor Grid (`<canvas>`) where any pane minimizes into a selectable
 *     3D mesh resting on the floor grid (including articulated 3D `dog` quadruped + async mesh prompt hook)
 *     and restores immediately on real mouse click or voice/text command.
 */
import {
  PRESET_3D_MESH_CATALOG,
  UI_CMD_SCHEMA_ID,
  UiJarvisSurfaceController,
  planUiJarvisUtterance,
  resolveUiJarvisConfig,
  type UiAsyncMeshRequest,
  type UiCmdOutcome,
  type UiFloorObject,
  type UiPaneSnapshot,
  type UiSceneSnapshot
} from "@openagentsinc/shared/ui-jarvis.ts"

const ACCENT_STROKE_HEX: Readonly<Record<string, string>> = {
  ice: "#6BC3D8",
  pink: "#F472B6",
  amber: "#F59E0B",
  emerald: "#4ADE80",
  violet: "#A78BFA",
  coral: "#F06458"
}

interface Vec3 {
  readonly x: number
  readonly y: number
  readonly z: number
}

interface ProjectedHitBox {
  readonly floorId: string
  readonly paneId: string | null
  readonly meshId: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

function buildWireframeEdges(silhouette: string): ReadonlyArray<readonly [Vec3, Vec3]> {
  if (silhouette === "quadruped") {
    // Articulated 3D dog silhouette: torso + raised head + snout + 2 ears + tail + 4 legs resting on y=0
    return [
      // Torso box
      [{ x: -0.45, y: 0.28, z: -0.2 }, { x: 0.35, y: 0.28, z: -0.2 }],
      [{ x: -0.45, y: 0.28, z: 0.2 }, { x: 0.35, y: 0.28, z: 0.2 }],
      [{ x: -0.45, y: 0.56, z: -0.2 }, { x: 0.35, y: 0.56, z: -0.2 }],
      [{ x: -0.45, y: 0.56, z: 0.2 }, { x: 0.35, y: 0.56, z: 0.2 }],
      [{ x: -0.45, y: 0.28, z: -0.2 }, { x: -0.45, y: 0.56, z: -0.2 }],
      [{ x: 0.35, y: 0.28, z: -0.2 }, { x: 0.35, y: 0.56, z: -0.2 }],
      [{ x: -0.45, y: 0.28, z: 0.2 }, { x: -0.45, y: 0.56, z: 0.2 }],
      [{ x: 0.35, y: 0.28, z: 0.2 }, { x: 0.35, y: 0.56, z: 0.2 }],
      [{ x: -0.45, y: 0.56, z: -0.2 }, { x: -0.45, y: 0.56, z: 0.2 }],
      [{ x: 0.35, y: 0.56, z: -0.2 }, { x: 0.35, y: 0.56, z: 0.2 }],
      // Head & snout (+x front)
      [{ x: 0.3, y: 0.56, z: -0.15 }, { x: 0.58, y: 0.82, z: -0.15 }],
      [{ x: 0.3, y: 0.56, z: 0.15 }, { x: 0.58, y: 0.82, z: 0.15 }],
      [{ x: 0.58, y: 0.82, z: -0.15 }, { x: 0.58, y: 0.82, z: 0.15 }],
      [{ x: 0.58, y: 0.68, z: 0.0 }, { x: 0.78, y: 0.68, z: 0.0 }],
      // Ears
      [{ x: 0.48, y: 0.82, z: -0.14 }, { x: 0.52, y: 0.98, z: -0.16 }],
      [{ x: 0.48, y: 0.82, z: 0.14 }, { x: 0.52, y: 0.98, z: 0.16 }],
      // Wagging tail (-x back)
      [{ x: -0.45, y: 0.54, z: 0.0 }, { x: -0.68, y: 0.78, z: 0.0 }],
      // 4 legs touching floor y=0
      [{ x: -0.38, y: 0.0, z: -0.16 }, { x: -0.38, y: 0.28, z: -0.16 }],
      [{ x: -0.38, y: 0.0, z: 0.16 }, { x: -0.38, y: 0.28, z: 0.16 }],
      [{ x: 0.28, y: 0.0, z: -0.16 }, { x: 0.28, y: 0.28, z: -0.16 }],
      [{ x: 0.28, y: 0.0, z: 0.16 }, { x: 0.28, y: 0.28, z: 0.16 }]
    ]
  }
  // Octahedral / totem / cube 3D wireframe resting on y=0
  return [
    [{ x: -0.35, y: 0.0, z: -0.35 }, { x: 0.35, y: 0.0, z: -0.35 }],
    [{ x: 0.35, y: 0.0, z: -0.35 }, { x: 0.35, y: 0.0, z: 0.35 }],
    [{ x: 0.35, y: 0.0, z: 0.35 }, { x: -0.35, y: 0.0, z: 0.35 }],
    [{ x: -0.35, y: 0.0, z: 0.35 }, { x: -0.35, y: 0.0, z: -0.35 }],
    [{ x: -0.35, y: 0.0, z: -0.35 }, { x: 0.0, y: 0.85, z: 0.0 }],
    [{ x: 0.35, y: 0.0, z: -0.35 }, { x: 0.0, y: 0.85, z: 0.0 }],
    [{ x: 0.35, y: 0.0, z: 0.35 }, { x: 0.0, y: 0.85, z: 0.0 }],
    [{ x: -0.35, y: 0.0, z: 0.35 }, { x: 0.0, y: 0.85, z: 0.0 }]
  ]
}

function projectPoint3d(p: Vec3, width: number, height: number): { readonly x: number; readonly y: number; readonly scale: number } | null {
  const camY = 2.6
  const camZ = 6.8
  const dz = camZ - p.z
  if (dz <= 0.4) return null
  const fov = Math.min(width, height * 1.6) * 0.92
  const sx = width * 0.5 + (p.x / dz) * fov
  const sy = height * 0.32 + ((camY - p.y) / dz) * (fov * 0.55)
  return { x: sx, y: sy, scale: fov / dz }
}

export interface JarvisDesktop3dHostOptions {
  readonly enabled?: boolean | undefined
  readonly initialScene?: UiSceneSnapshot | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onRequestAsyncMesh?: ((req: UiAsyncMeshRequest) => void | Promise<void>) | undefined
  readonly onSceneChanged?: ((scene: UiSceneSnapshot, outcome: UiCmdOutcome) => void) | undefined
}

export interface MountedJarvisDesktop3dHost {
  readonly root: HTMLElement
  readonly floorCanvas: HTMLCanvasElement
  readonly commandInput: HTMLInputElement
  readonly getScene: () => UiSceneSnapshot
  readonly getProjectedFloorHits: () => ReadonlyArray<ProjectedHitBox>
  readonly getLastNotice: () => string
  readonly submitUtterance: (utterance: string) => Promise<UiCmdOutcome>
  readonly clickFloorObjectAt: (canvasX: number, canvasY: number) => Promise<UiCmdOutcome | null>
  readonly confirmPending: () => Promise<UiCmdOutcome | null>
  readonly undoLast: () => Promise<boolean>
  readonly dispose: () => void
}

export function createDefaultDesktop3dScene(): UiSceneSnapshot {
  return {
    surface: "desktop_3d",
    capabilities: [
      "panes",
      "voice",
      "hand_tracking",
      "theme_color",
      "floor_dock_3d",
      "browser_pane",
      "doc_crud",
      "3d_mesh_spawn"
    ],
    config: {
      voice_enabled: { value: false, locked: false, type: "boolean" },
      hand_tracking: { value: false, locked: false, type: "boolean" },
      theme_accent: {
        value: "ice",
        locked: false,
        type: "enum",
        options: ["ice", "pink", "amber", "emerald", "violet", "coral"]
      },
      permission_mode_default: { value: "bypassPermissions", locked: true, type: "string" },
      api_gateway_url: { value: "https://openagents.com/api/v1", locked: true, type: "string" }
    },
    panes: [
      {
        id: "p1",
        idx: 0,
        kind: "chat",
        title: "Zeratul",
        zone: "center",
        state: "normal",
        focused: true,
        content_summary: "agent thread"
      },
      {
        id: "p2",
        idx: 1,
        kind: "model_3d",
        title: "PQ4A Model",
        zone: "right",
        state: "normal",
        focused: false,
        content_summary: "3D layer inspector showing the model"
      },
      {
        id: "p3",
        idx: 2,
        kind: "editor",
        title: "app.ts",
        zone: "left",
        state: "normal",
        focused: false,
        content_summary: "TypeScript editor"
      },
      {
        id: "p4",
        idx: 3,
        kind: "doc",
        title: "Draft Notes",
        zone: "right",
        state: "normal",
        focused: false,
        dirty: true,
        doc_id: "doc_draft",
        content_summary: "workspace document"
      }
    ],
    floor_objects: []
  }
}

export function mountJarvisDesktop3dHost(
  container: HTMLElement,
  options?: JarvisDesktop3dHostOptions
): MountedJarvisDesktop3dHost {
  let scene: UiSceneSnapshot = options?.initialScene ?? createDefaultDesktop3dScene()
  let lastNotice = ""
  let projectedHits: Array<ProjectedHitBox> = []
  const runtimeCfg = resolveUiJarvisConfig({ enabled: options?.enabled ?? true })

  const doc = container.ownerDocument
  const root = doc.createElement("section")
  root.setAttribute("data-testid", "jarvis-desktop-3d-root")
  root.style.backgroundColor = "#000000"
  root.style.color = "#F5F5F7"
  root.style.fontFamily = "'Psionic Sans', system-ui, sans-serif"
  root.style.display = "flex"
  root.style.flexDirection = "column"
  root.style.minHeight = "100%"
  root.style.gap = "12px"
  root.style.padding = "24px"
  root.style.boxSizing = "border-box"

  // Top status strip (Darklit v2: Ring glyphs + InlinePair values, <= 4w labels, 0 ALL-CAPS)
  const topBar = doc.createElement("header")
  topBar.setAttribute("data-testid", "jarvis-top-bar")
  topBar.style.display = "flex"
  topBar.style.alignItems = "center"
  topBar.style.justifyContent = "space-between"
  topBar.style.gap = "16px"
  topBar.style.borderBottom = "1px solid rgba(255,255,255,0.08)"
  topBar.style.paddingBottom = "10px"

  const statusGroup = doc.createElement("div")
  statusGroup.style.display = "flex"
  statusGroup.style.alignItems = "center"
  statusGroup.style.gap = "16px"
  statusGroup.style.fontSize = "13px"

  const actionGroup = doc.createElement("div")
  actionGroup.style.display = "flex"
  actionGroup.style.alignItems = "center"
  actionGroup.style.gap = "8px"

  const undoBtn = doc.createElement("button")
  undoBtn.type = "button"
  undoBtn.textContent = "Undo"
  undoBtn.setAttribute("aria-label", "Undo")
  undoBtn.setAttribute("data-testid", "jarvis-undo-btn")
  undoBtn.style.height = "36px"
  undoBtn.style.padding = "0 12px"
  undoBtn.style.borderRadius = "8px"
  undoBtn.style.border = "1px solid rgba(255,255,255,0.08)"
  undoBtn.style.background = "transparent"
  undoBtn.style.color = "#F5F5F7"
  undoBtn.style.fontSize = "13px"
  undoBtn.style.cursor = "pointer"

  actionGroup.appendChild(undoBtn)
  topBar.appendChild(statusGroup)
  topBar.appendChild(actionGroup)

  // Confirmation alert strip (hidden unless RequiresConfirmation)
  const confirmBar = doc.createElement("div")
  confirmBar.setAttribute("data-testid", "jarvis-confirm-bar")
  confirmBar.style.display = "none"
  confirmBar.style.alignItems = "center"
  confirmBar.style.justifyContent = "space-between"
  confirmBar.style.maxWidth = "640px"
  confirmBar.style.padding = "8px 12px"
  confirmBar.style.borderRadius = "8px"
  confirmBar.style.border = "1px solid rgba(255,255,255,0.16)"
  confirmBar.style.fontSize = "13px"

  const confirmLabel = doc.createElement("span")
  confirmLabel.setAttribute("data-testid", "jarvis-confirm-label")
  const confirmBtns = doc.createElement("div")
  confirmBtns.style.display = "flex"
  confirmBtns.style.gap = "8px"

  const confirmAcceptBtn = doc.createElement("button")
  confirmAcceptBtn.type = "button"
  confirmAcceptBtn.textContent = "Confirm"
  confirmAcceptBtn.setAttribute("data-testid", "jarvis-confirm-accept")
  confirmAcceptBtn.style.height = "36px"
  confirmAcceptBtn.style.padding = "0 12px"
  confirmAcceptBtn.style.borderRadius = "8px"
  confirmAcceptBtn.style.border = "1px solid rgba(255,255,255,0.16)"
  confirmAcceptBtn.style.background = "transparent"
  confirmAcceptBtn.style.color = "#F5F5F7"
  confirmAcceptBtn.style.cursor = "pointer"

  const confirmCancelBtn = doc.createElement("button")
  confirmCancelBtn.type = "button"
  confirmCancelBtn.textContent = "Cancel"
  confirmCancelBtn.setAttribute("data-testid", "jarvis-confirm-cancel")
  confirmCancelBtn.style.height = "36px"
  confirmCancelBtn.style.padding = "0 12px"
  confirmCancelBtn.style.borderRadius = "8px"
  confirmCancelBtn.style.border = "1px solid rgba(255,255,255,0.08)"
  confirmCancelBtn.style.background = "transparent"
  confirmCancelBtn.style.color = "#78787E"
  confirmCancelBtn.style.cursor = "pointer"

  confirmBtns.appendChild(confirmAcceptBtn)
  confirmBtns.appendChild(confirmCancelBtn)
  confirmBar.appendChild(confirmLabel)
  confirmBar.appendChild(confirmBtns)

  // Active Panes Stage (Left / Center / Right)
  const panesGrid = doc.createElement("div")
  panesGrid.setAttribute("data-testid", "jarvis-panes-stage")
  panesGrid.style.display = "grid"
  panesGrid.style.gridTemplateColumns = "repeat(auto-fit, minmax(220px, 1fr))"
  panesGrid.style.gap = "12px"

  // 3D Floor Grid Canvas
  const floorSection = doc.createElement("div")
  floorSection.style.display = "flex"
  floorSection.style.flexDirection = "column"
  floorSection.style.gap = "6px"

  const floorHeader = doc.createElement("div")
  floorHeader.style.display = "flex"
  floorHeader.style.alignItems = "center"
  floorHeader.style.gap = "8px"
  floorHeader.style.fontSize = "12px"
  floorHeader.style.color = "#78787E"
  floorHeader.textContent = "○ Floor grid"

  const floorCanvas = doc.createElement("canvas")
  floorCanvas.width = 960
  floorCanvas.height = 240
  floorCanvas.setAttribute("data-testid", "jarvis-floor-grid-canvas")
  floorCanvas.setAttribute("role", "img")
  floorCanvas.setAttribute("aria-label", "3D workspace floor grid")
  floorCanvas.style.width = "100%"
  floorCanvas.style.height = "220px"
  floorCanvas.style.borderRadius = "12px"
  floorCanvas.style.border = "1px solid rgba(255,255,255,0.08)"
  floorCanvas.style.backgroundColor = "#000000"
  floorCanvas.style.cursor = "pointer"

  const floorA11yList = doc.createElement("div")
  floorA11yList.setAttribute("data-testid", "jarvis-floor-object-list")
  floorA11yList.style.display = "flex"
  floorA11yList.style.flexWrap = "wrap"
  floorA11yList.style.gap = "8px"

  floorSection.appendChild(floorHeader)
  floorSection.appendChild(floorCanvas)
  floorSection.appendChild(floorA11yList)

  // Composer row ("Ask anything", <= 5w placeholder, 18px radius)
  const composerForm = doc.createElement("form")
  composerForm.setAttribute("data-testid", "jarvis-composer-form")
  composerForm.style.display = "flex"
  composerForm.style.alignItems = "center"
  composerForm.style.gap = "8px"
  composerForm.style.maxWidth = "640px"

  const commandInput = doc.createElement("input")
  commandInput.type = "text"
  commandInput.placeholder = "Ask anything"
  commandInput.setAttribute("aria-label", "Workspace command")
  commandInput.setAttribute("data-testid", "jarvis-command-input")
  commandInput.style.flex = "1"
  commandInput.style.height = "40px"
  commandInput.style.padding = "0 14px"
  commandInput.style.borderRadius = "18px"
  commandInput.style.border = "1px solid rgba(255,255,255,0.08)"
  commandInput.style.backgroundColor = "#0E0E11"
  commandInput.style.color = "#F5F5F7"
  commandInput.style.fontSize = "14px"

  const runBtn = doc.createElement("button")
  runBtn.type = "submit"
  runBtn.textContent = "Run"
  runBtn.setAttribute("data-testid", "jarvis-submit-btn")
  runBtn.style.height = "36px"
  runBtn.style.padding = "0 14px"
  runBtn.style.borderRadius = "18px"
  runBtn.style.border = "1px solid rgba(255,255,255,0.16)"
  runBtn.style.backgroundColor = "#F5F5F7"
  runBtn.style.color = "#000000"
  runBtn.style.fontSize = "13px"
  runBtn.style.cursor = "pointer"

  composerForm.appendChild(commandInput)
  composerForm.appendChild(runBtn)

  const noticeLine = doc.createElement("div")
  noticeLine.setAttribute("role", "status")
  noticeLine.setAttribute("data-testid", "jarvis-status-line")
  noticeLine.style.fontSize = "12px"
  noticeLine.style.color = "#A1A1A6"
  noticeLine.style.minHeight = "18px"

  root.appendChild(topBar)
  root.appendChild(confirmBar)
  root.appendChild(panesGrid)
  root.appendChild(floorSection)
  root.appendChild(composerForm)
  root.appendChild(noticeLine)
  container.appendChild(root)

  const controller = new UiJarvisSurfaceController({
    getSceneSnapshot: () => scene,
    commitSceneSnapshot: (next, outcome) => {
      scene = next
      options?.onSceneChanged?.(next, outcome)
      renderAll()
    },
    requestAsyncMeshGeneration: options?.onRequestAsyncMesh
  })

  function drawFloorGridCanvas(): void {
    const accentKey = String(scene.config["theme_accent"]?.value ?? "ice")
    const accentHex = ACCENT_STROKE_HEX[accentKey] ?? "#6BC3D8"
    projectedHits = []

    const w = floorCanvas.width
    const h = floorCanvas.height

    // Always compute exact projected hit-boxes (works both in real Chromium and headless jsdom)
    const computedBoxes: Array<{
      readonly obj: UiFloorObject
      readonly edges2d: ReadonlyArray<readonly [{ x: number; y: number }, { x: number; y: number }]>
      readonly box: ProjectedHitBox
    }> = []

    for (const obj of scene.floor_objects) {
      const worldX = obj.grid_pos[0] * 0.75
      const worldZ = obj.grid_pos[1] * 0.65
      const preset = PRESET_3D_MESH_CATALOG[obj.mesh_id] ?? PRESET_3D_MESH_CATALOG["totem"]!
      const edges = buildWireframeEdges(preset.silhouette)
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      const edges2d: Array<readonly [{ x: number; y: number }, { x: number; y: number }]> = []

      for (const [a, b] of edges) {
        const pa = projectPoint3d({ x: worldX + a.x, y: a.y, z: worldZ + a.z }, w, h)
        const pb = projectPoint3d({ x: worldX + b.x, y: b.y, z: worldZ + b.z }, w, h)
        if (pa && pb) {
          edges2d.push([pa, pb])
          minX = Math.min(minX, pa.x, pb.x)
          minY = Math.min(minY, pa.y, pb.y)
          maxX = Math.max(maxX, pa.x, pb.x)
          maxY = Math.max(maxY, pa.y, pb.y)
        }
      }
      if (Number.isFinite(minX)) {
        const pad = 10
        const box: ProjectedHitBox = {
          floorId: obj.id,
          paneId: obj.pane_id ?? null,
          meshId: obj.mesh_id,
          x: minX - pad,
          y: minY - pad,
          w: Math.max(36, maxX - minX + pad * 2),
          h: Math.max(36, maxY - minY + pad * 2)
        }
        projectedHits.push(box)
        computedBoxes.push({ obj, edges2d, box })
      }
    }

    let ctx: CanvasRenderingContext2D | null = null
    try {
      ctx = floorCanvas.getContext("2d")
    } catch {
      ctx = null
    }
    if (!ctx) return

    ctx.fillStyle = "#000000"
    ctx.fillRect(0, 0, w, h)

    // Draw 3D perspective floor grid lines on y=0
    ctx.strokeStyle = "rgba(255,255,255,0.09)"
    ctx.lineWidth = 1
    for (let gx = -8; gx <= 8; gx += 1) {
      const p0 = projectPoint3d({ x: gx * 0.75, y: 0, z: -5 }, w, h)
      const p1 = projectPoint3d({ x: gx * 0.75, y: 0, z: 4.5 }, w, h)
      if (p0 && p1) {
        ctx.beginPath()
        ctx.moveTo(p0.x, p0.y)
        ctx.lineTo(p1.x, p1.y)
        ctx.stroke()
      }
    }
    for (let gz = -5; gz <= 4; gz += 1) {
      const p0 = projectPoint3d({ x: -6, y: 0, z: gz * 0.85 }, w, h)
      const p1 = projectPoint3d({ x: 6, y: 0, z: gz * 0.85 }, w, h)
      if (p0 && p1) {
        ctx.beginPath()
        ctx.moveTo(p0.x, p0.y)
        ctx.lineTo(p1.x, p1.y)
        ctx.stroke()
      }
    }

    // Draw each 3D floor-minimized mesh object + base ring + label
    for (const { obj, edges2d, box } of computedBoxes) {
      const baseCenter = projectPoint3d(
        { x: obj.grid_pos[0] * 0.75, y: 0, z: obj.grid_pos[1] * 0.65 },
        w,
        h
      )
      if (baseCenter) {
        ctx.strokeStyle = accentHex
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.ellipse(baseCenter.x, baseCenter.y, 26, 9, 0, 0, Math.PI * 2)
        ctx.stroke()
      }
      ctx.strokeStyle = accentHex
      ctx.lineWidth = 1.8
      for (const [pa, pb] of edges2d) {
        ctx.beginPath()
        ctx.moveTo(pa.x, pa.y)
        ctx.lineTo(pb.x, pb.y)
        ctx.stroke()
      }
      ctx.fillStyle = "#F5F5F7"
      ctx.font = "12px 'Psionic Sans', system-ui, sans-serif"
      ctx.fillText(`○ ${obj.mesh_id}`, box.x + 4, box.y + box.h + 10)
    }
  }

  function renderAll(): void {
    const accentKey = String(scene.config["theme_accent"]?.value ?? "ice")
    const accentHex = ACCENT_STROKE_HEX[accentKey] ?? "#6BC3D8"
    const voiceOn = Boolean(scene.config["voice_enabled"]?.value)
    const handOn = Boolean(scene.config["hand_tracking"]?.value)
    root.setAttribute("data-theme-accent", accentKey)
    root.setAttribute("data-voice-enabled", voiceOn ? "true" : "false")
    root.setAttribute("data-hand-tracking", handOn ? "true" : "false")

    statusGroup.innerHTML = ""
    const items: ReadonlyArray<readonly [string, string, boolean]> = [
      ["Zeratul", accentKey, true],
      ["Voice", voiceOn ? "On" : "Off", voiceOn],
      ["Hands", handOn ? "On" : "Off", handOn]
    ]
    for (const [label, val, active] of items) {
      const pair = doc.createElement("span")
      pair.style.display = "inline-flex"
      pair.style.alignItems = "center"
      pair.style.gap = "6px"
      const ring = doc.createElement("span")
      ring.textContent = active ? "●" : "○"
      ring.style.color = active ? accentHex : "#78787E"
      const kSpan = doc.createElement("span")
      kSpan.textContent = label
      kSpan.style.color = "#F5F5F7"
      const vSpan = doc.createElement("span")
      vSpan.textContent = val
      vSpan.style.color = "#78787E"
      pair.appendChild(ring)
      pair.appendChild(kSpan)
      pair.appendChild(vSpan)
      statusGroup.appendChild(pair)
    }

    undoBtn.disabled = controller.undoDepth === 0
    undoBtn.style.opacity = controller.undoDepth === 0 ? "0.45" : "1"

    confirmBar.style.display = controller.hasPendingConfirmation ? "flex" : "none"
    if (controller.hasPendingConfirmation) {
      confirmLabel.textContent = "○ Confirm document deletion"
    }

    panesGrid.innerHTML = ""
    const visiblePanes = scene.panes.filter((p) => p.state !== "minimized_floor_3d")
    for (const p of visiblePanes) {
      const card = doc.createElement("article")
      card.setAttribute("data-testid", `jarvis-pane-${p.id}`)
      card.setAttribute("data-pane-state", p.state)
      card.setAttribute("data-pane-zone", p.zone)
      card.style.padding = "12px"
      card.style.borderRadius = "12px"
      card.style.backgroundColor = "#09090B"
      card.style.border = p.focused
        ? `1px solid ${accentHex}`
        : "1px solid rgba(255,255,255,0.08)"
      if (p.state === "maximized") {
        card.style.gridColumn = "1 / -1"
      }
      if (p.state === "minimized_icon") {
        card.style.opacity = "0.55"
      }

      const hdr = doc.createElement("div")
      hdr.style.display = "flex"
      hdr.style.alignItems = "center"
      hdr.style.justifyContent = "space-between"
      hdr.style.gap = "8px"
      hdr.style.fontSize = "13px"

      const titleWrap = doc.createElement("span")
      titleWrap.textContent = `${p.focused ? "●" : "○"} ${p.title}`
      const metaWrap = doc.createElement("span")
      metaWrap.style.color = "#78787E"
      metaWrap.style.fontSize = "12px"
      metaWrap.textContent = `${p.kind} · ${p.zone}`

      hdr.appendChild(titleWrap)
      hdr.appendChild(metaWrap)
      card.appendChild(hdr)
      panesGrid.appendChild(card)
    }

    // Accessible 1:1 mirror buttons for every 3D floor-grid object (DESIGN-BIBLE §7: Graphs and canvases expose the same data as a list)
    floorA11yList.innerHTML = ""
    for (const f of scene.floor_objects) {
      const btn = doc.createElement("button")
      btn.type = "button"
      btn.setAttribute("data-testid", `jarvis-floor-totem-${f.mesh_id}`)
      btn.setAttribute("aria-label", `Restore ${f.mesh_id}`)
      btn.textContent = `○ ${f.mesh_id}`
      btn.style.height = "36px"
      btn.style.padding = "0 12px"
      btn.style.borderRadius = "8px"
      btn.style.border = `1px solid ${accentHex}`
      btn.style.background = "transparent"
      btn.style.color = "#F5F5F7"
      btn.style.fontSize = "12px"
      btn.style.cursor = "pointer"
      btn.addEventListener("click", () => {
        if (f.pane_id) {
          void submitUtterance(`restore ${f.pane_id}`)
        }
      })
      floorA11yList.appendChild(btn)
    }

    noticeLine.textContent = lastNotice
    drawFloorGridCanvas()
  }

  async function submitUtterance(utterance: string): Promise<UiCmdOutcome> {
    const planned = await planUiJarvisUtterance({
      utterance,
      scene,
      config: runtimeCfg,
      fetchImpl: options?.fetchImpl
    })
    const outcome = await controller.executeProgram(planned.program)
    lastNotice = outcome.human_summary
    renderAll()
    return outcome
  }

  async function clickFloorObjectAt(canvasX: number, canvasY: number): Promise<UiCmdOutcome | null> {
    const hit = projectedHits.find(
      (b) => canvasX >= b.x && canvasX <= b.x + b.w && canvasY >= b.y && canvasY <= b.y + b.h
    )
    if (!hit || !hit.paneId) return null
    const outcome = await controller.executeProgram({
      schema: UI_CMD_SCHEMA_ID,
      ops: [{ op: "pane.restore", target: hit.paneId }]
    })
    lastNotice = outcome.human_summary
    renderAll()
    return outcome
  }

  floorCanvas.addEventListener("click", (ev: MouseEvent) => {
    const rect = floorCanvas.getBoundingClientRect()
    const scaleX = rect.width > 0 ? floorCanvas.width / rect.width : 1
    const scaleY = rect.height > 0 ? floorCanvas.height / rect.height : 1
    const cx = (ev.clientX - rect.left) * scaleX
    const cy = (ev.clientY - rect.top) * scaleY
    void clickFloorObjectAt(cx, cy)
  })

  composerForm.addEventListener("submit", (ev: Event) => {
    ev.preventDefault()
    const text = commandInput.value.trim()
    if (text.length === 0) return
    commandInput.value = ""
    void submitUtterance(text)
  })

  confirmAcceptBtn.addEventListener("click", () => {
    void controller.confirmPending("desktop_1tap_confirm").then((out) => {
      if (out) {
        lastNotice = out.human_summary
        renderAll()
      }
    })
  })

  confirmCancelBtn.addEventListener("click", () => {
    controller.clearPendingConfirmation()
    lastNotice = "Cancelled."
    renderAll()
  })

  undoBtn.addEventListener("click", () => {
    void controller.undoLast().then((res) => {
      if (res.ok) {
        lastNotice = "Undone."
        renderAll()
      }
    })
  })

  renderAll()

  return {
    root,
    floorCanvas,
    commandInput,
    getScene: () => scene,
    getProjectedFloorHits: () => projectedHits,
    getLastNotice: () => lastNotice,
    submitUtterance,
    clickFloorObjectAt,
    confirmPending: async () => {
      const out = await controller.confirmPending("desktop_1tap_confirm")
      if (out) {
        lastNotice = out.human_summary
        renderAll()
      }
      return out
    },
    undoLast: async () => {
      const res = await controller.undoLast()
      if (res.ok) {
        lastNotice = "Undone."
        renderAll()
      }
      return res.ok
    },
    dispose: () => {
      root.remove()
    }
  }
}

export type { UiPaneSnapshot }
