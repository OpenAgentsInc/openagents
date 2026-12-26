import {
  buildPrecognitionHeaders,
  PRECOGNITION_HEADER,
  PRECOGNITION_SUCCESS_HEADER
} from "@openagentsinc/effuse"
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
  EFFUSE_DISAMBIGUATION_NOTE,
  EFFUSE_QUICKSTART_COMMAND,
  GPU_TIERS,
  GRAPH_EDGES,
  GRAPH_NODE_META,
  GRAPH_NODES,
  PILLARS,
  QUICKSTART_COMMAND,
  ROADMAP_ITEMS,
  SNIPPET_COALESCE_SDK,
  SNIPPET_COAX_SHADERS,
  SNIPPET_EFFECT_COAX,
  SNIPPET_FULLSTACK_APP,
  SNIPPET_FULLSTACK_QUICKSTART,
  SNIPPET_GPU_CANVAS,
  SNIPPET_PURE_GPU,
  TWO_LAYER_SPECS,
  USAGE_ITEMS
} from "./data/coalesceContent.ts"
import {
  buildWorkflowTableDump,
  INITIAL_WORKFLOW_SIM_STATE,
  stepWorkflowSimulation,
  WORKFLOW_TABLE_LIST,
  WorkflowSimStateSchema,
  WorkflowTableNameSchema
} from "./demos/WorkflowSimulator.ts"
import { renderMarkdownDocument } from "./docs/markdownRenderer.ts"
import {
  INITIAL_SLOT_STATE,
  probeStaleGenerationEffect,
  writeDemoSlotFrameEffect
} from "./gpu/binarySlotDemo.ts"
import { PureGpuEmbed, type PureGpuTelemetry } from "./gpu/PureGpuEmbed.ts"
import {
  evaluatePrecognitionIsomorphic,
  INITIAL_PRECOGNITION_FORM,
  PRECOGNITION_TIERS,
  PrecognitionDemoFormSchema,
  PrecognitionReceiptSchema,
  type PrecognitionDemoForm,
  type PrecognitionReceipt,
  type PrecognitionTier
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
import {
  CanaryIdSchema,
  evaluatePsionicAndCanaryInspection,
  EXPORTED_FIELDS_34,
  HardwareProfileSchema,
  PLANTED_CANARIES,
  type CanaryId,
  type HardwareProfile
} from "./shared/telemetryScrubber.ts"

const PureGpuModeSchema = Schema.Literals(["home", "scanner", "confirm", "lanResults"])
const OrbModeSchema = Schema.Literals(["idle", "listening", "speaking"])
const HeroCliLayerSchema = Schema.Literals(["coalesce", "effuse"])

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
  heroCliLayer: HeroCliLayerSchema,
  copiedSnippetId: Schema.NullOr(Schema.String),
  orbState: OrbModeSchema,
  pureGpuMode: PureGpuModeSchema,
  selectedGraphNodeId: Schema.String,
  selectedRoadmapId: Schema.String,
  effectAdvancedOpen: Schema.Boolean,
  exportedFieldsOpen: Schema.Boolean,
  slotPhase: Schema.Number,
  slot: SlotStateSchema,
  telemetry: TelemetrySchema,
  // Demo A: Isomorphic Schema Precognition
  precogForm: PrecognitionDemoFormSchema,
  precogReceipt: PrecognitionReceiptSchema,
  // Demo B: 5-Table Durable Workflows
  workflowSim: WorkflowSimStateSchema,
  // Demo C: Psionic 3-Tier & Canary Scrubber
  hwProfile: HardwareProfileSchema,
  activeCanaries: Schema.Array(CanaryIdSchema)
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
  Schema.TaggedStruct("SetHeroCliLayer", { layer: HeroCliLayerSchema }),
  Schema.TaggedStruct("CopySnippet", { snippetId: Schema.String, code: Schema.String }),
  Schema.TaggedStruct("SnippetCopied", { snippetId: Schema.String }),
  Schema.TaggedStruct("SetOrbState", { orbState: OrbModeSchema }),
  Schema.TaggedStruct("SetPureGpuMode", { mode: PureGpuModeSchema }),
  Schema.TaggedStruct("SelectGraphNode", { nodeId: Schema.String }),
  Schema.TaggedStruct("SelectRoadmap", { itemId: Schema.String }),
  Schema.TaggedStruct("SetEffectAdvanced", { open: Schema.Boolean }),
  Schema.TaggedStruct("SetExportedFieldsOpen", { open: Schema.Boolean }),
  Schema.TaggedStruct("WriteSlot", {}),
  Schema.TaggedStruct("ProbeStaleSlot", {}),
  Schema.TaggedStruct("SlotUpdated", { slot: SlotStateSchema }),
  Schema.TaggedStruct("TelemetryUpdated", { telemetry: TelemetrySchema }),
  // Demo A messages
  Schema.TaggedStruct("UpdatePrecogField", {
    field: Schema.Literals(["handle", "projectSlug"]),
    value: Schema.String
  }),
  Schema.TaggedStruct("SetPrecogTier", { tier: Schema.Literals(["starter", "pro", "enterprise"]) }),
  Schema.TaggedStruct("ApplyPrecogPreset", {
    preset: Schema.Literals(["valid", "invalid_slug", "reserved_handle"])
  }),
  Schema.TaggedStruct("SubmitPrecogForm", {}),
  Schema.TaggedStruct("PrecogEvaluated", { receipt: PrecognitionReceiptSchema }),
  // Demo B messages
  Schema.TaggedStruct("StepWorkflow", {
    action: Schema.Literals(["start", "replay_crash", "sleep_3d", "resume_token", "reset"])
  }),
  Schema.TaggedStruct("SelectWorkflowTable", { table: WorkflowTableNameSchema }),
  // Demo C messages
  Schema.TaggedStruct("SetHwProfile", { profile: HardwareProfileSchema }),
  Schema.TaggedStruct("ToggleCanary", { canaryId: CanaryIdSchema }),
  Schema.TaggedStruct("ToggleAllCanaries", {})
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

const ValidatePrecogCmd = Command.make(
  "coalesce-site/ValidatePrecog",
  {
    args: {
      form: PrecognitionDemoFormSchema,
      validateOnly: Schema.String,
      isSubmit: Schema.Boolean,
      prevHandlerRuns: Schema.Number
    },
    mode: "switch"
  },
  ({ form, validateOnly, isSubmit, prevHandlerRuns }) =>
    Effect.promise(async (): Promise<SiteMsg> => {
      if (typeof fetch === "function" && typeof window !== "undefined") {
        try {
          const headers: Record<string, string> = isSubmit
            ? {
                "Content-Type": "application/json",
                Accept: "application/json"
              }
            : buildPrecognitionHeaders({
                validateOnly: [validateOnly],
                extraHeaders: { "Content-Type": "application/json" }
              })
          const resp = await fetch("/api/demo/precognition", {
            method: "POST",
            headers,
            body: JSON.stringify(form)
          })
          const isRealPrecogEndpoint =
            resp.headers.get(PRECOGNITION_HEADER.toLowerCase()) === "true" || resp.status === 201
          if (isRealPrecogEndpoint) {
            if (resp.status === 204) {
              return {
                _tag: "PrecogEvaluated",
                receipt: {
                  status: 204,
                  precognition: true,
                  precognitionSuccess:
                    resp.headers.get(PRECOGNITION_SUCCESS_HEADER.toLowerCase()) === "true",
                  validateOnly,
                  message: "204 No Content · Precognition-Success: true",
                  errors: {},
                  handlerRuns: prevHandlerRuns,
                  transport: "server-http"
                }
              }
            }
            if (resp.status === 422 || resp.status === 201) {
              const payload = (await resp.json()) as {
                readonly message?: string
                readonly errors?: Record<string, Array<string>>
              }
              return {
                _tag: "PrecogEvaluated",
                receipt: {
                  status: resp.status === 201 ? 201 : 422,
                  precognition: !isSubmit,
                  precognitionSuccess: resp.status === 201,
                  validateOnly: isSubmit ? "*" : validateOnly,
                  message: payload.message ?? (resp.status === 201 ? "Created." : "Invalid input."),
                  errors: payload.errors ?? {},
                  handlerRuns: resp.status === 201 ? prevHandlerRuns + 1 : prevHandlerRuns,
                  transport: "server-http"
                }
              }
            }
          }
        } catch {
          // Fall back cleanly to shared @openagentsinc/effuse evaluator on static CDN hosting
        }
      }

      const fallback = evaluatePrecognitionIsomorphic(form, {
        validateOnly,
        isSubmit,
        prevHandlerRuns,
        transport: "isomorphic-schema"
      })
      return { _tag: "PrecogEvaluated", receipt: fallback }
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
  const initialReceipt: PrecognitionReceipt = evaluatePrecognitionIsomorphic(
    INITIAL_PRECOGNITION_FORM,
    {
      validateOnly: "projectSlug",
      isSubmit: false,
      prevHandlerRuns: 0
    }
  )

  return {
    themeId: "psionic",
    route: props.route,
    activeGuideSlug: normalizeGuideSlug(props.activeGuideSlug),
    guides: [...props.guides],
    fullGuidesBySlug,
    docsSearch: "",
    docsLayerFilter: "all",
    heroCliLayer: "coalesce",
    copiedSnippetId: null,
    orbState: "speaking",
    pureGpuMode: "home",
    selectedGraphNodeId: "bridge",
    selectedRoadmapId: "c12",
    effectAdvancedOpen: false,
    exportedFieldsOpen: false,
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
    precogForm: { ...INITIAL_PRECOGNITION_FORM },
    precogReceipt: initialReceipt,
    workflowSim: { ...INITIAL_WORKFLOW_SIM_STATE },
    hwProfile: "device_nominal",
    activeCanaries: ["email", "secret", "sqlBound", "echoing422"]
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
          .attrs({ href: "/#fullstack" })
          .on(
            "click",
            (ev) =>
              isPlainLeftClick(ev)
                ? { _tag: "NavigateOverview", sectionHash: "fullstack" }
                : undefined,
            { preventDefault: true }
          )
          .children("Full-stack"),
        h.a
          .class("cs-nav-link")
          .attrs({ href: "/#demos" })
          .on(
            "click",
            (ev) =>
              isPlainLeftClick(ev)
                ? { _tag: "NavigateOverview", sectionHash: "demos" }
                : undefined,
            { preventDefault: true }
          )
          .children("GPU"),
        h.a
          .class("cs-nav-link")
          .attrs({ href: "/#architecture" })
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
          .children("Docs")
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

const renderHero = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const level = model.orbState === "speaking" ? 0.72 : model.orbState === "listening" ? 0.48 : 0
  const activeCliCommand =
    model.heroCliLayer === "effuse" ? EFFUSE_QUICKSTART_COMMAND : QUICKSTART_COMMAND
  const activeSnippetId = `hero-quickstart-${model.heroCliLayer}`
  const quickstartCopied = model.copiedSnippetId === activeSnippetId

  return h.section.class("cs-hero").attrs({ id: "top" }).children(
    h.div.class("cs-hero-copy").children(
      h.div.class("cs-hero-mark").children(
        RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
        h.p
          .class("cs-hero-eyebrow")
          .attrs({ "data-testid": "hero-2layer-eyebrow" })
          .children("Built on Effuse (full-stack Effect v4) + Coax + Psionic")
      ),
      h.h1.class("cs-hero-title").children("Full-stack and native apps."),
      h.p.class("cs-hero-lead").children(
        "Effuse full-stack Effect 4.2 SSR, SQL, and 5-table workflows—extended with WebGPU, Coax shaders, and Psionic AI."
      ),
      h.div.class("cs-quickstart-stack").children(
        h.div.class("cs-quickstart-head").children(
          InlinePair(h, {
            primary: "Scaffold",
            muted:
              model.heroCliLayer === "effuse"
                ? "Layer 1 pure Effect v4"
                : "Layer 2 GPU + native",
            separator: "·",
            size: "ui"
          }),
          WordSwitcher(h, {
            key: "hero-cli-layer-switcher",
            label: "Scaffold layer",
            value: model.heroCliLayer,
            words: [
              { value: "coalesce", word: "Coalesce" },
              { value: "effuse", word: "Effuse" }
            ],
            onSelect: (layer) => ({ _tag: "SetHeroCliLayer", layer }),
            testId: "hero-cli-switcher"
          })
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
          .attrs({ href: "#fullstack" })
          .children("Try live demos"),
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
            label: "Voice waveform driven by Coalesce binary slot",
            testId: "hero-waveform"
          })
        ),
        h.div.class("cs-stage-controls").children(
          InlinePair(h, {
            primary: "Live WebGPU",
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

const renderPrecognitionDemo = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const receipt = model.precogReceipt
  const handleErr = receipt.errors["handle"]?.[0]
  const slugErr = receipt.errors["projectSlug"]?.[0]
  const isOk = receipt.status === 204 || receipt.status === 201

  return h.div
    .class("cs-panel")
    .attrs({ "data-testid": "demo-precognition" })
    .children(
      h.div.class("cs-demo-card-head").children(
        InlinePair(h, {
          primary: "Schema Precognition",
          muted: "POST /api/demo/precognition",
          separator: "·"
        }),
        h.div.class("cs-tab-row").children(
          h.button
            .class("cs-chip-btn")
            .attrs({ type: "button", "data-testid": "precog-preset-valid" })
            .on("click", { _tag: "ApplyPrecogPreset", preset: "valid" })
            .children("Valid"),
          h.button
            .class("cs-chip-btn")
            .attrs({ type: "button", "data-testid": "precog-preset-invalid" })
            .on("click", { _tag: "ApplyPrecogPreset", preset: "invalid_slug" })
            .children("Bad slug"),
          h.button
            .class("cs-chip-btn")
            .attrs({ type: "button", "data-testid": "precog-preset-reserved" })
            .on("click", { _tag: "ApplyPrecogPreset", preset: "reserved_handle" })
            .children("Taken @admin")
        )
      ),
      h.p.class("cs-panel-copy").children(
        "Effuse shares one Effect.Schema across client and server via Precognition-Validate-Only with zero regex ReDoS and zero premature handler runs."
      ),
      h.form
        .class("cs-form-grid")
        .on("submit", { _tag: "SubmitPrecogForm" }, { preventDefault: true })
        .children(
          h.label.class("cs-field").children(
            h.span.class("cs-field-label").children("Owner handle"),
            h.input
              .class("cs-input")
              .attrs({
                type: "text",
                name: "handle",
                placeholder: "@ada",
                "data-invalid": handleErr ? "true" : "false",
                "data-testid": "precog-handle-input"
              })
              .value(model.precogForm.handle)
              .on("input", (ev) => ({
                _tag: "UpdatePrecogField",
                field: "handle",
                value: ev.value
              })),
            handleErr
              ? h.span.class("cs-field-error").children(handleErr)
              : h.span.class("cs-field-hint").children("Checked with @admin/@root refine")
          ),
          h.label.class("cs-field").children(
            h.span.class("cs-field-label").children("Project slug"),
            h.input
              .class("cs-input")
              .attrs({
                type: "text",
                name: "projectSlug",
                placeholder: "voice-orb-v2",
                "data-invalid": slugErr ? "true" : "false",
                "data-testid": "precog-slug-input"
              })
              .value(model.precogForm.projectSlug)
              .on("input", (ev) => ({
                _tag: "UpdatePrecogField",
                field: "projectSlug",
                value: ev.value
              })),
            slugErr
              ? h.span.class("cs-field-error").children(slugErr)
              : h.span.class("cs-field-hint").children("Lowercase letters, digits, hyphens")
          ),
          h.div.class("cs-field").children(
            h.span.class("cs-field-label").children("Plan tier (USD)"),
            h.div.class("cs-tab-row").children(
              ...PRECOGNITION_TIERS.map((t) =>
                h.button
                  .key(`tier-${t.id}`)
                  .class("cs-chip-btn")
                  .attrs({
                    type: "button",
                    "data-active": model.precogForm.tier === t.id ? "true" : "false",
                    "data-testid": `precog-tier-${t.id}`
                  })
                  .on("click", { _tag: "SetPrecogTier", tier: t.id })
                  .children(`${t.label} · ${t.priceUsd}`)
              )
            )
          ),
          h.div.class("cs-form-footer").children(
            h.button
              .class("cs-btn-primary")
              .attrs({ type: "submit", "data-testid": "precog-submit-btn" })
              .children("Create project"),
            h.div.class("cs-meta-row").children(
              RingGlyph(h, {
                state: "semantic",
                tone: isOk ? "ok" : "alert",
                size: 10,
                decorative: true
              }),
              h.span
                .class(isOk ? "cs-status-ok" : "cs-status-alert")
                .attrs({ "data-testid": "precog-status" })
                .children(
                  `${receipt.status} (${receipt.validateOnly}) · ${receipt.handlerRuns} runs`
                )
            )
          )
        ),
      receipt.message && receipt.message !== handleErr && receipt.message !== slugErr
        ? h.p.class("cs-note").children(receipt.message)
        : null
    )
}

const renderWorkflowDemo = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const wf = model.workflowSim
  const dump = buildWorkflowTableDump(wf)
  const tone =
    wf.phase === "completed"
      ? "ok"
      : wf.phase === "waiting_sleep" || wf.phase === "waiting_token"
        ? "warn"
        : "info"

  return h.div
    .class("cs-panel")
    .attrs({ "data-testid": "demo-workflows" })
    .children(
      h.div.class("cs-demo-card-head").children(
        InlinePair(h, {
          primary: "5-Table Durable Workflows",
          muted: `SimClock +${wf.simClockHours}h`,
          separator: "·"
        }),
        h.div.class("cs-tab-row").children(
          h.button
            .class("cs-chip-btn")
            .attrs({
              type: "button",
              "data-active": wf.phase !== "idle" ? "true" : "false",
              "data-testid": "wf-start-btn"
            })
            .on("click", { _tag: "StepWorkflow", action: "start" })
            .children("Start run"),
          h.button
            .class("cs-chip-btn")
            .attrs({ type: "button", "data-testid": "wf-replay-crash-btn" })
            .on("click", { _tag: "StepWorkflow", action: "replay_crash" })
            .children("Replay crash"),
          h.button
            .class("cs-chip-btn")
            .attrs({ type: "button", "data-testid": "wf-sleep-btn" })
            .on("click", { _tag: "StepWorkflow", action: "sleep_3d" })
            .children("Sleep 3d"),
          h.button
            .class("cs-chip-btn")
            .attrs({ type: "button", "data-testid": "wf-resume-token-btn" })
            .on("click", { _tag: "StepWorkflow", action: "resume_token" })
            .children("Resume token"),
          h.button
            .class("cs-chip-btn")
            .attrs({ type: "button", "data-testid": "wf-reset-btn" })
            .on("click", { _tag: "StepWorkflow", action: "reset" })
            .children("Reset")
        )
      ),
      h.div.class("cs-wf-metrics").children(
        h.div.class("cs-meta-row").children(
          RingGlyph(h, { state: "semantic", tone, size: 10, decorative: true }),
          InlinePair(h, {
            primary: "Status",
            muted: `${wf.phase} (attempt #${wf.runAttempt})`,
            separator: "·"
          })
        ),
        InlinePair(h, {
          primary: "Side effects",
          muted: `${wf.sideEffectsExecuted} run`,
          separator: "·"
        }),
        InlinePair(h, {
          primary: "SQL replays",
          muted: String(wf.stepsReplayedFromSql),
          separator: "·"
        }),
        h.span
          .class("cs-status-ok")
          .attrs({ "data-testid": "wf-duplicate-count" })
          .children(`Duplicate side effects: ${wf.duplicateSideEffects}`)
      ),
      h.div.class("cs-tab-row").children(
        ...WORKFLOW_TABLE_LIST.map((tbl) =>
          h.button
            .key(`wftbl-${tbl}`)
            .class("cs-chip-btn cs-mono-chip")
            .attrs({
              type: "button",
              "data-active": wf.selectedTable === tbl ? "true" : "false",
              "data-testid": `wf-table-${tbl}`
            })
            .on("click", { _tag: "SelectWorkflowTable", table: tbl })
            .children(`${tbl} (${dump.counts[tbl]})`)
        )
      ),
      CodeBlock(h, {
        code: dump.rowsJson,
        language: "json",
        keyPrefix: `wf-dump-${wf.selectedTable}`
      }),
      h.p.class("cs-note").children(wf.lastEvent)
    )
}

const renderPsionicCanaryDemo = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const inspection = evaluatePsionicAndCanaryInspection({
    profile: model.hwProfile,
    activeCanaries: model.activeCanaries
  })
  const activeSet = new Set<CanaryId>(model.activeCanaries)
  const allEnabled = model.activeCanaries.length === PLANTED_CANARIES.length

  const profileBtn = (profile: HardwareProfile, label: string) =>
    h.button
      .key(`hw-${profile}`)
      .class("cs-chip-btn")
      .attrs({
        type: "button",
        "data-active": model.hwProfile === profile ? "true" : "false",
        "data-testid": `psionic-profile-${profile}`
      })
      .on("click", { _tag: "SetHwProfile", profile })
      .children(label)

  return h.div
    .class("cs-panel cs-span-full")
    .attrs({ "data-testid": "demo-psionic-canary" })
    .children(
      h.div.class("cs-demo-card-head").children(
        InlinePair(h, {
          primary: "3-Tier PsionicService",
          muted: "34-field PII scrubber",
          separator: "·"
        }),
        h.div.class("cs-tab-row").children(
          profileBtn("device_nominal", "LocalOnDevice (FeZealotQ8)"),
          profileBtn("thermal_throttled", "PairedHost (Thermal 2)"),
          profileBtn("cloud_gateway", "OpenAgentsCloud (/api/v1)")
        )
      ),
      h.div.class("cs-two-col").children(
        h.div.class("cs-side-stack").children(
          h.p.class("cs-panel-copy").children(
            "Toggle planted PII, SQL, and upstream 422 echoingProvider canaries. Only Effuse's 34 EXPORTED_FIELDS survive, and every value is scrubbed."
          ),
          h.div.class("cs-tab-row").children(
            ...PLANTED_CANARIES.map((c) =>
              h.button
                .key(`canary-${c.id}`)
                .class("cs-chip-btn")
                .attrs({
                  type: "button",
                  "data-active": activeSet.has(c.id) ? "true" : "false",
                  "data-testid": `canary-toggle-${c.id}`
                })
                .on("click", { _tag: "ToggleCanary", canaryId: c.id })
                .children(c.label)
            ),
            h.button
              .class("cs-chip-btn")
              .attrs({
                type: "button",
                "data-active": allEnabled ? "true" : "false",
                "data-testid": "canary-toggle-all"
              })
              .on("click", { _tag: "ToggleAllCanaries" })
              .children(allEnabled ? "Clear canaries" : "All 5 canaries")
          ),
          h.div.class("cs-meta-list").children(
            h.div.class("cs-meta-row").children(
              RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
              h.span
                .attrs({ "data-testid": "psionic-active-tier" })
                .children(`Active tier: ${inspection.activeTier} (${inspection.admissionVerdict})`)
            ),
            h.div.class("cs-meta-row").children(
              InlinePair(h, {
                primary: "Endpoint",
                muted: inspection.tierEndpoint,
                separator: "·"
              })
            ),
            h.div.class("cs-meta-row").children(
              InlinePair(h, {
                primary: "Dropped keys",
                muted: inspection.droppedFieldNames.join(", ") || "none",
                separator: "·"
              })
            ),
            h.div.class("cs-meta-row").children(
              RingGlyph(h, {
                state: "semantic",
                tone: inspection.leakedCanaries.length === 0 ? "ok" : "alert",
                size: 10,
                decorative: true
              }),
              h.span
                .class(inspection.leakedCanaries.length === 0 ? "cs-status-ok" : "cs-status-alert")
                .attrs({ "data-testid": "psionic-canary-leak-count" })
                .children(
                  `Canary leaks in exported span: ${inspection.leakedCanaries.length} / ${PLANTED_CANARIES.length}`
                )
            )
          ),
          Advanced(h, {
            key: "telemetry-allowlist-advanced",
            open: model.exportedFieldsOpen,
            label: "Advanced",
            onOpenChange: (open) => ({ _tag: "SetExportedFieldsOpen", open }),
            testId: "telemetry-allowlist-advanced",
            children: h.div.class("cs-advanced-body").children(
              h.p.class("cs-note").children(
                `Closed 34-field EXPORTED_FIELDS allowlist: ${EXPORTED_FIELDS_34.join(", ")}.`
              )
            )
          })
        ),
        h.div
          .class("cs-code-card")
          .attrs({ "data-testid": "psionic-exported-span" })
          .children(
            h.span.class("cs-code-label").children("Exported OTel span"),
            CodeBlock(h, {
              code: inspection.exportedSpanJson,
              language: "json",
              keyPrefix: "psionic-span-json"
            })
          )
      )
    )
}

const renderFullStackDemos = (h: Html.H<SiteMsg>, model: SiteModel) =>
  h.section.class("cs-section").attrs({ id: "fullstack" }).children(
    h.div.class("cs-section-head").children(
      h.div.children(
        h.h2.class("cs-section-title").children("Full-stack runtime, live."),
        h.p.class("cs-section-sub").children(
          "Effuse provides isomorphic Schema Precognition, 5-table durable SQL workflows, and 34-field PII scrubbing—layered with Coalesce's 3-tier PsionicService."
        )
      ),
      h.a
        .class("cs-btn-secondary")
        .attrs({ href: "/docs/workflows" })
        .on(
          "click",
          (ev) =>
            isPlainLeftClick(ev)
              ? { _tag: "NavigateDocs", slug: "workflows", anchor: "" }
              : undefined,
          { preventDefault: true }
        )
        .children("Workflow docs")
    ),
    h.div.class("cs-two-col").children(
      renderPrecognitionDemo(h, model),
      renderWorkflowDemo(h, model)
    ),
    h.div.style({ marginTop: "24px" }).children(renderPsionicCanaryDemo(h, model))
  )

const renderDemos = (h: Html.H<SiteMsg>, model: SiteModel) =>
  h.section.class("cs-section").attrs({ id: "demos" }).children(
    h.div.class("cs-section-head").children(
      h.div.children(
        h.h2.class("cs-section-title").children("One GPU engine, everywhere."),
        h.p.class("cs-section-sub").children(
          "The same 3D scene engine behind our native iOS and Android apps runs right here in your browser—with real text input, screen-reader support, and zero idle power draw."
        )
      )
    ),
    h.div.class("cs-demo-grid").children(
      h.div.class("cs-pure-gpu-shell").children(
        h.div.class("cs-pure-gpu-toolbar").children(
          InlinePair(h, {
            primary: "Interactive 3D scene",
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
          h.h3.class("cs-panel-title").children("Native GPU clarity"),
          h.p.class("cs-panel-copy").children(
            "A single draw list compiles to Metal on iOS, Vulkan on Android, and WebGPU on the web."
          ),
          h.div.class("cs-meta-list").children(
            Row(h, {
              ring: { state: "semantic", tone: "ok", size: 10 },
              pair: { primary: "Sharp text", muted: "Crisp GPU glyph atlas" }
            }),
            Row(h, {
              ring: { state: "semantic", tone: "info", size: 10 },
              pair: { primary: "Native typing", muted: "Full IME and paste" }
            }),
            Row(h, {
              ring: { state: "semantic", tone: "info", size: 10 },
              pair: { primary: "Accessible", muted: "Real screen-reader focus" }
            }),
            Row(h, {
              ring: { state: "semantic", tone: "warn", size: 10 },
              pair: { primary: "Power efficient", muted: "Pauses when idle" }
            })
          )
        ),
        h.div.class("cs-panel").children(
          h.h3.class("cs-panel-title").children("Zero-copy data sharing"),
          h.p.class("cs-panel-copy").children(
            "Move audio, tensors, and live buffers between native code and UI without JSON overhead."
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
        h.h2.class("cs-section-title").children("Two-layer Effect architecture."),
        h.p.class("cs-section-sub").children(
          "Use Effuse standalone for pure Effect 4.2 web and SQL apps, or layer Coalesce on top for GPU rendering, Coax #authority, 3-tier Psionic AI, and native shells."
        )
      )
    ),
    h.div
      .class("cs-two-col")
      .style({ marginBottom: "24px" })
      .children(
        ...TWO_LAYER_SPECS.map((spec) => {
          const snipId = `arch-layer-${spec.id}`
          const isCopied = model.copiedSnippetId === snipId
          return h.div
            .key(snipId)
            .class("cs-panel")
            .attrs({ "data-testid": `arch-card-${spec.id}` })
            .children(
              h.div.class("cs-demo-card-head").children(
                h.div.class("cs-meta-row").children(
                  RingGlyph(h, {
                    state: "semantic",
                    tone: spec.tone,
                    size: 10,
                    decorative: true
                  }),
                  h.h3.class("cs-panel-title").children(spec.heading)
                ),
                h.a
                  .class("cs-inline-link")
                  .attrs({ href: `/docs/${spec.docSlug}` })
                  .on(
                    "click",
                    (ev) =>
                      isPlainLeftClick(ev)
                        ? { _tag: "NavigateDocs", slug: spec.docSlug, anchor: "" }
                        : undefined,
                    { preventDefault: true }
                  )
                  .children(spec.docCta)
              ),
              h.p.class("cs-panel-copy").children(spec.summary),
              h.div.class("cs-quickstart-pill").children(
                h.code.class("cs-quickstart-code").children(spec.command),
                h.button
                  .class("cs-copy-btn")
                  .attrs({
                    type: "button",
                    "data-copied": isCopied ? "true" : "false",
                    "data-testid": `copy-${snipId}`
                  })
                  .on("click", {
                    _tag: "CopySnippet",
                    snippetId: snipId,
                    code: spec.command
                  })
                  .children(isCopied ? "Copied" : "Copy")
              )
            )
        })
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
    h.div
      .class("cs-disambiguation-bar")
      .style({ marginTop: "24px" })
      .attrs({ "data-testid": "effuse-disambiguation-note" })
      .children(
        RingGlyph(h, { state: "semantic", tone: "info", size: 10, decorative: true }),
        h.p.class("cs-note").children(EFFUSE_DISAMBIGUATION_NOTE)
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
        h.h2.class("cs-section-title").children("What we ship."),
        h.p.class("cs-section-sub").children(
          "Effuse and Coalesce power our full-stack web apps, standalone Effect services, mobile clients, desktop workspace, and terminal."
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
        h.h2.class("cs-section-title").children("Roadmap."),
        h.p.class("cs-section-sub").children(
          "Both layers—Effuse full-stack Effect v4 and Coalesce GPU, Coax, and Psionic native clients—are shipped and verified."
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
          "Scaffold standalone Effuse or full-stack Coalesce with version-matched offline docs and 9 agent skills, or explore the monorepo under MITNC-1.0."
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
        .children("Browse all guides")
    ),
    h.div.class("cs-code-grid").children(
      h.div.class("cs-code-card").children(
        h.span.class("cs-code-label").children("Scaffold Effuse or Coalesce"),
        CodeBlock(h, {
          code: SNIPPET_FULLSTACK_QUICKSTART,
          language: "sh",
          keyPrefix: "snip-quickstart"
        })
      ),
      h.div.class("cs-code-card").children(
        h.span.class("cs-code-label").children("Compose Coalesce on Effuse"),
        CodeBlock(h, { code: SNIPPET_FULLSTACK_APP, language: "ts", keyPrefix: "snip-app" })
      ),
      h.div.class("cs-code-card").children(
        h.span.class("cs-code-label").children("Mount WebGPU and themes"),
        CodeBlock(h, { code: SNIPPET_GPU_CANVAS, language: "ts", keyPrefix: "snip-gpu" })
      ),
      h.div.class("cs-code-card").children(
        h.span.class("cs-code-label").children("Zero-copy binary slots"),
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
  { id: "effuse", label: "Effuse" },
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

  const isEffuseActive =
    model.docsLayerFilter === "effuse" ||
    (model.docsLayerFilter === "all" && activeMeta?.sourcePackage === "@openagentsinc/effuse")
  const docsQuickstartCmd = isEffuseActive ? EFFUSE_QUICKSTART_COMMAND : QUICKSTART_COMMAND
  const docsQuickstartId = isEffuseActive ? "docs-quickstart-effuse" : "docs-quickstart-coalesce"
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
              placeholder: `Filter ${filteredGuides.length || model.guides.length} guides`,
              "aria-label": "Filter documentation guides",
              "data-testid": "docs-search-input"
            })
            .value(model.docsSearch)
            .on("input", (ev) => ({ _tag: "SetDocsSearch", query: ev.value })),
          h.div
            .class("cs-docs-layer-pills")
            .attrs({
              role: "group",
              "aria-label": "Filter by package layer",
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
              )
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
            primary: isEffuseActive ? "Effuse CLI" : "Coalesce CLI",
            muted: isEffuseActive ? "Pure Effect v4 full-stack" : "Effuse + GPU + Psionic",
            separator: "·"
          }),
          h.div.class("cs-quickstart-inline").children(
            h.code.class("cs-quickstart-code").children(docsQuickstartCmd),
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
                code: docsQuickstartCmd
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
                  : `Guide "${activeSlug}" was not found in the documentation catalog.`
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
              renderFullStackDemos(h, model),
              renderDemos(h, model),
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
            { label: "Effuse", href: "/docs/effuse" },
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
  if (!found) return "Coalesce & Effuse Docs"
  const suiteLabel =
    found.sourcePackage === "@openagentsinc/effuse"
      ? "Effuse & Coalesce Docs"
      : "Coalesce Docs"
  return `${found.title} — ${suiteLabel}`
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
          title: "Coalesce — Built on Effuse, Coax, and Psionic",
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
    SetHeroCliLayer: ($, msg) => $.evolve({ heroCliLayer: msg.layer }),
    CopySnippet: ($, msg) =>
      $.run(CopySnippetCmd.make({ snippetId: msg.snippetId, code: msg.code })),
    SnippetCopied: ($, msg) => $.evolve({ copiedSnippetId: msg.snippetId }),
    SetOrbState: ($, msg) => $.evolve({ orbState: msg.orbState }),
    SetPureGpuMode: ($, msg) => $.evolve({ pureGpuMode: msg.mode }),
    SelectGraphNode: ($, msg) => $.evolve({ selectedGraphNodeId: msg.nodeId }),
    SelectRoadmap: ($, msg) => $.evolve({ selectedRoadmapId: msg.itemId }),
    SetEffectAdvanced: ($, msg) => $.evolve({ effectAdvancedOpen: msg.open }),
    SetExportedFieldsOpen: ($, msg) => $.evolve({ exportedFieldsOpen: msg.open }),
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
    UpdatePrecogField: ($, msg) => {
      const nextForm: PrecognitionDemoForm = {
        ...$.model.precogForm,
        [msg.field]: msg.value
      }
      const optimistic = evaluatePrecognitionIsomorphic(nextForm, {
        validateOnly: msg.field,
        isSubmit: false,
        prevHandlerRuns: $.model.precogReceipt.handlerRuns
      })
      return $.evolve({
        precogForm: nextForm,
        precogReceipt: optimistic
      }).run(
        ValidatePrecogCmd.make({
          form: nextForm,
          validateOnly: msg.field,
          isSubmit: false,
          prevHandlerRuns: $.model.precogReceipt.handlerRuns
        })
      )
    },
    SetPrecogTier: ($, msg) => {
      const nextForm: PrecognitionDemoForm = {
        ...$.model.precogForm,
        tier: msg.tier as PrecognitionTier
      }
      return $.evolve({ precogForm: nextForm }).run(
        ValidatePrecogCmd.make({
          form: nextForm,
          validateOnly: "tier",
          isSubmit: false,
          prevHandlerRuns: $.model.precogReceipt.handlerRuns
        })
      )
    },
    ApplyPrecogPreset: ($, msg) => {
      const presetForm: PrecognitionDemoForm =
        msg.preset === "valid"
          ? { handle: "@ada", projectSlug: "voice-orb-v2", tier: "pro" }
          : msg.preset === "invalid_slug"
            ? { handle: "@ada", projectSlug: "Bad Slug!", tier: "pro" }
            : { handle: "@admin", projectSlug: "voice-orb-v2", tier: "starter" }
      const validateField = msg.preset === "invalid_slug" ? "projectSlug" : "handle"
      return $.evolve({ precogForm: presetForm }).run(
        ValidatePrecogCmd.make({
          form: presetForm,
          validateOnly: validateField,
          isSubmit: false,
          prevHandlerRuns: $.model.precogReceipt.handlerRuns
        })
      )
    },
    SubmitPrecogForm: ($) =>
      $.run(
        ValidatePrecogCmd.make({
          form: $.model.precogForm,
          validateOnly: "*",
          isSubmit: true,
          prevHandlerRuns: $.model.precogReceipt.handlerRuns
        })
      ),
    PrecogEvaluated: ($, msg) => $.evolve({ precogReceipt: msg.receipt }),
    StepWorkflow: ($, msg) =>
      $.evolve({
        workflowSim: stepWorkflowSimulation($.model.workflowSim, msg.action)
      }),
    SelectWorkflowTable: ($, msg) =>
      $.evolve({
        workflowSim: {
          ...$.model.workflowSim,
          selectedTable: msg.table
        }
      }),
    SetHwProfile: ($, msg) => $.evolve({ hwProfile: msg.profile }),
    ToggleCanary: ($, msg) => {
      const exists = $.model.activeCanaries.includes(msg.canaryId)
      const next = exists
        ? $.model.activeCanaries.filter((id) => id !== msg.canaryId)
        : [...$.model.activeCanaries, msg.canaryId]
      return $.evolve({ activeCanaries: next })
    },
    ToggleAllCanaries: ($) => {
      const allIds = PLANTED_CANARIES.map((c) => c.id)
      const next =
        $.model.activeCanaries.length === allIds.length ? [] : allIds
      return $.evolve({ activeCanaries: next })
    }
  },
  view: (h, model) => renderCoalesceSiteView(h, model)
})
