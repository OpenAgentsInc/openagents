import type { GraphEdgeInput, GraphNodeInput } from "../../../../packages/ui/src/gpu/GpuGraphPacker.ts"
import type { RingGlyphTone } from "@openagentsinc/ui"

export interface PillarItem {
  readonly id: string
  readonly name: string
  readonly owner: string
  readonly tone: RingGlyphTone
  readonly summary: string
  readonly bullets: readonly [string, string, string]
}

export const PILLARS: ReadonlyArray<PillarItem> = [
  {
    id: "ui",
    name: "Effect UI",
    owner: "Effect v4 + @openagentsinc/ui",
    tone: "ok",
    summary: "Reactive DOM chrome, IME, ARIA, and theme-synced WebGPU.",
    bullets: ["Multi-theme tokens", "Accessible focus and IME", "Signed OTA updates"]
  },
  {
    id: "coax",
    name: "Coax Core",
    owner: "#authority + Effect-in-Coax",
    tone: "info",
    summary: "Zero-mutant policy kernels, E2EE, and single-source shaders.",
    bullets: ["WGSL, Metal, and SPIR-V", "Scoped linear handles", "Stack-bounded C11"]
  },
  {
    id: "psionic",
    name: "Psionic ML",
    owner: "3-tier PsionicService",
    tone: "ok",
    summary: "One typed service across device, workstation, and cloud.",
    bullets: ["On-device FeZealotQ8", "Clean mmap weights", "Thermal and Jetsam caps"]
  },
  {
    id: "host",
    name: "Native Shells",
    owner: "Swift 6, Kotlin 2, Desktop",
    tone: "warn",
    summary: "Thin hardware wrappers with zero duplicated product UI.",
    bullets: ["Secure Enclave and StrongBox", "CAMetalLayer and Vulkan", "Hardware-AEC audio"]
  }
]

export interface GpuTierItem {
  readonly id: string
  readonly name: string
  readonly mode: string
  readonly summary: string
  readonly where: string
}

export const GPU_TIERS: ReadonlyArray<GpuTierItem> = [
  {
    id: "tier1",
    name: "Tier 1 · WebGPU",
    mode: "mode: \"webgpu\"",
    summary: "In-DOM <GpuCanvas> running Coax-lowered WGSL with automatic reduced-motion and 2D fallback.",
    where: "PresenceOrb, VoiceWaveformCanvas, GpuGraphLayer"
  },
  {
    id: "tier2",
    name: "Tier 2 · Underlay",
    mode: "mode: \"native-underlay\"",
    summary: "Transparent DOM cutout over CAMetalLayer or Vulkan SurfaceView for zero-copy native buffers.",
    where: "iOS 18+ and Android 10+ native compositors"
  },
  {
    id: "tier3",
    name: "Tier 3 · Pure-GPU",
    mode: "mode: \"pure-gpu\"",
    summary: "Zero-WebKit 3D HUD from one Coax draw-list IR with tiled glyph atlas and native IME airlock.",
    where: "Pair HUD, Zeratul 3D Workbench, psi-coax TUI"
  }
]

export interface UsageItem {
  readonly id: string
  readonly name: string
  readonly surface: string
  readonly ringState: "semantic" | "working"
  readonly tone: RingGlyphTone
  readonly summary: string
}

export const USAGE_ITEMS: ReadonlyArray<UsageItem> = [
  {
    id: "mobile-pair",
    name: "Psionic Mobile Pair",
    surface: "Zero-WebKit Pure-GPU 3D",
    ringState: "semantic",
    tone: "ok",
    summary: "Cold-boot pairing HUD using pair_slab, glyph_quad, and native IME airlock."
  },
  {
    id: "mobile-zeratul",
    name: "Zeratul 3D Workbench",
    surface: "iOS and Android Pure-GPU",
    ringState: "semantic",
    tone: "ok",
    summary: "Migrated off legacy WebKit composerBar.ts to zeratul-workbench-3d.coax."
  },
  {
    id: "mobile-full",
    name: "Mobile Full Mode",
    surface: "Hybrid WebUI + psionic://shm",
    ringState: "semantic",
    tone: "ok",
    summary: "Rich diffs, docs, and inspectors over OA3E transport and PMU1 OTA."
  },
  {
    id: "tui",
    name: "psi-coax TUI",
    surface: "Zero-alloc native client",
    ringState: "semantic",
    tone: "ok",
    summary: "Native Coax terminal thin client under 4 MB memory footprint."
  },
  {
    id: "desktop-web",
    name: "Desktop and Web",
    surface: "@openagentsinc/ui GPU kit",
    ringState: "semantic",
    tone: "ok",
    summary: "Shared GpuCanvas, ThemeUniforms, GpuGraphLayer, and PureGpuPairDesktopHost."
  },
  {
    id: "mobile-voice",
    name: "Mobile Voice Call",
    surface: "Wave V2–V4 in progress",
    ringState: "working",
    tone: "warn",
    summary: "On-device Parakeet/Whisper .pq8 and 120 Hz voice orb inside 3D Zeratul."
  }
]

export interface RoadmapItem {
  readonly id: string
  readonly wave: string
  readonly title: string
  readonly status: "shipped" | "active"
  readonly issue: string
  readonly url: string
  readonly bullets: readonly [string, string, string]
  readonly summary: string
}

export const ROADMAP_ITEMS: ReadonlyArray<RoadmapItem> = [
  {
    id: "c0",
    wave: "Wave C0",
    title: "SDK and binary slots",
    status: "shipped",
    issue: "#15054",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15054",
    bullets: ["@openagentsinc/coalesce", "psionic://shm zero-copy", "1:1 bridge check"],
    summary: "Shipped in 3dbf622921 with C11 authority core."
  },
  {
    id: "c1",
    wave: "Wave C1",
    title: "Tier 1 WebGPU kit",
    status: "shipped",
    issue: "#15053",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15053",
    bullets: ["GpuCanvas and HMR", "PresenceOrb shader", "VoiceWaveformCanvas"],
    summary: "Shipped in cff7a198a8 with 0-watt pause."
  },
  {
    id: "c2",
    wave: "Wave C2",
    title: "On-device PsionicService",
    status: "shipped",
    issue: "#15055",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15055",
    bullets: ["3-tier routing", "mobile-hw-policy.coax", "Vulkan Zealot host"],
    summary: "Shipped in 5cb54f150b with Jetsam admission."
  },
  {
    id: "c4",
    wave: "Wave C4",
    title: "Tier 2 underlay and graph",
    status: "shipped",
    issue: "#15056",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15056",
    bullets: ["Metal and Vulkan underlay", "50k-node GpuGraphLayer", "DOM ARIA parity"],
    summary: "Shipped in 77c7a4e5b5 for iOS and Android."
  },
  {
    id: "c5",
    wave: "Wave C5",
    title: "PMU1 OTA and decoders",
    status: "shipped",
    issue: "#15081",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15081",
    bullets: ["Signed WGSL OTA", "2-strike rollback", "mmap PQ4A and IQ4_NL"],
    summary: "Shipped in ddf06165e6 with rollback guard."
  },
  {
    id: "c6",
    wave: "Wave C6",
    title: "Pure-GPU 3D and TUI",
    status: "shipped",
    issue: "#15079–#15082",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15083",
    bullets: ["Pair and Zeratul 3D", "Retired composerBar.ts", "psi-coax thin TUI"],
    summary: "Shipped in a3b1b29bf7 and c26d1c94f4."
  },
  {
    id: "c7",
    wave: "Wave C7",
    title: "Effect-in-Coax core",
    status: "shipped",
    issue: "#15078",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15078",
    bullets: ["SimClock and SimGpu", "MemFs and SimDisk", "CXST01 PURE cache"],
    summary: "Shipped in 3929739f96 inside vendor/coax."
  },
  {
    id: "voice",
    wave: "Wave V2–V4",
    title: "Native Zeratul voice",
    status: "active",
    issue: "#15074–#15077",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15077",
    bullets: [".pq8 Parakeet and Whisper", "Dictation cleanup CRF", "120 Hz voice orb"],
    summary: "Targets Pure-GPU 3D Zeratul."
  },
  {
    id: "e2e",
    wave: "Verify",
    title: "Post-Coalesce mobile E2E",
    status: "active",
    issue: "#15058",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15058",
    bullets: ["Pure-GPU Pair and Zeratul", "Tear UI coverage", "Simulator and device shots"],
    summary: "Active re-baseline onto c26d1c94f4."
  }
]

export const GRAPH_NODES: ReadonlyArray<GraphNodeInput> = [
  { id: "ui", x: 76, y: 74, radius: 10, kind: "ring", tone: "ok", interactive: true },
  { id: "gpu", x: 76, y: 206, radius: 10, kind: "ring", tone: "info", interactive: true },
  { id: "bridge", x: 268, y: 140, radius: 13, kind: "center", tone: "info", interactive: true },
  { id: "coax", x: 454, y: 66, radius: 10, kind: "ring", tone: "info", interactive: true },
  { id: "psionic", x: 454, y: 144, radius: 10, kind: "ring", tone: "ok", interactive: true },
  { id: "native", x: 454, y: 222, radius: 10, kind: "ring", tone: "warn", interactive: true }
]

export const GRAPH_EDGES: ReadonlyArray<GraphEdgeInput> = [
  { from: "ui", to: "bridge", x0: 86, y0: 78, cx0: 162, cy0: 78, cx1: 196, cy1: 134, x1: 255, y1: 136, tone: "ok", flowing: true },
  { from: "gpu", to: "bridge", x0: 86, y0: 202, cx0: 162, cy0: 202, cx1: 196, cy1: 148, x1: 255, y1: 145, tone: "info", flowing: true },
  { from: "bridge", to: "coax", x0: 281, y0: 134, cx0: 350, cy0: 134, cx1: 382, cy1: 66, x1: 444, y1: 66, tone: "info", flowing: true },
  { from: "bridge", to: "psionic", x0: 281, y0: 140, cx0: 350, cy0: 140, cx1: 382, cy1: 144, x1: 444, y1: 144, tone: "ok", flowing: true },
  { from: "bridge", to: "native", x0: 281, y0: 146, cx0: 350, cy0: 146, cx1: 382, cy1: 222, x1: 444, y1: 222, tone: "warn", dashed: true }
]

export interface GraphNodeMeta {
  readonly id: string
  readonly name: string
  readonly xPct: string
  readonly yPct: string
  readonly tone: RingGlyphTone
  readonly bullets: readonly [string, string, string]
  readonly summary: string
}

export const GRAPH_NODE_META: Record<string, GraphNodeMeta> = {
  ui: {
    id: "ui",
    name: "Effect UI",
    xPct: "14.1%",
    yPct: "25.5%",
    tone: "ok",
    bullets: ["effect/ui/html MVU", "Darklit and Arcade themes", "ARIA and native IME"],
    summary: "Owns chrome, docs, and OTA."
  },
  gpu: {
    id: "gpu",
    name: "GpuCanvas",
    xPct: "14.1%",
    yPct: "71%",
    tone: "info",
    bullets: ["Tier 1 WebGPU host", "ThemeUniforms 192 B", "0-watt idle pause"],
    summary: "Mounts Coax WGSL in DOM."
  },
  bridge: {
    id: "bridge",
    name: "Dual-Plane Bridge",
    xPct: "49.6%",
    yPct: "48.3%",
    tone: "info",
    bullets: ["Typed JSON control RPC", "psionic://shm binary slots", "Generation fence checks"],
    summary: "Splits control RPC from tensor memory."
  },
  coax: {
    id: "coax",
    name: "Coax Authority",
    xPct: "84.1%",
    yPct: "22.8%",
    tone: "info",
    bullets: ["0 surviving mutants", "OA3E and PMU1 policy", "WGSL, Metal, SPIR-V"],
    summary: "One source for policy and shaders."
  },
  psionic: {
    id: "psionic",
    name: "PsionicService",
    xPct: "84.1%",
    yPct: "49.7%",
    tone: "ok",
    bullets: ["Device, host, and cloud", "FeZealotQ8 96M", "mobile-hw-policy.coax"],
    summary: "Routes ML under thermal caps."
  },
  native: {
    id: "native",
    name: "Native Host",
    xPct: "84.1%",
    yPct: "76.6%",
    tone: "warn",
    bullets: ["Swift 6 and Kotlin 2", "Metal and Vulkan layers", "Hardware-AEC audio"],
    summary: "Thin OS adapters, bounded stack."
  }
}

export const SNIPPET_GPU_CANVAS = `import { PresenceOrb, ThemeSwitcher, GpuCanvas } from "@openagentsinc/ui"
import { PRESENCE_ORB_SHADER, packPresenceOrbUniforms } from "@openagentsinc/ui"

const view = (h, model) =>
  h.div.children(
    ThemeSwitcher(h, {
      value: model.themeId,
      syncDocument: true,
      onChange: (themeId) => ({ _tag: "SetTheme", themeId })
    }),
    GpuCanvas(h, {
      label: "Coalesce shader stage",
      mode: "webgpu",
      redraw: "animated",
      shader: PRESENCE_ORB_SHADER,
      uniforms: { state: "speaking", level: 0.6, dimmed: false, sizePx: 200 },
      packUniforms: packPresenceOrbUniforms,
      fallback: PresenceOrb(h, { gpu: false, state: "speaking" })
    })
  )`

export const SNIPPET_COALESCE_SDK = `import { Effect } from "effect"
import { CoalesceBinaryPort } from "@openagentsinc/coalesce"
import { createCoalesceTearSimulator } from "@openagentsinc/coalesce/testing/CoalesceTearTestLayer.ts"

const sim = createCoalesceTearSimulator({ maxSlots: 8 })

const program = Effect.gen(function* () {
  const shm = yield* CoalesceBinaryPort
  const written = yield* shm.writeSlot("audio-rms-0", new Float32Array([0.2, 0.7, 0.4]))
  const snap = yield* shm.readSlot("audio-rms-0", written.generation)
  return snap.buffer.byteLength
}).pipe(Effect.provide(sim.layer))`

export const SNIPPET_COAX_SHADERS = `# 1. Verify shader math on CPU first
./vendor/coax/coax/bin/coax test packages/ui/src/gpu/shaders/presence-orb.coax

# 2. Emit multi-target GPU shaders from one source file
./vendor/coax/coax/bin/coax wgsl  packages/ui/src/gpu/shaders/presence-orb.coax
./vendor/coax/coax/bin/coax metal vendor/coax/coax/lib/ui3d/shaders/pair_slab.coax
./vendor/coax/coax/bin/coax spirv vendor/coax/coax/lib/ui3d/shaders/pair_slab.coax`

export const SNIPPET_PURE_GPU = `import { mountPureGpuSceneWebHost } from "../../packages/ui/src/gpu/PureGpuSceneWebHost.ts"

const host = mountPureGpuSceneWebHost(containerEl, {
  themeId: "darklit",
  onCopyCommand: (cmd) => navigator.clipboard?.writeText(cmd),
  onDiscoverLan: async () => [
    { hostName: "Studio Mac", host: "mac.local", port: 4301, url: "https://mac.local:4301" }
  ]
})

// Single-source shaders: pair_slab, glyph_quad, voice_orb, dot_scope
host.controller.mode = "scanner"
host.renderNow()`

export const SNIPPET_EFFECT_COAX = `#authority;

Clock :: #service {
  now_ms :: () -> i64 #effects(Clock);
}

Noon :: #layer Clock {
  now_ms :: () -> i64 { return 1766690000000; }
}

// Compile-time capability rows, typed #fails rollback, and #budget checks
step :: (v: f32) -> f32 #fails(BadInput) #effects(Clock) #budget(heap_allocs = 0) {
  ...
}`
