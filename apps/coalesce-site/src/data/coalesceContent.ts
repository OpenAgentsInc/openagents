import type { GraphEdgeInput, GraphNodeInput } from "../../../../packages/ui/src/gpu/GpuGraphPacker.ts"
import type { RingGlyphTone } from "@openagentsinc/ui"

export const QUICKSTART_COMMAND = "npx @openagentsinc/coalesce-cli new my-app --fullstack"
export const EFFUSE_QUICKSTART_COMMAND = "npx @openagentsinc/effuse-cli new my-app --fullstack"

export const EFFUSE_DISAMBIGUATION_NOTE =
  "Disambiguation: Effuse (v0.x/1.0) is OpenAgents' greenfield Effect 4.2.0 full-stack web framework, independent of the retired Dec 2025–Feb 2026 Effect-v3 UITree prototype in docs/mobile/effect-native-audit.md."

export interface LayerComparisonSpec {
  readonly id: "effuse" | "coalesce"
  readonly heading: string
  readonly packageName: string
  readonly tone: RingGlyphTone
  readonly summary: string
  readonly command: string
  readonly docSlug: string
  readonly docCta: string
}

export const TWO_LAYER_SPECS: ReadonlyArray<LayerComparisonSpec> = [
  {
    id: "effuse",
    heading: "Layer 1 · Effuse",
    packageName: "@openagentsinc/effuse",
    tone: "info",
    summary:
      "Pure Effect 4.2 full-stack web, SQLite/Postgres/MySQL ORM, Schema Precognition, 5-table durable workflows, and provider-agnostic AI—with zero native dependencies.",
    command: EFFUSE_QUICKSTART_COMMAND,
    docSlug: "effuse",
    docCta: "Effuse docs"
  },
  {
    id: "coalesce",
    heading: "Layer 2 · Coalesce",
    packageName: "@openagentsinc/coalesce",
    tone: "ok",
    summary:
      "Wraps EffuseApp and EffusePage with @openagentsinc/ui GPU Tiers 1–3, Coax #authority shaders & PMU1 OTA, 3-tier PsionicService, and iOS/Android/Desktop hosts.",
    command: QUICKSTART_COMMAND,
    docSlug: "architecture",
    docCta: "Coalesce docs"
  }
]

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
    id: "effuse",
    name: "Layer 1 Effuse",
    owner: "@openagentsinc/effuse",
    tone: "info",
    summary: "EffuseApp HTTP kernel, EffusePage SSR, SQL ORM, Precognition, and 5-table workflows.",
    bullets: ["Zero-React HTML5 SSR", "Schema Precognition", "Durable SQL workflows"]
  },
  {
    id: "ui",
    name: "UI & GPU",
    owner: "@openagentsinc/ui",
    tone: "ok",
    summary: "Reactive DOM chrome, IME, ARIA, and theme-synced WebGPU.",
    bullets: ["Psionic, Darklit, Arcade", "Accessible focus and IME", "Signed PMU1 OTA"]
  },
  {
    id: "coax",
    name: "Coax Core",
    owner: "#authority + shaders",
    tone: "info",
    summary: "Zero-mutant policy kernels, E2EE, and single-source shaders.",
    bullets: ["WGSL, Metal, and SPIR-V", "Scoped linear handles", "Stack-bounded C11"]
  },
  {
    id: "psionic",
    name: "Psionic ML",
    owner: "3-tier EffuseAiProvider",
    tone: "ok",
    summary: "One typed service across device, workstation, and cloud.",
    bullets: ["On-device FeZealotQ8", "Paired workstation OA3E", "OpenAgents /api/v1 cloud"]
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
    summary: "Drop GPU shaders right inside standard HTML layouts, with automatic reduced-motion and 2D fallbacks.",
    where: "Orbs, waveforms, and interactive graphs"
  },
  {
    id: "tier2",
    name: "Native underlay",
    mode: 'mode: "native-underlay"',
    summary: "Layer crisp web controls over Metal or Vulkan surfaces for camera previews and huge node graphs.",
    where: "iOS 18+ and Android 10+ native views"
  },
  {
    id: "tier3",
    name: "Pure-GPU scene",
    mode: 'mode: "pure-gpu"',
    summary: "Run focused 3D screens without any WebView memory overhead, keeping native text input and accessibility.",
    where: "Mobile pairing, 3D workbench, and terminal"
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
    id: "fullstack-web",
    name: "Full-Stack Web",
    surface: "Coalesce -> Effuse · Live",
    ringState: "semantic",
    tone: "ok",
    summary: "CoalesceApp wraps EffuseApp SSR, Precognition, and 5-table workflows with GPU themes and Psionic AI."
  },
  {
    id: "effuse-standalone",
    name: "Effuse Standalone",
    surface: "Pure Effect 4.2 · Live",
    ringState: "semantic",
    tone: "info",
    summary: "Run standalone web, API, SQL, queue, and durable-workflow services depending solely on Effect v4."
  },
  {
    id: "mobile-pair",
    name: "Psionic Mobile",
    surface: "iOS and Android · Live",
    ringState: "semantic",
    tone: "ok",
    summary: "Instant cold-boot pairing screen rendered directly on the GPU with zero WebView overhead."
  },
  {
    id: "mobile-zeratul",
    name: "Mobile Workbench",
    surface: "iOS and Android · Live",
    ringState: "semantic",
    tone: "ok",
    summary: "Smooth 3D agent workspace built on native Metal and Vulkan from a single scene definition."
  },
  {
    id: "tui",
    name: "Terminal Client",
    surface: "psi-coax · Live",
    ringState: "semantic",
    tone: "ok",
    summary: "A fast, zero-allocation native terminal client running under 4 MB of memory."
  },
  {
    id: "desktop-web",
    name: "Desktop and Web",
    surface: "Shared UI kit · Live",
    ringState: "semantic",
    tone: "ok",
    summary: "One library of accessible components, themes, and GPU surfaces across macOS, Linux, Windows, and web."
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
    wave: "Core SDK",
    title: "Binary bridge and types",
    status: "shipped",
    issue: "#15054",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15054",
    bullets: ["Zero-copy shared slots", "Typed bridge contracts", "Deterministic test layer"],
    summary: "Shipped with verified native parity."
  },
  {
    id: "c1",
    wave: "WebGPU UI",
    title: "Shaders and live themes",
    status: "shipped",
    issue: "#15053",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15053",
    bullets: ["GPU canvas component", "Reactive orb shader", "Live voice waveform"],
    summary: "Shipped with idle power pause."
  },
  {
    id: "c2",
    wave: "On-device AI",
    title: "Local model routing",
    status: "shipped",
    issue: "#15055",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15055",
    bullets: ["Device, host, and cloud", "Memory safety governor", "Vulkan GPU backend"],
    summary: "Shipped with thermal caps."
  },
  {
    id: "c6",
    wave: "3D & terminal",
    title: "Zero-WebView clients",
    status: "shipped",
    issue: "#15079–#15082",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15083",
    bullets: ["Mobile 3D workbench", "Native typing airlock", "Fast terminal client"],
    summary: "Shipped across mobile and CLI."
  },
  {
    id: "c9",
    wave: "Layer 1 Effuse",
    title: "EffuseApp, SSR, Precognition",
    status: "shipped",
    issue: "#15085",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15085",
    bullets: ["Zero-React HTML5 SSR", "Regex-free Precognition", "34-field OTel scrubber"],
    summary: "Pure Effect 4.2 web foundation."
  },
  {
    id: "c10",
    wave: "SQL & Workflows",
    title: "Models, queues, 5-table replay",
    status: "shipped",
    issue: "#15086",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15086",
    bullets: ["SQLite, Postgres, MySQL", "5-table durable replay", "HMAC resume tokens"],
    summary: "Shipped in Effuse with Tear pins."
  },
  {
    id: "c11",
    wave: "Agents & WS",
    title: "AI loops and realtime",
    status: "shipped",
    issue: "#15087",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15087",
    bullets: ["Truncated tool-call drop", "Workflow tool approvals", "Psionic EffuseAiProvider"],
    summary: "Shipped via OpenAgents /api/v1."
  },
  {
    id: "c12",
    wave: "2-Layer Split",
    title: "Coalesce -> Effuse suites",
    status: "shipped",
    issue: "#15090",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15090",
    bullets: ["effuse-cli & coalesce-cli", "37 + 9 + 5 offline guides", "0-byte client/server gate"],
    summary: "Clean 2-layer architecture live."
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
    bullets: ["Wraps EffusePage SSR", "Psionic, Darklit, Arcade", "ARIA and native IME"],
    summary: "Layer 2 SSR, themes, and components."
  },
  gpu: {
    id: "gpu",
    name: "GpuCanvas",
    xPct: "14.1%",
    yPct: "71%",
    tone: "info",
    bullets: ["Tier 1 WebGPU host", "ThemeUniforms 192 B", "0-watt idle pause"],
    summary: "Mounts Coax WGSL shaders in DOM."
  },
  bridge: {
    id: "bridge",
    name: "Effuse & Kernel",
    xPct: "49.6%",
    yPct: "48.3%",
    tone: "info",
    bullets: ["EffuseApp HTTP & SQL", "Schema Precognition", "5-table durable workflows"],
    summary: "Layer 1 full-stack Effect 4.2 foundation."
  },
  coax: {
    id: "coax",
    name: "Coax Authority",
    xPct: "84.1%",
    yPct: "22.8%",
    tone: "info",
    bullets: ["0 surviving mutants", "OA3E and PMU1 policy", "WGSL, Metal, SPIR-V"],
    summary: "Single source for policy and shaders."
  },
  psionic: {
    id: "psionic",
    name: "PsionicService",
    xPct: "84.1%",
    yPct: "49.7%",
    tone: "ok",
    bullets: ["Device, host, and cloud", "EffuseAiProvider adapter", "34-field PII scrubber"],
    summary: "3-tier ML via OpenAgents /api/v1."
  },
  native: {
    id: "native",
    name: "Native Host",
    xPct: "84.1%",
    yPct: "76.6%",
    tone: "warn",
    bullets: ["Swift 6 and Kotlin 2", "psionic://shm binary slots", "Metal and Vulkan layers"],
    summary: "Thin OS adapters with bounded stack."
  }
}

// Assemble display-only server subpath strings at runtime so Oxc minifier does not
// constant-fold server-subpath string literals into client JS while <pre> renders verbatim.
function formatDisplayServerSubpath(pkg: string): string {
  const slash = String.fromCharCode(47)
  return ["@openagentsinc", pkg, "server"].filter((s) => s.length > 0).join(slash)
}
const EFFUSE_SRV_SPEC = formatDisplayServerSubpath("effuse")
const COALESCE_SRV_SPEC = formatDisplayServerSubpath("coalesce")

export const SNIPPET_FULLSTACK_QUICKSTART = `# Layer 1 standalone (pure Effect v4 web, SQL, workflows & AI — 0 native deps)
npx @openagentsinc/effuse-cli new my-api --fullstack

# Layer 2 full-stack + GPU + Coax #authority + 3-tier Psionic AI + Mobile/Desktop
npx @openagentsinc/coalesce-cli new my-app --fullstack
cd my-app && pnpm check && pnpm test && pnpm dev`

export const SNIPPET_FULLSTACK_APP = `import { OPENAGENTS_CLOUD_API_V1_BASE } from "@openagentsinc/coalesce"
import { CoalesceApp } from "${COALESCE_SRV_SPEC}"
import { precognitive, Workflow } from "${EFFUSE_SRV_SPEC}"
import { CreateProjectSchema } from "../src/shared/projectSchema.ts"
import { projectsHandler } from "../src/handlers/projects.ts"
import { HomePage } from "../src/surfaces/HomePage.ts"

export const app = CoalesceApp.define({
  name: "my-app",
  themes: { defaultTheme: "psionic", allowed: ["psionic", "darklit", "arcade"] },
  psionic: { cloudBaseUrl: OPENAGENTS_CLOUD_API_V1_BASE },
  surfaces: [HomePage],
  workflows: [Workflow.define({ name: "project.provision", ... })],
  routes: (router) => {
    router.health("/up")
    router.get("/", projectsHandler.index)
    router.post("/projects", projectsHandler.store, {
      middleware: ["web", precognitive(CreateProjectSchema)]
    })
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
