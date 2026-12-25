import { Command } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import {
  Advanced,
  CodeBlock,
  InlinePair,
  InspectorCard,
  PresenceOrb,
  RingGlyph,
  Row,
  SiteFooter,
  ThemeSwitcher,
  UiColorThemeId,
  VoiceWaveformCanvas,
  WordSwitcher
} from "@openagentsinc/ui"
import { SciFiFrame } from "../../../packages/ui/src/SciFiFrame.ts"
import { GpuGraphLayer } from "../../../packages/ui/src/gpu/GpuGraphLayer.ts"
import {
  GRAPH_EDGES,
  GRAPH_NODE_META,
  GRAPH_NODES,
  GPU_TIERS,
  PILLARS,
  ROADMAP_ITEMS,
  SNIPPET_COALESCE_SDK,
  SNIPPET_COAX_SHADERS,
  SNIPPET_EFFECT_COAX,
  SNIPPET_GPU_CANVAS,
  SNIPPET_PURE_GPU,
  USAGE_ITEMS
} from "./data/coalesceContent.ts"
import {
  INITIAL_SLOT_STATE,
  probeStaleGenerationEffect,
  writeDemoSlotFrameEffect,
  type BinarySlotDemoState
} from "./gpu/binarySlotDemo.ts"
import { PureGpuEmbed, type PureGpuTelemetry } from "./gpu/PureGpuEmbed.ts"

const PureGpuModeSchema = Schema.Literals(["home", "scanner", "confirm", "lanResults"])
const OrbModeSchema = Schema.Literals(["idle", "listening", "speaking"])

const SlotStateSchema = Schema.Struct({
  slotId: Schema.String,
  generation: Schema.String,
  byteLength: Schema.Number,
  samples: Schema.Array(Schema.Number),
  fenceStatus: Schema.String,
  fenceRejected: Schema.Boolean
})

const TelemetrySchema = Schema.Struct({
  backend: Schema.Literals(["webgpu", "canvas2d"]),
  instances: Schema.Number,
  glyphs: Schema.Number,
  mode: PureGpuModeSchema,
  lastAction: Schema.String
})

const SiteModel = Schema.Struct({
  themeId: UiColorThemeId,
  orbState: OrbModeSchema,
  pureGpuMode: PureGpuModeSchema,
  selectedGraphNodeId: Schema.String,
  selectedRoadmapId: Schema.String,
  effectAdvancedOpen: Schema.Boolean,
  slotPhase: Schema.Number,
  slot: SlotStateSchema,
  telemetry: TelemetrySchema
})

type SiteModel = typeof SiteModel.Type

const SiteMsg = Schema.Union([
  Schema.TaggedStruct("SetTheme", { themeId: UiColorThemeId }),
  Schema.TaggedStruct("SetOrbState", { orbState: OrbModeSchema }),
  Schema.TaggedStruct("SetPureGpuMode", { mode: PureGpuModeSchema }),
  Schema.TaggedStruct("SelectGraphNode", { nodeId: Schema.String }),
  Schema.TaggedStruct("SelectRoadmap", { itemId: Schema.String }),
  Schema.TaggedStruct("SetEffectAdvanced", { open: Schema.Boolean }),
  Schema.TaggedStruct("WriteSlot", {}),
  Schema.TaggedStruct("ProbeStaleSlot", {}),
  Schema.TaggedStruct("SlotUpdated", { slot: SlotStateSchema }),
  Schema.TaggedStruct("TelemetryUpdated", { telemetry: TelemetrySchema })
])

type SiteMsg = typeof SiteMsg.Type

const WriteSlotCmd = Command.make(
  "coalesce-site/WriteSlot",
  { args: { phase: Schema.Number }, mode: "switch" },
  ({ phase }) =>
    writeDemoSlotFrameEffect(phase).pipe(
      Effect.map((slot): SiteMsg => ({ _tag: "SlotUpdated", slot }))
    )
)

const ProbeStaleSlotCmd = Command.make(
  "coalesce-site/ProbeStaleSlot",
  { args: { currentGen: Schema.String }, mode: "switch" },
  ({ currentGen }) =>
    probeStaleGenerationEffect(currentGen).pipe(
      Effect.map((slot): SiteMsg => ({ _tag: "SlotUpdated", slot }))
    )
)

const renderPureGpuModeBtn = (
  h: Html.H<SiteMsg>,
  active: typeof PureGpuModeSchema.Type,
  mode: typeof PureGpuModeSchema.Type,
  label: string
) =>
  h.button
    .key(`pg-mode-${mode}`)
    .class("cs-chip-btn")
    .attrs({
      type: "button",
      "data-active": active === mode ? "true" : "false",
      "data-testid": `pure-gpu-mode-${mode}`
    })
    .on("click", { _tag: "SetPureGpuMode", mode })
    .children(label)

const renderNav = (h: Html.H<SiteMsg>, model: SiteModel) =>
  h.header.class("cs-nav").children(
    h.div.class("cs-nav-inner").children(
      h.a.class("cs-brand").attrs({ href: "#top" }).children(
        RingGlyph(h, { state: "mark", size: 14, decorative: true }),
        h.span("Coalesce")
      ),
      h.nav.class("cs-nav-links").attrs({ "aria-label": "Sections" }).children(
        h.a.class("cs-nav-link").attrs({ href: "#demos" }).children("Demos"),
        h.a.class("cs-nav-link").attrs({ href: "#architecture" }).children("Architecture"),
        h.a.class("cs-nav-link").attrs({ href: "#usage" }).children("Usage"),
        h.a.class("cs-nav-link").attrs({ href: "#roadmap" }).children("Roadmap"),
        h.a.class("cs-nav-link").attrs({ href: "#start" }).children("Start")
      ),
      ThemeSwitcher(h, {
        value: model.themeId,
        syncDocument: true,
        persist: false,
        size: "sm",
        testId: "cs-theme-switcher",
        onChange: (themeId) => ({ _tag: "SetTheme", themeId })
      })
    )
  )

const renderHero = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const level = model.orbState === "speaking" ? 0.72 : model.orbState === "listening" ? 0.48 : 0
  return h.section.class("cs-hero").attrs({ id: "top" }).children(
    h.div.class("cs-hero-copy").children(
      h.div.class("cs-hero-mark").children(
        RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
        h.span("OpenAgents application framework")
      ),
      h.h1.class("cs-hero-title").children("One stack for Effect, Coax, and Psionic."),
      h.p.class("cs-hero-lead").children(
        "Coalesce pairs accessible Effect v4 UI with zero-mutant Coax shaders, on-device Psionic ML, and thin native shells across iOS, Android, Desktop, and Web."
      ),
      h.div.class("cs-hero-actions").children(
        h.a.class("cs-btn-primary").attrs({ href: "#demos" }).children("Explore live demos"),
        h.a.class("cs-btn-secondary").attrs({ href: "#start" }).children("How to use it")
      )
    ),
    h.div.class("cs-stage-frame").children(
      SciFiFrame(h, {
        variant: model.themeId === "arcade" ? "octagon" : "corners",
        padding: 0,
        strokeWidth: 1,
        animated: model.themeId === "arcade"
      }),
      h.div.class("cs-stage-inner").children(
        PresenceOrb(h, {
          state: model.orbState,
          level,
          size: 200,
          gpu: true,
          testId: "hero-presence-orb"
        }),
        h.div.class("cs-waveform-wrap").children(
          VoiceWaveformCanvas(h, {
            state: model.orbState,
            level: Math.max(level, 0.14),
            samples: model.slot.samples,
            barCount: 24,
            height: 44,
            gpu: true,
            label: "Voice waveform driven by Coalesce binary slot",
            testId: "hero-waveform"
          })
        ),
        h.div.class("cs-stage-controls").children(
          InlinePair(h, {
            primary: "Tier 1",
            muted: "WebGPU shaders",
            separator: "·",
            size: "ui"
          }),
          WordSwitcher(h, {
            label: "Orb state",
            value: model.orbState,
            words: [
              { value: "idle", word: "Idle" },
              { value: "listening", word: "Listen" },
              { value: "speaking", word: "Speak" }
            ],
            onSelect: (orbState) => ({ _tag: "SetOrbState", orbState }),
            testId: "hero-orb-switcher"
          })
        )
      )
    )
  )
}

const renderDemos = (h: Html.H<SiteMsg>, model: SiteModel) =>
  h.section.class("cs-section").attrs({ id: "demos" }).children(
    h.div.class("cs-section-head").children(
      h.div.children(
        h.h2.class("cs-section-title").children("Tier 1 UI and embedded Tier 3 showcase"),
        h.p.class("cs-section-sub").children(
          "This page runs on Effect v4 and @openagentsinc/ui while embedding the single-source Coax 3D scene engine directly inside the viewport."
        )
      )
    ),
    h.div.class("cs-demo-grid").children(
      h.div.class("cs-pure-gpu-shell").children(
        h.div.class("cs-pure-gpu-toolbar").children(
          InlinePair(h, {
            primary: "PureGpuSceneWebHost",
            muted: "4 Coax WGSL shaders",
            separator: "·",
            size: "ui"
          }),
          h.div.class("cs-tab-row").children(
            renderPureGpuModeBtn(h, model.pureGpuMode, "home", "Home"),
            renderPureGpuModeBtn(h, model.pureGpuMode, "scanner", "Scanner"),
            renderPureGpuModeBtn(h, model.pureGpuMode, "confirm", "Confirm"),
            renderPureGpuModeBtn(h, model.pureGpuMode, "lanResults", "LAN")
          )
        ),
        PureGpuEmbed(h, {
          themeId: model.themeId,
          mode: model.pureGpuMode,
          onTelemetry: (telemetry: PureGpuTelemetry) => ({
            _tag: "TelemetryUpdated",
            telemetry
          })
        }),
        h.div.class("cs-pure-gpu-footer").children(
          h.span.class("cs-telemetry-pair").children(
            h.span.class("cs-telemetry-key").children("Renderer"),
            h.span.class("cs-telemetry-val").children(
              model.telemetry.backend === "webgpu" ? "WebGPU" : "Canvas2D fallback"
            )
          ),
          h.span.class("cs-telemetry-pair").children(
            h.span.class("cs-telemetry-key").children("Instances"),
            h.span.class("cs-telemetry-val").children(String(model.telemetry.instances))
          ),
          h.span.class("cs-telemetry-pair").children(
            h.span.class("cs-telemetry-key").children("Glyphs"),
            h.span.class("cs-telemetry-val").children(String(model.telemetry.glyphs))
          ),
          h.span.class("cs-telemetry-pair").children(
            h.span.class("cs-telemetry-key").children("Event"),
            h.span.class("cs-telemetry-val").children(model.telemetry.lastAction)
          )
        )
      ),
      h.div.class("cs-side-stack").children(
        h.div.class("cs-panel").children(
          h.h3.class("cs-panel-title").children("What renders inside"),
          h.p.class("cs-panel-copy").children(
            "One Coax draw-list drives Metal on iOS, Vulkan on Android, and WebGPU here via pair_slab, glyph_quad, voice_orb, and dot_scope."
          ),
          h.div.class("cs-meta-list").children(
            Row(h, {
              ring: { state: "semantic", tone: "ok", size: 10 },
              pair: { primary: "Glyph atlas", muted: "1024 px shelf-packed" }
            }),
            Row(h, {
              ring: { state: "semantic", tone: "info", size: 10 },
              pair: { primary: "InputAirlock", muted: "Native IME and paste" }
            }),
            Row(h, {
              ring: { state: "semantic", tone: "info", size: 10 },
              pair: { primary: "A11yAirlock", muted: "In-place ARIA focus" }
            }),
            Row(h, {
              ring: { state: "semantic", tone: "warn", size: 10 },
              pair: { primary: "Static pause", muted: "0 idle frames" }
            })
          )
        ),
        h.div.class("cs-panel").children(
          h.h3.class("cs-panel-title").children("Live binary slot ring"),
          h.p.class("cs-panel-copy").children(
            "Powered by @openagentsinc/coalesce running CRC-checked CSHM frames directly in this browser."
          ),
          h.div.class("cs-tab-row").children(
            h.button
              .class("cs-chip-btn")
              .attrs({
                type: "button",
                "data-active": "true",
                "data-testid": "slot-write-btn"
              })
              .on("click", { _tag: "WriteSlot" })
              .children("Write frame"),
            h.button
              .class("cs-chip-btn")
              .attrs({
                type: "button",
                "data-testid": "slot-probe-stale-btn"
              })
              .on("click", { _tag: "ProbeStaleSlot" })
              .children("Test stale fence")
          ),
          h.div.class("cs-meta-list").children(
            h.div.class("cs-meta-row").children(
              InlinePair(h, {
                primary: "Slot",
                muted: `${model.slot.slotId} (gen ${model.slot.generation})`,
                separator: "·"
              })
            ),
            h.div.class("cs-meta-row").children(
              InlinePair(h, {
                primary: "Payload",
                muted: `${model.slot.byteLength} B Float32`,
                separator: "·"
              })
            ),
            h.div.class("cs-meta-row").children(
              RingGlyph(h, {
                state: "semantic",
                tone: model.slot.fenceRejected ? "warn" : "ok",
                size: 10,
                decorative: true
              }),
              h.span
                .class(model.slot.fenceRejected ? "cs-status-warn" : "cs-status-ok")
                .attrs({ "data-testid": "slot-fence-status" })
                .children(model.slot.fenceStatus)
            )
          )
        )
      )
    )
  )

const renderArchitecture = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const selectedNode = GRAPH_NODE_META[model.selectedGraphNodeId] ?? GRAPH_NODE_META["bridge"]!
  const nodesWithSelection = GRAPH_NODES.map((n) => ({
    ...n,
    selected: n.id === selectedNode.id,
    focused: n.id === selectedNode.id
  }))

  return h.section.class("cs-section").attrs({ id: "architecture" }).children(
    h.div.class("cs-section-head").children(
      h.div.children(
        h.h2.class("cs-section-title").children("Four pillars, one bridge, three GPU tiers"),
        h.p.class("cs-section-sub").children(
          "Built to end the tradeoff between custom GPU UI engines and plain WebView wrappers. Click any node in the live Tier 1 graph to inspect ownership."
        )
      )
    ),
    h.div.class("cs-arch-grid").children(
      h.div.class("cs-graph-box").children(
        h.div.class("cs-graph-stage").children(
          GpuGraphLayer(h, {
            key: `arch-graph-${model.themeId}`,
            width: 540,
            height: 290,
            nodes: nodesWithSelection,
            edges: GRAPH_EDGES,
            selectionActive: false,
            testId: "coalesce-arch-graph",
            onSelectNode: (nodeId) => ({ _tag: "SelectGraphNode", nodeId })
          }),
          h.div.class("cs-graph-labels").children(
            ...Object.values(GRAPH_NODE_META).map((node) =>
              h.span
                .key(`glabel-${node.id}`)
                .class("cs-graph-label")
                .style({ left: node.xPct, top: node.yPct })
                .attrs({ "data-selected": node.id === selectedNode.id ? "true" : "false" })
                .children(node.name)
            )
          )
        )
      ),
      h.div.class("cs-side-stack").children(
        InspectorCard(h, {
          name: selectedNode.name,
          ring: { state: "semantic", tone: selectedNode.tone, size: 10 },
          bullets: selectedNode.bullets,
          summary: selectedNode.summary,
          testId: "arch-node-inspector"
        }),
        h.div.class("cs-row-list").children(
          ...PILLARS.map((pillar) =>
            Row(h, {
              key: `pillar-${pillar.id}`,
              ring: { state: "semantic", tone: pillar.tone, size: 10 },
              pair: { primary: pillar.name, muted: pillar.owner, separator: "·" }
            })
          )
        )
      )
    ),
    h.div.style({ marginTop: "32px" }).children(
      h.div.class("cs-three-col").children(
        ...GPU_TIERS.map((tier) =>
          h.div.key(`tier-${tier.id}`).class("cs-panel").children(
            h.h3.class("cs-panel-title").children(tier.name),
            h.p.class("cs-panel-copy").children(tier.summary),
            h.p.class("cs-note").children(tier.where)
          )
        )
      )
    ),
    h.div.style({ marginTop: "24px" }).children(
      Advanced(h, {
        open: model.effectAdvancedOpen,
        label: "Advanced",
        onOpenChange: (open) => ({ _tag: "SetEffectAdvanced", open }),
        testId: "effect-in-coax-advanced",
        children: h.div.class("cs-advanced-body").children(
          h.p.class("cs-note").children(
            "Effect-in-Coax brings typed #service capability rows, #layer wiring, #fails rollback with #transaction, linear #must_consume handles, and #budget(heap_allocs = 0) into vendor/coax."
          ),
          CodeBlock(h, {
            code: SNIPPET_EFFECT_COAX,
            language: "rust",
            keyPrefix: "effect-coax"
          })
        )
      })
    )
  )
}

const renderUsage = (h: Html.H<SiteMsg>) =>
  h.section.class("cs-section").attrs({ id: "usage" }).children(
    h.div.class("cs-section-head").children(
      h.div.children(
        h.h2.class("cs-section-title").children("How we use Coalesce"),
        h.p.class("cs-section-sub").children(
          "Every OpenAgents surface shares the same @openagentsinc/ui components, Coax shader artifacts, and PsionicService contracts."
        )
      )
    ),
    h.div.class("cs-three-col").children(
      ...USAGE_ITEMS.map((item) =>
        h.div.key(`usage-${item.id}`).class("cs-panel").children(
          h.div.class("cs-meta-row").children(
            RingGlyph(h, {
              state: item.ringState,
              tone: item.tone,
              size: 10,
              decorative: true
            }),
            h.h3.class("cs-panel-title").children(item.name)
          ),
          h.p.class("cs-panel-copy").children(item.summary),
          h.p.class("cs-note").children(item.surface)
        )
      )
    )
  )

const renderRoadmap = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const selected =
    ROADMAP_ITEMS.find((item) => item.id === model.selectedRoadmapId) ?? ROADMAP_ITEMS[0]!

  return h.section.class("cs-section").attrs({ id: "roadmap" }).children(
    h.div.class("cs-section-head").children(
      h.div.children(
        h.h2.class("cs-section-title").children("Roadmap"),
        h.p.class("cs-section-sub").children(
          "Waves C0 through C7 are shipped on OpenAgentsInc/openagents main. Active work focuses on native Zeratul voice and post-Coalesce mobile E2E."
        )
      )
    ),
    h.div.class("cs-roadmap-grid").children(
      h.div.class("cs-row-list").children(
        ...ROADMAP_ITEMS.map((item) =>
          Row(h, {
            key: `rm-${item.id}`,
            ring: {
              state: item.status === "shipped" ? "semantic" : "working",
              tone: item.status === "shipped" ? "ok" : "warn",
              size: 10
            },
            pair: {
              primary: item.wave,
              muted: `${item.title} · ${item.issue}`
            },
            selected: item.id === selected.id,
            onSelect: { _tag: "SelectRoadmap", itemId: item.id },
            testId: `roadmap-row-${item.id}`,
            mainTestId: `roadmap-btn-${item.id}`
          })
        )
      ),
      h.div.class("cs-side-stack").children(
        InspectorCard(h, {
          name: selected.wave,
          ring: {
            state: selected.status === "shipped" ? "semantic" : "working",
            tone: selected.status === "shipped" ? "ok" : "warn",
            size: 10
          },
          bullets: selected.bullets,
          summary: selected.summary,
          testId: "roadmap-inspector"
        }),
        h.a
          .class("cs-inline-link")
          .attrs({
            href: selected.url,
            target: "_blank",
            rel: "noopener noreferrer"
          })
          .children(`Open ${selected.issue} on GitHub`)
      )
    )
  )
}

const renderStart = (h: Html.H<SiteMsg>) =>
  h.section.class("cs-section").attrs({ id: "start" }).children(
    h.div.class("cs-section-head").children(
      h.div.children(
        h.h2.class("cs-section-title").children("How others can use it"),
        h.p.class("cs-section-sub").children(
          "Packages are currently workspace-private inside OpenAgentsInc/openagents under MITNC-1.0. Clone the monorepo to run the UI kit, binary slot simulator, and shader compiler today."
        )
      )
    ),
    h.div.class("cs-code-grid").children(
      h.div.class("cs-code-card").children(
        h.span.class("cs-code-label").children("Tier 1 WebGPU and live themes"),
        CodeBlock(h, { code: SNIPPET_GPU_CANVAS, language: "ts", keyPrefix: "snip-gpu" })
      ),
      h.div.class("cs-code-card").children(
        h.span.class("cs-code-label").children("Binary slots with deterministic simulator"),
        CodeBlock(h, { code: SNIPPET_COALESCE_SDK, language: "ts", keyPrefix: "snip-sdk" })
      ),
      h.div.class("cs-code-card").children(
        h.span.class("cs-code-label").children("Compile shaders once with Coax"),
        CodeBlock(h, { code: SNIPPET_COAX_SHADERS, language: "sh", keyPrefix: "snip-coax" })
      ),
      h.div.class("cs-code-card").children(
        h.span.class("cs-code-label").children("Embed Tier 3 Pure-GPU 3D host"),
        CodeBlock(h, { code: SNIPPET_PURE_GPU, language: "ts", keyPrefix: "snip-pure" })
      )
    ),
    h.div.style({ marginTop: "24px" }).children(
      h.p.class("cs-note").children(
        "Canonical specs live in ",
        h.a
          .class("cs-inline-link")
          .attrs({
            href: "https://github.com/OpenAgentsInc/openagents/blob/main/docs/mobile/coalesce-spec.md",
            target: "_blank",
            rel: "noopener noreferrer"
          })
          .children("docs/mobile/coalesce-spec.md"),
        " and ",
        h.a
          .class("cs-inline-link")
          .attrs({
            href: "https://github.com/OpenAgentsInc/openagents/blob/main/docs/architecture/2026-12-24-effect-in-coax-and-coalesce-3d-ui-spec.md",
            target: "_blank",
            rel: "noopener noreferrer"
          })
          .children("docs/architecture/2026-12-24-effect-in-coax-and-coalesce-3d-ui-spec.md"),
        "."
      )
    )
  )

export const CoalesceSiteApp = Html.component({
  name: "CoalesceSiteApp",
  model: SiteModel,
  message: SiteMsg,
  restore: false
}).make({
  init: (): SiteModel => ({
    themeId: "darklit",
    orbState: "speaking",
    pureGpuMode: "home",
    selectedGraphNodeId: "bridge",
    selectedRoadmapId: "c6",
    effectAdvancedOpen: false,
    slotPhase: 1,
    slot: {
      ...INITIAL_SLOT_STATE,
      samples: [...INITIAL_SLOT_STATE.samples]
    },
    telemetry: {
      backend: "canvas2d",
      instances: 0,
      glyphs: 0,
      mode: "home",
      lastAction: "Mounting"
    }
  }),
  update: {
    SetTheme: ($, msg) => $.evolve({ themeId: msg.themeId }),
    SetOrbState: ($, msg) => $.evolve({ orbState: msg.orbState }),
    SetPureGpuMode: ($, msg) => $.evolve({ pureGpuMode: msg.mode }),
    SelectGraphNode: ($, msg) => $.evolve({ selectedGraphNodeId: msg.nodeId }),
    SelectRoadmap: ($, msg) => $.evolve({ selectedRoadmapId: msg.itemId }),
    SetEffectAdvanced: ($, msg) => $.evolve({ effectAdvancedOpen: msg.open }),
    WriteSlot: ($) => {
      const nextPhase = $.model.slotPhase + 0.85
      return $.evolve({ slotPhase: nextPhase }).run(
        WriteSlotCmd.make({ phase: nextPhase })
      )
    },
    ProbeStaleSlot: ($) =>
      $.run(ProbeStaleSlotCmd.make({ currentGen: $.model.slot.generation })),
    SlotUpdated: ($, msg) =>
      $.evolve({
        slot: {
          ...msg.slot,
          samples: [...msg.slot.samples]
        }
      }),
    TelemetryUpdated: ($, msg) => $.evolve({ telemetry: msg.telemetry })
  },
  view: (h, model) =>
    h.div
      .class("cs-shell")
      .attrs({
        "data-color-theme": model.themeId,
        "data-testid": "coalesce-site-root"
      })
      .children(
        renderNav(h, model),
        h.main.class("cs-main").children(
          renderHero(h, model),
          renderDemos(h, model),
          renderArchitecture(h, model),
          renderUsage(h),
          renderRoadmap(h, model),
          renderStart(h)
        ),
        h.div.class("cs-footer-wrap").children(
          SiteFooter(h, {
            variant: "compact",
            copyright: "OpenAgents, Inc. · MITNC-1.0",
            links: [
              { label: "OpenAgents", href: "https://openagents.com", external: true },
              {
                label: "Spec",
                href: "https://github.com/OpenAgentsInc/openagents/blob/main/docs/mobile/coalesce-spec.md",
                external: true
              },
              {
                label: "GitHub",
                href: "https://github.com/OpenAgentsInc/openagents",
                external: true
              }
            ]
          })
        )
      )
})
