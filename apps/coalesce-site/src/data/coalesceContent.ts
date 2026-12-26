import type { GraphEdgeInput, GraphNodeInput } from "../../../../packages/ui/src/gpu/GpuGraphPacker.ts"
import type { RingGlyphTone } from "@openagentsinc/ui"

export type CoalesceCliPreset = "fullstack" | "mobile" | "desktop" | "web"

export const COALESCE_CLI_COMMANDS: Readonly<Record<CoalesceCliPreset, string>> = {
  fullstack: "npx @openagentsinc/coalesce-cli new my-app --fullstack",
  mobile: "npx @openagentsinc/coalesce-cli new my-app --mobile",
  desktop: "npx @openagentsinc/coalesce-cli new my-app --desktop",
  web: "npx @openagentsinc/coalesce-cli new my-app --web"
}

export const QUICKSTART_COMMAND = COALESCE_CLI_COMMANDS.fullstack

export const EFFUSE_SITE_URL = "https://effuse.openagents.com"
export const EFFUSE_DOCS_URL = "https://effuse.openagents.com/docs"

export const EFFUSE_DISAMBIGUATION_NOTE =
  "Disambiguation: Effuse (v0.x/1.0) is OpenAgents' greenfield Effect 4.2.0 full-stack web framework, independent of the retired Dec 2025–Feb 2026 Effect-v3 UITree prototype in docs/mobile/effect-native-audit.md."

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
    name: "UI & GPU",
    owner: "@openagentsinc/ui",
    tone: "ok",
    summary: "Reactive Effect v4 DOM chrome, native IME, ARIA, and Tier 1–3 GPU surfaces.",
    bullets: ["Psionic, Darklit, Arcade", "Accessible focus and IME", "Signed PMU1 OTA"]
  },
  {
    id: "coax",
    name: "Coax Authority",
    owner: "vendor/coax #authority",
    tone: "info",
    summary: "Zero-mutant C11 policy kernels, OA3E PQ E2EE, and single-source shaders.",
    bullets: ["WGSL, Metal, and SPIR-V", "Root Grant hop chains", "Stack-bounded C11"]
  },
  {
    id: "psionic",
    name: "Psionic ML",
    owner: "3-tier PsionicService",
    tone: "ok",
    summary: "Typed ML routing across on-device specialists, paired workstations, and cloud.",
    bullets: ["On-device FeZealotQ8", "PairedHost Mode 1 OA3E", "OpenAgents /api/v1 cloud"]
  },
  {
    id: "native",
    name: "Native Shells",
    owner: "Swift 6, Kotlin 2, Desktop",
    tone: "warn",
    summary: "Thin hardware shells with 49 locked RPCs and zero-base64 CSHM slots.",
    bullets: ["psionic://shm CSHM slots", "Secure Enclave & Passkeys", "Metal & Vulkan underlays"]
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
    name: "In the DOM",
    mode: 'mode: "webgpu"',
    summary: "Mount Coax WGSL shaders inside standard HTML layouts with 0-watt off-screen pause and 2D fallbacks.",
    where: "Orbs, waveforms, and 50k-node graphs"
  },
  {
    id: "tier2",
    name: "Native underlay",
    mode: 'mode: "native-underlay"',
    summary: "Composite crisp HTML controls above zero-copy CAMetalLayer and Vulkan SurfaceView textures.",
    where: "iOS 18+ and Android 10+ camera & 3D"
  },
  {
    id: "tier3",
    name: "Pure-GPU scene",
    mode: 'mode: "pure-gpu"',
    summary: "Render focused 120 Hz 3D HUDs with zero WebView RAM while keeping native OS text input.",
    where: "Cold-boot pairing, voice HUD, and workbench"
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
    name: "Psionic Mobile",
    surface: "iOS 18+ & Android 10+ · Live",
    ringState: "semantic",
    tone: "ok",
    summary: "Cold-boot Pure-GPU pairing HUD, hardware-AEC duplex voice, and PMU1 signed OTA updates."
  },
  {
    id: "mobile-zeratul",
    name: "Zeratul Workbench",
    surface: "Metal & Vulkan · Live",
    ringState: "semantic",
    tone: "ok",
    summary: "120 Hz 3D mobile agent workspace compiled from single-source Coax slab and glyph shaders."
  },
  {
    id: "ondevice-zealot",
    name: "FeZealotQ8 Guard",
    surface: "On-device 96M · Live",
    ringState: "semantic",
    tone: "info",
    summary: "Sub-5 ms offline secret redaction, approval gating, and route selection before network I/O."
  },
  {
    id: "desktop-app",
    name: "Desktop Shell",
    surface: "macOS, Linux, Windows · Live",
    ringState: "semantic",
    tone: "ok",
    summary: "Shared @openagentsinc/ui themes, preload CSHM binary transferables, and local Metal 4 / CUDA."
  },
  {
    id: "tui",
    name: "Coax Native TUI",
    surface: "psi-coax · Live",
    ringState: "semantic",
    tone: "ok",
    summary: "Zero-allocation native terminal client sharing Coax UI core under 4 MB RSS."
  },
  {
    id: "fullstack-coalesce",
    name: "Coalesce Full-Stack",
    surface: "Layered on Effuse · Live",
    ringState: "semantic",
    tone: "info",
    summary: "Composes CoalesceApp and CoalescePage SSR over Effuse HTTP, SQL, and durable workflows."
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
    wave: "C0 Bridge",
    title: "Dual-plane RPC & CSHM",
    status: "shipped",
    issue: "#15054",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15054",
    bullets: ["49 locked host RPCs", "32-byte CSHM binary slots", "CoalesceTearTestLayer"],
    summary: "1:1 parity across TS, Coax, Swift, Kotlin."
  },
  {
    id: "c1",
    wave: "C1 WebGPU UI",
    title: "GpuCanvas & Coax WGSL",
    status: "shipped",
    issue: "#15053",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15053",
    bullets: ["Singleton GpuDeviceService", "192-byte ThemeGpuGlobals", "0-watt off-screen pause"],
    summary: "Live across Psionic, Darklit, and Arcade."
  },
  {
    id: "c2",
    wave: "C2 Psionic ML",
    title: "FeZealotQ8 & Jetsam gate",
    status: "shipped",
    issue: "#15055",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15055",
    bullets: ["On-device Redact & Gate", "Jetsam <= 45% governor", "iOS bg GPU drain fence"],
    summary: "3-tier escalation with 0xdead10cc immunity."
  },
  {
    id: "c3",
    wave: "C3 Native voice",
    title: "Parakeet ASR & duplex",
    status: "shipped",
    issue: "#15077",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15077",
    bullets: ["Hardware-AEC audio taps", "10 ms vp-pipeline-v1", "Speculative partial prefill"],
    summary: "Sub-250 ms barge-in and offline dictation."
  },
  {
    id: "c4",
    wave: "C4 GPU underlay",
    title: "Metal & Vulkan punch-through",
    status: "shipped",
    issue: "#15056",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15056",
    bullets: ["CAMetalLayer & SurfaceView", "50,000-node GpuGraphLayer", "Crisp HTML ARIA overlays"],
    summary: "Zero-copy native textures under DOM."
  },
  {
    id: "c5",
    wave: "C5 PMU1 OTA",
    title: "Signed bundles & PSB1",
    status: "shipped",
    issue: "#15081",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15081",
    bullets: ["Ed25519 zstd CAS deltas", "PSB1 draft continuation", "30s 2-strike quarantine"],
    summary: "App-Store-safe JS, CSS, and WGSL OTA."
  },
  {
    id: "c6",
    wave: "C6 Pure-GPU 3D",
    title: "Zero-WebView HUD & TUI",
    status: "shipped",
    issue: "#15079–#15082",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15083",
    bullets: ["4-phase Coax Slab IR", "Native IME InputAirlock", "< 4 MB Coax Native TUI"],
    summary: "120 Hz Metal, Vulkan, and WebGPU scenes."
  },
  {
    id: "c7",
    wave: "C7 Effect Coax",
    title: "Services, grants & budgets",
    status: "shipped",
    issue: "#15078",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15078",
    bullets: ["#service & #layer tables", "Root Grant hop chains", "#budget(heap_allocs = 0)"],
    summary: "0 surviving mutants across authority kernels."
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
    name: "CoalescePage & UI",
    xPct: "14.1%",
    yPct: "25.5%",
    tone: "ok",
    bullets: ["Psionic, Darklit, Arcade", "ARIA focus and IME", "PSB1 state handoff"],
    summary: "Reactive Effect v4 chrome and OTA."
  },
  gpu: {
    id: "gpu",
    name: "GpuCanvas",
    xPct: "14.1%",
    yPct: "71%",
    tone: "info",
    bullets: ["WebGPU & Metal underlay", "ThemeUniforms 192 B", "Pure-GPU 3D scenes"],
    summary: "120 Hz shaders with 0-watt idle pause."
  },
  bridge: {
    id: "bridge",
    name: "Dual-Plane Bridge",
    xPct: "49.6%",
    yPct: "48.3%",
    tone: "info",
    bullets: ["49 locked RPC methods", "32-byte CSHM slots", "0% base64 overhead"],
    summary: "Typed control RPC + zero-copy shm."
  },
  coax: {
    id: "coax",
    name: "Coax Authority",
    xPct: "84.1%",
    yPct: "22.8%",
    tone: "info",
    bullets: ["0 surviving mutants", "OA3E & PMU1 kernels", "WGSL, Metal, SPIR-V"],
    summary: "Checked C11 policy and GPU shaders."
  },
  psionic: {
    id: "psionic",
    name: "PsionicService",
    xPct: "84.1%",
    yPct: "49.7%",
    tone: "ok",
    bullets: ["Local FeZealotQ8 & ASR", "PairedHost Mode 1", "OpenAgents /api/v1"],
    summary: "3-tier ML under Jetsam/thermal gates."
  },
  native: {
    id: "native",
    name: "Native Shells",
    xPct: "84.1%",
    yPct: "76.6%",
    tone: "warn",
    bullets: ["Swift 6 & Kotlin 2 JNI", "psionic://shm scheme", "Secure Enclave & AEC"],
    summary: "Thin iOS, Android, and Desktop hosts."
  }
}

// Assemble display-only server subpath strings at runtime so Oxc minifier does not
// constant-fold server-subpath string literals into client JS while <pre> renders verbatim.
function formatDisplayServerSubpath(pkg: string): string {
  const slash = String.fromCharCode(47)
  return ["@openagentsinc", pkg, "server"].filter((s) => s.length > 0).join(slash)
}
const COALESCE_SRV_SPEC = formatDisplayServerSubpath("coalesce")

export const SNIPPET_COALESCE_PRESETS = `# Scaffold Coalesce for full-stack, mobile, desktop, or web
npx @openagentsinc/coalesce-cli new my-app --fullstack
npx @openagentsinc/coalesce-cli new my-app --mobile
npx @openagentsinc/coalesce-cli new my-app --desktop
npx @openagentsinc/coalesce-cli new my-app --web`

export const SNIPPET_COALESCE_APP = `import { OPENAGENTS_CLOUD_API_V1_BASE } from "@openagentsinc/coalesce"
import { CoalesceApp, CoalescePage } from "${COALESCE_SRV_SPEC}"

export const HomePage = CoalescePage.define({
  component: "HomeSurface",
  theme: "psionic",
  title: () => "My Coalesce App",
  propsSchema: HomePropsSchema,
  render: (h, props) => renderHome(h, props)
})

export const app = CoalesceApp.define({
  name: "my-app",
  themes: { defaultTheme: "psionic", allowed: ["psionic", "darklit", "arcade"] },
  psionic: { cloudBaseUrl: OPENAGENTS_CLOUD_API_V1_BASE },
  surfaces: [HomePage],
  routes: (router) => {
    router.health("/up")
    router.get("/", (ctx) => ctx.page(HomePage, { ready: true }))
  }
})`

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
import { CSHM_DTYPE_F32, CSHM_FLAG_PAYLOAD_CRC, CoalesceBinaryPort } from "@openagentsinc/coalesce"

const program = Effect.gen(function* () {
  const shm = yield* CoalesceBinaryPort
  const written = yield* shm.writeSlot({
    slotId: "voice.vad.bars",
    dtype: CSHM_DTYPE_F32,
    flags: CSHM_FLAG_PAYLOAD_CRC,
    payload: new Float32Array([0.2, 0.7, 0.4])
  })
  return yield* shm.readSlot("voice.vad.bars", written.generation)
})`

export const SNIPPET_COAX_SHADERS = `# 1. Verify shader math on CPU (#test + #forall) first
./vendor/coax/coax/bin/coax test packages/ui/src/gpu/shaders/presence-orb.coax

# 2. Emit WebGPU WGSL, Apple Metal MSL, and Vulkan SPIR-V from one .coax source
./vendor/coax/coax/bin/coax wgsl  packages/ui/src/gpu/shaders/presence-orb.coax
./vendor/coax/coax/bin/coax metal vendor/coax/coax/lib/ui3d/shaders/pair_slab.coax
./vendor/coax/coax/bin/coax spirv vendor/coax/coax/lib/ui3d/shaders/pair_slab.coax`

export const SNIPPET_PURE_GPU = `import { mountPureGpuSceneWebHost } from "../../packages/ui/src/gpu/PureGpuSceneWebHost.ts"

const host = mountPureGpuSceneWebHost(containerEl, {
  themeId: "psionic",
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
