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
  RingGlyph,
  Row,
  SciFiFrame,
  SiteFooter,
  ThemeSwitcher,
  UiColorThemeId,
  WordSwitcher
} from "@openagentsinc/ui"
import { Effect, Queue, Result, Schema, Stream } from "effect"
import { Command, Component, Mount, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  EFFUSE_DISAMBIGUATION_NOTE,
  EFFUSE_SUBSYSTEMS,
  HERO_PIPELINE_SCENARIOS,
  PipelineScenarioIdSchema,
  QUICKSTART_API_CMD,
  QUICKSTART_FULLSTACK_CMD,
  SNIPPET_AI_AGENT,
  SNIPPET_EFFUSE_APP,
  SNIPPET_MODEL_QUERY,
  SNIPPET_WORKFLOW_CLOCK,
  SUBPATH_BOUNDARIES,
  type PipelineScenarioId
} from "./data/effuseContent.ts"
import {
  buildWorkflowTableDump,
  INITIAL_WORKFLOW_SIM_STATE,
  stepWorkflowSimulation,
  WORKFLOW_DIALECT_OPTIONS,
  WORKFLOW_TABLE_LIST,
  WorkflowSimStateSchema,
  WorkflowSqlDialectSchema,
  WorkflowTableNameSchema
} from "./demos/WorkflowSimulator.ts"
import { renderMarkdownDocument } from "./docs/markdownRenderer.ts"
import {
  ActorRoleStateSchema,
  AiSafetyScenarioSchema,
  evaluateEffuseAiAndTelemetry,
  EXPORTED_FIELDS_34,
  PLANTED_CANARIES_15,
  type ActorRoleState,
  type AiSafetyScenario
} from "./shared/aiTelemetryDemo.ts"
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
  DOC_CATEGORY_PILLS,
  DocCategoryFilterSchema,
  DocGuideEntrySchema,
  DocGuideMetaSchema,
  DocsIndexPayloadSchema,
  EFFUSE_DOC_CATEGORIES,
  EffuseSitePagePropsSchema,
  matchesDocCategoryFilter,
  normalizeGuideSlug,
  parsePathnameToSiteRoute,
  SiteRouteKindSchema,
  type DocCategoryFilter,
  type DocGuideEntry,
  type DocGuideMeta,
  type EffuseSitePageProps,
  type SiteRouteKind
} from "./shared/pageSchema.ts"

const HeroCliPresetSchema = Schema.Literals(["fullstack", "api"])

export const SiteModelSchema = Schema.Struct({
  themeId: UiColorThemeId,
  route: SiteRouteKindSchema,
  activeGuideSlug: Schema.String,
  guides: Schema.Array(DocGuideMetaSchema),
  fullGuidesBySlug: Schema.Record(Schema.String, DocGuideEntrySchema),
  docsSearch: Schema.String,
  docsCategoryFilter: DocCategoryFilterSchema,
  heroCliPreset: HeroCliPresetSchema,
  pipelineScenario: PipelineScenarioIdSchema,
  selectedStageIndex: Schema.Number,
  selectedSubpathId: Schema.String,
  copiedSnippetId: Schema.NullOr(Schema.String),
  precogForm: PrecognitionDemoFormSchema,
  precogReceipt: PrecognitionReceiptSchema,
  workflowSim: WorkflowSimStateSchema,
  aiScenario: AiSafetyScenarioSchema,
  actorRole: ActorRoleStateSchema,
  injectAll15Canaries: Schema.Boolean,
  telemetryAdvancedOpen: Schema.Boolean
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
  Schema.TaggedStruct("SetDocsCategoryFilter", { filter: DocCategoryFilterSchema }),
  Schema.TaggedStruct("SetHeroCliPreset", { preset: HeroCliPresetSchema }),
  Schema.TaggedStruct("SetPipelineScenario", { scenario: PipelineScenarioIdSchema }),
  Schema.TaggedStruct("SelectPipelineStage", { index: Schema.Number }),
  Schema.TaggedStruct("SelectSubpath", { subpathId: Schema.String }),
  Schema.TaggedStruct("CopySnippet", { snippetId: Schema.String, code: Schema.String }),
  Schema.TaggedStruct("SnippetCopied", { snippetId: Schema.String }),
  // Demo 1: Schema Precognition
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
  // Demo 2: 5-Table Durable Workflows
  Schema.TaggedStruct("SetWorkflowDialect", { dialect: WorkflowSqlDialectSchema }),
  Schema.TaggedStruct("StepWorkflow", {
    action: Schema.Literals(["start", "replay_crash", "sleep_3d", "resume_token", "reset"])
  }),
  Schema.TaggedStruct("SelectWorkflowTable", { table: WorkflowTableNameSchema }),
  // Demo 3: effuse/ai & 34-Field PII Scrubber
  Schema.TaggedStruct("SetAiScenario", { scenario: AiSafetyScenarioSchema }),
  Schema.TaggedStruct("SetActorRole", { actorRole: ActorRoleStateSchema }),
  Schema.TaggedStruct("ToggleAll15Canaries", {}),
  Schema.TaggedStruct("SetTelemetryAdvancedOpen", { open: Schema.Boolean })
])

export type SiteMsg = typeof SiteMsgSchema.Type

const PushHistoryCmd = Command.make(
  "effuse-site/PushHistory",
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
      const shell = document.querySelector(".ef-shell")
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
  "effuse-site/CopySnippet",
  { args: { snippetId: Schema.String, code: Schema.String }, mode: "switch" },
  ({ snippetId, code }) =>
    Effect.promise(async () => {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(code)
        } catch {
          // Clipboard may be unavailable in headless environments
        }
      }
      return { _tag: "SnippetCopied", snippetId } satisfies SiteMsg
    })
)

const ValidatePrecogCmd = Command.make(
  "effuse-site/ValidatePrecog",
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
          // Cleanly fall back to isomorphic @openagentsinc/effuse schema evaluator offline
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
  "effuse-site/AttachSiteRuntime",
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

export function createInitialSiteModel(props: EffuseSitePageProps): SiteModel {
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
    docsCategoryFilter: "all",
    heroCliPreset: "fullstack",
    pipelineScenario: "ssr_chirps",
    selectedStageIndex: 2,
    selectedSubpathId: "root",
    copiedSnippetId: null,
    precogForm: { ...INITIAL_PRECOGNITION_FORM },
    precogReceipt: initialReceipt,
    workflowSim: { ...INITIAL_WORKFLOW_SIM_STATE },
    aiScenario: "finish_length",
    actorRole: "owner_valid",
    injectAll15Canaries: true,
    telemetryAdvancedOpen: false
  }
}

const isPlainLeftClick = (ev: Html.PointerPayload): boolean =>
  !ev.meta && !ev.ctrl && !ev.shift && !ev.alt && ev.button === 0

const renderNav = (h: Html.H<SiteMsg>, model: SiteModel) =>
  h.header.class("ef-nav").children(
    h.div.class("ef-nav-inner").children(
      h.a
        .class("ef-brand")
        .attrs({ href: "/", "data-testid": "nav-brand-link" })
        .on(
          "click",
          (ev) => (isPlainLeftClick(ev) ? { _tag: "NavigateOverview", sectionHash: "" } : undefined),
          { preventDefault: true }
        )
        .children(
          RingGlyph(h, { state: "mark", size: 14, decorative: true }),
          h.span("Effuse")
        ),
      h.nav.class("ef-nav-links").attrs({ "aria-label": "Sections" }).children(
        h.a
          .class("ef-nav-link")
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
          .class("ef-nav-link")
          .attrs({ href: "/#runtime" })
          .on(
            "click",
            (ev) =>
              isPlainLeftClick(ev)
                ? { _tag: "NavigateOverview", sectionHash: "runtime" }
                : undefined,
            { preventDefault: true }
          )
          .children("Runtime"),
        h.a
          .class("ef-nav-link")
          .attrs({ href: "/#subsystems" })
          .on(
            "click",
            (ev) =>
              isPlainLeftClick(ev)
                ? { _tag: "NavigateOverview", sectionHash: "subsystems" }
                : undefined,
            { preventDefault: true }
          )
          .children("Subsystems"),
        h.a
          .class("ef-nav-link")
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
          .class("ef-nav-link")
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
          .class("ef-nav-link ef-nav-sister")
          .attrs({
            href: "https://coalesce.openagents.com",
            target: "_blank",
            rel: "noopener noreferrer",
            "data-testid": "nav-coalesce-link"
          })
          .children("Coalesce ↗")
      ),
      ThemeSwitcher(h, {
        key: "nav-theme-switcher",
        value: model.themeId,
        syncDocument: true,
        persist: false,
        size: "sm",
        testId: "ef-theme-switcher",
        onChange: (themeId) => ({ _tag: "SetTheme", themeId })
      })
    )
  )

const renderHeroPipelineInspector = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const activeScenario =
    HERO_PIPELINE_SCENARIOS.find((s) => s.id === model.pipelineScenario) ??
    HERO_PIPELINE_SCENARIOS[0]!
  const clampedIdx = Math.min(
    Math.max(0, model.selectedStageIndex),
    activeScenario.stages.length - 1
  )
  const selectedStage = activeScenario.stages[clampedIdx] ?? activeScenario.stages[0]!

  return h.div
    .class("ef-pipeline-card")
    .attrs({ "data-testid": "hero-pipeline-inspector" })
    .children(
      SciFiFrame(h, {
        variant: model.themeId === "arcade" ? "octagon" : "corners",
        padding: 0,
        strokeWidth: 1,
        animated: model.themeId === "arcade"
      }),
      h.div.class("ef-pipeline-inner").children(
        h.div.class("ef-pipeline-head").children(
          InlinePair(h, {
            primary: "EffuseApp Layer",
            muted: `${activeScenario.methodPath} (${activeScenario.totalMs})`,
            separator: "·",
            size: "ui"
          }),
          h.span.class("ef-timing-chip ef-mono-val").children(activeScenario.outcomeLabel)
        ),
        h.div
          .class("ef-tab-row")
          .attrs({ role: "group", "aria-label": "Request pipeline scenarios" })
          .children(
            ...HERO_PIPELINE_SCENARIOS.map((scen) =>
              h.button
                .key(`pipe-scen-${scen.id}`)
                .class("ef-chip-btn")
                .attrs({
                  type: "button",
                  "data-active": activeScenario.id === scen.id ? "true" : "false",
                  "data-testid": `pipeline-scenario-${scen.id}`
                })
                .on("click", {
                  _tag: "SetPipelineScenario",
                  scenario: scen.id as PipelineScenarioId
                })
                .children(scen.tabLabel)
            )
          ),
        h.div.class("ef-stage-rail").children(
          ...activeScenario.stages.map((stage, idx) =>
            h.button
              .key(`stage-${activeScenario.id}-${stage.id}`)
              .class("ef-stage-row")
              .attrs({
                type: "button",
                "data-active": idx === clampedIdx ? "true" : "false",
                "data-testid": `pipeline-stage-${stage.id}`
              })
              .on("click", { _tag: "SelectPipelineStage", index: idx })
              .children(
                h.span.class("ef-stage-left").children(
                  RingGlyph(h, {
                    state: "semantic",
                    tone: stage.tone,
                    size: 10,
                    decorative: true
                  }),
                  InlinePair(h, {
                    primary: stage.service,
                    muted: stage.detail,
                    separator: "·",
                    size: "ui"
                  })
                ),
                h.span.class("ef-timing-chip ef-mono-val").children(stage.durationMs)
              )
          )
        ),
        h.div.class("ef-pipeline-detail").children(
          InlinePair(h, {
            primary: selectedStage.service,
            muted: selectedStage.durationMs,
            separator: "·",
            size: "ui"
          }),
          h.p.class("ef-note").children(selectedStage.explanation)
        ),
        CodeBlock(h, {
          code: activeScenario.layerCode,
          language: "ts",
          keyPrefix: `hero-layer-${activeScenario.id}`
        })
      )
    )
}

const renderHero = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const activeCliCmd =
    model.heroCliPreset === "api" ? QUICKSTART_API_CMD : QUICKSTART_FULLSTACK_CMD
  const activeSnippetId = `hero-quickstart-${model.heroCliPreset}`
  const quickstartCopied = model.copiedSnippetId === activeSnippetId

  return h.section.class("ef-hero").attrs({ id: "top" }).children(
    h.div.class("ef-hero-copy").children(
      h.div.class("ef-hero-mark").children(
        RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
        h.p
          .class("ef-hero-eyebrow")
          .attrs({ "data-testid": "hero-eyebrow" })
          .children("Batteries-included Effect 4.2.0")
      ),
      h.h1.class("ef-hero-title").children("Full-stack apps on Effect."),
      h.p.class("ef-hero-lead").children(
        "React-free EffusePage SSR, isomorphic Schema Precognition, raw-driver SQL, 5-table durable workflows, and provider-agnostic AI—with zero globals and zero runtime bloat."
      ),
      h.div.class("ef-quickstart-stack").children(
        h.div.class("ef-quickstart-head").children(
          InlinePair(h, {
            primary: "Scaffold",
            muted:
              model.heroCliPreset === "api"
                ? "Headless API + SQL"
                : "EffusePage SSR + SQL",
            separator: "·",
            size: "ui"
          }),
          WordSwitcher(h, {
            key: "hero-cli-preset-switcher",
            label: "Scaffold preset",
            value: model.heroCliPreset,
            words: [
              { value: "fullstack", word: "Full-stack" },
              { value: "api", word: "API" }
            ],
            onSelect: (preset) => ({ _tag: "SetHeroCliPreset", preset }),
            testId: "hero-cli-switcher"
          })
        ),
        h.div.class("ef-quickstart-pill").children(
          h.code
            .class("ef-quickstart-code")
            .attrs({ "data-testid": "hero-quickstart-code" })
            .children(activeCliCmd),
          h.button
            .class("ef-copy-btn")
            .attrs({
              type: "button",
              "data-copied": quickstartCopied ? "true" : "false",
              "data-testid": "hero-quickstart-copy"
            })
            .on("click", {
              _tag: "CopySnippet",
              snippetId: activeSnippetId,
              code: activeCliCmd
            })
            .children(quickstartCopied ? "Copied" : "Copy")
        )
      ),
      h.div.class("ef-hero-actions").children(
        h.a
          .class("ef-btn-primary")
          .attrs({ href: "#runtime" })
          .children("Try runtime"),
        h.a
          .class("ef-btn-secondary")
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
    renderHeroPipelineInspector(h, model)
  )
}

const renderPrecognitionDemo = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const receipt = model.precogReceipt
  const handleErr = receipt.errors["handle"]?.[0]
  const slugErr = receipt.errors["projectSlug"]?.[0]
  const isOk = receipt.status === 204 || receipt.status === 201

  return h.div
    .class("ef-panel")
    .attrs({ "data-testid": "demo-precognition" })
    .children(
      h.div.class("ef-demo-card-head").children(
        InlinePair(h, {
          primary: "Schema Precognition",
          muted: "POST /api/demo/precognition",
          separator: "·"
        }),
        h.div.class("ef-tab-row").children(
          h.button
            .class("ef-chip-btn")
            .attrs({ type: "button", "data-testid": "precog-preset-valid" })
            .on("click", { _tag: "ApplyPrecogPreset", preset: "valid" })
            .children("Valid"),
          h.button
            .class("ef-chip-btn")
            .attrs({ type: "button", "data-testid": "precog-preset-invalid" })
            .on("click", { _tag: "ApplyPrecogPreset", preset: "invalid_slug" })
            .children("Bad slug"),
          h.button
            .class("ef-chip-btn")
            .attrs({ type: "button", "data-testid": "precog-preset-reserved" })
            .on("click", { _tag: "ApplyPrecogPreset", preset: "reserved_handle" })
            .children("Taken @admin")
        )
      ),
      h.p.class("ef-panel-copy").children(
        "Shares one Effect.Schema across client and server via Precognition-Validate-Only with zero regex ReDoS and zero premature handler runs."
      ),
      h.form
        .class("ef-form-grid")
        .on("submit", { _tag: "SubmitPrecogForm" }, { preventDefault: true })
        .children(
          h.label.class("ef-field").children(
            h.span.class("ef-field-label").children("Owner handle"),
            h.input
              .class("ef-input")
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
              ? h.span.class("ef-field-error").children(handleErr)
              : h.span.class("ef-field-hint").children("Refined against @admin and @effuse")
          ),
          h.label.class("ef-field").children(
            h.span.class("ef-field-label").children("Project slug"),
            h.input
              .class("ef-input")
              .attrs({
                type: "text",
                name: "projectSlug",
                placeholder: "billing-core",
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
              ? h.span.class("ef-field-error").children(slugErr)
              : h.span.class("ef-field-hint").children("Lowercase letters, digits, hyphens")
          ),
          h.div.class("ef-field").children(
            h.span.class("ef-field-label").children("Plan tier (USD)"),
            h.div.class("ef-tab-row").children(
              ...PRECOGNITION_TIERS.map((t) =>
                h.button
                  .key(`tier-${t.id}`)
                  .class("ef-chip-btn")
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
          h.div.class("ef-form-footer").children(
            h.button
              .class("ef-btn-primary")
              .attrs({ type: "submit", "data-testid": "precog-submit-btn" })
              .children("Create project"),
            h.div.class("ef-meta-row").children(
              RingGlyph(h, {
                state: "semantic",
                tone: isOk ? "ok" : "alert",
                size: 10,
                decorative: true
              }),
              h.span
                .class(isOk ? "ef-status-ok" : "ef-status-alert")
                .attrs({ "data-testid": "precog-status" })
                .children(
                  `${receipt.status} (${receipt.validateOnly}) · ${receipt.handlerRuns} runs`
                )
            )
          )
        ),
      receipt.message && receipt.message !== handleErr && receipt.message !== slugErr
        ? h.p.class("ef-note").children(receipt.message)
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
    .class("ef-panel")
    .attrs({ "data-testid": "demo-workflows" })
    .children(
      h.div.class("ef-demo-card-head").children(
        InlinePair(h, {
          primary: "5-Table Durable Workflows",
          muted: `VirtualClock +${wf.virtualClockHours}h`,
          separator: "·"
        }),
        h.div.class("ef-tab-row").children(
          ...WORKFLOW_DIALECT_OPTIONS.map((d) =>
            h.button
              .key(`wfdialect-${d.id}`)
              .class("ef-chip-btn")
              .attrs({
                type: "button",
                "data-active": wf.dialect === d.id ? "true" : "false",
                "data-testid": `wf-dialect-${d.id}`
              })
              .on("click", { _tag: "SetWorkflowDialect", dialect: d.id })
              .children(d.label)
          )
        )
      ),
      h.div.class("ef-tab-row").children(
        h.button
          .class("ef-chip-btn")
          .attrs({
            type: "button",
            "data-active": wf.phase !== "idle" ? "true" : "false",
            "data-testid": "wf-start-btn"
          })
          .on("click", { _tag: "StepWorkflow", action: "start" })
          .children("Start run"),
        h.button
          .class("ef-chip-btn")
          .attrs({ type: "button", "data-testid": "wf-replay-crash-btn" })
          .on("click", { _tag: "StepWorkflow", action: "replay_crash" })
          .children("Replay crash"),
        h.button
          .class("ef-chip-btn")
          .attrs({ type: "button", "data-testid": "wf-sleep-btn" })
          .on("click", { _tag: "StepWorkflow", action: "sleep_3d" })
          .children("Sleep 3d"),
        h.button
          .class("ef-chip-btn")
          .attrs({ type: "button", "data-testid": "wf-resume-token-btn" })
          .on("click", { _tag: "StepWorkflow", action: "resume_token" })
          .children("Resume token"),
        h.button
          .class("ef-chip-btn")
          .attrs({ type: "button", "data-testid": "wf-reset-btn" })
          .on("click", { _tag: "StepWorkflow", action: "reset" })
          .children("Reset")
      ),
      h.div.class("ef-wf-metrics").children(
        h.div.class("ef-meta-row").children(
          RingGlyph(h, { state: "semantic", tone, size: 10, decorative: true }),
          InlinePair(h, {
            primary: "Status",
            muted: `${wf.phase} (#${wf.runAttempt})`,
            separator: "·"
          })
        ),
        InlinePair(h, {
          primary: "Idle workers",
          muted: String(wf.idleWorkers),
          separator: "·"
        }),
        InlinePair(h, {
          primary: "SQL replays",
          muted: String(wf.stepsReplayedFromSql),
          separator: "·"
        }),
        h.span
          .class("ef-status-ok")
          .attrs({ "data-testid": "wf-duplicate-count" })
          .children(`Duplicate side effects: ${wf.duplicateSideEffects}`)
      ),
      h.div.class("ef-tab-row").children(
        ...WORKFLOW_TABLE_LIST.map((tbl) =>
          h.button
            .key(`wftbl-${tbl}`)
            .class("ef-chip-btn ef-mono-chip")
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
        keyPrefix: `wf-dump-${wf.dialect}-${wf.selectedTable}`
      }),
      h.p.class("ef-note").children(wf.lastEvent)
    )
}

const renderAiAndScrubberDemo = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const inspection = evaluateEffuseAiAndTelemetry({
    scenario: model.aiScenario,
    actorRole: model.actorRole,
    injectAll15Canaries: model.injectAll15Canaries
  })

  const scenarioBtn = (scenario: AiSafetyScenario, label: string) =>
    h.button
      .key(`ai-scen-${scenario}`)
      .class("ef-chip-btn")
      .attrs({
        type: "button",
        "data-active": model.aiScenario === scenario ? "true" : "false",
        "data-testid": `ai-scenario-${scenario}`
      })
      .on("click", { _tag: "SetAiScenario", scenario })
      .children(label)

  const roleBtn = (actorRole: ActorRoleState, label: string) =>
    h.button
      .key(`ai-role-${actorRole}`)
      .class("ef-chip-btn")
      .attrs({
        type: "button",
        "data-active": model.actorRole === actorRole ? "true" : "false",
        "data-testid": `ai-role-${actorRole}`
      })
      .on("click", { _tag: "SetActorRole", actorRole })
      .children(label)

  return h.div
    .class("ef-panel ef-span-full")
    .attrs({ "data-testid": "demo-ai-scrubber" })
    .children(
      h.div.class("ef-demo-card-head").children(
        InlinePair(h, {
          primary: "effuse/ai & 34-Field Scrubber",
          muted: `${EXPORTED_FIELDS_34.length} allowed OTel keys`,
          separator: "·"
        }),
        h.div.class("ef-tab-row").children(
          scenarioBtn("finish_length", "FinishLength drop"),
          scenarioBtn("approval_reauth", "Approval re-auth"),
          scenarioBtn("echoing_422", "422 scrub"),
          h.button
            .class("ef-chip-btn")
            .attrs({
              type: "button",
              "data-active": model.injectAll15Canaries ? "true" : "false",
              "data-testid": "ai-toggle-15-canaries"
            })
            .on("click", { _tag: "ToggleAll15Canaries" })
            .children(model.injectAll15Canaries ? "All 15 canaries" : "7 core canaries")
        )
      ),
      h.div.class("ef-two-col").children(
        h.div.class("ef-side-stack").children(
          h.div.class("ef-meta-list").children(
            h.div.class("ef-meta-row").children(
              RingGlyph(h, {
                state: "semantic",
                tone: inspection.agentVerdictTone,
                size: 10,
                decorative: true
              }),
              InlinePair(h, {
                primary: "Agent guardrail",
                muted: inspection.agentHeadline,
                separator: "·"
              })
            ),
            h.div.class("ef-meta-row").children(
              RingGlyph(h, { state: "semantic", tone: "info", size: 10, decorative: true }),
              InlinePair(h, {
                primary: "Provider",
                muted: inspection.providerGateway,
                separator: "·"
              })
            ),
            h.div.class("ef-meta-row").children(
              RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
              InlinePair(h, {
                primary: "Canaries scrubbed",
                muted: `${inspection.injectedCanaryCount} injected (${inspection.droppedFieldCount} fields dropped)`,
                separator: "·"
              })
            ),
            h.div.class("ef-meta-row").children(
              RingGlyph(h, {
                state: "semantic",
                tone: inspection.leakedCanaries.length === 0 ? "ok" : "alert",
                size: 10,
                decorative: true
              }),
              h.span
                .class(inspection.leakedCanaries.length === 0 ? "ef-status-ok" : "ef-status-alert")
                .attrs({ "data-testid": "canary-leak-verdict" })
                .children(`Leaked PII canaries: ${inspection.leakedCanaries.length}`)
            )
          ),
          model.aiScenario === "approval_reauth"
            ? h.div.class("ef-field").children(
                h.span.class("ef-field-label").children("Live actor state on workflow resume"),
                h.div.class("ef-tab-row").children(
                  roleBtn("owner_valid", "Owner valid"),
                  roleBtn("revoked_mid_wait", "Role revoked")
                )
              )
            : null,
          h.p.class("ef-panel-copy").children(inspection.agentVerdict),
          Advanced(h, {
            key: "exported-fields-advanced",
            open: model.telemetryAdvancedOpen,
            onOpenChange: (open) => ({ _tag: "SetTelemetryAdvancedOpen", open }),
            testId: "exported-fields-advanced",
            children: h.div.class("ef-advanced-body").children(
              h.p.class("ef-note").children(
                `Allowed keys (${EXPORTED_FIELDS_34.length}): ${EXPORTED_FIELDS_34.join(", ")}`
              ),
              h.p.class("ef-note").children(
                `15 planted vectors: ${PLANTED_CANARIES_15.map((c) => `#${c.index} ${c.vector}`).join(", ")}`
              )
            )
          })
        ),
        h.div.class("ef-code-card").children(
          h.span.class("ef-code-label").children("Exported OTel span (post-scrubber)"),
          CodeBlock(h, {
            code: inspection.exportedSpanJson,
            language: "json",
            keyPrefix: "exported-otel-span"
          })
        )
      )
    )
}

const renderRuntimeSection = (h: Html.H<SiteMsg>, model: SiteModel) =>
  h.section.class("ef-section").attrs({ id: "runtime" }).children(
    h.div.class("ef-section-head").children(
      h.div.children(
        h.h2.class("ef-section-title").children("Live runtime."),
        h.p.class("ef-section-sub").children(
          "Exercise real Precognition 204/422 validation, 5-table durable SQL workflows on VirtualClock, and FinishReason::Length + 34-field PII scrubbing directly in your browser."
        )
      ),
      h.a
        .class("ef-btn-secondary")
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
    h.div.class("ef-two-col").children(
      renderPrecognitionDemo(h, model),
      renderWorkflowDemo(h, model)
    ),
    renderAiAndScrubberDemo(h, model)
  )

const renderSubsystemsSection = (h: Html.H<SiteMsg>) =>
  h.section.class("ef-section").attrs({ id: "subsystems" }).children(
    h.div.class("ef-section-head").children(
      h.div.children(
        h.h2.class("ef-section-title").children("Core subsystems."),
        h.p.class("ef-section-sub").children(
          "Laravel-grade batteries built strictly on Effect 4.2.0 Context.Service and Layer—with zero hidden globals and zero non-Effect runtime packages."
        )
      ),
      h.a
        .class("ef-btn-secondary")
        .attrs({ href: "/docs" })
        .on(
          "click",
          (ev) =>
            isPlainLeftClick(ev)
              ? { _tag: "NavigateDocs", slug: "documentation", anchor: "" }
              : undefined,
          { preventDefault: true }
        )
        .children("Explore 37 guides")
    ),
    h.div.class("ef-three-col").children(
      ...EFFUSE_SUBSYSTEMS.map((item) =>
        h.div
          .key(`sub-${item.id}`)
          .class("ef-panel")
          .attrs({ "data-testid": `subsystem-card-${item.id}` })
          .children(
            h.div.class("ef-demo-card-head").children(
              h.div.class("ef-meta-row").children(
                RingGlyph(h, {
                  state: "semantic",
                  tone: item.tone,
                  size: 10,
                  decorative: true
                }),
                h.h3.class("ef-panel-title").children(item.title)
              ),
              h.span.class("ef-timing-chip ef-mono-val").children(item.badge)
            ),
            h.p.class("ef-panel-copy").children(item.summary),
            h.a
              .class("ef-inline-link")
              .attrs({ href: `/docs/${item.guideSlug}` })
              .on(
                "click",
                (ev) =>
                  isPlainLeftClick(ev)
                    ? { _tag: "NavigateDocs", slug: item.guideSlug, anchor: "" }
                    : undefined,
                { preventDefault: true }
              )
              .children("Read guide")
          )
      )
    ),
    h.div.class("ef-code-grid").children(
      h.div.class("ef-code-card").children(
        h.span.class("ef-code-label").children("Define full-stack EffuseApp"),
        CodeBlock(h, { code: SNIPPET_EFFUSE_APP, language: "ts", keyPrefix: "snip-app" })
      ),
      h.div.class("ef-code-card").children(
        h.span.class("ef-code-label").children("Precompiled Model ORM"),
        CodeBlock(h, { code: SNIPPET_MODEL_QUERY, language: "ts", keyPrefix: "snip-model" })
      ),
      h.div.class("ef-code-card").children(
        h.span.class("ef-code-label").children("Instant VirtualClock tests"),
        CodeBlock(h, { code: SNIPPET_WORKFLOW_CLOCK, language: "ts", keyPrefix: "snip-wf" })
      ),
      h.div.class("ef-code-card").children(
        h.span.class("ef-code-label").children("Provider-agnostic Agent loop"),
        CodeBlock(h, { code: SNIPPET_AI_AGENT, language: "ts", keyPrefix: "snip-ai" })
      )
    )
  )

const renderArchitectureSection = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const selectedSubpath =
    SUBPATH_BOUNDARIES.find((s) => s.id === model.selectedSubpathId) ??
    SUBPATH_BOUNDARIES[0]!

  return h.section.class("ef-section").attrs({ id: "architecture" }).children(
    h.div.class("ef-section-head").children(
      h.div.children(
        h.h2.class("ef-section-title").children("Pure Effect architecture."),
        h.p.class("ef-section-sub").children(
          "Strict subpath exports keep browser bundles at 0 server bytes while giving Node servers raw SQL, workflows, auth, and 34-field telemetry."
        )
      )
    ),
    h.div
      .class("ef-disambiguation-bar")
      .attrs({ "data-testid": "arch-disambiguation-note" })
      .children(
        RingGlyph(h, { state: "semantic", tone: "info", size: 10, decorative: true }),
        h.p.class("ef-note").children(EFFUSE_DISAMBIGUATION_NOTE)
      ),
    h.div.class("ef-arch-grid ef-span-full").children(
      h.div.class("ef-row-list").children(
        ...SUBPATH_BOUNDARIES.map((item) =>
          Row(h, {
            key: `subpath-${item.id}`,
            ring: {
              state: "semantic",
              tone: item.tone,
              size: 10
            },
            pair: {
              primary: item.subpath,
              muted: item.runtime
            },
            selected: item.id === selectedSubpath.id,
            onSelect: { _tag: "SelectSubpath", subpathId: item.id },
            testId: `subpath-row-${item.id}`,
            mainTestId: `subpath-btn-${item.id}`
          })
        )
      ),
      h.div.class("ef-side-stack").children(
        InspectorCard(h, {
          name: selectedSubpath.subpath,
          ring: {
            state: "semantic",
            tone: selectedSubpath.tone,
            size: 10
          },
          bullets: selectedSubpath.bullets,
          summary: selectedSubpath.summary,
          testId: "subpath-inspector"
        }),
        h.div
          .class("ef-panel")
          .attrs({ "data-testid": "sister-coalesce-card" })
          .children(
            h.div.class("ef-demo-card-head").children(
              h.div.class("ef-meta-row").children(
                RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
                h.h3.class("ef-panel-title").children("Need GPU or native?")
              ),
              h.a
                .class("ef-inline-link")
                .attrs({
                  href: "https://coalesce.openagents.com",
                  target: "_blank",
                  rel: "noopener noreferrer",
                  "data-testid": "arch-coalesce-link"
                })
                .children("Coalesce ↗")
            ),
            h.p.class("ef-panel-copy").children(
              "Coalesce wraps EffuseApp and EffusePage with @openagentsinc/ui GPU Tiers 1–3, #authority Coax shaders, 3-tier PsionicService ML, and native mobile/desktop shells."
            )
          )
      )
    )
  )
}

function matchesDocsFilter(
  meta: DocGuideMeta,
  fullEntry: DocGuideEntry | undefined,
  rawQuery: string,
  categoryFilter: DocCategoryFilter
): boolean {
  if (!matchesDocCategoryFilter(meta.category, categoryFilter)) {
    return false
  }
  const q = rawQuery.trim().toLowerCase()
  if (q.length === 0) return true
  const hayMeta = `${meta.title} ${meta.slug} ${meta.category} ${meta.summary} ${meta.fileName}`.toLowerCase()
  if (hayMeta.includes(q)) return true
  if (fullEntry && fullEntry.markdown.toLowerCase().includes(q)) return true
  return false
}

const renderDocsPortal = (h: Html.H<SiteMsg>, model: SiteModel) => {
  const activeSlug = normalizeGuideSlug(model.activeGuideSlug)
  const activeMeta =
    model.guides.find((g) => g.slug === activeSlug) ?? model.guides[0]
  const activeFull = model.fullGuidesBySlug[activeSlug]
  const filteredGuides = model.guides.filter((g) =>
    matchesDocsFilter(g, model.fullGuidesBySlug[g.slug], model.docsSearch, model.docsCategoryFilter)
  )

  const currentIdx = model.guides.findIndex((g) => g.slug === activeSlug)
  const prevGuide = currentIdx > 0 ? model.guides[currentIdx - 1] : undefined
  const nextGuide =
    currentIdx >= 0 && currentIdx + 1 < model.guides.length
      ? model.guides[currentIdx + 1]
      : undefined

  const docsQuickstartId = "docs-quickstart-fullstack"
  const quickstartCopied = model.copiedSnippetId === docsQuickstartId

  return h.div
    .class("ef-docs-layout")
    .attrs({ "data-testid": "docs-portal" })
    .children(
      h.aside.class("ef-docs-sidebar").attrs({ "aria-label": "Documentation guides" }).children(
        h.div.class("ef-docs-search-box").children(
          h.input
            .class("ef-input")
            .attrs({
              type: "search",
              placeholder: `Filter ${filteredGuides.length || model.guides.length || 37} guides`,
              "aria-label": "Filter 37 Effuse guides",
              "data-testid": "docs-search-input"
            })
            .value(model.docsSearch)
            .on("input", (ev) => ({ _tag: "SetDocsSearch", query: ev.value })),
          h.div
            .class("ef-docs-category-pills")
            .attrs({
              role: "group",
              "aria-label": "Filter guides by category",
              "data-testid": "docs-category-pills"
            })
            .children(
              ...DOC_CATEGORY_PILLS.map((pill) =>
                h.button
                  .key(`doc-cat-${pill.id}`)
                  .class("ef-chip-btn")
                  .attrs({
                    type: "button",
                    "data-active": model.docsCategoryFilter === pill.id ? "true" : "false",
                    "data-testid": `docs-filter-${pill.id}`
                  })
                  .on("click", { _tag: "SetDocsCategoryFilter", filter: pill.id })
                  .children(pill.label)
              )
            )
        ),
        h.div.class("ef-docs-groups").children(
          ...EFFUSE_DOC_CATEGORIES.map((category) => {
            const catItems = filteredGuides.filter((g) => g.category === category)
            if (catItems.length === 0) return null
            return h.div.key(`cat-${category}`).class("ef-docs-group").children(
              h.div.class("ef-docs-group-title").children(category),
              h.div.class("ef-docs-group-list").children(
                ...catItems.map((g) => {
                  const isCurrent = g.slug === activeSlug
                  const href = g.slug === "documentation" ? "/docs" : `/docs/${g.slug}`
                  return h.a
                    .key(`glink-${g.slug}`)
                    .class("ef-docs-link")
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
                      h.span.class("ef-docs-link-text").children(g.title)
                    )
                })
              )
            )
          })
        )
      ),
      h.div.class("ef-docs-content").children(
        h.div.class("ef-docs-quickstart-bar").children(
          InlinePair(h, {
            primary: "Effuse CLI",
            muted: "Pure Effect 4.2.0",
            separator: "·"
          }),
          h.div.class("ef-quickstart-inline").children(
            h.code.class("ef-quickstart-code").children(QUICKSTART_FULLSTACK_CMD),
            h.button
              .class("ef-copy-btn")
              .attrs({
                type: "button",
                "data-copied": quickstartCopied ? "true" : "false",
                "data-testid": "docs-quickstart-copy"
              })
              .on("click", {
                _tag: "CopySnippet",
                snippetId: docsQuickstartId,
                code: QUICKSTART_FULLSTACK_CMD
              })
              .children(quickstartCopied ? "Copied" : "Copy")
          )
        ),
        activeFull?.markdown.includes("effect-native-audit.md")
          ? null
          : h.div
              .class("ef-disambiguation-bar")
              .attrs({ "data-testid": "docs-disambiguation-note" })
              .children(
                RingGlyph(h, { state: "semantic", tone: "info", size: 10, decorative: true }),
                h.p.class("ef-note").children(EFFUSE_DISAMBIGUATION_NOTE)
              ),
        activeMeta
          ? h.div.class("ef-docs-meta-header").children(
              InlinePair(h, {
                primary: activeMeta.category,
                muted: `@openagentsinc/effuse/docs/${activeMeta.fileName}`,
                separator: "·"
              })
            )
          : null,
        activeFull
          ? renderMarkdownDocument(h, activeFull.markdown, {
              guideSlug: activeFull.slug,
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
          : h.div.class("ef-panel").children(
              h.p.class("ef-panel-copy").children(
                activeMeta
                  ? `Loading ${activeMeta.title}…`
                  : `Guide "${activeSlug}" was not found in the Effuse documentation catalog.`
              )
            ),
        h.nav.class("ef-docs-pager").attrs({ "aria-label": "Guide pagination" }).children(
          prevGuide
            ? h.a
                .class("ef-docs-pager-card")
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
                  h.span.class("ef-note").children("Previous"),
                  h.span.class("ef-panel-title").children(prevGuide.title)
                )
            : h.div(),
          nextGuide
            ? h.a
                .class("ef-docs-pager-card ef-docs-pager-next")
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
                  h.span.class("ef-note").children("Next"),
                  h.span.class("ef-panel-title").children(nextGuide.title)
                )
            : h.div()
        )
      )
    )
}

export function renderEffuseSiteView(
  h: Html.H<SiteMsg>,
  model: SiteModel
): View.Content<SiteMsg> {
  return h.div
    .class("ef-shell")
    .attrs({
      "data-color-theme": model.themeId,
      "data-route": model.route,
      "data-testid": "effuse-site-root"
    })
    .onMount(AttachSiteRuntime({}).pipe(Mount.map((msg) => msg)))
    .children(
      renderNav(h, model),
      h.main.class("ef-main").children(
        model.route === "docs"
          ? renderDocsPortal(h, model)
          : h.div.children(
              renderHero(h, model),
              renderRuntimeSection(h, model),
              renderSubsystemsSection(h),
              renderArchitectureSection(h, model)
            )
      ),
      h.div.class("ef-footer-wrap").children(
        SiteFooter(h, {
          variant: "compact",
          copyright: "OpenAgents, Inc. · MITNC-1.0",
          links: [
            { label: "Docs", href: "/docs" },
            {
              label: "Coalesce ↗",
              href: "https://coalesce.openagents.com",
              external: true
            },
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
  if (!found) return "Effuse Documentation"
  return `${found.title} — Effuse Docs`
}

export const EffuseSiteApp = Html.component({
  name: "EffuseSiteApp",
  props: EffuseSitePagePropsSchema,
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
          title: "Effuse — Full-stack apps on Effect",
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
    SetDocsCategoryFilter: ($, msg) => $.evolve({ docsCategoryFilter: msg.filter }),
    SetHeroCliPreset: ($, msg) => $.evolve({ heroCliPreset: msg.preset }),
    SetPipelineScenario: ($, msg) =>
      $.evolve({
        pipelineScenario: msg.scenario,
        selectedStageIndex: 0
      }),
    SelectPipelineStage: ($, msg) => $.evolve({ selectedStageIndex: msg.index }),
    SelectSubpath: ($, msg) => $.evolve({ selectedSubpathId: msg.subpathId }),
    CopySnippet: ($, msg) =>
      $.run(CopySnippetCmd.make({ snippetId: msg.snippetId, code: msg.code })),
    SnippetCopied: ($, msg) => $.evolve({ copiedSnippetId: msg.snippetId }),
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
          ? { handle: "@ada", projectSlug: "billing-core", tier: "pro" }
          : msg.preset === "invalid_slug"
            ? { handle: "@ada", projectSlug: "Bad Slug!", tier: "pro" }
            : { handle: "@admin", projectSlug: "billing-core", tier: "starter" }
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
    SetWorkflowDialect: ($, msg) =>
      $.evolve({
        workflowSim: {
          ...$.model.workflowSim,
          dialect: msg.dialect
        }
      }),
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
    SetAiScenario: ($, msg) => $.evolve({ aiScenario: msg.scenario }),
    SetActorRole: ($, msg) => $.evolve({ actorRole: msg.actorRole }),
    ToggleAll15Canaries: ($) =>
      $.evolve({ injectAll15Canaries: !$.model.injectAll15Canaries }),
    SetTelemetryAdvancedOpen: ($, msg) => $.evolve({ telemetryAdvancedOpen: msg.open })
  },
  view: (h, model) => renderEffuseSiteView(h, model)
})
