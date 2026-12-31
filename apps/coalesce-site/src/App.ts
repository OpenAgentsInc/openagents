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
import { Effect, Queue, Result, Schema, Stream } from "effect"
import { Command, Component, Mount, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { SciFiFrame } from "../../../packages/ui/src/SciFiFrame.ts"
import { GpuGraphLayer } from "../../../packages/ui/src/gpu/GpuGraphLayer.ts"
import {
  COALESCE_CLI_COMMANDS,
  EFFUSE_DISAMBIGUATION_NOTE,
  EFFUSE_DOCS_URL,
  EFFUSE_SITE_URL,
  GPU_TIERS,
  GRAPH_EDGES,
  GRAPH_NODE_META,
  GRAPH_NODES,
  PILLARS,
  QUICKSTART_COMMAND,
  ROADMAP_ITEMS,
  SNIPPET_COALESCE_APP,
  SNIPPET_COALESCE_PRESETS,
  SNIPPET_COALESCE_SDK,
  SNIPPET_COAX_SHADERS,
  SNIPPET_EFFECT_COAX,
  SNIPPET_GPU_CANVAS,
  SNIPPET_PURE_GPU,
  USAGE_ITEMS,
  type CoalesceCliPreset
} from "./data/coalesceContent.ts"
import {
  formatOtaLedgerJson,
  INITIAL_OTA_SIM_STATE,
  OtaActionIdSchema,
  OtaSimStateSchema,
  stepOtaSimulation,
  updateOtaDraftState,
  type OtaActionId
} from "./demos/OtaPmu1Simulator.ts"
import {
  evaluatePsionicGovernor,
  INITIAL_PSIONIC_GOVERNOR_STATE,
  PSIONIC_HW_OPTIONS,
  PSIONIC_WORKLOAD_OPTIONS,
  PsionicGovernorStateSchema,
  PsionicHwConditionSchema,
  PsionicWorkloadIdSchema
} from "./demos/PsionicGovernorSimulator.ts"
import { renderMarkdownDocument } from "./docs/markdownRenderer.ts"
import {
  INITIAL_SLOT_STATE,
  probeStaleGenerationEffect,
  writeDemoSlotFrameEffect
} from "./gpu/binarySlotDemo.ts"
import { PureGpuEmbed, type PureGpuTelemetry } from "./gpu/PureGpuEmbed.ts"
import {
  BridgeAdmitPresetSchema,
  BridgeAdmitReceiptSchema,
  BridgeAdmitRequestSchema,
  evaluateBridgeAdmit,
  INITIAL_BRIDGE_ADMIT_REQUEST,
  presetToBridgeAdmitRequest,
  type BridgeAdmitPreset,
  type BridgeAdmitReceipt
} from "./shared/demoSchemas.ts"
import {
  CoalesceSitePagePropsSchema,
  DOC_CATEGORIES,
  DocGuideEntrySchema,
  DocGuideMetaSchema,
  DocLayerFilterSchema,
  DocsIndexPayloadSchema,
  matchesDocLayerFilter,
  normalizeGuideSlug,
  parsePathnameToSiteRoute,
  SiteRouteKindSchema,
  type CoalesceSitePageProps,
  type DocGuideEntry,
  type DocGuideMeta,
  type DocLayerFilter,
  type SiteRouteKind
} from "./shared/pageSchema.ts"

const PureGpuModeSchema = Schema.Literals(["home", "scanner", "confirm", "lanResults"])
const OrbModeSchema = Schema.Literals(["idle", "listening", "speaking"])
const HeroCliPresetSchema = Schema.Literals(["fullstack", "mobile", "desktop", "web"])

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

export const SiteModelSchema = Schema.Struct({
  themeId: UiColorThemeId,
  route: SiteRouteKindSchema,
  activeGuideSlug: Schema.String,
  guides: Schema.Array(DocGuideMetaSchema),
  fullGuidesBySlug: Schema.Record(Schema.String, DocGuideEntrySchema),
  docsSearch: Schema.String,
  docsLayerFilter: DocLayerFilterSchema,
  heroCliPreset: HeroCliPresetSchema,
  copiedSnippetId: Schema.NullOr(Schema.String),
  orbState: OrbModeSchema,
  pureGpuMode: PureGpuModeSchema,
  selectedGraphNodeId: Schema.String,
  selectedRoadmapId: Schema.String,
  effectAdvancedOpen: Schema.Boolean,
  slotPhase: Schema.Number,
  slot: SlotStateSchema,
  telemetry: TelemetrySchema,
  // Inspector 1: Dual-Plane Bridge & CSHM Binary Slots
  bridgePreset: BridgeAdmitPresetSchema,
  bridgeRequest: BridgeAdmitRequestSchema,
  bridgeReceipt: BridgeAdmitReceiptSchema,
  // Inspector 2: 3-Tier PsionicService Escalation Governor
  psionicGov: PsionicGovernorStateSchema,
  // Inspector 3: PMU1 Signed OTA & 2-Strike Rollback
  otaSim: OtaSimStateSchema
})

export type SiteModel = typeof SiteModelSchema.Type

export const SiteMsgSchema = Schema.Union([
  Schema.TaggedStruct("SetTheme", { themeId: UiColorThemeId }),
  Schema.TaggedStruct("NavigateOverview", { sectionHash: Schema.String }),
  Schema.TaggedStruct("NavigateDocs", { slug: Schema.String, anchor: Schema.String }),
  Schema.TaggedStruct("LocationSynced", {
    route: SiteRouteKindSchema,
    guideSlug: Schema.String,
    hash: Schema.String
  }),
  Schema.TaggedStruct("DocsCatalogLoaded", {
    guides: Schema.Array(DocGuideEntrySchema)
  }),
  Schema.TaggedStruct("SetDocsSearch", { query: Schema.String }),
  Schema.TaggedStruct("SetDocsLayerFilter", { filter: DocLayerFilterSchema }),
  Schema.TaggedStruct("SetHeroCliPreset", { preset: HeroCliPresetSchema }),
  Schema.TaggedStruct("CopySnippet", { snippetId: Schema.String, code: Schema.String }),
  Schema.TaggedStruct("SnippetCopied", { snippetId: Schema.String }),
  Schema.TaggedStruct("SetOrbState", { orbState: OrbModeSchema }),
  Schema.TaggedStruct("SetPureGpuMode", { mode: PureGpuModeSchema }),
  Schema.TaggedStruct("SelectGraphNode", { nodeId: Schema.String }),
  Schema.TaggedStruct("SelectRoadmap", { itemId: Schema.String }),
  Schema.TaggedStruct("SetEffectAdvanced", { open: Schema.Boolean }),
  Schema.TaggedStruct("WriteSlot", {}),
  Schema.TaggedStruct("ProbeStaleSlot", {}),
  Schema.TaggedStruct("SlotUpdated", { slot: SlotStateSchema }),
  Schema.TaggedStruct("TelemetryUpdated", { telemetry: TelemetrySchema }),
  // Inspector 1 messages
  Schema.TaggedStruct("SelectBridgePreset", { preset: BridgeAdmitPresetSchema }),
  Schema.TaggedStruct("BridgeEvaluated", { receipt: BridgeAdmitReceiptSchema }),
  // Inspector 2 messages
  Schema.TaggedStruct("SetPsionicWorkload", { workload: PsionicWorkloadIdSchema }),
  Schema.TaggedStruct("SetPsionicHw", { hwCondition: PsionicHwConditionSchema }),
  Schema.TaggedStruct("TogglePsionicLengthFinish", {}),
  // Inspector 3 messages
  Schema.TaggedStruct("StepOta", { action: OtaActionIdSchema }),
  Schema.TaggedStruct("UpdateOtaDraft", { draft: Schema.String })
])

export type SiteMsg = typeof SiteMsgSchema.Type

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

const PushHistoryCmd = Command.make(
  "coalesce-site/PushHistory",
  {
    args: {
      url: Schema.String,
      title: Schema.String,
      scrollTargetId: Schema.String
    },
    mode: "queue"
  },
  ({ url, title, scrollTargetId }) =>
    Effect.sync(() => {
      if (typeof window === "undefined" || typeof document === "undefined") {
        return Component.noop
      }
      const currentFull = `${window.location.pathname}${window.location.hash}`
      if (currentFull !== url) {
        window.history.pushState({}, "", url)
      }
      document.title = title
      const shell = document.querySelector(".cs-shell")
      if (scrollTargetId.length > 0) {
        requestAnimationFrame(() => {
          const el = document.getElementById(scrollTargetId)
          if (el) {
            el.scrollIntoView({ block: "start" })
          } else if (shell) {
            shell.scrollTop = 0
          }
        })
      } else if (shell) {
        shell.scrollTop = 0
      }
      return Component.noop
    })
)

const CopySnippetCmd = Command.make(
  "coalesce-site/CopySnippet",
  { args: { snippetId: Schema.String, code: Schema.String }, mode: "switch" },
  ({ snippetId, code }) =>
    Effect.promise(async () => {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(code)
        } catch {
          // Clipboard permission may be unavailable in headless contexts
        }
      }
      return { _tag: "SnippetCopied", snippetId } satisfies SiteMsg
    })
)

const AdmitBridgeCmd = Command.make(
  "coalesce-site/AdmitBridge",
  {
    args: {
      request: BridgeAdmitRequestSchema
    },
    mode: "switch"
  },
  ({ request }) =>
    Effect.promise(async (): Promise<SiteMsg> => {
      if (typeof fetch === "function" && typeof window !== "undefined") {
        try {
          const resp = await fetch("/api/demo/bridge-admit", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json"
            },
            body: JSON.stringify(request)
          })
          if (
            resp.status === 200 ||
            resp.status === 403 ||
            resp.status === 409 ||
            resp.status === 422
          ) {
            const rawJson: unknown = await resp.json()
            const decoded = Schema.decodeUnknownResult(BridgeAdmitReceiptSchema)(rawJson)
            if (Result.isSuccess(decoded)) {
              return { _tag: "BridgeEvaluated", receipt: decoded.success }
            }
          }
        } catch {
          // Fall back cleanly to deterministic local Coalesce evaluator when offline
        }
      }
      const fallback = evaluateBridgeAdmit(request, {
        transport: "deterministic-local"
      })
      return { _tag: "BridgeEvaluated", receipt: fallback }
    })
)

const AttachSiteRuntime = Mount.makeStream(
  "coalesce-site/AttachSiteRuntime",
  { args: {} },
  () =>
    Stream.callback<SiteMsg>((queue) => {
      if (typeof window === "undefined") {
        return Effect.void
      }
      let cancelled = false
      const onPopState = () => {
        const parsed = parsePathnameToSiteRoute(window.location.pathname)
        Queue.offerUnsafe(queue, {
          _tag: "LocationSynced",
          route: parsed.route,
          guideSlug: parsed.guideSlug,
          hash: window.location.hash.replace(/^#/, "")
        })
      }

      return Effect.acquireRelease(
        Effect.sync(() => {
          window.addEventListener("popstate", onPopState)
          void (async () => {
            try {
              const resp = await fetch("/docs-index.json", {
                headers: { Accept: "application/json" }
              })
              if (!resp.ok || cancelled) return
              const raw: unknown = await resp.json()
              const decoded = Schema.decodeUnknownResult(DocsIndexPayloadSchema)(raw)
              if (Result.isSuccess(decoded) && !cancelled) {
                Queue.offerUnsafe(queue, {
                  _tag: "DocsCatalogLoaded",
                  guides: [...decoded.success.guides]
                })
              }
            } catch {
              // Ignore offline / unit-test fetch absence
            }
          })()
        }),
        () =>
          Effect.sync(() => {
            cancelled = true
            window.removeEventListener("popstate", onPopState)
          })
      )
    })
)

export function createInitialSiteModel(props: CoalesceSitePageProps): SiteModel {
  const fullGuidesBySlug: Record<string, DocGuideEntry> = {}
  if (props.activeGuide !== null) {
    fullGuidesBySlug[props.activeGuide.slug] = {
      ...props.activeGuide,
      headings: [...props.activeGuide.headings]
    }
  }
  const initialBridgeReceipt: BridgeAdmitReceipt = evaluateBridgeAdmit(
    INITIAL_BRIDGE_ADMIT_REQUEST,
    { transport: "deterministic-local" }
  )

  return {
    themeId: "psionic",
    route: props.route,
    activeGuideSlug: normalizeGuideSlug(props.activeGuideSlug),
    guides: [...props.guides],
    fullGuidesBySlug,
    docsSearch: "",
    docsLayerFilter: "all",
    heroCliPreset: "fullstack",
    copiedSnippetId: null,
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
    },
    bridgePreset: "admit_f32",
    bridgeRequest: {
      ...INITIAL_BRIDGE_ADMIT_REQUEST,
      viaChain: [...INITIAL_BRIDGE_ADMIT_REQUEST.viaChain]
    },
    bridgeReceipt: initialBridgeReceipt,
    psionicGov: { ...INITIAL_PSIONIC_GOVERNOR_STATE },
    otaSim: { ...INITIAL_OTA_SIM_STATE }
  }
}

const isPlainLeftClick = (ev: Html.PointerPayload): boolean =>
  !ev.meta && !ev.ctrl && !ev.shift && !ev.alt && ev.button === 0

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
      h.a
        .class("cs-brand")
        .attrs({ href: "/", "data-testid": "nav-brand-link" })
        .on(
          "click",
          (ev) => (isPlainLeftClick(ev) ? { _tag: "NavigateOverview", sectionHash: "" } : undefined),
          { preventDefault: true }
        )
        .children(
          RingGlyph(h, { state: "mark", size: 14, decorative: true }),
          h.span("Coalesce")
        ),
      h.nav.class("cs-nav-links").attrs({ "aria-label": "Sections" }).children(
        h.a
          .class("cs-nav-link")
          .attrs({
            href: "/",
            "data-active": model.route === "overview" ? "true" : "false",
            "data-testid": "nav-overview-link"
          })
          .on(
            "click",
            (ev) =>
              isPlainLeftClick(ev) ? { _tag: "NavigateOverview", sectionHash: "" } : undefined,
            { preventDefault: true }
          )
          .children("Overview"),
        h.a
          .class("cs-nav-link")
          .attrs({ href: "/#runtime", "data-testid": "nav-runtime-link" })
          .on(
            "click",
            (ev) =>
              isPlainLeftClick(ev)
                ? { _tag: "NavigateOverview", sectionHash: "runtime" }
                : undefined,
            { preventDefault: true }
          )
          .children("Bridge & ML"),
        h.a
          .class("cs-nav-link")
          .attrs({ href: "/#gpu", "data-testid": "nav-gpu-link" })
          .on(
            "click",
            (ev) =>
              isPlainLeftClick(ev)
                ? { _tag: "NavigateOverview", sectionHash: "gpu" }
                : undefined,
            { preventDefault: true }
          )
          .children("GPU"),
        h.a
          .class("cs-nav-link")
          .attrs({ href: "/#architecture", "data-testid": "nav-architecture-link" })
          .on(
            "click",
            (ev) =>
              isPlainLeftClick(ev)
                ? { _tag: "NavigateOverview", sectionHash: "architecture" }
                : undefined,
            { preventDefault: true }
          )
          .children("Architecture"),
        h.a
          .class("cs-nav-link")
          .attrs({
            href: "/docs",
            "data-active": model.route === "docs" ? "true" : "false",
            "data-testid": "nav-docs-link"
          })
          .on(
            "click",
            (ev) =>
              isPlainLeftClick(ev)
                ? {
                    _tag: "NavigateDocs",
                    slug: model.activeGuideSlug || "documentation",
                    anchor: ""
                  }
                : undefined,
            { preventDefault: true }
          )
          .children("Docs"),
        h.a
          .class("cs-nav-link")
          .attrs({
            href: EFFUSE_SITE_URL,
            target: "_blank",
            rel: "noopener noreferrer",
            "data-testid": "nav-effuse-link"
          })
          .children("Effuse ↗")
      ),
      ThemeSwitcher(h, {
        key: "nav-theme-switcher",
        value: model.themeId,
        syncDocument: true,
        persist: false,
        size: "sm",
        testId: "cs-theme-switcher",
        onChange: (themeId) => ({ _tag: "SetTheme", themeId })
      })
    )
  )

const PRESET_HINT: Readonly<Record<CoalesceCliPreset, string>> = {
  fullstack: "Effuse + GPU + native",
  mobile: "iOS 18+ & Android 10+",
  desktop: "macOS, Linux, Windows",
  web: "Tier 1–3 WebGPU"
}

const renderHero = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const level = model.orbState === "speaking" ? 0.72 : model.orbState === "listening" ? 0.48 : 0
  const activeCliCommand = COALESCE_CLI_COMMANDS[model.heroCliPreset]
  const activeSnippetId = `hero-quickstart-${model.heroCliPreset}`
  const quickstartCopied = model.copiedSnippetId === activeSnippetId

  return h.section.class("cs-hero").attrs({ id: "top" }).children(
    h.div.class("cs-hero-copy").children(
      h.div.class("cs-hero-mark").children(
        RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
        h.p
          .class("cs-hero-eyebrow")
          .attrs({ "data-testid": "hero-coalesce-eyebrow" })
          .children("GPU + #authority Coax + 3-Tier Psionic + Native Shells")
      ),
      h.h1.class("cs-hero-title").children("Native GPU and ML."),
      h.p.class("cs-hero-lead").children(
        "120 Hz WebGPU and Pure-GPU 3D surfaces, 0-mutant #authority Coax C11 & shaders, 3-tier on-device Psionic ML, and zero-base64 iOS / Android / Desktop shells—layered atop Effuse."
      ),
      h.div.class("cs-quickstart-stack").children(
        h.div.class("cs-quickstart-head").children(
          InlinePair(h, {
            primary: "Preset",
            muted: PRESET_HINT[model.heroCliPreset],
            separator: "·",
            size: "ui"
          }),
          h.div
            .class("cs-tab-row")
            .attrs({
              role: "group",
              "aria-label": "Coalesce preset",
              "data-testid": "hero-cli-switcher"
            })
            .children(
              ...(
                [
                  { preset: "fullstack" as const, label: "Full-stack" },
                  { preset: "mobile" as const, label: "Mobile" },
                  { preset: "desktop" as const, label: "Desktop" },
                  { preset: "web" as const, label: "Web" }
                ] as const
              ).map((item) =>
                h.button
                  .key(`hero-cli-${item.preset}`)
                  .class("cs-chip-btn")
                  .attrs({
                    type: "button",
                    "data-active": model.heroCliPreset === item.preset ? "true" : "false",
                    "data-testid": `hero-preset-${item.preset}`
                  })
                  .on("click", { _tag: "SetHeroCliPreset", preset: item.preset })
                  .children(item.label)
              )
            )
        ),
        h.div.class("cs-quickstart-pill").children(
          h.code
            .class("cs-quickstart-code")
            .attrs({ "data-testid": "hero-quickstart-code" })
            .children(activeCliCommand),
          h.button
            .class("cs-copy-btn")
            .attrs({
              type: "button",
              "data-copied": quickstartCopied ? "true" : "false",
              "data-testid": "hero-quickstart-copy"
            })
            .on("click", {
              _tag: "CopySnippet",
              snippetId: activeSnippetId,
              code: activeCliCommand
            })
            .children(quickstartCopied ? "Copied" : "Copy")
        )
      ),
      h.div.class("cs-hero-actions").children(
        h.a
          .class("cs-btn-primary")
          .attrs({ href: "#runtime" })
          .children("Explore runtime"),
        h.a
          .class("cs-btn-secondary")
          .attrs({ href: "/docs", "data-testid": "hero-docs-cta" })
          .on(
            "click",
            (ev) =>
              isPlainLeftClick(ev)
                ? { _tag: "NavigateDocs", slug: "documentation", anchor: "" }
                : undefined,
            { preventDefault: true }
          )
          .children("Read docs")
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
            label: "Voice waveform driven by Coalesce CSHM binary slot",
            testId: "hero-waveform"
          })
        ),
        h.div.class("cs-stage-controls").children(
          InlinePair(h, {
            primary: "Tier 1 WebGPU",
            muted: "Theme-synced shaders",
            separator: "·",
            size: "ui"
          }),
          WordSwitcher(h, {
            key: "hero-orb-switcher",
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

const renderBridgeAdmitInspector = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const receipt = model.bridgeReceipt
  const isOk = receipt.status === 200
  const tone = isOk ? "ok" : receipt.status === 409 ? "warn" : "alert"

  const presetBtn = (preset: BridgeAdmitPreset, label: string) =>
    h.button
      .key(`bridge-p-${preset}`)
      .class("cs-chip-btn")
      .attrs({
        type: "button",
        "data-active": model.bridgePreset === preset ? "true" : "false",
        "data-testid": `bridge-preset-${preset}`
      })
      .on("click", { _tag: "SelectBridgePreset", preset })
      .children(label)

  const codeDisplay =
    receipt.cshmHeader !== null
      ? JSON.stringify(
          {
            status: receipt.status,
            rpc: `${receipt.rpcMethod} (${receipt.admittedRpcCount}/49 locked)`,
            grantVia: receipt.viaChain,
            iosScheme: receipt.iosShmUrl,
            cshmHeader: {
              magic: receipt.cshmHeader.magic,
              version: receipt.cshmHeader.version,
              dtype: `${receipt.cshmHeader.dtype} (${receipt.cshmHeader.dtypeLabel})`,
              flags: receipt.cshmHeader.flagsLabel,
              generation: receipt.cshmHeader.generation,
              byteLength: receipt.cshmHeader.byteLength,
              fnv1a32: receipt.cshmHeader.fnv1a32Hex
            },
            runtimeFingerprint: `${receipt.runtimeFingerprint.slice(0, 16)}…`
          },
          null,
          2
        )
      : JSON.stringify(
          {
            status: receipt.status,
            code: receipt.code,
            message: receipt.message,
            grantVia: receipt.viaChain,
            iosScheme: receipt.iosShmUrl,
            cloudApiBase: receipt.cloudApiBase
          },
          null,
          2
        )

  return h.div
    .class("cs-panel")
    .attrs({ "data-testid": "demo-bridge-admit" })
    .children(
      h.div.class("cs-demo-card-head").children(
        InlinePair(h, {
          primary: "Dual-Plane Bridge",
          muted: "POST /api/demo/bridge-admit",
          separator: "·"
        }),
        h.div.class("cs-tab-row").children(
          presetBtn("admit_f32", "Admit CSHM f32"),
          presetBtn("unaligned_f32", "Unaligned f32"),
          presetBtn("unauthed_grant", "Unauthed grant"),
          presetBtn("stale_gen_409", "Stale gen 409")
        )
      ),
      h.div.class("cs-meta-list").children(
        h.div.class("cs-meta-row").children(
          RingGlyph(h, { state: "semantic", tone, size: 10, decorative: true }),
          h.span
            .class(isOk ? "cs-status-ok" : receipt.status === 409 ? "cs-status-warn" : "cs-status-alert")
            .attrs({ "data-testid": "bridge-admit-status" })
            .children(`${receipt.status} ${receipt.code} (${receipt.transport})`)
        ),
        h.div.class("cs-meta-row").children(
          InlinePair(h, {
            primary: "Scheme",
            muted: receipt.iosShmUrl,
            separator: "·"
          })
        ),
        h.div.class("cs-meta-row").children(
          InlinePair(h, {
            primary: `${receipt.rawBinaryBytes} B raw`,
            muted: `0% base64 vs +${receipt.jsonExpansionPct}% JSON`,
            separator: "·"
          })
        )
      ),
      CodeBlock(h, {
        code: codeDisplay,
        language: "json",
        keyPrefix: `bridge-json-${model.bridgePreset}`
      }),
      h.p.class("cs-note").children(receipt.message)
    )
}

const renderPsionicGovernorInspector = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const gov = model.psionicGov
  const res = evaluatePsionicGovernor(gov)
  const tierTone =
    res.activeTier === "LocalOnDevice"
      ? "ok"
      : res.activeTier === "PairedHost"
        ? "info"
        : "warn"

  return h.div
    .class("cs-panel")
    .attrs({ "data-testid": "demo-psionic-governor" })
    .children(
      h.div.class("cs-demo-card-head").children(
        InlinePair(h, {
          primary: "3-Tier PsionicService",
          muted: "Jetsam & thermal governor",
          separator: "·"
        }),
        h.div.class("cs-tab-row").children(
          ...PSIONIC_WORKLOAD_OPTIONS.map((w) =>
            h.button
              .key(`psi-wl-${w.id}`)
              .class("cs-chip-btn")
              .attrs({
                type: "button",
                "data-active": gov.workload === w.id ? "true" : "false",
                "data-testid": `psionic-workload-${w.id}`
              })
              .on("click", { _tag: "SetPsionicWorkload", workload: w.id })
              .children(w.label)
          )
        )
      ),
      h.div.class("cs-tab-row").children(
        ...PSIONIC_HW_OPTIONS.map((hw) =>
          h.button
            .key(`psi-hw-${hw.id}`)
            .class("cs-chip-btn")
            .attrs({
              type: "button",
              "data-active": gov.hwCondition === hw.id ? "true" : "false",
              "data-testid": `psionic-hw-${hw.id}`
            })
            .on("click", { _tag: "SetPsionicHw", hwCondition: hw.id })
            .children(hw.label)
        ),
        h.button
          .class("cs-chip-btn")
          .attrs({
            type: "button",
            "data-active": gov.simulateLengthFinish ? "true" : "false",
            "data-testid": "psionic-toggle-length"
          })
          .on("click", { _tag: "TogglePsionicLengthFinish" })
          .children("Length cap")
      ),
      h.div.class("cs-meta-list").children(
        h.div.class("cs-meta-row").children(
          RingGlyph(h, { state: "semantic", tone: tierTone, size: 10, decorative: true }),
          h.span
            .attrs({ "data-testid": "psionic-routed-tier" })
            .children(`${res.tierLabel} · ${res.latencyLabel}`)
        ),
        h.div.class("cs-meta-row").children(
          InlinePair(h, {
            primary: "Posture",
            muted: res.privacyPosture,
            separator: "·"
          })
        ),
        h.div.class("cs-meta-row").children(
          RingGlyph(h, {
            state: "semantic",
            tone: gov.simulateLengthFinish ? "warn" : "ok",
            size: 10,
            decorative: true
          }),
          h.span
            .class(gov.simulateLengthFinish ? "cs-status-warn" : "cs-status-ok")
            .attrs({ "data-testid": "psionic-length-safety" })
            .children(`FinishReason::Length guard: ${res.toolSafetyVerdict}`)
        )
      ),
      CodeBlock(h, {
        code: res.receiptJson,
        language: "json",
        keyPrefix: `psi-gov-${gov.workload}-${gov.hwCondition}-${String(gov.simulateLengthFinish)}`
      })
    )
}

const renderOtaPmu1Inspector = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const ota = model.otaSim
  const ledgerJson = formatOtaLedgerJson(ota)
  const isQuarantined = ota.quarantinedBundle !== null
  const ringTone = isQuarantined ? "alert" : ota.strikes > 0 ? "warn" : "ok"

  const actionBtn = (action: OtaActionId, label: string) =>
    h.button
      .key(`ota-act-${action}`)
      .class("cs-chip-btn")
      .attrs({
        type: "button",
        "data-testid": `ota-btn-${action}`
      })
      .on("click", { _tag: "StepOta", action })
      .children(label)

  return h.div
    .class("cs-panel cs-span-full")
    .attrs({ "data-testid": "demo-ota-pmu1" })
    .children(
      h.div.class("cs-demo-card-head").children(
        InlinePair(h, {
          primary: "PMU1 Signed OTA",
          muted: "ota-pmu1.coax + PSB1",
          separator: "·"
        }),
        h.div.class("cs-tab-row").children(
          actionBtn("stage_pmu1", "Stage signed PMU1"),
          actionBtn("swap_psb1", "Swap + PSB1 draft"),
          actionBtn("inject_bad_wgsl", "Inject bad WGSL"),
          actionBtn("second_strike", "Second strike"),
          actionBtn("reset", "Reset")
        )
      ),
      h.div.class("cs-two-col").children(
        h.div.class("cs-side-stack").children(
          h.label.class("cs-field").children(
            h.span.class("cs-field-label").children("Unsent composer draft (PSB1)"),
            h.input
              .class("cs-input")
              .attrs({
                type: "text",
                name: "otaDraft",
                placeholder: "Type unsent draft",
                "data-testid": "ota-draft-input"
              })
              .value(ota.composerDraft)
              .on("input", (ev) => ({
                _tag: "UpdateOtaDraft",
                draft: ev.value
              }))
          ),
          h.div.class("cs-meta-list").children(
            h.div.class("cs-meta-row").children(
              RingGlyph(h, { state: "semantic", tone: ringTone, size: 10, decorative: true }),
              h.span
                .attrs({ "data-testid": "ota-active-bundle" })
                .children(`Serving: ${ota.activeBundle} (strikes ${ota.strikes}/2)`)
            ),
            h.div.class("cs-meta-row").children(
              InlinePair(h, {
                primary: "PSB1 snapshot",
                muted: `${ota.psb1EnvelopeBytes} B FNV-1a-64 (${ota.scrollOffsetPt} pt)`,
                separator: "·"
              })
            ),
            h.div.class("cs-meta-row").children(
              InlinePair(h, {
                primary: "Watchdog",
                muted: isQuarantined
                  ? `Quarantined ${ota.quarantinedBundle}`
                  : "30s health + WGSL gate",
                separator: "·"
              })
            )
          ),
          h.p.class("cs-note").attrs({ "data-testid": "ota-last-event" }).children(ota.lastEvent)
        ),
        h.div.class("cs-code-card").children(
          h.span.class("cs-code-label").children("OTA & PSB1 slot ledger"),
          CodeBlock(h, {
            code: ledgerJson,
            language: "json",
            keyPrefix: `ota-ledger-${ota.activeBundle}-${ota.strikes}-${String(isQuarantined)}`
          })
        )
      )
    )
}

const renderRuntimeInspectors = (h: Html.H<SiteMsg>, model: SiteModel) =>
  h.section.class("cs-section").attrs({ id: "runtime" }).children(
    h.div.class("cs-section-head").children(
      h.div.children(
        h.h2.class("cs-section-title").children("Bridge, ML, and OTA."),
        h.p.class("cs-section-sub").children(
          "Inspect 49-RPC #authority capability grants, 32-byte CSHM binary slots, 3-tier PsionicService routing, and PMU1 2-strike rollback."
        )
      ),
      h.a
        .class("cs-btn-secondary")
        .attrs({ href: "/docs/native-bridge" })
        .on(
          "click",
          (ev) =>
            isPlainLeftClick(ev)
              ? { _tag: "NavigateDocs", slug: "native-bridge", anchor: "" }
              : undefined,
          { preventDefault: true }
        )
        .children("Bridge docs")
    ),
    h.div.class("cs-two-col").children(
      renderBridgeAdmitInspector(h, model),
      renderPsionicGovernorInspector(h, model)
    ),
    h.div.style({ marginTop: "24px" }).children(renderOtaPmu1Inspector(h, model))
  )

const renderGpuSection = (h: Html.H<SiteMsg>, model: SiteModel) =>
  h.section.class("cs-section").attrs({ id: "gpu" }).children(
    h.div.class("cs-section-head").children(
      h.div.children(
        h.h2.class("cs-section-title").children("Three GPU tiers."),
        h.p.class("cs-section-sub").children(
          "The same 3D slab and glyph engine behind our native iOS and Android shells runs here in your browser—with native text input, ARIA focus, and 0-watt idle pause."
        )
      ),
      h.a
        .class("cs-btn-secondary")
        .attrs({ href: "/docs/gpu-and-3d" })
        .on(
          "click",
          (ev) =>
            isPlainLeftClick(ev)
              ? { _tag: "NavigateDocs", slug: "gpu-and-3d", anchor: "" }
              : undefined,
          { preventDefault: true }
        )
        .children("GPU docs")
    ),
    h.div.class("cs-demo-grid").children(
      h.div.class("cs-pure-gpu-shell").children(
        h.div.class("cs-pure-gpu-toolbar").children(
          InlinePair(h, {
            primary: "Tier 3 Pure-GPU",
            muted: "Live in browser",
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
          h.h3.class("cs-panel-title").children("Single-source shaders"),
          h.p.class("cs-panel-copy").children(
            "One checked .coax shader compiles to Metal on iOS, Vulkan SPIR-V on Android, and WebGPU WGSL on web."
          ),
          h.div.class("cs-meta-list").children(
            Row(h, {
              ring: { state: "semantic", tone: "ok", size: 10 },
              pair: { primary: "Sharp text", muted: "Subpixel GPU glyph atlas" }
            }),
            Row(h, {
              ring: { state: "semantic", tone: "info", size: 10 },
              pair: { primary: "Native typing", muted: "OS IME InputAirlock" }
            }),
            Row(h, {
              ring: { state: "semantic", tone: "info", size: 10 },
              pair: { primary: "Accessible", muted: "Mirrored ARIA focus" }
            }),
            Row(h, {
              ring: { state: "semantic", tone: "warn", size: 10 },
              pair: { primary: "Zero idle drain", muted: "Pauses off-screen" }
            })
          )
        ),
        h.div.class("cs-panel").children(
          h.h3.class("cs-panel-title").children("Live CSHM waveform feed"),
          h.p.class("cs-panel-copy").children(
            "Stream Float32 audio bars through CoalesceBinaryPort into the hero WebGPU waveform."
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
              .children("Send frame"),
            h.button
              .class("cs-chip-btn")
              .attrs({
                type: "button",
                "data-testid": "slot-probe-stale-btn"
              })
              .on("click", { _tag: "ProbeStaleSlot" })
              .children("Test stale read")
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
    ),
    h.div.style({ marginTop: "24px" }).children(
      h.div.class("cs-three-col").children(
        ...GPU_TIERS.map((tier) =>
          h.div.key(`tier-${tier.id}`).class("cs-panel").children(
            h.h3.class("cs-panel-title").children(tier.name),
            h.p.class("cs-panel-copy").children(tier.summary),
            h.p.class("cs-note").children(tier.where)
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
        h.h2.class("cs-section-title").children("Four-pillar Coalesce stack."),
        h.p.class("cs-section-sub").children(
          "Coalesce unites multi-theme Effect UI, 0-mutant #authority Coax, 3-tier Psionic ML, and thin iOS, Android, and Desktop hardware hosts."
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
    h.div
      .class("cs-panel")
      .style({ marginTop: "24px" })
      .attrs({ "data-testid": "built-on-effuse-card" })
      .children(
        h.div.class("cs-demo-card-head").children(
          h.div.class("cs-meta-row").children(
            RingGlyph(h, { state: "semantic", tone: "info", size: 10, decorative: true }),
            h.h3.class("cs-panel-title").children("Built on Effuse")
          ),
          h.div.class("cs-tab-row").children(
            h.a
              .class("cs-inline-link")
              .attrs({
                href: EFFUSE_SITE_URL,
                target: "_blank",
                rel: "noopener noreferrer",
                "data-testid": "arch-effuse-site-link"
              })
              .children("Effuse ↗"),
            h.a
              .class("cs-inline-link")
              .attrs({
                href: EFFUSE_DOCS_URL,
                target: "_blank",
                rel: "noopener noreferrer",
                "data-testid": "arch-effuse-docs-link"
              })
              .children("Effuse docs ↗")
          )
        ),
        h.p.class("cs-panel-copy").children(
          "Coalesce composes cleanly as Layer 2 atop @openagentsinc/server-core—inheriting Effect 4.2 HTTP routing, HTML5 SSR, SQLite/Postgres/MySQL ORM, Schema Precognition, and 5-table durable workflows."
        ),
        h.p
          .class("cs-note")
          .attrs({ "data-testid": "effuse-disambiguation-note" })
          .children(EFFUSE_DISAMBIGUATION_NOTE)
      ),
    h.div.style({ marginTop: "20px" }).children(
      Advanced(h, {
        key: "effect-in-coax-advanced",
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
        h.h2.class("cs-section-title").children("What Coalesce powers."),
        h.p.class("cs-section-sub").children(
          "One stack drives our iOS and Android apps, 3D mobile workbench, desktop workspace, zero-alloc terminal, and WebGPU surfaces."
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
        h.h2.class("cs-section-title").children("Coalesce waves."),
        h.p.class("cs-section-sub").children(
          "Waves C0 through C7—spanning dual-plane CSHM, Tier 1–3 GPU, on-device Psionic, Parakeet voice, PMU1 OTA, and Effect-in-Coax—are shipped."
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
          .children("Open on GitHub")
      )
    )
  )
}

const renderStart = (h: Html.H<SiteMsg>) =>
  h.section.class("cs-section").attrs({ id: "start" }).children(
    h.div.class("cs-section-head").children(
      h.div.children(
        h.h2.class("cs-section-title").children("Start building."),
        h.p.class("cs-section-sub").children(
          "Scaffold full-stack, mobile, desktop, or web Coalesce apps with offline-synced docs and agent skills under MITNC-1.0."
        )
      ),
      h.a
        .class("cs-btn-secondary")
        .attrs({ href: "/docs" })
        .on(
          "click",
          (ev) =>
            isPlainLeftClick(ev)
              ? { _tag: "NavigateDocs", slug: "documentation", anchor: "" }
              : undefined,
          { preventDefault: true }
        )
        .children("Read 14 guides")
    ),
    h.div.class("cs-code-grid").children(
      h.div.class("cs-code-card").children(
        h.span.class("cs-code-label").children("Scaffold Coalesce presets"),
        CodeBlock(h, {
          code: SNIPPET_COALESCE_PRESETS,
          language: "sh",
          keyPrefix: "snip-quickstart"
        })
      ),
      h.div.class("cs-code-card").children(
        h.span.class("cs-code-label").children("Define CoalesceApp & SSR"),
        CodeBlock(h, { code: SNIPPET_COALESCE_APP, language: "ts", keyPrefix: "snip-app" })
      ),
      h.div.class("cs-code-card").children(
        h.span.class("cs-code-label").children("Mount WebGPU and themes"),
        CodeBlock(h, { code: SNIPPET_GPU_CANVAS, language: "ts", keyPrefix: "snip-gpu" })
      ),
      h.div.class("cs-code-card").children(
        h.span.class("cs-code-label").children("Zero-copy CSHM slots"),
        CodeBlock(h, { code: SNIPPET_COALESCE_SDK, language: "ts", keyPrefix: "snip-sdk" })
      ),
      h.div.class("cs-code-card").children(
        h.span.class("cs-code-label").children("Single-source Coax shaders"),
        CodeBlock(h, { code: SNIPPET_COAX_SHADERS, language: "sh", keyPrefix: "snip-coax" })
      ),
      h.div.class("cs-code-card").children(
        h.span.class("cs-code-label").children("Embed pure-GPU 3D"),
        CodeBlock(h, { code: SNIPPET_PURE_GPU, language: "ts", keyPrefix: "snip-pure" })
      )
    )
  )

function matchesDocsFilter(
  meta: DocGuideMeta,
  fullEntry: DocGuideEntry | undefined,
  rawQuery: string,
  layerFilter: DocLayerFilter
): boolean {
  if (!matchesDocLayerFilter(meta.sourcePackage, layerFilter)) {
    return false
  }
  const q = rawQuery.trim().toLowerCase()
  if (q.length === 0) return true
  const hayMeta = `${meta.title} ${meta.slug} ${meta.category} ${meta.summary} ${meta.fileName} ${meta.sourcePackage}`.toLowerCase()
  if (hayMeta.includes(q)) return true
  if (fullEntry && fullEntry.markdown.toLowerCase().includes(q)) return true
  return false
}

const DOC_LAYER_PILLS: ReadonlyArray<{
  readonly id: DocLayerFilter
  readonly label: string
}> = [
  { id: "all", label: "All" },
  { id: "coalesce", label: "Coalesce" },
  { id: "ui", label: "UI & GPU" }
]

const renderDocsPortal = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const activeSlug = normalizeGuideSlug(model.activeGuideSlug)
  const activeMeta =
    model.guides.find((g) => g.slug === activeSlug) ?? model.guides[0]
  const activeFull = model.fullGuidesBySlug[activeSlug]
  const filteredGuides = model.guides.filter((g) =>
    matchesDocsFilter(g, model.fullGuidesBySlug[g.slug], model.docsSearch, model.docsLayerFilter)
  )

  const currentIdx = model.guides.findIndex((g) => g.slug === activeSlug)
  const prevGuide = currentIdx > 0 ? model.guides[currentIdx - 1] : undefined
  const nextGuide =
    currentIdx >= 0 && currentIdx + 1 < model.guides.length
      ? model.guides[currentIdx + 1]
      : undefined

  const docsQuickstartId = "docs-quickstart-coalesce"
  const quickstartCopied = model.copiedSnippetId === docsQuickstartId

  return h.div
    .class("cs-docs-layout")
    .attrs({ "data-testid": "docs-portal" })
    .children(
      h.aside.class("cs-docs-sidebar").attrs({ "aria-label": "Documentation guides" }).children(
        h.div.class("cs-docs-search-box").children(
          h.input
            .class("cs-input")
            .attrs({
              type: "search",
              placeholder: `Filter ${model.guides.length || 14} guides`,
              "aria-label": "Filter documentation guides",
              "data-testid": "docs-search-input"
            })
            .value(model.docsSearch)
            .on("input", (ev) => ({ _tag: "SetDocsSearch", query: ev.value })),
          h.div
            .class("cs-docs-layer-pills")
            .attrs({
              role: "group",
              "aria-label": "Filter by package",
              "data-testid": "docs-layer-pills"
            })
            .children(
              ...DOC_LAYER_PILLS.map((pill) =>
                h.button
                  .key(`doc-layer-${pill.id}`)
                  .class("cs-chip-btn")
                  .attrs({
                    type: "button",
                    "data-active": model.docsLayerFilter === pill.id ? "true" : "false",
                    "data-testid": `docs-filter-${pill.id}`
                  })
                  .on("click", { _tag: "SetDocsLayerFilter", filter: pill.id })
                  .children(pill.label)
              ),
              h.a
                .class("cs-chip-link")
                .attrs({
                  href: EFFUSE_DOCS_URL,
                  target: "_blank",
                  rel: "noopener noreferrer",
                  "data-testid": "docs-effuse-external-link"
                })
                .children("Effuse docs ↗")
            )
        ),
        h.div.class("cs-docs-groups").children(
          ...DOC_CATEGORIES.map((category) => {
            const catItems = filteredGuides.filter((g) => g.category === category)
            if (catItems.length === 0) return null
            return h.div.key(`cat-${category}`).class("cs-docs-group").children(
              h.div.class("cs-docs-group-title").children(category),
              h.div.class("cs-docs-group-list").children(
                ...catItems.map((g) => {
                  const isCurrent = g.slug === activeSlug
                  const href = g.slug === "documentation" ? "/docs" : `/docs/${g.slug}`
                  return h.a
                    .key(`glink-${g.slug}`)
                    .class("cs-docs-link")
                    .attrs({
                      href,
                      "data-active": isCurrent ? "true" : "false",
                      "data-testid": `docs-guide-link-${g.slug}`
                    })
                    .on(
                      "click",
                      (ev) =>
                        isPlainLeftClick(ev)
                          ? { _tag: "NavigateDocs", slug: g.slug, anchor: "" }
                          : undefined,
                      { preventDefault: true }
                    )
                    .children(
                      RingGlyph(h, {
                        state: isCurrent ? "semantic" : "idle",
                        tone: isCurrent ? "ok" : undefined,
                        size: 10,
                        decorative: true
                      }),
                      h.span.class("cs-docs-link-text").children(g.title)
                    )
                })
              )
            )
          })
        )
      ),
      h.div.class("cs-docs-content").children(
        h.div.class("cs-docs-quickstart-bar").children(
          InlinePair(h, {
            primary: "Coalesce CLI",
            muted: "GPU + Coax + Psionic + Native",
            separator: "·"
          }),
          h.div.class("cs-quickstart-inline").children(
            h.code.class("cs-quickstart-code").children(QUICKSTART_COMMAND),
            h.button
              .class("cs-copy-btn")
              .attrs({
                type: "button",
                "data-copied": quickstartCopied ? "true" : "false",
                "data-testid": "docs-quickstart-copy"
              })
              .on("click", {
                _tag: "CopySnippet",
                snippetId: docsQuickstartId,
                code: QUICKSTART_COMMAND
              })
              .children(quickstartCopied ? "Copied" : "Copy")
          )
        ),
        activeFull?.markdown.includes("effect-native-audit.md")
          ? null
          : h.div
              .class("cs-disambiguation-bar")
              .attrs({ "data-testid": "docs-disambiguation-note" })
              .children(
                RingGlyph(h, { state: "semantic", tone: "info", size: 10, decorative: true }),
                h.p.class("cs-note").children(EFFUSE_DISAMBIGUATION_NOTE)
              ),
        activeMeta
          ? h.div.class("cs-docs-meta-header").children(
              InlinePair(h, {
                primary: activeMeta.category,
                muted: `${activeMeta.sourcePackage}/docs/${activeMeta.fileName}`,
                separator: "·"
              })
            )
          : null,
        activeFull
          ? renderMarkdownDocument(h, activeFull.markdown, {
              guideSlug: activeFull.slug,
              sourcePackage: activeFull.sourcePackage,
              copiedSnippetId: model.copiedSnippetId,
              onNavigateGuide: (slug, anchor) => ({
                _tag: "NavigateDocs",
                slug,
                anchor
              }),
              onCopySnippet: (snippetId, code) => ({
                _tag: "CopySnippet",
                snippetId,
                code
              })
            })
          : h.div.class("cs-panel").children(
              h.p.class("cs-panel-copy").children(
                activeMeta
                  ? `Loading ${activeMeta.title}…`
                  : `Guide "${activeSlug}" was not found in the Coalesce documentation catalog.`
              )
            ),
        h.nav.class("cs-docs-pager").attrs({ "aria-label": "Guide pagination" }).children(
          prevGuide
            ? h.a
                .class("cs-docs-pager-card")
                .attrs({
                  href: prevGuide.slug === "documentation" ? "/docs" : `/docs/${prevGuide.slug}`
                })
                .on(
                  "click",
                  (ev) =>
                    isPlainLeftClick(ev)
                      ? { _tag: "NavigateDocs", slug: prevGuide.slug, anchor: "" }
                      : undefined,
                  { preventDefault: true }
                )
                .children(
                  h.span.class("cs-note").children("Previous"),
                  h.span.class("cs-panel-title").children(prevGuide.title)
                )
            : h.div(),
          nextGuide
            ? h.a
                .class("cs-docs-pager-card cs-docs-pager-next")
                .attrs({ href: `/docs/${nextGuide.slug}` })
                .on(
                  "click",
                  (ev) =>
                    isPlainLeftClick(ev)
                      ? { _tag: "NavigateDocs", slug: nextGuide.slug, anchor: "" }
                      : undefined,
                  { preventDefault: true }
                )
                .children(
                  h.span.class("cs-note").children("Next"),
                  h.span.class("cs-panel-title").children(nextGuide.title)
                )
            : h.div()
        )
      )
    )
}

export function renderCoalesceSiteView(
  h: Html.H<SiteMsg>,
  model: SiteModel
): View.Content<SiteMsg> {
  return h.div
    .class("cs-shell")
    .attrs({
      "data-color-theme": model.themeId,
      "data-route": model.route,
      "data-testid": "coalesce-site-root"
    })
    .onMount(AttachSiteRuntime({}).pipe(Mount.map((msg) => msg)))
    .children(
      renderNav(h, model),
      h.main.class("cs-main").children(
        model.route === "docs"
          ? renderDocsPortal(h, model)
          : h.div.children(
              renderHero(h, model),
              renderRuntimeInspectors(h, model),
              renderGpuSection(h, model),
              renderArchitecture(h, model),
              renderUsage(h),
              renderRoadmap(h, model),
              renderStart(h)
            )
      ),
      h.div.class("cs-footer-wrap").children(
        SiteFooter(h, {
          variant: "compact",
          copyright: "OpenAgents, Inc. · MITNC-1.0",
          links: [
            { label: "Docs", href: "/docs" },
            { label: "Effuse ↗", href: EFFUSE_SITE_URL, external: true },
            { label: "OpenAgents", href: "https://openagents.com", external: true },
            {
              label: "GitHub",
              href: "https://github.com/OpenAgentsInc/openagents",
              external: true
            }
          ]
        })
      )
    )
}

function guideDocumentTitle(model: SiteModel, slug: string): string {
  const found = model.guides.find((g) => g.slug === slug)
  if (!found) return "Coalesce Documentation"
  return `${found.title} — Coalesce Docs`
}

export const CoalesceSiteApp = Html.component({
  name: "CoalesceSiteApp",
  props: CoalesceSitePagePropsSchema,
  model: SiteModelSchema,
  message: SiteMsgSchema,
  restore: false
}).make({
  init: ($): SiteModel => createInitialSiteModel($.props),
  update: {
    SetTheme: ($, msg) => $.evolve({ themeId: msg.themeId }),
    NavigateOverview: ($, msg) => {
      const hash = msg.sectionHash.trim()
      const url = hash.length > 0 ? `/#${hash}` : "/"
      return $.evolve({ route: "overview" as SiteRouteKind }).run(
        PushHistoryCmd.make({
          url,
          title: "Coalesce — Native GPU and ML on Effect v4",
          scrollTargetId: hash
        })
      )
    },
    NavigateDocs: ($, msg) => {
      const slug = normalizeGuideSlug(msg.slug)
      const anchor = msg.anchor.trim()
      const base = slug === "documentation" ? "/docs" : `/docs/${slug}`
      const url = anchor.length > 0 ? `${base}#${anchor}` : base
      return $.evolve({
        route: "docs" as SiteRouteKind,
        activeGuideSlug: slug
      }).run(
        PushHistoryCmd.make({
          url,
          title: guideDocumentTitle($.model, slug),
          scrollTargetId: anchor
        })
      )
    },
    LocationSynced: ($, msg) =>
      $.evolve({
        route: msg.route,
        activeGuideSlug: normalizeGuideSlug(msg.guideSlug)
      }),
    DocsCatalogLoaded: ($, msg) => {
      const nextBySlug: Record<string, DocGuideEntry> = { ...$.model.fullGuidesBySlug }
      const nextMetas: Array<DocGuideMeta> = []
      for (const entry of msg.guides) {
        nextBySlug[entry.slug] = {
          ...entry,
          headings: [...entry.headings]
        }
        nextMetas.push({
          slug: entry.slug,
          fileName: entry.fileName,
          sourcePackage: entry.sourcePackage,
          category: entry.category,
          title: entry.title,
          summary: entry.summary
        })
      }
      return $.evolve({
        fullGuidesBySlug: nextBySlug,
        guides: nextMetas.length > 0 ? nextMetas : $.model.guides
      })
    },
    SetDocsSearch: ($, msg) => $.evolve({ docsSearch: msg.query }),
    SetDocsLayerFilter: ($, msg) => $.evolve({ docsLayerFilter: msg.filter }),
    SetHeroCliPreset: ($, msg) => $.evolve({ heroCliPreset: msg.preset }),
    CopySnippet: ($, msg) =>
      $.run(CopySnippetCmd.make({ snippetId: msg.snippetId, code: msg.code })),
    SnippetCopied: ($, msg) => $.evolve({ copiedSnippetId: msg.snippetId }),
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
    TelemetryUpdated: ($, msg) => $.evolve({ telemetry: msg.telemetry }),
    SelectBridgePreset: ($, msg) => {
      const nextRequest = presetToBridgeAdmitRequest(msg.preset)
      const optimistic = evaluateBridgeAdmit(nextRequest, {
        transport: "deterministic-local"
      })
      return $.evolve({
        bridgePreset: msg.preset,
        bridgeRequest: nextRequest,
        bridgeReceipt: optimistic
      }).run(AdmitBridgeCmd.make({ request: nextRequest }))
    },
    BridgeEvaluated: ($, msg) => $.evolve({ bridgeReceipt: msg.receipt }),
    SetPsionicWorkload: ($, msg) =>
      $.evolve({
        psionicGov: {
          ...$.model.psionicGov,
          workload: msg.workload
        }
      }),
    SetPsionicHw: ($, msg) =>
      $.evolve({
        psionicGov: {
          ...$.model.psionicGov,
          hwCondition: msg.hwCondition
        }
      }),
    TogglePsionicLengthFinish: ($) =>
      $.evolve({
        psionicGov: {
          ...$.model.psionicGov,
          simulateLengthFinish: !$.model.psionicGov.simulateLengthFinish
        }
      }),
    StepOta: ($, msg) =>
      $.evolve({
        otaSim: stepOtaSimulation($.model.otaSim, msg.action)
      }),
    UpdateOtaDraft: ($, msg) =>
      $.evolve({
        otaSim: updateOtaDraftState($.model.otaSim, msg.draft)
      })
  },
  view: (h, model) => renderCoalesceSiteView(h, model)
})
