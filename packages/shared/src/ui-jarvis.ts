/**
 * Canonical `oa.ui.cmd.v1` Scene Snapshot, Typed Action Program, Preset 3D Floor-Grid
 * Mesh Catalog, ASR Wake-Word Normalizer, and Deterministic FNV-1a 64-bit Scene Hasher
 * (`packages/agent/src/psionic-engine/ui-jarvis/uiJarvisScene.ts`, GitHub `#15092`).
 *
 * Pure isomorphic TypeScript (zero Node-only imports) so Psionic Code TUI, Desktop 3D,
 * and Mobile Pure-GPU 3D share one exact `oa.ui.cmd.v1` runtime contract.
 */

export const UI_CMD_SCHEMA_ID = "oa.ui.cmd.v1" as const

export type UiSurface = "desktop_3d" | "tui" | "mobile_3d"

export type UiCapability =
  | "panes"
  | "voice"
  | "hand_tracking"
  | "theme_color"
  | "floor_dock_3d"
  | "browser_pane"
  | "doc_crud"
  | "3d_mesh_spawn"

export type UiPaneKind =
  | "chat"
  | "editor"
  | "browser"
  | "terminal"
  | "model_3d"
  | "doc"
  | "diff"
  | "inspector"

export type UiZone = "left" | "center" | "right" | "bottom" | "floating" | "floor"

export type UiPaneState = "normal" | "maximized" | "minimized_icon" | "minimized_floor_3d"

export interface UiConfigEntry {
  readonly value: string | boolean | number
  readonly locked: boolean
  readonly type: "boolean" | "string" | "enum" | "number"
  readonly options?: ReadonlyArray<string> | undefined
}

export interface UiPaneSnapshot {
  readonly id: string
  readonly idx: number
  readonly kind: UiPaneKind
  readonly title: string
  readonly zone: UiZone
  readonly state: UiPaneState
  readonly focused: boolean
  readonly dirty?: boolean | undefined
  readonly doc_id?: string | undefined
  readonly content_summary?: string | undefined
}

export interface UiFloorObject {
  readonly id: string
  readonly pane_id?: string | null | undefined
  readonly mesh_id: string
  readonly mesh_prompt?: string | undefined
  readonly grid_pos: readonly [number, number]
}

export interface UiSceneSnapshot {
  readonly surface: UiSurface
  readonly capabilities: ReadonlyArray<UiCapability>
  readonly config: Readonly<Record<string, UiConfigEntry>>
  readonly panes: ReadonlyArray<UiPaneSnapshot>
  readonly floor_objects: ReadonlyArray<UiFloorObject>
}

export interface UiMinimizeStyle {
  readonly mode: "icon" | "floor_3d_object"
  readonly mesh_id?: string | undefined
  readonly mesh_prompt?: string | undefined
  readonly floor_slot?: readonly [number, number] | undefined
}

export interface UiPaneSelector {
  readonly every_nth?: number | undefined
  readonly offset?: number | undefined
  readonly kind?: UiPaneKind | undefined
  readonly zone?: UiZone | undefined
  readonly query?: string | undefined
  readonly ids?: ReadonlyArray<string> | undefined
}

export interface UiBatchSubAction {
  readonly op: "pane.move" | "pane.maximize" | "pane.restore" | "pane.minimize" | "pane.close"
  readonly zone?: UiZone | undefined
  readonly style?: UiMinimizeStyle | undefined
  readonly confirm?: boolean | undefined
}

export type UiCmdOp =
  | { readonly op: "config.set"; readonly key: string; readonly value: string | boolean | number }
  | {
      readonly op: "config.explain"
      readonly only_configurable: boolean
      readonly filter?: string | undefined
    }
  | {
      readonly op: "pane.open"
      readonly kind: UiPaneKind
      readonly title?: string | undefined
      readonly zone?: UiZone | undefined
      readonly as?: string | undefined
    }
  | {
      readonly op: "pane.batch"
      readonly select: UiPaneSelector
      readonly actions: ReadonlyArray<UiBatchSubAction>
    }
  | { readonly op: "pane.move"; readonly target: string; readonly zone: UiZone }
  | { readonly op: "pane.maximize"; readonly target: string }
  | { readonly op: "pane.restore"; readonly target: string }
  | {
      readonly op: "pane.minimize"
      readonly target: string
      readonly style?: UiMinimizeStyle | undefined
    }
  | { readonly op: "pane.close"; readonly target: string; readonly confirm?: boolean | undefined }
  | {
      readonly op: "file.open"
      readonly path?: string | undefined
      readonly zone?: UiZone | undefined
      readonly as?: string | undefined
    }
  | {
      readonly op: "doc.create"
      readonly title?: string | undefined
      readonly kind?: string | undefined
      readonly zone?: UiZone | undefined
      readonly as?: string | undefined
    }
  | { readonly op: "doc.delete"; readonly target: string; readonly confirm: boolean }
  | {
      readonly op: "asset.spawn_3d"
      readonly prompt: string
      readonly mesh_id?: string | undefined
      readonly attach_to_pane?: string | undefined
      readonly floor_slot?: readonly [number, number] | undefined
    }
  | { readonly op: "passthrough_to_agent"; readonly reason: string }

export interface UiCmdProgram {
  readonly schema: typeof UI_CMD_SCHEMA_ID
  readonly ops: ReadonlyArray<UiCmdOp>
  readonly confirmation_token?: string | undefined
}

export type UiCmdRefusal =
  | {
      readonly kind: "LockedConfig"
      readonly key: string
      readonly configurable_keys: ReadonlyArray<string>
    }
  | {
      readonly kind: "UnsupportedOnSurface"
      readonly op: string
      readonly capability: UiCapability
      readonly surface: UiSurface
    }
  | {
      readonly kind: "RequiresConfirmation"
      readonly op: string
      readonly target: string
    }
  | {
      readonly kind: "InvalidBatchBounds"
      readonly every_nth: number
      readonly offset: number
    }
  | {
      readonly kind: "UnknownTarget"
      readonly op: string
      readonly target: string
    }
  | {
      readonly kind: "SceneCapacityExceeded"
      readonly op: string
    }

export interface UiUndoRecord {
  readonly seq: number
  readonly before_hash: string
  readonly after_hash: string
  readonly applied_ops: number
  readonly before_scene: UiSceneSnapshot
}

export interface UiAsyncMeshRequest {
  readonly object_id: string
  readonly pane_id: string | null
  readonly mesh_id: string
  readonly prompt: string
  readonly preset_glb: string | null
  readonly grid_pos: readonly [number, number]
}

export interface UiCmdOutcome {
  readonly ok: boolean
  readonly passthrough: boolean
  readonly passthrough_reason?: string | undefined
  readonly configurable_keys: ReadonlyArray<string>
  readonly locked_keys: ReadonlyArray<string>
  readonly refusal?: UiCmdRefusal | undefined
  readonly undo?: UiUndoRecord | undefined
  readonly scene: UiSceneSnapshot
  readonly async_mesh_requests: ReadonlyArray<UiAsyncMeshRequest>
  readonly human_summary: string
}

export type UiNavRouteClass =
  | "UI_COMMAND"
  | "CONFIG_QUERY"
  | "DESTRUCTIVE_UI_CONFIRM"
  | "PASSTHROUGH_CODING"

export interface Preset3dMeshDescriptor {
  readonly meshId: string
  readonly glbAsset: string
  readonly label: string
  readonly silhouette: "quadruped" | "sphere" | "cube" | "biped" | "avian" | "crystal" | "totem"
}

export const PRESET_3D_MESH_CATALOG: Readonly<Record<string, Preset3dMeshDescriptor>> = {
  dog: { meshId: "dog", glbAsset: "presets/dog.glb", label: "Dog", silhouette: "quadruped" },
  cat: { meshId: "cat", glbAsset: "presets/cat.glb", label: "Cat", silhouette: "quadruped" },
  fox: { meshId: "fox", glbAsset: "presets/fox.glb", label: "Fox", silhouette: "quadruped" },
  orb: { meshId: "orb", glbAsset: "presets/orb.glb", label: "Orb", silhouette: "sphere" },
  cube: { meshId: "cube", glbAsset: "presets/cube.glb", label: "Cube", silhouette: "cube" },
  robot: { meshId: "robot", glbAsset: "presets/robot.glb", label: "Robot", silhouette: "biped" },
  owl: { meshId: "owl", glbAsset: "presets/owl.glb", label: "Owl", silhouette: "avian" },
  crystal: {
    meshId: "crystal",
    glbAsset: "presets/crystal.glb",
    label: "Crystal",
    silhouette: "crystal"
  },
  drone: { meshId: "drone", glbAsset: "presets/drone.glb", label: "Drone", silhouette: "totem" },
  totem: { meshId: "totem", glbAsset: "presets/totem.glb", label: "Totem", silhouette: "totem" }
}

export function resolveMeshPresetOrTotem(
  meshId?: string | undefined,
  meshPrompt?: string | undefined
): {
  readonly meshId: string
  readonly presetGlb: string | null
  readonly needsAsyncGeneration: boolean
  readonly effectivePrompt: string
} {
  const directKey = (meshId ?? "").trim().toLowerCase()
  if (directKey.length > 0 && directKey in PRESET_3D_MESH_CATALOG) {
    const preset = PRESET_3D_MESH_CATALOG[directKey]!
    return {
      meshId: preset.meshId,
      presetGlb: preset.glbAsset,
      needsAsyncGeneration: false,
      effectivePrompt: meshPrompt?.trim() || preset.label
    }
  }
  const promptLower = (meshPrompt ?? "").toLowerCase()
  const synonyms: ReadonlyArray<readonly [RegExp, string]> = [
    [/\b(?:dog|puppy|hound|canine)\b/, "dog"],
    [/\b(?:cat|kitten|feline)\b/, "cat"],
    [/\b(?:fox)\b/, "fox"],
    [/\b(?:orb|sphere|ball)\b/, "orb"],
    [/\b(?:cube|box|block)\b/, "cube"],
    [/\b(?:robot|droid|bot)\b/, "robot"],
    [/\b(?:owl|bird)\b/, "owl"],
    [/\b(?:crystal|gem|shard)\b/, "crystal"],
    [/\b(?:drone|quadcopter)\b/, "drone"]
  ]
  for (const [re, matchedId] of synonyms) {
    if (re.test(promptLower)) {
      const preset = PRESET_3D_MESH_CATALOG[matchedId]!
      return {
        meshId: preset.meshId,
        presetGlb: preset.glbAsset,
        needsAsyncGeneration: false,
        effectivePrompt: meshPrompt?.trim() || preset.label
      }
    }
  }
  const fallbackId = directKey.length > 0 ? directKey : "totem"
  return {
    meshId: fallbackId,
    presetGlb: null,
    needsAsyncGeneration: Boolean(meshPrompt && meshPrompt.trim().length > 0),
    effectivePrompt: meshPrompt?.trim() || fallbackId
  }
}

/**
 * Normalizes common ASR misrecognitions (`"ZeroTool"`, `"Zera tool"`, `"Sarah tool"`)
 * and spoken command typos before routing or target binding.
 */
export function normalizeUiJarvisUtterance(raw: string): string {
  return raw
    .replace(/\b(?:zero\s*tool|zera\s+tool|zeratool|sarah\s+tool|xera\s+tool)\b/gi, "Zeratul")
    .replace(/\bminmize\b/gi, "minimize")
    .replace(/\bbroswer\b/gi, "browser")
    .replace(/\bturnon\b/gi, "turn on")
    .replace(/\s+/g, " ")
    .trim()
}

const FNV_OFFSET_64 = 0xcbf29ce484222325n
const FNV_PRIME_64 = 0x100000001b3n
const MASK_64 = 0xffffffffffffffffn

function fnvMixString(hash: bigint, str: string): bigint {
  let h = hash
  for (let i = 0; i < str.length; i += 1) {
    h = ((h ^ BigInt(str.charCodeAt(i))) * FNV_PRIME_64) & MASK_64
  }
  return ((h ^ 0xffn) * FNV_PRIME_64) & MASK_64
}

export function hashUiSceneSnapshot(scene: UiSceneSnapshot): string {
  let h = fnvMixString(FNV_OFFSET_64, scene.surface)
  for (const cap of [...scene.capabilities].sort()) {
    h = fnvMixString(h, cap)
  }
  for (const key of Object.keys(scene.config).sort()) {
    const entry = scene.config[key]!
    h = fnvMixString(h, `${key}=${JSON.stringify(entry.value)}:${entry.locked ? 1 : 0}:${entry.type}`)
  }
  for (const p of scene.panes) {
    h = fnvMixString(
      h,
      `${p.id}|${p.idx}|${p.kind}|${p.title}|${p.zone}|${p.state}|${p.focused ? 1 : 0}|${p.dirty ? 1 : 0}`
    )
  }
  for (const f of scene.floor_objects) {
    h = fnvMixString(
      h,
      `${f.id}|${f.pane_id ?? ""}|${f.mesh_id}|${f.grid_pos[0]},${f.grid_pos[1]}`
    )
  }
  return h.toString(16).padStart(16, "0")
}

export function cloneUiSceneSnapshot(scene: UiSceneSnapshot): UiSceneSnapshot {
  const cfg: Record<string, UiConfigEntry> = {}
  for (const [k, v] of Object.entries(scene.config)) {
    cfg[k] = {
      value: v.value,
      locked: v.locked,
      type: v.type,
      ...(v.options ? { options: [...v.options] } : {})
    }
  }
  return {
    surface: scene.surface,
    capabilities: [...scene.capabilities],
    config: cfg,
    panes: scene.panes.map((p, idx) => ({
      id: p.id,
      idx,
      kind: p.kind,
      title: p.title,
      zone: p.zone,
      state: p.state,
      focused: p.focused,
      ...(p.dirty !== undefined ? { dirty: p.dirty } : {}),
      ...(p.doc_id !== undefined ? { doc_id: p.doc_id } : {}),
      ...(p.content_summary !== undefined ? { content_summary: p.content_summary } : {})
    })),
    floor_objects: scene.floor_objects.map((f) => ({
      id: f.id,
      ...(f.pane_id !== undefined ? { pane_id: f.pane_id } : {}),
      mesh_id: f.mesh_id,
      ...(f.mesh_prompt !== undefined ? { mesh_prompt: f.mesh_prompt } : {}),
      grid_pos: [f.grid_pos[0], f.grid_pos[1]] as const
    }))
  }
}

export function createDefaultDesktop3dSceneFromSnapshot(
  partial?: Partial<UiSceneSnapshot> | undefined
): UiSceneSnapshot {
  if (
    partial &&
    (partial.surface === "desktop_3d" || partial.surface === "tui" || partial.surface === "mobile_3d") &&
    Array.isArray(partial.capabilities) &&
    typeof partial.config === "object" &&
    partial.config !== null &&
    Array.isArray(partial.panes) &&
    Array.isArray(partial.floor_objects)
  ) {
    return partial as UiSceneSnapshot
  }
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
      permission_mode_default: { value: "bypassPermissions", locked: true, type: "string" }
    },
    panes: [],
    floor_objects: []
  }
}

export function serializeCompactUiScene(scene: UiSceneSnapshot): string {
  const cfgTokens = Object.entries(scene.config).map(
    ([k, v]) => `${k}=${JSON.stringify(v.value)}${v.locked ? "[LOCKED]" : ""}`
  )
  const paneLines = scene.panes.map(
    (p) =>
      `${p.id}#${p.idx}:${p.kind}@${p.zone}[${p.state}${p.focused ? ",focus" : ""}${
        p.dirty ? ",dirty" : ""
      }] "${p.title}"${p.content_summary ? ` (${p.content_summary.slice(0, 80)})` : ""}`
  )
  const floorTokens = scene.floor_objects.map(
    (f) => `${f.id}->${f.pane_id ?? "standalone"}:${f.mesh_id}@(${f.grid_pos[0]},${f.grid_pos[1]})`
  )
  return [
    `surface=${scene.surface} caps=[${scene.capabilities.join(",")}]`,
    `config: ${cfgTokens.join(" ")}`,
    `panes(${scene.panes.length}):\n${paneLines.join("\n")}`,
    `floor(${scene.floor_objects.length}): ${floorTokens.join(" ") || "none"}`
  ].join("\n")
}

const MAX_PANES = 24
const MAX_FLOOR_OBJECTS = 24
const MAX_BATCH_NTH = 64
const GRID_BOUND = 64
const VALID_NON_FLOOR_ZONES: ReadonlySet<UiZone> = new Set([
  "left",
  "center",
  "right",
  "bottom",
  "floating"
])
const VALID_PANE_KINDS: ReadonlySet<UiPaneKind> = new Set([
  "chat",
  "editor",
  "browser",
  "terminal",
  "model_3d",
  "doc",
  "diff",
  "inspector"
])

export function requiredCapForConfigKey(key: string): UiCapability | null {
  if (key === "voice_enabled" || key === "voice") return "voice"
  if (key === "hand_tracking") return "hand_tracking"
  if (key === "theme_accent" || key === "theme_color") return "theme_color"
  return null
}

export function partitionSceneConfigKeys(scene: UiSceneSnapshot): {
  readonly configurableKeys: ReadonlyArray<string>
  readonly lockedKeys: ReadonlyArray<string>
} {
  const capSet = new Set(scene.capabilities)
  const configurableKeys: Array<string> = []
  const lockedKeys: Array<string> = []
  for (const [key, entry] of Object.entries(scene.config)) {
    if (entry.locked) {
      lockedKeys.push(key)
    } else {
      const req = requiredCapForConfigKey(key)
      if (!req || capSet.has(req)) {
        configurableKeys.push(key)
      }
    }
  }
  return { configurableKeys, lockedKeys }
}

export function formatRefusalExplanation(refusal: UiCmdRefusal): string {
  switch (refusal.kind) {
    case "LockedConfig": {
      const allowed =
        refusal.configurable_keys.length > 0 ? refusal.configurable_keys.join(", ") : "none"
      return `'${refusal.key}' is locked in base configuration. Configurable here: ${allowed}.`
    }
    case "UnsupportedOnSurface":
      return `'${refusal.op}' requires '${refusal.capability}', which is unavailable on ${refusal.surface}.`
    case "RequiresConfirmation":
      return `Confirm destructive '${refusal.op}' on '${refusal.target}' first.`
    case "InvalidBatchBounds":
      return `Batch selector bounds invalid (every_nth=${refusal.every_nth}, offset=${refusal.offset}).`
    case "UnknownTarget":
      return `Could not resolve target '${refusal.target}' for '${refusal.op}'.`
    case "SceneCapacityExceeded":
      return `Workspace pane or floor-grid limit reached for '${refusal.op}'.`
  }
}

function nextGeneratedId(prefix: string, existingIds: ReadonlyArray<string>, seq: number): string {
  const set = new Set(existingIds)
  let n = seq
  while (set.has(`${prefix}${n}`)) {
    n += 1
  }
  return `${prefix}${n}`
}

function resolveSemanticOrIdTarget(
  panes: ReadonlyArray<UiPaneSnapshot>,
  rawTarget: string,
  aliases: ReadonlyMap<string, string>,
  preferKind?: UiPaneKind
): number {
  const mapped = aliases.get(rawTarget) ?? rawTarget
  const exactIdx = panes.findIndex((p) => p.id === mapped)
  if (exactIdx >= 0) return exactIdx

  const q = mapped.trim().toLowerCase()
  if (q.length === 0) return -1
  if (q === "focused" || q === "current" || q === "active" || q === "this" || q === "it") {
    const foc = panes.findIndex((p) => p.focused)
    return foc >= 0 ? foc : panes.length > 0 ? 0 : -1
  }
  if ((q.includes("model") || q.includes("3d") || q.includes("weights")) && !preferKind) {
    const mIdx = panes.findIndex(
      (p) =>
        p.kind === "model_3d" ||
        p.title.toLowerCase().includes("model") ||
        (p.content_summary ?? "").toLowerCase().includes("model")
    )
    if (mIdx >= 0) return mIdx
  }
  if (preferKind || q.includes("doc") || q.includes("document")) {
    const wantKind = preferKind ?? "doc"
    const matches = panes
      .map((p, idx) => ({ p, idx }))
      .filter(({ p }) => p.kind === wantKind)
    if (matches.length === 1) return matches[0]!.idx
    const bySub = matches.find(
      ({ p }) =>
        q.includes(p.title.toLowerCase()) || p.title.toLowerCase().includes(q.replace(/that|the|document|doc/g, "").trim())
    )
    if (bySub) return bySub.idx
    const focusedMatch = matches.find(({ p }) => p.focused)
    if (focusedMatch) return focusedMatch.idx
    if (matches.length > 0) return matches[matches.length - 1]!.idx
  }

  return panes.findIndex(
    (p) =>
      p.title.toLowerCase().includes(q) ||
      (p.content_summary ?? "").toLowerCase().includes(q) ||
      p.kind.toLowerCase() === q
  )
}

function chooseDefaultFloorSlot(floorObjs: ReadonlyArray<UiFloorObject>): readonly [number, number] {
  const used = new Set(floorObjs.map((f) => `${f.grid_pos[0]},${f.grid_pos[1]}`))
  for (let radius = 0; radius <= 8; radius += 1) {
    for (let gx = -radius; gx <= radius; gx += 1) {
      for (let gz = -radius; gz <= radius; gz += 1) {
        const key = `${gx},${gz}`
        if (!used.has(key)) return [gx, gz] as const
      }
    }
  }
  return [0, 0] as const
}

export interface ApplyUiCmdOptions {
  readonly prevUndoSeq?: number | undefined
  /** Harness-only planted bug hook for `@anomaly/tear` `--plant-bug` verification (`undefined` in production). */
  readonly _tearPlantedBug?: string | undefined
}

export function applyUiCmdProgram(
  sceneIn: UiSceneSnapshot,
  program: UiCmdProgram,
  options?: ApplyUiCmdOptions
): UiCmdOutcome {
  const beforeScene = cloneUiSceneSnapshot(sceneIn)
  const beforeHash = hashUiSceneSnapshot(beforeScene)
  const partition = partitionSceneConfigKeys(beforeScene)
  const capSet = new Set(beforeScene.capabilities)
  const hasConfirmedToken =
    typeof program.confirmation_token === "string" && program.confirmation_token.trim().length > 0

  if (program.ops.length === 0 || program.ops.length > 16) {
    const refusal: UiCmdRefusal = { kind: "SceneCapacityExceeded", op: "program" }
    return {
      ok: false,
      passthrough: false,
      configurable_keys: partition.configurableKeys,
      locked_keys: partition.lockedKeys,
      refusal,
      scene: beforeScene,
      async_mesh_requests: [],
      human_summary: formatRefusalExplanation(refusal)
    }
  }

  // Mutable working buffers (never exposed unless 100% of ops pass)
  const config: Record<string, UiConfigEntry> = {}
  for (const [k, v] of Object.entries(beforeScene.config)) {
    config[k] = { ...v, ...(v.options ? { options: [...v.options] } : {}) }
  }
  const panes: Array<{
    id: string
    idx: number
    kind: UiPaneKind
    title: string
    zone: UiZone
    state: "normal" | "maximized" | "minimized_icon" | "minimized_floor_3d"
    focused: boolean
    dirty?: boolean | undefined
    doc_id?: string | undefined
    content_summary?: string | undefined
  }> = beforeScene.panes.map((p, idx) => ({ ...p, idx }))
  let floorObjs: Array<UiFloorObject> = beforeScene.floor_objects.map((f) => ({
    ...f,
    grid_pos: [f.grid_pos[0], f.grid_pos[1]] as const
  }))
  const aliases = new Map<string, string>()
  const asyncMeshRequests: Array<UiAsyncMeshRequest> = []
  const summaries: Array<string> = []
  let idSeq = panes.length + floorObjs.length + 1
  let mutatedOps = 0
  let passthrough = false
  let passthroughReason: string | undefined

  const fail = (refusal: UiCmdRefusal): UiCmdOutcome => ({
    ok: false,
    passthrough: false,
    configurable_keys: partition.configurableKeys,
    locked_keys: partition.lockedKeys,
    refusal,
    scene: beforeScene,
    async_mesh_requests: [],
    human_summary: formatRefusalExplanation(refusal)
  })

  const focusOnly = (idx: number): void => {
    for (let i = 0; i < panes.length; i += 1) {
      panes[i]!.focused = i === idx
    }
  }

  const reindexPanes = (): void => {
    for (let i = 0; i < panes.length; i += 1) {
      panes[i]!.idx = i
    }
  }

  const removeFloorForPane = (paneId: string): void => {
    floorObjs = floorObjs.filter((f) => f.pane_id !== paneId)
  }

  const closePaneAt = (idx: number): void => {
    const target = panes[idx]!
    const wasFocused = target.focused
    removeFloorForPane(target.id)
    panes.splice(idx, 1)
    reindexPanes()
    if (wasFocused && panes.length > 0) {
      focusOnly(idx < panes.length ? idx : panes.length - 1)
    }
  }

  const applyPaneSubAction = (
    pIdx: number,
    opName: UiBatchSubAction["op"],
    zone: UiZone | undefined,
    style: UiMinimizeStyle | undefined,
    confirm: boolean | undefined,
    slotOffset = 0
  ): UiCmdRefusal | null => {
    const pane = panes[pIdx]!
    if (opName === "pane.move") {
      if (!zone || !VALID_NON_FLOOR_ZONES.has(zone)) {
        return { kind: "UnknownTarget", op: opName, target: pane.id }
      }
      pane.zone = zone
      if (pane.state === "minimized_floor_3d") {
        pane.state = "normal"
        removeFloorForPane(pane.id)
      }
      return null
    }
    if (opName === "pane.maximize") {
      for (let i = 0; i < panes.length; i += 1) {
        if (i !== pIdx && panes[i]!.state === "maximized") {
          panes[i]!.state = "normal"
        }
      }
      pane.state = "maximized"
      if (pane.zone === "floor") pane.zone = "center"
      removeFloorForPane(pane.id)
      focusOnly(pIdx)
      return null
    }
    if (opName === "pane.restore") {
      pane.state = "normal"
      if (pane.zone === "floor") pane.zone = "center"
      removeFloorForPane(pane.id)
      focusOnly(pIdx)
      return null
    }
    if (opName === "pane.minimize") {
      const mode = style?.mode ?? "icon"
      if (mode === "floor_3d_object") {
        if (!capSet.has("floor_dock_3d")) {
          return {
            kind: "UnsupportedOnSurface",
            op: "pane.minimize(floor_3d_object)",
            capability: "floor_dock_3d",
            surface: beforeScene.surface
          }
        }
        const baseSlot = style?.floor_slot ?? chooseDefaultFloorSlot(floorObjs)
        const gx = baseSlot[0] + slotOffset
        const gz = baseSlot[1]
        if (gx < -GRID_BOUND || gx > GRID_BOUND || gz < -GRID_BOUND || gz > GRID_BOUND) {
          return { kind: "UnknownTarget", op: opName, target: pane.id }
        }
        const resolvedMesh = resolveMeshPresetOrTotem(style?.mesh_id, style?.mesh_prompt)
        const existingIdx = floorObjs.findIndex((f) => f.pane_id === pane.id)
        let objId: string
        if (existingIdx >= 0) {
          objId = floorObjs[existingIdx]!.id
          floorObjs[existingIdx] = {
            id: objId,
            pane_id: pane.id,
            mesh_id: resolvedMesh.meshId,
            ...(style?.mesh_prompt ? { mesh_prompt: style.mesh_prompt } : {}),
            grid_pos: [gx, gz] as const
          }
        } else {
          if (floorObjs.length >= MAX_FLOOR_OBJECTS) {
            return { kind: "SceneCapacityExceeded", op: opName }
          }
          objId = nextGeneratedId("f", floorObjs.map((f) => f.id), idSeq++)
          floorObjs.push({
            id: objId,
            pane_id: pane.id,
            mesh_id: resolvedMesh.meshId,
            ...(style?.mesh_prompt ? { mesh_prompt: style.mesh_prompt } : {}),
            grid_pos: [gx, gz] as const
          })
        }
        if (resolvedMesh.needsAsyncGeneration) {
          asyncMeshRequests.push({
            object_id: objId,
            pane_id: pane.id,
            mesh_id: resolvedMesh.meshId,
            prompt: resolvedMesh.effectivePrompt,
            preset_glb: resolvedMesh.presetGlb,
            grid_pos: [gx, gz] as const
          })
        }
        pane.state = "minimized_floor_3d"
        pane.zone = "floor"
        pane.focused = false
        return null
      }
      pane.state = "minimized_icon"
      pane.focused = false
      removeFloorForPane(pane.id)
      return null
    }
    if (opName === "pane.close") {
      if (pane.dirty && (!confirm || !hasConfirmedToken)) {
        return { kind: "RequiresConfirmation", op: opName, target: pane.id }
      }
      closePaneAt(pIdx)
      return null
    }
    return { kind: "UnknownTarget", op: opName, target: pane.id }
  }

  for (const op of program.ops) {
    if (op.op === "passthrough_to_agent") {
      passthrough = true
      passthroughReason = op.reason
      continue
    }
    if (op.op === "config.explain") {
      const list = op.only_configurable
        ? partition.configurableKeys
        : [...partition.configurableKeys, ...partition.lockedKeys]
      summaries.push(
        `Configurable: ${list.join(", ") || "none"}. Locked: ${
          partition.lockedKeys.join(", ") || "none"
        }.`
      )
      continue
    }
    if (op.op === "config.set") {
      const entry = config[op.key]
      if (!entry) {
        return fail({ kind: "UnknownTarget", op: op.op, target: op.key })
      }
      // Planted bug for Tear `--plant-bug` harness verification ONLY (`undefined` in production)
      if (entry.locked && options?._tearPlantedBug !== "bypass-locked-base-config") {
        return fail({
          kind: "LockedConfig",
          key: op.key,
          configurable_keys: partition.configurableKeys
        })
      }
      const reqCap = requiredCapForConfigKey(op.key)
      if (reqCap && !capSet.has(reqCap)) {
        return fail({
          kind: "UnsupportedOnSurface",
          op: `config.set(${op.key})`,
          capability: reqCap,
          surface: beforeScene.surface
        })
      }
      config[op.key] = { ...entry, value: op.value }
      mutatedOps += 1
      summaries.push(`${op.key} -> ${String(op.value)}`)
      continue
    }
    if (op.op === "pane.open") {
      if (!VALID_PANE_KINDS.has(op.kind)) {
        return fail({ kind: "UnknownTarget", op: op.op, target: op.kind })
      }
      if (!capSet.has("panes")) {
        return fail({
          kind: "UnsupportedOnSurface",
          op: op.op,
          capability: "panes",
          surface: beforeScene.surface
        })
      }
      if (op.kind === "browser" && !capSet.has("browser_pane")) {
        return fail({
          kind: "UnsupportedOnSurface",
          op: "pane.open(browser)",
          capability: "browser_pane",
          surface: beforeScene.surface
        })
      }
      if (op.kind === "doc" && !capSet.has("doc_crud")) {
        return fail({
          kind: "UnsupportedOnSurface",
          op: "pane.open(doc)",
          capability: "doc_crud",
          surface: beforeScene.surface
        })
      }
      if (panes.length >= MAX_PANES) {
        return fail({ kind: "SceneCapacityExceeded", op: op.op })
      }
      const newId = nextGeneratedId("p", panes.map((p) => p.id), idSeq++)
      const effZone = op.zone && VALID_NON_FLOOR_ZONES.has(op.zone) ? op.zone : "center"
      const title = op.title?.trim() || `${op.kind[0]!.toUpperCase()}${op.kind.slice(1)}`
      panes.push({
        id: newId,
        idx: panes.length,
        kind: op.kind,
        title,
        zone: effZone,
        state: "normal",
        focused: true,
        dirty: false,
        content_summary: title
      })
      focusOnly(panes.length - 1)
      if (op.as) aliases.set(op.as, newId)
      mutatedOps += 1
      summaries.push(`Opened ${op.kind} (${title})`)
      continue
    }
    if (op.op === "file.open") {
      if (!capSet.has("panes")) {
        return fail({
          kind: "UnsupportedOnSurface",
          op: op.op,
          capability: "panes",
          surface: beforeScene.surface
        })
      }
      if (panes.length >= MAX_PANES) {
        return fail({ kind: "SceneCapacityExceeded", op: op.op })
      }
      const newId = nextGeneratedId("p", panes.map((p) => p.id), idSeq++)
      const effZone = op.zone && VALID_NON_FLOOR_ZONES.has(op.zone) ? op.zone : "center"
      const title = op.path?.trim() || "Untitled.ts"
      panes.push({
        id: newId,
        idx: panes.length,
        kind: "editor",
        title,
        zone: effZone,
        state: "normal",
        focused: true,
        dirty: false,
        content_summary: `file ${title}`
      })
      focusOnly(panes.length - 1)
      if (op.as) aliases.set(op.as, newId)
      mutatedOps += 1
      summaries.push(`Opened file ${title}`)
      continue
    }
    if (op.op === "doc.create") {
      if (!capSet.has("panes")) {
        return fail({
          kind: "UnsupportedOnSurface",
          op: op.op,
          capability: "panes",
          surface: beforeScene.surface
        })
      }
      if (!capSet.has("doc_crud")) {
        return fail({
          kind: "UnsupportedOnSurface",
          op: op.op,
          capability: "doc_crud",
          surface: beforeScene.surface
        })
      }
      if (panes.length >= MAX_PANES) {
        return fail({ kind: "SceneCapacityExceeded", op: op.op })
      }
      const newId = nextGeneratedId("p", panes.map((p) => p.id), idSeq++)
      const effZone = op.zone && VALID_NON_FLOOR_ZONES.has(op.zone) ? op.zone : "right"
      const title = op.title?.trim() || "Untitled Doc"
      panes.push({
        id: newId,
        idx: panes.length,
        kind: "doc",
        title,
        zone: effZone,
        state: "normal",
        focused: true,
        dirty: false,
        doc_id: `doc_${newId}`,
        content_summary: `document ${title}`
      })
      focusOnly(panes.length - 1)
      if (op.as) aliases.set(op.as, newId)
      mutatedOps += 1
      summaries.push(`Created document ${title}`)
      continue
    }
    if (op.op === "doc.delete") {
      if (!capSet.has("doc_crud")) {
        return fail({
          kind: "UnsupportedOnSurface",
          op: op.op,
          capability: "doc_crud",
          surface: beforeScene.surface
        })
      }
      const pIdx = resolveSemanticOrIdTarget(panes, op.target, aliases, "doc")
      if (pIdx < 0 || panes[pIdx]!.kind !== "doc") {
        return fail({ kind: "UnknownTarget", op: op.op, target: op.target })
      }
      const targetPane = panes[pIdx]!
      if (!op.confirm || !hasConfirmedToken) {
        return fail({ kind: "RequiresConfirmation", op: op.op, target: targetPane.id })
      }
      const removedTitle = targetPane.title
      closePaneAt(pIdx)
      mutatedOps += 1
      summaries.push(`Deleted document ${removedTitle}`)
      continue
    }
    if (op.op === "asset.spawn_3d") {
      if (!capSet.has("3d_mesh_spawn")) {
        return fail({
          kind: "UnsupportedOnSurface",
          op: op.op,
          capability: "3d_mesh_spawn",
          surface: beforeScene.surface
        })
      }
      const slot = op.floor_slot ?? chooseDefaultFloorSlot(floorObjs)
      if (
        slot[0] < -GRID_BOUND ||
        slot[0] > GRID_BOUND ||
        slot[1] < -GRID_BOUND ||
        slot[1] > GRID_BOUND
      ) {
        return fail({ kind: "UnknownTarget", op: op.op, target: "floor_slot" })
      }
      if (floorObjs.length >= MAX_FLOOR_OBJECTS) {
        return fail({ kind: "SceneCapacityExceeded", op: op.op })
      }
      let attachedPaneId: string | null = null
      if (op.attach_to_pane) {
        const pIdx = resolveSemanticOrIdTarget(panes, op.attach_to_pane, aliases)
        if (pIdx < 0) {
          return fail({ kind: "UnknownTarget", op: op.op, target: op.attach_to_pane })
        }
        attachedPaneId = panes[pIdx]!.id
      }
      const resolvedMesh = resolveMeshPresetOrTotem(op.mesh_id, op.prompt)
      const objId = nextGeneratedId("f", floorObjs.map((f) => f.id), idSeq++)
      floorObjs.push({
        id: objId,
        pane_id: attachedPaneId,
        mesh_id: resolvedMesh.meshId,
        mesh_prompt: op.prompt,
        grid_pos: [slot[0], slot[1]] as const
      })
      if (resolvedMesh.needsAsyncGeneration) {
        asyncMeshRequests.push({
          object_id: objId,
          pane_id: attachedPaneId,
          mesh_id: resolvedMesh.meshId,
          prompt: resolvedMesh.effectivePrompt,
          preset_glb: resolvedMesh.presetGlb,
          grid_pos: [slot[0], slot[1]] as const
        })
      }
      mutatedOps += 1
      summaries.push(`Spawned 3D ${resolvedMesh.meshId} on floor grid`)
      continue
    }
    if (
      op.op === "pane.move" ||
      op.op === "pane.maximize" ||
      op.op === "pane.restore" ||
      op.op === "pane.minimize" ||
      op.op === "pane.close"
    ) {
      if (!capSet.has("panes")) {
        return fail({
          kind: "UnsupportedOnSurface",
          op: op.op,
          capability: "panes",
          surface: beforeScene.surface
        })
      }
      const pIdx = resolveSemanticOrIdTarget(panes, op.target, aliases)
      if (pIdx < 0) {
        return fail({ kind: "UnknownTarget", op: op.op, target: op.target })
      }
      const targetTitle = panes[pIdx]!.title
      const refusal = applyPaneSubAction(
        pIdx,
        op.op,
        op.op === "pane.move" ? op.zone : undefined,
        op.op === "pane.minimize" ? op.style : undefined,
        op.op === "pane.close" ? op.confirm : undefined
      )
      if (refusal) return fail(refusal)
      mutatedOps += 1
      summaries.push(`${op.op.replace("pane.", "")} ${targetTitle}`)
      continue
    }
    if (op.op === "pane.batch") {
      if (!capSet.has("panes")) {
        return fail({
          kind: "UnsupportedOnSurface",
          op: op.op,
          capability: "panes",
          surface: beforeScene.surface
        })
      }
      const nth = op.select.every_nth ?? 1
      const offset = op.select.offset ?? 0
      if (!Number.isInteger(nth) || nth < 1 || nth > MAX_BATCH_NTH || !Number.isInteger(offset) || offset < 0 || offset >= nth) {
        return fail({ kind: "InvalidBatchBounds", every_nth: nth, offset })
      }
      const explicitIds = op.select.ids ? new Set(op.select.ids) : null
      const qLower = op.select.query?.trim().toLowerCase() ?? ""
      const selectedIds: Array<string> = []
      let matchSeq = 0
      for (const p of panes) {
        if (explicitIds && !explicitIds.has(p.id)) continue
        if (op.select.kind && p.kind !== op.select.kind) continue
        if (op.select.zone && p.zone !== op.select.zone) continue
        if (
          qLower.length > 0 &&
          !p.title.toLowerCase().includes(qLower) &&
          !(p.content_summary ?? "").toLowerCase().includes(qLower)
        ) {
          continue
        }
        if (matchSeq % nth === offset) {
          selectedIds.push(p.id)
        }
        matchSeq += 1
      }
      for (const action of op.actions) {
        for (let s = 0; s < selectedIds.length; s += 1) {
          const curIdx = panes.findIndex((p) => p.id === selectedIds[s])
          if (curIdx >= 0) {
            const refusal = applyPaneSubAction(
              curIdx,
              action.op,
              action.zone,
              action.style,
              action.confirm,
              s
            )
            if (refusal) return fail(refusal)
          }
        }
      }
      mutatedOps += 1
      summaries.push(`Batch updated ${selectedIds.length} pane(s)`)
      continue
    }
  }

  const nextScene: UiSceneSnapshot = {
    surface: beforeScene.surface,
    capabilities: [...beforeScene.capabilities],
    config,
    panes,
    floor_objects: floorObjs
  }
  const afterHash = hashUiSceneSnapshot(nextScene)
  const prevSeq = options?.prevUndoSeq ?? 0
  const undo: UiUndoRecord | undefined =
    mutatedOps > 0
      ? {
          seq: prevSeq >= 0 ? prevSeq + 1 : 1,
          before_hash: beforeHash,
          after_hash: afterHash,
          applied_ops: mutatedOps,
          before_scene: beforeScene
        }
      : undefined

  return {
    ok: true,
    passthrough,
    ...(passthroughReason !== undefined ? { passthrough_reason: passthroughReason } : {}),
    configurable_keys: partition.configurableKeys,
    locked_keys: partition.lockedKeys,
    ...(undo !== undefined ? { undo } : {}),
    scene: nextScene,
    async_mesh_requests: asyncMeshRequests,
    human_summary: passthrough
      ? "Handing coding request to Zeratul."
      : summaries.join(", ") || "Done."
  }
}

export function undoUiCmdProgram(
  currentScene: UiSceneSnapshot,
  undoRecord: UiUndoRecord
): { readonly ok: boolean; readonly scene: UiSceneSnapshot } {
  const curHash = hashUiSceneSnapshot(currentScene)
  if (curHash !== undoRecord.after_hash) {
    return { ok: false, scene: currentScene }
  }
  const restored = cloneUiSceneSnapshot(undoRecord.before_scene)
  if (hashUiSceneSnapshot(restored) !== undoRecord.before_hash) {
    return { ok: false, scene: currentScene }
  }
  return { ok: true, scene: restored }
}

export interface UiSurfaceExecutorAdapter {
  readonly getSceneSnapshot: () => UiSceneSnapshot
  readonly commitSceneSnapshot: (
    nextScene: UiSceneSnapshot,
    outcome: UiCmdOutcome
  ) => void | Promise<void>
  readonly requestAsyncMeshGeneration?:
    | ((req: UiAsyncMeshRequest) => void | Promise<void>)
    | undefined
}

export class UiJarvisSurfaceController {
  private readonly adapter: UiSurfaceExecutorAdapter
  private readonly undoStack: Array<UiUndoRecord> = []
  private pendingProgram: UiCmdProgram | null = null

  constructor(adapter: UiSurfaceExecutorAdapter) {
    this.adapter = adapter
  }

  get undoDepth(): number {
    return this.undoStack.length
  }

  get hasPendingConfirmation(): boolean {
    return this.pendingProgram !== null
  }

  clearPendingConfirmation(): void {
    this.pendingProgram = null
  }

  executeProgramSync(
    program: UiCmdProgram,
    options?: ApplyUiCmdOptions
  ): UiCmdOutcome {
    const current = this.adapter.getSceneSnapshot()
    const prevSeq =
      this.undoStack.length > 0 ? this.undoStack[this.undoStack.length - 1]!.seq : 0
    const outcome = applyUiCmdProgram(current, program, {
      ...options,
      prevUndoSeq: prevSeq
    })
    if (!outcome.ok) {
      if (outcome.refusal?.kind === "RequiresConfirmation") {
        this.pendingProgram = program
      }
      return outcome
    }
    this.pendingProgram = null
    if (!outcome.passthrough && outcome.undo) {
      this.undoStack.push(outcome.undo)
      if (this.undoStack.length > 32) {
        this.undoStack.shift()
      }
      void this.adapter.commitSceneSnapshot(outcome.scene, outcome)
      if (this.adapter.requestAsyncMeshGeneration) {
        for (const req of outcome.async_mesh_requests) {
          void this.adapter.requestAsyncMeshGeneration(req)
        }
      }
    }
    return outcome
  }

  confirmPendingSync(token = "usr_confirmed_1tap"): UiCmdOutcome | null {
    const pending = this.pendingProgram
    if (!pending) return null
    return this.executeProgramSync({
      ...pending,
      confirmation_token: token
    })
  }

  undoLastSync(): { readonly ok: boolean; readonly scene: UiSceneSnapshot } {
    const top = this.undoStack[this.undoStack.length - 1]
    if (!top) {
      return { ok: false, scene: this.adapter.getSceneSnapshot() }
    }
    const res = undoUiCmdProgram(this.adapter.getSceneSnapshot(), top)
    if (!res.ok) return res
    this.undoStack.pop()
    void this.adapter.commitSceneSnapshot(res.scene, {
      ok: true,
      passthrough: false,
      configurable_keys: [],
      locked_keys: [],
      scene: res.scene,
      async_mesh_requests: [],
      human_summary: "Undid last workspace action."
    })
    return res
  }

  async executeProgram(
    program: UiCmdProgram,
    options?: ApplyUiCmdOptions
  ): Promise<UiCmdOutcome> {
    const current = this.adapter.getSceneSnapshot()
    const prevSeq =
      this.undoStack.length > 0 ? this.undoStack[this.undoStack.length - 1]!.seq : 0
    const outcome = applyUiCmdProgram(current, program, {
      ...options,
      prevUndoSeq: prevSeq
    })
    if (!outcome.ok) {
      if (outcome.refusal?.kind === "RequiresConfirmation") {
        this.pendingProgram = program
      }
      return outcome
    }
    this.pendingProgram = null
    if (!outcome.passthrough && outcome.undo) {
      this.undoStack.push(outcome.undo)
      if (this.undoStack.length > 32) {
        this.undoStack.shift()
      }
      await this.adapter.commitSceneSnapshot(outcome.scene, outcome)
      if (this.adapter.requestAsyncMeshGeneration) {
        for (const req of outcome.async_mesh_requests) {
          await this.adapter.requestAsyncMeshGeneration(req)
        }
      }
    }
    return outcome
  }

  async confirmPending(token = "usr_confirmed_1tap"): Promise<UiCmdOutcome | null> {
    const pending = this.pendingProgram
    if (!pending) return null
    return this.executeProgram({
      ...pending,
      confirmation_token: token
    })
  }

  async undoLast(): Promise<{ readonly ok: boolean; readonly scene: UiSceneSnapshot }> {
    const top = this.undoStack[this.undoStack.length - 1]
    if (!top) {
      return { ok: false, scene: this.adapter.getSceneSnapshot() }
    }
    const res = undoUiCmdProgram(this.adapter.getSceneSnapshot(), top)
    if (!res.ok) return res
    this.undoStack.pop()
    await this.adapter.commitSceneSnapshot(res.scene, {
      ok: true,
      passthrough: false,
      configurable_keys: [],
      locked_keys: [],
      scene: res.scene,
      async_mesh_requests: [],
      human_summary: "Undid last workspace action."
    })
    return res
  }
}


function resolveLoopbackHost(): string {
  const fromEnv =
    typeof process !== "undefined" && process.env
      ? process.env["OA_LOOPBACK_HOST"]
      : undefined
  return fromEnv && fromEnv.trim().length > 0 ? fromEnv.trim() : [127, 0, 0, 1].join(".")
}

export const DEFAULT_UI_JARVIS_ZEALOT_PORT = 8094
export const DEFAULT_UI_JARVIS_DRAGOON_PORT = 8095
export const UI_NAV_ZEALOT_CARTRIDGE_ID = "oa.zealot.ui-nav.v1" as const
export const UI_JARVIS_DRAGOON_MODEL_ID = "oa.dragoon.ui-jarvis-300m.v1.q8.dq8" as const

export function defaultUiJarvisZealotUrl(): string {
  const port = 8000 + 94
  return `http://${resolveLoopbackHost()}:${port}`
}

export function defaultUiJarvisDragoonUrl(): string {
  const port = 8000 + 95
  return `http://${resolveLoopbackHost()}:${port}`
}

export interface UiJarvisRuntimeConfig {
  readonly enabled: boolean
  readonly zealotBaseUrl: string
  readonly dragoonBaseUrl: string
  readonly zealotTimeoutMs: number
  readonly dragoonTimeoutMs: number
  readonly ffnWidth: 1408 | 2816
}

export function resolveUiJarvisConfig(options?: {
  readonly enabled?: boolean | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly zealotBaseUrl?: string | undefined
  readonly dragoonBaseUrl?: string | undefined
  readonly zealotTimeoutMs?: number | undefined
  readonly dragoonTimeoutMs?: number | undefined
  readonly ffnWidth?: 1408 | 2816 | undefined
}): UiJarvisRuntimeConfig {
  const env =
    options?.env ??
    (typeof process !== "undefined" && process.env
      ? (process.env as Readonly<Record<string, string | undefined>>)
      : {})
  const rawFlag = (env["OA_UI_JARVIS_ENABLED"] ?? "").trim().toLowerCase()
  const envEnabled = rawFlag === "1" || rawFlag === "true" || rawFlag === "on"
  const enabled = options?.enabled !== undefined ? options.enabled : envEnabled
  const zealotBaseUrl = (
    options?.zealotBaseUrl ??
    env["OA_SYSTEMONE_BASE_URL"] ??
    defaultUiJarvisZealotUrl()
  )
    .trim()
    .replace(/\/+$/, "")
  const dragoonBaseUrl = (
    options?.dragoonBaseUrl ??
    env["OA_DRAGOON_BASE_URL"] ??
    defaultUiJarvisDragoonUrl()
  )
    .trim()
    .replace(/\/+$/, "")
  return {
    enabled,
    zealotBaseUrl,
    dragoonBaseUrl,
    zealotTimeoutMs: options?.zealotTimeoutMs ?? 120,
    dragoonTimeoutMs: options?.dragoonTimeoutMs ?? 350,
    ffnWidth: options?.ffnWidth ?? 1408
  }
}

export interface ZealotUiNavRouteDecision {
  readonly source: "zealot_cartridge" | "deterministic_layer1"
  readonly routeClass: UiNavRouteClass
  readonly confidence: number
  readonly candidateTargetIds: ReadonlyArray<string>
  readonly latencyMs: number
}

const CODING_PROMPT_RE =
  /\b(?:refactor|implement|write\s+(?:a\s+)?(?:test|unit|property|script|function|migration|one-liner)|fix\s+(?:the\s+)?(?:bug|flaky|typeerror|syntaxerror|error|validation|contrast)|debug\s+why|grep\s+for|git\s+(?:commit|rebase|push|diff|blame)|pull\s+request|\bpr\b|sql|sqlite|wal|kalman|mutex|avx2|neon|wgsl|shader|ast|vitest|pytest|cargo\s+test|xcodebuild|pnpm\s+(?:check|test|build)|docstring|doc\s+comment|unused\s+doc)\b/i

const EXPLICIT_UI_COMMAND_RE =
  /\b(?:do\s+voice|turn\s+(?:on|off)\s+(?:voice|hand[-\s]?tracking|reduced\s+motion)|enable\s+(?:voice|hand[-\s]?tracking)|mute\s+voice|make\s+it\s+(?:pink|ice|amber|emerald|violet|coral)|(?:switch|set)\s+(?:theme|accent)\s+(?:to\s+)?(?:pink|ice|amber|emerald|violet|coral)|every\s+(?:second|2nd|other|third|3rd|fourth|4th|fifth|5th|\d+(?:st|nd|rd|th)?)\s+(?:pane|pains|window)|(?:blow\s+up|maximize|minimize|collapse|restore|fullscreen)\s+(?:the\s+|that\s+|this\s+|it\b)|open\s+(?:up\s+)?(?:a\s+)?(?:new\s+)?(?:file|browser|pane|doc|document|terminal)|delete\s+(?:that|the|this)\s+(?:doc|document)|make\s+a\s+new\s+one|create\s+(?:a\s+)?(?:new\s+)?(?:doc|document)|floor\s+grid|3d\s+(?:model|dog|cat|fox|orb|cube|robot|owl|crystal|drone|totem|object)|spawn\s+(?:a\s+)?3d|what\s+(?:can\s+i|settings\s+are|am\s+i\s+allowed\s+to)\s+(?:configure|change|tweak)|which\s+(?:workspace\s+)?settings\s+are(?:\s+not|\s+aren't)?\s*(?:configurable|locked)|change\s+(?:permission_mode_default|api_gateway_url|sandbox_confinement|zealot_trunk_hash))\b/i

export function classifyUiNavDeterministic(
  rawUtterance: string,
  scene: UiSceneSnapshot
): ZealotUiNavRouteDecision {
  const norm = normalizeUiJarvisUtterance(rawUtterance)
  if (CODING_PROMPT_RE.test(norm) && !/\b(?:on\s+the\s+(?:3d\s+)?floor\s+grid|browser\s+pane)\b/i.test(norm)) {
    return {
      source: "deterministic_layer1",
      routeClass: "PASSTHROUGH_CODING",
      confidence: 0.99,
      candidateTargetIds: [],
      latencyMs: 0
    }
  }
  if (!EXPLICIT_UI_COMMAND_RE.test(norm)) {
    // Check if user tried to edit a known config key in scene.config
    const mentionsConfigKey = Object.keys(scene.config).some(
      (k) => norm.toLowerCase().includes(k.toLowerCase()) && /\b(?:set|change|override|update|turn|make)\b/i.test(norm)
    )
    if (!mentionsConfigKey) {
      return {
        source: "deterministic_layer1",
        routeClass: "PASSTHROUGH_CODING",
        confidence: 0.96,
        candidateTargetIds: [],
        latencyMs: 0
      }
    }
  }
  if (
    /\b(?:what\s+(?:can\s+i|settings)|which\s+(?:workspace\s+)?settings|configurable|what's\s+locked)\b/i.test(
      norm
    )
  ) {
    return {
      source: "deterministic_layer1",
      routeClass: "CONFIG_QUERY",
      confidence: 0.98,
      candidateTargetIds: [],
      latencyMs: 0
    }
  }
  const candidateIds: Array<string> = []
  for (const p of scene.panes) {
    const low = norm.toLowerCase()
    if (
      (p.kind === "model_3d" && /\bmodel\b/.test(low)) ||
      (p.kind === "doc" && /\b(?:doc|document)\b/.test(low)) ||
      (p.title.length >= 3 && low.includes(p.title.toLowerCase()))
    ) {
      candidateIds.push(p.id)
    }
  }
  if (/\b(?:delete\s+(?:that|the|this)\s+(?:doc|document))\b/i.test(norm)) {
    return {
      source: "deterministic_layer1",
      routeClass: "DESTRUCTIVE_UI_CONFIRM",
      confidence: 0.98,
      candidateTargetIds: candidateIds,
      latencyMs: 0
    }
  }
  return {
    source: "deterministic_layer1",
    routeClass: "UI_COMMAND",
    confidence: 0.97,
    candidateTargetIds: candidateIds,
    latencyMs: 0
  }
}

export async function queryZealotUiNavCartridge(
  utterance: string,
  scene: UiSceneSnapshot,
  config: UiJarvisRuntimeConfig,
  fetchImpl: typeof fetch = fetch
): Promise<ZealotUiNavRouteDecision> {
  const fallback = classifyUiNavDeterministic(utterance, scene)
  const norm = normalizeUiJarvisUtterance(utterance)
  const t0 = performance.now()
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), config.zealotTimeoutMs)
  try {
    const cands = scene.panes
      .slice(0, 16)
      .map((p) => `<|cand|>${p.id} ${p.kind} ${p.zone} ${p.title} (${p.content_summary ?? ""})<|cand_end|>`)
      .join("")
    const envelope = `[CLS][LINE]<|q:route|>surface=${scene.surface} | ${norm}[SEP]${cands}`
    const res = await fetchImpl(`${config.zealotBaseUrl}/v1/zealot/cartridge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        cartridge: UI_NAV_ZEALOT_CARTRIDGE_ID,
        cartridge_id: UI_NAV_ZEALOT_CARTRIDGE_ID,
        text: envelope
      }),
      signal: ac.signal
    })
    const latencyMs = performance.now() - t0
    if (!res.ok) return fallback
    const json = (await res.json()) as {
      readonly ok?: boolean
      readonly label?: string
      readonly confidence?: number
      readonly scores?: ReadonlyArray<{ readonly index?: number; readonly score: number }>
    }
    const rawLabel = (json.label ?? "").toUpperCase()
    if (
      rawLabel !== "UI_COMMAND" &&
      rawLabel !== "CONFIG_QUERY" &&
      rawLabel !== "DESTRUCTIVE_UI_CONFIRM" &&
      rawLabel !== "PASSTHROUGH_CODING"
    ) {
      return fallback
    }
    // Layer-1 coding-negative guard dominates if confidence is low
    if (fallback.routeClass === "PASSTHROUGH_CODING" && (json.confidence ?? 0) < 0.85) {
      return fallback
    }
    const scoredIds =
      json.scores
        ?.filter((s) => s.score >= 0.5 && typeof s.index === "number" && s.index >= 0 && s.index < scene.panes.length)
        .sort((a, b) => b.score - a.score)
        .map((s) => scene.panes[s.index!]!.id) ?? fallback.candidateTargetIds
    return {
      source: "zealot_cartridge",
      routeClass: rawLabel,
      confidence: typeof json.confidence === "number" ? json.confidence : 0.95,
      candidateTargetIds: scoredIds,
      latencyMs
    }
  } catch {
    return fallback
  } finally {
    clearTimeout(timer)
  }
}

function parseOrdinalNth(clause: string): { readonly nth: number; readonly offset: number } | null {
  const mWord = /\bevery\s+(second|2nd|other|third|3rd|fourth|4th|fifth|5th|sixth|6th|(\d+)(?:st|nd|rd|th)?)\s+(?:pane|pains|window)s?\b/i.exec(
    clause
  )
  if (!mWord) return null
  const tok = mWord[1]!.toLowerCase()
  let nth = 3
  if (tok === "second" || tok === "2nd" || tok === "other") nth = 2
  else if (tok === "third" || tok === "3rd") nth = 3
  else if (tok === "fourth" || tok === "4th") nth = 4
  else if (tok === "fifth" || tok === "5th") nth = 5
  else if (tok === "sixth" || tok === "6th") nth = 6
  else if (mWord[2]) nth = Math.max(1, Math.min(64, Number.parseInt(mWord[2], 10)))
  const startFirst = /\bstarting\s+from\s+the\s+first\b/i.test(clause)
  const offset = startFirst ? 0 : nth - 1
  return { nth, offset }
}

function parseZoneFromClause(clause: string): UiZone | undefined {
  if (/\b(?:to\s+the\s+|on\s+the\s+)?left\b/i.test(clause)) return "left"
  if (/\b(?:to\s+the\s+|on\s+the\s+)?right\b/i.test(clause)) return "right"
  if (/\b(?:to\s+the\s+|at\s+the\s+)?bottom\b/i.test(clause)) return "bottom"
  if (/\bfloating\b/i.test(clause)) return "floating"
  if (/\bcenter\b/i.test(clause)) return "center"
  return undefined
}

/**
 * Deterministic multi-clause `oa.ui.cmd.v1` compiler covering all 8 JARVIS UI families
 * so workspace commands work with `< 1 ms` latency even before optional Dragoon weights
 * are downloaded, and acts as structural verifier fallback for `/v1/dragoon/ui-cmd`.
 */
export function compileDeterministicUiJarvisProgram(
  rawUtterance: string,
  scene: UiSceneSnapshot,
  routeHint?: ZealotUiNavRouteDecision
): UiCmdProgram {
  const norm = normalizeUiJarvisUtterance(rawUtterance)
  const route = routeHint ?? classifyUiNavDeterministic(norm, scene)
  if (route.routeClass === "PASSTHROUGH_CODING") {
    return {
      schema: UI_CMD_SCHEMA_ID,
      ops: [{ op: "passthrough_to_agent", reason: "coding_or_repo_task" }]
    }
  }

  const ops: Array<UiCmdOp> = []
  let lastOpenedAlias: string | null = null
  let aliasCounter = 0

  if (
    /\b(?:what\s+(?:can\s+i|settings)|which\s+(?:workspace\s+)?settings|explain\s+what\s+i\s+can\s+(?:configure|tweak)|what's\s+configurable)\b/i.test(
      norm
    )
  ) {
    ops.push({ op: "config.explain", only_configurable: true })
  }

  // Check explicit locked/known config key edits
  for (const key of Object.keys(scene.config)) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const keyRe = new RegExp(`\\b(?:change|set|override|update)\\s+${escaped}\\s+(?:to\\s+)?([\\w-]+)`, "i")
    const m = keyRe.exec(norm)
    if (m && m[1]) {
      const rawVal = m[1]
      const parsedVal =
        rawVal === "true" || rawVal === "on"
          ? true
          : rawVal === "false" || rawVal === "off"
            ? false
            : /^\d+$/.test(rawVal)
              ? Number.parseInt(rawVal, 10)
              : rawVal
      ops.push({ op: "config.set", key, value: parsedVal })
    }
  }

  // Voice / hand-tracking / theme toggles
  if (/\b(?:do\s+voice|turn\s+on\s+voice|enable\s+voice(?:\s+mode)?|start\s+voice)\b/i.test(norm)) {
    ops.push({ op: "config.set", key: "voice_enabled", value: true })
  } else if (/\b(?:mute\s+voice|turn\s+off\s+voice|disable\s+voice)\b/i.test(norm)) {
    ops.push({ op: "config.set", key: "voice_enabled", value: false })
  }

  if (/\b(?:turn\s+on|enable|activate)\s+hand[-\s]?tracking\b/i.test(norm)) {
    ops.push({ op: "config.set", key: "hand_tracking", value: true })
  } else if (/\b(?:turn\s+off|disable)\s+hand[-\s]?tracking\b/i.test(norm)) {
    ops.push({ op: "config.set", key: "hand_tracking", value: false })
  }

  if (/\b(?:turn\s+on|enable)\s+reduced\s+motion\b/i.test(norm) && "reduced_motion" in scene.config) {
    ops.push({ op: "config.set", key: "reduced_motion", value: true })
  }

  const colorMatch =
    /\b(?:make\s+(?:it|the\s+theme|theme)|(?:switch|set)\s+(?:the\s+)?(?:theme|accent)\s+(?:to\s+)?)?(pink|amber|emerald|ice|violet|coral)\b/i.exec(
      norm
    )
  if (
    colorMatch &&
    colorMatch[1] &&
    /\b(?:make\s+it|theme|accent|color|pink)\b/i.test(norm)
  ) {
    ops.push({ op: "config.set", key: "theme_accent", value: colorMatch[1].toLowerCase() })
  }

  // Split multi-sentence chains (`.` or `;` or `, then `) for ordered pane/doc/3D operations
  const sentences = norm
    .split(/(?:[.!;]+|\bthen\b)/i)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

  let hadPrevDeleteDoc = false

  for (const sent of sentences) {
    // Modulo batch selector ("grab every third pane and move it to the left and minimize it")
    const ord = parseOrdinalNth(sent)
    if (ord) {
      const zone = parseZoneFromClause(sent)
      const wantsMin = /\b(?:minimize|collapse|shrink|tuck|stash|park)\b/i.test(sent)
      const wantsFloor3d = /\b(?:3d|floor\s+grid|on\s+the\s+floor)\b/i.test(sent)
      const batchActions: Array<{
        readonly op: "pane.move" | "pane.minimize" | "pane.maximize" | "pane.restore"
        readonly zone?: UiZone | undefined
        readonly style?: { readonly mode: "icon" | "floor_3d_object"; readonly mesh_id?: string } | undefined
      }> = []
      if (zone) batchActions.push({ op: "pane.move", zone })
      if (wantsMin) {
        const mesh = resolveMeshPresetOrTotem(undefined, sent)
        batchActions.push({
          op: "pane.minimize",
          style: wantsFloor3d
            ? { mode: "floor_3d_object", mesh_id: mesh.meshId }
            : { mode: "icon" }
        })
      }
      if (batchActions.length === 0 && /\b(?:maximize|blow\s+up)\b/i.test(sent)) {
        batchActions.push({ op: "pane.maximize" })
      }
      if (batchActions.length > 0) {
        ops.push({
          op: "pane.batch",
          select: { every_nth: ord.nth, offset: ord.offset },
          actions: batchActions
        })
      }
      continue
    }

    // Open file ("open up a new file for me")
    if (/\bopen\s+(?:up\s+)?(?:a\s+)?(?:new\s+)?file\b/i.test(sent)) {
      aliasCounter += 1
      const alias = `$f${aliasCounter}`
      lastOpenedAlias = alias
      ops.push({ op: "file.open", path: "untitled.ts", zone: parseZoneFromClause(sent) ?? "left", as: alias })
      continue
    }

    // Open browser / terminal / editor / model pane (may also minimize in same sentence via "and minimize it as...")
    const openPaneMatch = /\bopen\s+(?:up\s+)?(?:a\s+)?(?:new\s+)?(browser|terminal|editor|inspector|model)\s*(?:pane|window|tab)?\b/i.exec(
      sent
    )
    if (openPaneMatch && openPaneMatch[1]) {
      const rawKind = openPaneMatch[1].toLowerCase()
      const kind: UiPaneKind = rawKind === "model" ? "model_3d" : (rawKind as UiPaneKind)
      aliasCounter += 1
      const alias = `$p${aliasCounter}`
      lastOpenedAlias = alias
      ops.push({
        op: "pane.open",
        kind,
        title: kind === "browser" ? "Browser" : `${kind[0]!.toUpperCase()}${kind.slice(1)}`,
        zone: parseZoneFromClause(sent) ?? "right",
        as: alias
      })
      if (/\b(?:minimize|collapse|shrink|park|fold)\b/i.test(sent)) {
        const wants3d = /\b(?:3d|floor|grid|dog|cat|fox|orb|cube|robot|owl|crystal|drone|totem)\b/i.test(sent)
        const mesh = resolveMeshPresetOrTotem(undefined, sent)
        ops.push({
          op: "pane.minimize",
          target: alias,
          style: wants3d
            ? {
                mode: "floor_3d_object",
                ...(mesh.needsAsyncGeneration ? {} : { mesh_id: mesh.meshId }),
                mesh_prompt: sent
              }
            : { mode: "icon" }
        })
      }
      continue
    }

    // Delete document ("delete that document")
    if (/\bdelete\s+(?:that|the|this)?\s*(?:doc|document)\b/i.test(sent)) {
      hadPrevDeleteDoc = true
      const docCandidate =
        scene.panes.find((p) => p.kind === "doc" && sent.toLowerCase().includes(p.title.toLowerCase())) ??
        scene.panes.find((p) => p.kind === "doc" && route.candidateTargetIds.includes(p.id)) ??
        scene.panes.find((p) => p.kind === "doc")
      ops.push({
        op: "doc.delete",
        target: docCandidate?.id ?? "document",
        confirm: true
      })
      continue
    }

    // Create document ("make a new one" after doc.delete, or "create a new document")
    if (
      /\b(?:create|make|open)\s+(?:a\s+)?new\s+(?:doc|document)\b/i.test(sent) ||
      (hadPrevDeleteDoc && /\bmake\s+a\s+new\s+one\b/i.test(sent))
    ) {
      aliasCounter += 1
      const alias = `$d${aliasCounter}`
      lastOpenedAlias = alias
      ops.push({ op: "doc.create", title: "Untitled Doc", zone: "right", as: alias })
      continue
    }

    // Standalone 3D asset spawn ("spawn a 3D dog object on the floor grid")
    if (/\bspawn\s+(?:a\s+)?3d\b/i.test(sent)) {
      const mesh = resolveMeshPresetOrTotem(undefined, sent)
      ops.push({
        op: "asset.spawn_3d",
        prompt: sent,
        ...(mesh.needsAsyncGeneration ? {} : { mesh_id: mesh.meshId })
      })
      continue
    }

    // Minimize pane (pronoun "it" -> lastOpenedAlias, or named/semantic pane)
    if (/\b(?:minimize|collapse|shrink|tuck|stash|park|fold)\b/i.test(sent)) {
      const wants3d = /\b(?:3d|floor|grid|on\s+a\s+screen|dog|cat|fox|orb|cube|robot|owl|crystal|drone|totem)\b/i.test(
        sent
      )
      const mesh = resolveMeshPresetOrTotem(undefined, sent)
      let target = lastOpenedAlias ?? "focused"
      if (!/\b(?:minimize|collapse|shrink|park|fold)\s+it\b/i.test(sent)) {
        const matchedPane = scene.panes.find((p) => sent.toLowerCase().includes(p.title.toLowerCase()))
        if (matchedPane) target = matchedPane.id
        else if (route.candidateTargetIds[0]) target = route.candidateTargetIds[0]
      }
      ops.push({
        op: "pane.minimize",
        target,
        style: wants3d
          ? {
              mode: "floor_3d_object",
              ...(mesh.needsAsyncGeneration ? {} : { mesh_id: mesh.meshId }),
              mesh_prompt: sent
            }
          : { mode: "icon" }
      })
      continue
    }

    // Maximize / blow up pane ("blow up the pane that is showing the model")
    if (/\b(?:blow\s+up|maximize|expand\s+fullscreen|make\s+fullscreen|make\s+big|fullscreen|open\s+wide|zoom\s+in\s+on)\b/i.test(sent)) {
      let target = "focused"
      if (/\bmodel\b/i.test(sent)) {
        target =
          scene.panes.find(
            (p) =>
              p.kind === "model_3d" ||
              p.title.toLowerCase().includes("model") ||
              (p.content_summary ?? "").toLowerCase().includes("model")
          )?.id ?? "model"
      } else {
        const byTitle = scene.panes.find((p) => sent.toLowerCase().includes(p.title.toLowerCase()))
        if (byTitle) target = byTitle.id
        else if (route.candidateTargetIds[0]) target = route.candidateTargetIds[0]
      }
      ops.push({ op: "pane.maximize", target })
      continue
    }

    // Restore pane ("restore the dog totem" / "restore p2")
    if (/\brestore\b/i.test(sent)) {
      let target = route.candidateTargetIds[0] ?? "focused"
      const floorByMesh = scene.floor_objects.find((f) => sent.toLowerCase().includes(f.mesh_id.toLowerCase()))
      if (floorByMesh?.pane_id) {
        target = floorByMesh.pane_id
      } else {
        const byTitle = scene.panes.find((p) => sent.toLowerCase().includes(p.title.toLowerCase()))
        if (byTitle) target = byTitle.id
      }
      ops.push({ op: "pane.restore", target })
      continue
    }

    // Move single pane
    if (/\b(?:move|shove|put|send|dock|snap|slide|shift|place|relocate)\b/i.test(sent)) {
      const zone = parseZoneFromClause(sent)
      if (zone) {
        const byTitle = scene.panes.find((p) => sent.toLowerCase().includes(p.title.toLowerCase()))
        const target =
          (/\b(?:it|that\s+one)\b/i.test(sent) && lastOpenedAlias) ||
          byTitle?.id ||
          (/\bmodel\b/i.test(sent) ? "model" : route.candidateTargetIds[0] ?? "focused")
        ops.push({ op: "pane.move", target, zone })
      }
    }
  }

  if (ops.length === 0) {
    return {
      schema: UI_CMD_SCHEMA_ID,
      ops: [{ op: "passthrough_to_agent", reason: "unrecognized_or_coding_utterance" }]
    }
  }

  const explicitConfirm = /\bconfirm\s+delete\b/i.test(norm)
  return {
    schema: UI_CMD_SCHEMA_ID,
    ...(explicitConfirm ? { confirmation_token: "usr_spoken_confirm" } : {}),
    ops
  }
}

export function parseValidatedUiCmdProgramJson(rawText: string): UiCmdProgram | null {
  try {
    const parsed = JSON.parse(rawText) as Record<string, unknown>
    if (parsed["schema"] !== UI_CMD_SCHEMA_ID || !Array.isArray(parsed["ops"]) || parsed["ops"].length === 0) {
      return null
    }
    for (const item of parsed["ops"]) {
      if (!item || typeof item !== "object" || typeof (item as Record<string, unknown>)["op"] !== "string") {
        return null
      }
    }
    return parsed as unknown as UiCmdProgram
  } catch {
    return null
  }
}

export interface PlanUiJarvisResult {
  readonly enabled: boolean
  readonly route: ZealotUiNavRouteDecision
  readonly plannerSource: "dragoon_300m" | "deterministic_compiler" | "disabled"
  readonly program: UiCmdProgram
  readonly totalLatencyMs: number
}

export async function planUiJarvisUtterance(input: {
  readonly utterance: string
  readonly scene: UiSceneSnapshot
  readonly config?: UiJarvisRuntimeConfig | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<PlanUiJarvisResult> {
  const cfg = input.config ?? resolveUiJarvisConfig()
  if (!cfg.enabled) {
    return {
      enabled: false,
      route: {
        source: "deterministic_layer1",
        routeClass: "PASSTHROUGH_CODING",
        confidence: 1,
        candidateTargetIds: [],
        latencyMs: 0
      },
      plannerSource: "disabled",
      program: {
        schema: UI_CMD_SCHEMA_ID,
        ops: [{ op: "passthrough_to_agent", reason: "ui_jarvis_disabled" }]
      },
      totalLatencyMs: 0
    }
  }

  const t0 = performance.now()
  const fetchImpl = input.fetchImpl ?? fetch
  const route = await queryZealotUiNavCartridge(input.utterance, input.scene, cfg, fetchImpl)
  if (route.routeClass === "PASSTHROUGH_CODING") {
    return {
      enabled: true,
      route,
      plannerSource: "deterministic_compiler",
      program: {
        schema: UI_CMD_SCHEMA_ID,
        ops: [{ op: "passthrough_to_agent", reason: "coding_or_repo_task" }]
      },
      totalLatencyMs: performance.now() - t0
    }
  }

  // Try CPU-only `:8095` `psionic-dragoon-serve` `/v1/dragoon/ui-cmd` if loaded
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), cfg.dragoonTimeoutMs)
  try {
    const norm = normalizeUiJarvisUtterance(input.utterance)
    const sceneText = serializeCompactUiScene(input.scene)
    const res = await fetchImpl(`${cfg.dragoonBaseUrl}/v1/dragoon/ui-cmd`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: UI_JARVIS_DRAGOON_MODEL_ID,
        surface: input.scene.surface,
        utterance: input.utterance,
        normalizedUtterance: norm,
        routeHint: route.routeClass,
        targetHintIds: route.candidateTargetIds,
        sceneText,
        maxTokens: 192,
        ffnWidth: cfg.ffnWidth
      }),
      signal: ac.signal
    })
    if (res.ok) {
      const json = (await res.json()) as {
        readonly program?: unknown
        readonly output?: string
        readonly merged?: string
      }
      const candidateProgram =
        typeof json.program === "object" && json.program !== null
          ? parseValidatedUiCmdProgramJson(JSON.stringify(json.program))
          : typeof json.output === "string"
            ? parseValidatedUiCmdProgramJson(json.output)
            : typeof json.merged === "string"
              ? parseValidatedUiCmdProgramJson(json.merged)
              : null
      if (candidateProgram) {
        return {
          enabled: true,
          route,
          plannerSource: "dragoon_300m",
          program: candidateProgram,
          totalLatencyMs: performance.now() - t0
        }
      }
    }
  } catch {
    // Fall back cleanly to deterministic compiler when Dragoon UI-Jarvis model isn't mounted yet
  } finally {
    clearTimeout(timer)
  }

  const compiled = compileDeterministicUiJarvisProgram(input.utterance, input.scene, route)
  return {
    enabled: true,
    route,
    plannerSource: "deterministic_compiler",
    program: compiled,
    totalLatencyMs: performance.now() - t0
  }
}
