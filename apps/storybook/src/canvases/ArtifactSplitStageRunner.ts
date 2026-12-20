import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { EffectStoryTarget } from "@openagentsinc/storybook-effect-ui"
import type { IconName } from "@openagentsinc/ui"
import {
  CanvasShell,
  DL,
  PillButton,
  SectionEyebrow,
  SegmentedGroup,
  ToneBadge
} from "./theme.ts"

export const ArtifactKindSchema = Schema.Literals([
  "svg-dashboard",
  "mermaid-arch",
  "slide-deck",
  "ts-widget"
])
export type ArtifactKind = typeof ArtifactKindSchema.Type

export const StageTabSchema = Schema.Literals(["preview", "code", "diff"])
export type StageTab = typeof StageTabSchema.Type

export const SplitPresetSchema = Schema.Literals(["balanced", "wide", "stage-only"])
export type SplitPreset = typeof SplitPresetSchema.Type

export const DiffLayoutSchema = Schema.Literals(["unified", "split"])
export type DiffLayout = typeof DiffLayoutSchema.Type

export const PermissionTierSchema = Schema.Literals([
  "null-origin",
  "desktop-ui",
  "full-local"
])
export type PermissionTier = typeof PermissionTierSchema.Type

export const ImprovePresetSchema = Schema.Literals([
  "tighten-layout",
  "error-boundary",
  "explain-math",
  "custom"
])
export type ImprovePreset = typeof ImprovePresetSchema.Type

const VersionEntrySchema = Schema.Struct({
  version: Schema.String,
  summary: Schema.String,
  cspNonce: Schema.String,
  timestamp: Schema.String,
  code: Schema.String,
  note: Schema.NullOr(Schema.String)
})
type VersionEntry = typeof VersionEntrySchema.Type

const ChatTurnSchema = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "agent", "security"]),
  author: Schema.String,
  timestamp: Schema.String,
  body: Schema.String,
  versionTag: Schema.NullOr(Schema.String)
})

export const ArtifactSplitStageProps = Schema.Struct({
  artifactKind: ArtifactKindSchema,
  stageTab: StageTabSchema,
  splitPreset: SplitPresetSchema,
  activeVersionIndex: Schema.Number,
  showSelectionPopover: Schema.Boolean,
  runtimeErrorActive: Schema.Boolean,
  secretFieldMounted: Schema.Boolean,
  packagerDrawerOpen: Schema.Boolean
})
export type ArtifactSplitStageProps = typeof ArtifactSplitStageProps.Type

const ArtifactSplitStageModel = Schema.Struct({
  syncedKey: Schema.String,
  artifactKind: ArtifactKindSchema,
  stageTab: StageTabSchema,
  splitPreset: SplitPresetSchema,
  diffLayout: DiffLayoutSchema,
  activeVersionIndex: Schema.Number,
  compareVersionIndex: Schema.Number,
  selectedTargetId: Schema.String,
  showSelectionPopover: Schema.Boolean,
  improveDraft: Schema.String,
  chatDraft: Schema.String,
  slideIndex: Schema.Number,
  widgetConcurrency: Schema.Number,
  copiedRecently: Schema.Boolean,
  runtimeErrorActive: Schema.Boolean,
  secretFieldMounted: Schema.Boolean,
  secretDraft: Schema.String,
  packagerDrawerOpen: Schema.Boolean,
  permissionTier: PermissionTierSchema,
  bundlePacked: Schema.Boolean,
  sealGeneration: Schema.Number,
  versions: Schema.Array(VersionEntrySchema),
  chatTurns: Schema.Array(ChatTurnSchema)
})
type ArtifactSplitStageModelType = typeof ArtifactSplitStageModel.Type

const ArtifactSplitStageMsg = UiSchema.TaggedEnum({
  SyncFromProps: {
    syncedKey: Schema.String,
    props: ArtifactSplitStageProps
  },
  SelectArtifactKind: { kind: ArtifactKindSchema },
  SetStageTab: { tab: StageTabSchema },
  SetSplitPreset: { preset: SplitPresetSchema },
  SetDiffLayout: { layout: DiffLayoutSchema },
  SelectVersion: { index: Schema.Number },
  SelectCompareVersion: { index: Schema.Number },
  SelectTarget: { targetId: Schema.String },
  ToggleSelectionPopover: {},
  UpdateImproveDraft: { value: Schema.String },
  ApplyImproveAction: { preset: ImprovePresetSchema },
  UpdateChatDraft: { value: Schema.String },
  SubmitChatPrompt: {},
  StepSlide: { delta: Schema.Number },
  StepConcurrency: { delta: Schema.Number },
  CopyArtifactSource: {},
  ToggleRuntimeError: {},
  AutoFixRuntimeError: {},
  ToggleSecretField: {},
  UpdateSecretDraft: { value: Schema.String },
  TogglePackagerDrawer: {},
  SelectPermissionTier: { tier: PermissionTierSchema },
  ReverifyToctouSeal: {},
  PackStandaloneBundle: {}
})
type Msg = typeof ArtifactSplitStageMsg.Type

const NONCE_POOL = [
  "9f4e2b8c1d7a60e3c5b19084a2d7f61e",
  "4a1c8e73b05d92f6e1843c70d59ab24f",
  "7d20f91a6c4e83b5091e7a2d4f8c63b0",
  "c83b15e09f2a74d6810c5e3b9a47d2f8",
  "2e79d4c18b05f63a94c210e87d5b3f16",
  "f16a83c05d9e24b7180f6c3a9e52b4d1"
] as const

const ARTIFACT_META: Record<
  ArtifactKind,
  { readonly label: string; readonly uri: string; readonly icon: IconName }
> = {
  "svg-dashboard": {
    label: "Interactive SVG Dashboard",
    uri: "oa-artifact://stage/kv-telemetry-dashboard.svg.tsx",
    icon: "gauge"
  },
  "mermaid-arch": {
    label: "Mermaid Architecture",
    uri: "oa-artifact://stage/rewriter-sandbox-flow.mmd",
    icon: "git-fork"
  },
  "slide-deck": {
    label: "Typed Slide Deck",
    uri: "oa-artifact://stage/deterministic-runtime.deck.ts",
    icon: "layers"
  },
  "ts-widget": {
    label: "Executable TS/HTML Widget",
    uri: "oa-artifact://stage/throughput-estimator.widget.tsx",
    icon: "cpu"
  }
}

const buildVersionsForKind = (kind: ArtifactKind): ReadonlyArray<VersionEntry> => {
  const header = `// ${ARTIFACT_META[kind].uri}\n// Rewritten off-thread via lol-html WASM · sandbox="allow-scripts"`
  return [
    {
      version: "v1",
      summary: "Initial artifact scaffold",
      cspNonce: NONCE_POOL[0],
      timestamp: "14:02",
      note: null,
      code: `${header}\nexport const CONFIG = { kind: "${kind}", gridGapPx: 20, guardNulls: false }\n\nexport function renderStage(metrics: Record<string, number>) {\n  const p99 = metrics.kvLatencyMs.toFixed(1)\n  return \`<section data-target="hero-panel">p99: \${p99}ms</section>\`\n}`
    },
    {
      version: "v2",
      summary: "Added Darklit hairline grid & nonce seal",
      cspNonce: NONCE_POOL[1],
      timestamp: "14:06",
      note: null,
      code: `${header}\nexport const CONFIG = { kind: "${kind}", gridGapPx: 16, guardNulls: false, theme: "darklit-v2" }\n\nexport function renderStage(metrics: Record<string, number>) {\n  const p99 = metrics.kvLatencyMs.toFixed(1)\n  const hit = (metrics.cacheHitRatio * 100).toFixed(1)\n  return \`<section data-target="hero-panel">p99: \${p99}ms · hit: \${hit}%</section>\`\n}`
    },
    {
      version: "v3",
      summary: "Wired off-thread lol-html URL rewriter",
      cspNonce: NONCE_POOL[2],
      timestamp: "14:11",
      note: null,
      code: `${header}\nimport { rewriteAssetUrls } from "@openagentsinc/lol-html-wasm"\nexport const CONFIG = { kind: "${kind}", gridGapPx: 14, guardNulls: false, theme: "darklit-v2" }\n\nexport function renderStage(metrics: Record<string, number>) {\n  const p99 = metrics.kvLatencyMs.toFixed(1)\n  const hit = (metrics.cacheHitRatio * 100).toFixed(1)\n  return rewriteAssetUrls(\`<section data-target="hero-panel">p99: \${p99}ms · hit: \${hit}%</section>\`)\n}`
    },
    {
      version: "v4",
      summary: "Added [data-share-edit] DOM observer & telemetry bands",
      cspNonce: NONCE_POOL[3],
      timestamp: "14:15",
      note: "Baseline production revision",
      code: `${header}\nimport { rewriteAssetUrls, observeSecretInputs } from "@openagentsinc/lol-html-wasm"\nexport const CONFIG = { kind: "${kind}", gridGapPx: 12, guardNulls: true, theme: "darklit-v2" }\n\nexport function renderStage(metrics?: { kvLatencyMs?: number; cacheHitRatio?: number }) {\n  observeSecretInputs(document.documentElement)\n  const p99 = (metrics?.kvLatencyMs ?? 11.4).toFixed(1)\n  const hit = ((metrics?.cacheHitRatio ?? 0.948) * 100).toFixed(1)\n  return rewriteAssetUrls(\`<section data-target="hero-panel">p99: \${p99}ms · hit: \${hit}%</section>\`)\n}`
    }
  ]
}

const INITIAL_TURNS: ReadonlyArray<typeof ChatTurnSchema.Type> = [
  {
    id: "turn-1",
    role: "user",
    author: "Operator",
    timestamp: "14:02",
    body: "Build a live KV telemetry stage on oa-artifact:// with lol-html WASM URL rewriting and per-frame CSPRNG CSP nonces.",
    versionTag: "v1"
  },
  {
    id: "turn-2",
    role: "agent",
    author: "Psionic Runner",
    timestamp: "14:15",
    body: "Promoted v4 stage bundle. Rewrote relative asset origins off-thread via lol-html WASM and armed [data-share-edit] secret-input DOM observer.",
    versionTag: "v4"
  },
  {
    id: "turn-3",
    role: "security",
    author: "Sandbox Policy",
    timestamp: "14:15",
    body: "128-bit CSPRNG nonce sealed · null-origin iframe active · state-share clean until password/API-key field mounts.",
    versionTag: null
  }
]

const DECK_SLIDES = [
  {
    title: "1 / 3 · Off-Thread lol-html Asset Rewriter",
    kpi: "0.42 ms streaming rewrite",
    bullets: [
      "Rewrites src/href attributes to oa-artifact:// content-addressed blobs in worker WASM.",
      "Injects fresh 128-bit CSPRNG script-src nonce per committed revision."
    ]
  },
  {
    title: "2 / 3 · [data-share-edit] Secret-Poisoning Guard",
    kpi: "Zero credential exfiltration",
    bullets: [
      "MutationObserver taints the whole runner the instant input[type=password] mounts.",
      "Suppresses Remix & Publish state snapshots until secret nodes leave the DOM."
    ]
  },
  {
    title: "3 / 3 · Signed Standalone .app Packager",
    kpi: "(dev, ino) TOCTOU inode seal",
    bullets: [
      "Renders 1024x1024 SDF squircle icon with deterministic BLAKE3 bundle digest.",
      "Enforces 3-tier capability boundary: Null-Origin, Desktop UI, or Full Local."
    ]
  }
] as const

interface DiffRow {
  readonly leftNo: number | null
  readonly rightNo: number | null
  readonly leftText: string
  readonly rightText: string
  readonly status: "same" | "changed" | "added" | "removed"
}

const computeLineDiff = (beforeSrc: string, afterSrc: string): ReadonlyArray<DiffRow> => {
  const left = beforeSrc.split("\n")
  const right = afterSrc.split("\n")
  const len = Math.max(left.length, right.length)
  const rows: Array<DiffRow> = []
  for (let i = 0; i < len; i++) {
    const l = left[i]
    const r = right[i]
    if (l === r && l !== undefined) {
      rows.push({ leftNo: i + 1, rightNo: i + 1, leftText: l, rightText: r, status: "same" })
    } else if (l !== undefined && r !== undefined) {
      rows.push({ leftNo: i + 1, rightNo: i + 1, leftText: l, rightText: r, status: "changed" })
    } else if (l === undefined && r !== undefined) {
      rows.push({ leftNo: null, rightNo: i + 1, leftText: "", rightText: r, status: "added" })
    } else if (l !== undefined) {
      rows.push({ leftNo: i + 1, rightNo: null, leftText: l, rightText: "", status: "removed" })
    }
  }
  return rows
}

const renderSelectionPopover = (h: Html.H<Msg>, model: ArtifactSplitStageModelType) =>
  !model.showSelectionPopover
    ? null
    : h.div
        .attrs({ "data-testid": "artifact-improve-popover" })
        .style({
          padding: "10px 12px",
          borderRadius: "10px",
          background: DL.surface2,
          border: `1px solid ${DL.violetBorder}`,
          display: "flex",
          flexDirection: "column",
          gap: "8px",
          boxShadow: "0 12px 32px rgba(0, 0, 0, 0.55)"
        })
        .children(
          h.div
            .style({ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" })
            .children(
              h.div
                .style({ display: "flex", alignItems: "center", gap: "6px" })
                .children(
                  ToneBadge(h, { label: `Improve / Ask · #${model.selectedTargetId}`, tone: "violet", icon: "sparkles", mono: true }),
                  h.span.style({ fontSize: "11.5px", color: DL.inkMuted }).children(`Appends v${model.versions.length + 1} live`)
                ),
              PillButton(h, { label: "Dismiss", compact: true, icon: "x", onClick: ArtifactSplitStageMsg.ToggleSelectionPopover() })
            ),
          h.div
            .style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" })
            .children(
              PillButton(h, { label: "Tighten layout", compact: true, tone: "violet", icon: "sliders", onClick: ArtifactSplitStageMsg.ApplyImproveAction({ preset: "tighten-layout" }) }),
              PillButton(h, { label: "Add error boundary", compact: true, tone: "cyan", icon: "shield", onClick: ArtifactSplitStageMsg.ApplyImproveAction({ preset: "error-boundary" }) }),
              PillButton(h, { label: "Explain math", compact: true, tone: "info", icon: "brain", onClick: ArtifactSplitStageMsg.ApplyImproveAction({ preset: "explain-math" }) }),
              h.input
                .attrs({ type: "text", "aria-label": "Custom artifact improvement prompt", placeholder: "Custom edit or question for selected range…" })
                .value(model.improveDraft)
                .on("input", ({ value }) => ArtifactSplitStageMsg.UpdateImproveDraft({ value }))
                .style({
                  flex: "1",
                  minWidth: "180px",
                  background: DL.void,
                  color: DL.inkPrimary,
                  border: `1px solid ${DL.hairlineStrong}`,
                  borderRadius: "6px",
                  padding: "4px 9px",
                  fontSize: "12px",
                  fontFamily: DL.fontSans
                }),
              PillButton(h, { label: "Apply → v+1", compact: true, primary: true, icon: "arrow-up", onClick: ArtifactSplitStageMsg.ApplyImproveAction({ preset: "custom" }) })
            )
        )

const renderLivePreview = (h: Html.H<Msg>, model: ArtifactSplitStageModelType, activeVer: VersionEntry) => {
  const slide = DECK_SLIDES[((model.slideIndex % DECK_SLIDES.length) + DECK_SLIDES.length) % DECK_SLIDES.length] ?? DECK_SLIDES[0]
  const targetBoxStyle = (id: string) => ({
    padding: "12px",
    borderRadius: "9px",
    background: model.selectedTargetId === id ? DL.surface2 : DL.surface1,
    border: `1px solid ${model.selectedTargetId === id ? DL.violetBorder : DL.hairline}`,
    cursor: "pointer"
  })
  return h.div
    .style({ display: "flex", flexDirection: "column", gap: "10px" })
    .children(
      h.div
        .on("click", ArtifactSplitStageMsg.SelectTarget({ targetId: "hero-panel" }))
        .style(targetBoxStyle("hero-panel"))
        .children(
          SectionEyebrow(h, `${ARTIFACT_META[model.artifactKind].label} · ${activeVer.version} Live Frame`, ToneBadge(h, { label: "Click block to Improve / Ask", tone: "violet", mono: true })),
          model.artifactKind === "svg-dashboard"
            ? h.svg
                .attrs({ viewBox: "0 0 520 138", role: "img", "aria-label": "KV Telemetry SVG Dashboard" })
                .style({ width: "100%", height: "auto", marginTop: "8px", background: DL.void, borderRadius: "8px", border: `1px solid ${DL.hairline}` })
                .children(
                  h.line.attrs({ x1: "28", y1: "32", x2: "498", y2: "32", stroke: "rgba(255,255,255,0.07)", "stroke-width": "1" }),
                  h.line.attrs({ x1: "28", y1: "76", x2: "498", y2: "76", stroke: "rgba(255,255,255,0.07)", "stroke-width": "1" }),
                  h.line.attrs({ x1: "28", y1: "116", x2: "498", y2: "116", stroke: "rgba(255,255,255,0.09)", "stroke-width": "1" }),
                  h.path.attrs({ d: "M 36 98 L 128 84 L 220 68 L 312 49 L 404 42 L 488 28", fill: "none", stroke: DL.cyan, "stroke-width": "2.5" }),
                  h.circle.attrs({ cx: "488", cy: "28", r: "4.5", fill: DL.ok }),
                  h.svgText.attrs({ x: "38", y: "22", fill: "#b8b8c2", "font-size": "11" }).children("p99 TTFT 11.4ms · 94.8% Radix KV Hit · Nonce Verified"),
                  h.svgText.attrs({ x: "38", y: "130", fill: "#858591", "font-size": "10" }).children("v1 (38.2ms) → v2 (24.0ms) → v3 (15.6ms) → v4+ (11.4ms)")
                )
            : model.artifactKind === "mermaid-arch"
              ? h.svg
                  .attrs({ viewBox: "0 0 520 116", role: "img", "aria-label": "Mermaid Architecture Pipeline" })
                  .style({ width: "100%", height: "auto", marginTop: "8px", background: DL.void, borderRadius: "8px", border: `1px solid ${DL.hairline}` })
                  .children(
                    h.rect.attrs({ x: "14", y: "34", width: "112", height: "46", rx: "7", fill: "#16161b", stroke: "rgba(96,165,250,0.45)" }),
                    h.svgText.attrs({ x: "70", y: "61", "text-anchor": "middle", fill: "#f4f4f6", "font-size": "10.5" }).children("Agent Stream"),
                    h.line.attrs({ x1: "126", y1: "57", x2: "152", y2: "57", stroke: DL.cyan, "stroke-width": "2" }),
                    h.rect.attrs({ x: "152", y: "34", width: "148", height: "46", rx: "7", fill: "#16161b", stroke: "rgba(34,211,238,0.45)" }),
                    h.svgText.attrs({ x: "226", y: "61", "text-anchor": "middle", fill: "#22d3ee", "font-size": "10.5" }).children("lol-html WASM Worker"),
                    h.line.attrs({ x1: "300", y1: "57", x2: "326", y2: "57", stroke: DL.ok, "stroke-width": "2" }),
                    h.rect.attrs({ x: "326", y: "34", width: "180", height: "46", rx: "7", fill: "#16161b", stroke: "rgba(52,211,153,0.45)" }),
                    h.svgText.attrs({ x: "416", y: "61", "text-anchor": "middle", fill: "#34d399", "font-size": "10.5" }).children("oa-artifact:// Null-Origin")
                  )
              : model.artifactKind === "slide-deck"
                ? h.div
                    .style({ marginTop: "8px", padding: "12px", borderRadius: "8px", background: DL.void, border: `1px solid ${DL.hairline}`, display: "flex", flexDirection: "column", gap: "8px" })
                    .children(
                      h.div.style({ display: "flex", justifyContent: "space-between", alignItems: "center" }).children(
                        h.span.style({ fontWeight: "600", fontSize: "14px", color: DL.inkPrimary }).children(slide.title),
                        ToneBadge(h, { label: slide.kpi, tone: "ok", mono: true })
                      ),
                      ...slide.bullets.map((b, idx) => h.div.key(`sl-${idx}`).style({ fontSize: "12.5px", color: DL.inkBody }).children(`• ${b}`)),
                      h.div.style({ display: "flex", gap: "6px" }).children(
                        PillButton(h, { label: "Prev Slide", compact: true, icon: "chevron-left", onClick: ArtifactSplitStageMsg.StepSlide({ delta: -1 }) }),
                        PillButton(h, { label: "Next Slide", compact: true, icon: "chevron-right", onClick: ArtifactSplitStageMsg.StepSlide({ delta: 1 }) })
                      )
                    )
                : h.div
                    .style({ marginTop: "8px", padding: "12px", borderRadius: "8px", background: DL.void, border: `1px solid ${DL.hairline}`, display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" })
                    .children(
                      h.div.style({ display: "flex", flexDirection: "column", gap: "3px" }).children(
                        h.span.style({ fontFamily: DL.fontMono, fontSize: "12.5px", color: DL.inkPrimary }).children(`Parallel Worker Streams: ${model.widgetConcurrency}x`),
                        h.span.style({ fontFamily: DL.fontMono, fontSize: "11.5px", color: DL.ok }).children(`Throughput: ${(model.widgetConcurrency * 1420).toLocaleString()} tok/s · Slab: ${(model.widgetConcurrency * 0.38).toFixed(2)} GiB`)
                      ),
                      h.div.style({ display: "flex", gap: "6px" }).children(
                        PillButton(h, { label: "-1 Stream", compact: true, mono: true, onClick: ArtifactSplitStageMsg.StepConcurrency({ delta: -1 }) }),
                        PillButton(h, { label: "+1 Stream", compact: true, mono: true, onClick: ArtifactSplitStageMsg.StepConcurrency({ delta: 1 }) })
                      )
                    ),
          activeVer.note ? h.div.style({ marginTop: "8px", fontFamily: DL.fontMono, fontSize: "11.5px", color: DL.cyan }).children(`✦ Revision Note: ${activeVer.note}`) : null
        ),
      h.div
        .on("click", ArtifactSplitStageMsg.SelectTarget({ targetId: "security-envelope" }))
        .style(targetBoxStyle("security-envelope"))
        .children(
          h.div.style({ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
            h.span.style({ fontFamily: DL.fontMono, fontSize: "11.5px", color: DL.inkBody }).children(`CSP script-src 'nonce-${activeVer.cspNonce.slice(0, 16)}…'`),
            ToneBadge(h, {
              label: model.secretFieldMounted ? "[data-share-edit] POISONED" : "[data-share-edit] CLEAN",
              tone: model.secretFieldMounted ? "alert" : "ok",
              icon: model.secretFieldMounted ? "lock" : "check-circle",
              mono: true
            })
          )
        )
    )
}

const renderCodeOrDiff = (h: Html.H<Msg>, model: ArtifactSplitStageModelType, activeVer: VersionEntry, compareVer: VersionEntry) => {
  if (model.stageTab === "code") {
    return h.div
      .style({ borderRadius: "9px", background: DL.void, border: `1px solid ${DL.hairline}`, padding: "10px", fontFamily: DL.fontMono, fontSize: "12px" })
      .children(
        ...activeVer.code.split("\n").map((line, i) => {
          const lineId = `code-L${i + 1}`
          const selected = model.selectedTargetId === lineId
          return h.div
            .key(lineId)
            .on("click", ArtifactSplitStageMsg.SelectTarget({ targetId: lineId }))
            .style({
              display: "grid",
              gridTemplateColumns: "34px minmax(0, 1fr)",
              padding: "2px 6px",
              borderRadius: "4px",
              cursor: "pointer",
              background: selected ? DL.violetBg : "transparent"
            })
            .children(
              h.span.style({ color: DL.inkFaint, userSelect: "none" }).children(String(i + 1)),
              h.span.style({ color: selected ? DL.inkPrimary : DL.inkBody, whiteSpace: "pre-wrap" }).children(line || " ")
            )
        })
      )
  }
  const rows = computeLineDiff(compareVer.code, activeVer.code)
  return h.div
    .style({ display: "flex", flexDirection: "column", gap: "8px" })
    .children(
      h.div.style({ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }).children(
        h.div.style({ display: "flex", alignItems: "center", gap: "5px", flexWrap: "wrap" }).children(
          h.span.style({ fontFamily: DL.fontMono, fontSize: "11px", color: DL.inkMuted }).children("Base:"),
          ...model.versions.map((v, idx) =>
            PillButton(h, {
              label: v.version,
              compact: true,
              mono: true,
              active: idx === model.compareVersionIndex,
              onClick: ArtifactSplitStageMsg.SelectCompareVersion({ index: idx })
            })
          ),
          ToneBadge(h, { label: `${compareVer.version} → ${activeVer.version}`, tone: "warn", mono: true })
        ),
        SegmentedGroup(h, {
          value: model.diffLayout,
          mono: true,
          onSelect: (layout) => ArtifactSplitStageMsg.SetDiffLayout({ layout }),
          items: [
            { value: "unified", label: "Unified" },
            { value: "split", label: "Split" }
          ]
        })
      ),
      h.div
        .style({ borderRadius: "9px", background: DL.void, border: `1px solid ${DL.hairline}`, padding: "8px", fontFamily: DL.fontMono, fontSize: "11.5px" })
        .children(
          ...rows.map((r, i) =>
            model.diffLayout === "split"
              ? h.div
                  .key(`sp-${i}`)
                  .style({ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", padding: "2px 6px", borderBottom: `1px solid ${DL.hairlineSubtle}` })
                  .children(
                    h.span.style({ color: r.status === "changed" || r.status === "removed" ? DL.alert : DL.inkMuted, whiteSpace: "pre-wrap" }).children(`${r.leftNo ?? " "} ${r.status === "changed" || r.status === "removed" ? "- " : "  "}${r.leftText}`),
                    h.span.style({ color: r.status === "changed" || r.status === "added" ? DL.ok : DL.inkBody, whiteSpace: "pre-wrap" }).children(`${r.rightNo ?? " "} ${r.status === "changed" || r.status === "added" ? "+ " : "  "}${r.rightText}`)
                  )
              : h.div.key(`un-${i}`).style({ display: "flex", flexDirection: "column" }).children(
                  r.status === "changed" || r.status === "removed"
                    ? h.div.style({ background: DL.alertBg, color: DL.alert, padding: "2px 6px", whiteSpace: "pre-wrap" }).children(`- [${r.leftNo}] ${r.leftText}`)
                    : null,
                  r.status === "changed" || r.status === "added"
                    ? h.div.style({ background: DL.okBg, color: DL.ok, padding: "2px 6px", whiteSpace: "pre-wrap" }).children(`+ [${r.rightNo}] ${r.rightText}`)
                    : r.status === "same"
                      ? h.div.style({ color: DL.inkMuted, padding: "2px 6px", whiteSpace: "pre-wrap" }).children(`  [${r.rightNo}] ${r.rightText}`)
                      : null
                )
          )
        )
    )
}

const renderRuntimeAndSecretGuard = (h: Html.H<Msg>, model: ArtifactSplitStageModelType) =>
  h.div
    .style({ display: "flex", flexDirection: "column", gap: "8px", padding: "10px 12px", borderTop: `1px solid ${DL.hairline}`, background: DL.surface0 })
    .children(
      h.div.style({ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }).children(
        SectionEyebrow(h, "Runtime Console & [data-share-edit] Guard"),
        h.div.style({ display: "flex", gap: "6px", flexWrap: "wrap" }).children(
          PillButton(h, { label: model.runtimeErrorActive ? "Clear TypeError" : "Simulate TypeError", compact: true, tone: model.runtimeErrorActive ? "alert" : undefined, icon: "warning", onClick: ArtifactSplitStageMsg.ToggleRuntimeError() }),
          PillButton(h, { label: model.secretFieldMounted ? "Unmount Secret <input>" : "Mount API-Key <input>", compact: true, tone: model.secretFieldMounted ? "warn" : undefined, icon: "lock", onClick: ArtifactSplitStageMsg.ToggleSecretField() })
        )
      ),
      model.runtimeErrorActive
        ? h.div
            .style({ padding: "9px 11px", borderRadius: "8px", background: DL.alertBg, border: `1px solid ${DL.alertBorder}`, display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" })
            .children(
              h.span.style({ fontFamily: DL.fontMono, fontSize: "11.5px", color: DL.alert }).children("Uncaught TypeError: Cannot read properties of undefined (reading 'kvLatencyMs') at oa-artifact://stage:6:29"),
              PillButton(h, { label: "Send error to agent", compact: true, primary: true, icon: "sparkles", onClick: ArtifactSplitStageMsg.AutoFixRuntimeError() })
            )
        : null,
      model.secretFieldMounted
        ? h.div
            .attrs({ "data-share-edit": "suppressed" })
            .style({ padding: "9px 11px", borderRadius: "8px", background: DL.warnBg, border: `1px solid ${DL.warnBorder}`, display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" })
            .children(
              h.span.style({ fontSize: "12px", color: DL.warn }).children("Secret <input> mounted in DOM → Whole-widget [data-share-edit] state-share suppressed!"),
              h.input
                .attrs({ type: "password", "aria-label": "Sandbox API secret input", placeholder: "sk-live-sandbox-secret…" })
                .value(model.secretDraft)
                .on("input", ({ value }) => ArtifactSplitStageMsg.UpdateSecretDraft({ value }))
                .style({ background: DL.void, color: DL.inkPrimary, border: `1px solid ${DL.warnBorder}`, borderRadius: "6px", padding: "4px 8px", fontFamily: DL.fontMono, fontSize: "11.5px" })
            )
        : null
    )

const renderPackagerDrawer = (h: Html.H<Msg>, model: ArtifactSplitStageModelType, activeVer: VersionEntry) =>
  !model.packagerDrawerOpen
    ? null
    : h.aside
        .attrs({ "data-testid": "standalone-packager-drawer" })
        .style({ width: "280px", flexShrink: "0", borderLeft: `1px solid ${DL.hairline}`, background: DL.surface0, padding: "10px", display: "flex", flexDirection: "column", gap: "10px" })
        .children(
          SectionEyebrow(h, "Publish · Remix · Pack .app", PillButton(h, { label: "Close", compact: true, icon: "x", onClick: ArtifactSplitStageMsg.TogglePackagerDrawer() })),
          h.div.style({ display: "flex", alignItems: "center", gap: "12px", padding: "10px", borderRadius: "9px", background: DL.surface1, border: `1px solid ${DL.hairline}` }).children(
            h.svg.attrs({ viewBox: "0 0 88 88", role: "img", "aria-label": "1024x1024 SDF Squircle App Icon" }).style({ width: "64px", height: "64px", flexShrink: "0" }).children(
              h.path.attrs({ d: "M 44 6 C 72 6 82 16 82 44 C 82 72 72 82 44 82 C 16 82 6 72 6 44 C 6 16 16 6 44 6 Z", fill: "#16161b", stroke: DL.cyan, "stroke-width": "2" }),
              h.circle.attrs({ cx: "44", cy: "44", r: "16", fill: "rgba(34,211,238,0.18)", stroke: DL.ok, "stroke-width": "1.6" }),
              h.svgText.attrs({ x: "44", y: "48", "text-anchor": "middle", fill: "#f4f4f6", "font-size": "11" }).children("OA")
            ),
            h.div.style({ display: "flex", flexDirection: "column", gap: "4px", minWidth: "0" }).children(
              h.span.style({ fontWeight: "600", color: DL.inkPrimary, fontSize: "12px" }).children("1024×1024 SDF Icon"),
              ToneBadge(h, { label: `ino#${8941270 + model.sealGeneration} OK`, tone: "ok", mono: true }),
              PillButton(h, { label: "Re-verify seal", compact: true, mono: true, icon: "refresh", onClick: ArtifactSplitStageMsg.ReverifyToctouSeal() })
            )
          ),
          SectionEyebrow(h, "3-Tier Capability Sandbox"),
          ...(
            [
              { tier: "null-origin", label: "Null-Origin Sandbox", desc: "Opaque origin · zero IPC · lol-html CSP nonce only" },
              { tier: "desktop-ui", label: "Desktop UI", desc: "Window chrome + clipboard · no arbitrary fs/shell" },
              { tier: "full-local", label: "Full Local Access", desc: "Scoped workspace fs + signed local daemon socket" }
            ] as const
          ).map((item) =>
            h.button
              .key(item.tier)
              .attrs({ type: "button" })
              .on("click", ArtifactSplitStageMsg.SelectPermissionTier({ tier: item.tier }))
              .style({
                textAlign: "left",
                padding: "8px 10px",
                borderRadius: "8px",
                cursor: "pointer",
                background: model.permissionTier === item.tier ? DL.surface2 : DL.void,
                border: `1px solid ${model.permissionTier === item.tier ? DL.cyanBorder : DL.hairline}`
              })
              .children(
                h.div.style({ fontWeight: "600", fontSize: "12px", color: DL.inkPrimary }).children(item.label),
                h.div.style({ fontSize: "11px", color: DL.inkMuted }).children(item.desc)
              )
          ),
          PillButton(h, {
            label: model.secretFieldMounted ? "Remix Blocked ([data-share-edit])" : `Publish Remix (${activeVer.version})`,
            disabled: model.secretFieldMounted,
            tone: model.secretFieldMounted ? "alert" : "info",
            icon: model.secretFieldMounted ? "lock" : "globe",
            onClick: ArtifactSplitStageMsg.PackStandaloneBundle()
          }),
          PillButton(h, {
            label: model.bundlePacked ? "Signed .app Packed ✓" : "Pack Standalone .app",
            primary: true,
            icon: "box",
            onClick: ArtifactSplitStageMsg.PackStandaloneBundle()
          })
        )

const appendRevision = (model: ArtifactSplitStageModelType, summary: string, patchLine: string, note: string): Partial<ArtifactSplitStageModelType> => {
  const cur = model.versions[model.activeVersionIndex] ?? model.versions[model.versions.length - 1]!
  const nextNum = model.versions.length + 1
  const verLabel = `v${nextNum}`
  const nonce = NONCE_POOL[(nextNum - 1) % NONCE_POOL.length]!
  const nextVer: VersionEntry = { version: verLabel, summary, cspNonce: nonce, timestamp: "now", note, code: `${cur.code}\n${patchLine}` }
  const nextVersions = [...model.versions, nextVer]
  return {
    versions: nextVersions,
    compareVersionIndex: model.activeVersionIndex,
    activeVersionIndex: nextVersions.length - 1,
    improveDraft: "",
    chatTurns: [...model.chatTurns, { id: `turn-${model.chatTurns.length + 1}`, role: "agent", author: "Psionic Runner", timestamp: "now", body: `${verLabel}: ${summary} (CSP nonce ${nonce.slice(0, 8)}…)`, versionTag: verLabel }]
  }
}

export const ArtifactSplitStageRunner = Html.component({
  name: "ArtifactSplitStageRunner",
  props: ArtifactSplitStageProps,
  model: ArtifactSplitStageModel,
  message: ArtifactSplitStageMsg,
  restore: false
}).make({
  init: ($) => {
    const versions = buildVersionsForKind($.props.artifactKind)
    const activeIdx = Math.min(Math.max(0, $.props.activeVersionIndex), versions.length - 1)
    return {
      syncedKey: JSON.stringify($.props),
      artifactKind: $.props.artifactKind,
      stageTab: $.props.stageTab,
      splitPreset: $.props.splitPreset,
      diffLayout: "unified" as const,
      activeVersionIndex: activeIdx,
      compareVersionIndex: Math.max(0, activeIdx - 1),
      selectedTargetId: "hero-panel",
      showSelectionPopover: $.props.showSelectionPopover,
      improveDraft: "",
      chatDraft: "",
      slideIndex: 0,
      widgetConcurrency: 8,
      copiedRecently: false,
      runtimeErrorActive: $.props.runtimeErrorActive,
      secretFieldMounted: $.props.secretFieldMounted,
      secretDraft: "sk-oa-ephemeral-9921",
      packagerDrawerOpen: $.props.packagerDrawerOpen,
      permissionTier: "null-origin" as const,
      bundlePacked: false,
      sealGeneration: 1,
      versions: [...versions],
      chatTurns: [...INITIAL_TURNS]
    }
  },
  subscriptions: ({ model, props }) => {
    const nextKey = JSON.stringify(props)
    return [
      nextKey !== model.syncedKey &&
        Subscription.make("sync-artifact-stage-props", [nextKey], ([syncedKey]) =>
          Stream.make(ArtifactSplitStageMsg.SyncFromProps({ syncedKey, props }))
        )
    ]
  },
  update: {
    SyncFromProps: ($, { syncedKey, props }) => {
      const versions = buildVersionsForKind(props.artifactKind)
      const activeIdx = Math.min(Math.max(0, props.activeVersionIndex), versions.length - 1)
      return $.evolve({
        syncedKey,
        artifactKind: props.artifactKind,
        stageTab: props.stageTab,
        splitPreset: props.splitPreset,
        activeVersionIndex: activeIdx,
        compareVersionIndex: Math.max(0, activeIdx - 1),
        showSelectionPopover: props.showSelectionPopover,
        runtimeErrorActive: props.runtimeErrorActive,
        secretFieldMounted: props.secretFieldMounted,
        packagerDrawerOpen: props.packagerDrawerOpen,
        versions: [...versions]
      })
    },
    SelectArtifactKind: ($, { kind }) => {
      const versions = buildVersionsForKind(kind)
      return $.evolve({ artifactKind: kind, versions: [...versions], activeVersionIndex: 3, compareVersionIndex: 2, copiedRecently: false })
    },
    SetStageTab: ($, { tab }) => $.evolve({ stageTab: tab }),
    SetSplitPreset: ($, { preset }) => $.evolve({ splitPreset: preset }),
    SetDiffLayout: ($, { layout }) => $.evolve({ diffLayout: layout }),
    SelectVersion: ($, { index }) => $.evolve({ activeVersionIndex: index, compareVersionIndex: Math.max(0, index - 1) }),
    SelectCompareVersion: ($, { index }) => $.evolve({ compareVersionIndex: index }),
    SelectTarget: ($, { targetId }) => $.evolve({ selectedTargetId: targetId, showSelectionPopover: true }),
    ToggleSelectionPopover: ($) => $.evolve({ showSelectionPopover: !$.model.showSelectionPopover }),
    UpdateImproveDraft: ($, { value }) => $.evolve({ improveDraft: value }),
    ApplyImproveAction: ($, { preset }) => {
      const custom = $.model.improveDraft.trim() || "Refined selected region"
      const map = {
        "tighten-layout": ["Tightened grid density to 8px subgrid", `// [tighten-layout] #${$.model.selectedTargetId} gap=8px`, "8px compact rhythm applied"],
        "error-boundary": ["Wrapped stage in deterministic ErrorBoundary", `export const withBoundary = (fn: () => string) => { try { return fn() } catch { return "<fallback/>" } }`, "Null-safe boundary active"],
        "explain-math": ["Annotated prefix KV hit-ratio formula", `// HitRatio = pinnedPages / totalRadixPages (94.8% steady-state)`, "Formula inline-documented"],
        custom: [custom, `// [ask/improve] ${custom}`, custom]
      } as const
      const [summary, patch, note] = map[preset]
      return $.evolve(appendRevision($.model, summary, patch, note))
    },
    UpdateChatDraft: ($, { value }) => $.evolve({ chatDraft: value }),
    SubmitChatPrompt: ($) => {
      const prompt = $.model.chatDraft.trim()
      if (!prompt) return $.model
      const next = appendRevision($.model, prompt, `// [steered] ${prompt}`, prompt)
      return $.evolve({ ...next, chatDraft: "" })
    },
    StepSlide: ($, { delta }) => $.evolve({ slideIndex: $.model.slideIndex + delta }),
    StepConcurrency: ($, { delta }) => $.evolve({ widgetConcurrency: Math.min(64, Math.max(1, $.model.widgetConcurrency + delta)) }),
    CopyArtifactSource: ($) => $.evolve({ copiedRecently: true }),
    ToggleRuntimeError: ($) => $.evolve({ runtimeErrorActive: !$.model.runtimeErrorActive }),
    AutoFixRuntimeError: ($) =>
      $.evolve({
        runtimeErrorActive: false,
        ...appendRevision($.model, "Auto-fixed undefined metrics.kvLatencyMs TypeError", "// [auto-fix] Guarded metrics?.kvLatencyMs ?? 11.4", "Patched runtime TypeError via agent loop")
      }),
    ToggleSecretField: ($) => $.evolve({ secretFieldMounted: !$.model.secretFieldMounted }),
    UpdateSecretDraft: ($, { value }) => $.evolve({ secretDraft: value }),
    TogglePackagerDrawer: ($) => $.evolve({ packagerDrawerOpen: !$.model.packagerDrawerOpen }),
    SelectPermissionTier: ($, { tier }) => $.evolve({ permissionTier: tier, bundlePacked: false }),
    ReverifyToctouSeal: ($) => $.evolve({ sealGeneration: $.model.sealGeneration + 1 }),
    PackStandaloneBundle: ($) => $.evolve({ bundlePacked: true })
  },
  view: (h, model) => {
    const activeVer = model.versions[model.activeVersionIndex] ?? model.versions[model.versions.length - 1]!
    const compareVer = model.versions[model.compareVersionIndex] ?? model.versions[0]!
    const showChatRail = model.splitPreset !== "stage-only" && !model.packagerDrawerOpen
    const gridCols = !showChatRail
      ? "minmax(0, 1fr)"
      : model.splitPreset === "wide"
        ? "220px minmax(0, 1fr)"
        : "280px minmax(0, 1fr)"
    return CanvasShell(
      h,
      { testId: "artifact-split-stage-runner", minHeight: "740px" },
      h.header
        .style({ padding: "10px 14px", borderBottom: `1px solid ${DL.hairline}`, background: DL.surface0, display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" })
        .children(
          SegmentedGroup(h, {
            value: model.artifactKind,
            onSelect: (kind) => ArtifactSplitStageMsg.SelectArtifactKind({ kind }),
            items: [
              { value: "svg-dashboard", label: "SVG Dashboard", icon: "gauge" },
              { value: "mermaid-arch", label: "Mermaid Arch", icon: "git-fork" },
              { value: "slide-deck", label: "Slide Deck", icon: "layers" },
              { value: "ts-widget", label: "TS/HTML Widget", icon: "cpu" }
            ]
          }),
          SegmentedGroup(h, {
            value: model.splitPreset,
            onSelect: (preset) => ArtifactSplitStageMsg.SetSplitPreset({ preset }),
            items: [
              { value: "balanced", label: "Split", icon: "columns" },
              { value: "wide", label: "Wide Stage", icon: "panel-right" },
              { value: "stage-only", label: "Stage Only", icon: "maximize-2" }
            ]
          })
        ),
      h.div.style({ display: "grid", gridTemplateColumns: gridCols, flex: "1", minHeight: "0" }).children(
        showChatRail
          ? h.aside.style({ borderRight: `1px solid ${DL.hairline}`, background: DL.surface0, display: "flex", flexDirection: "column" }).children(
              h.div.style({ padding: "10px 12px", borderBottom: `1px solid ${DL.hairlineSubtle}` }).children(SectionEyebrow(h, "Conversation Stream", ToneBadge(h, { label: "lol-html WASM", tone: "cyan", mono: true }))),
              h.div.style({ flex: "1", padding: "10px 12px", display: "flex", flexDirection: "column", gap: "8px", overflowY: "auto" }).children(
                ...model.chatTurns.map((t) =>
                  h.div.key(t.id).style({ padding: "9px 10px", borderRadius: "8px", background: t.role === "security" ? DL.cyanBg : t.role === "agent" ? DL.surface1 : DL.void, border: `1px solid ${t.role === "security" ? DL.cyanBorder : DL.hairline}`, display: "flex", flexDirection: "column", gap: "4px" }).children(
                    h.div.style({ display: "flex", justifyContent: "space-between", alignItems: "center" }).children(
                      h.span.style({ fontWeight: "600", fontSize: "11.5px", color: DL.inkPrimary }).children(t.author),
                      t.versionTag ? ToneBadge(h, { label: t.versionTag, tone: "ok", mono: true }) : h.span.style({ fontFamily: DL.fontMono, fontSize: "10.5px", color: DL.inkMuted }).children(t.timestamp)
                    ),
                    h.div.style({ fontSize: "12px", color: DL.inkBody }).children(t.body)
                  )
                )
              ),
              h.div.style({ padding: "10px", borderTop: `1px solid ${DL.hairline}`, display: "flex", gap: "6px" }).children(
                h.input
                  .attrs({ type: "text", "aria-label": "Prompt artifact runner", placeholder: "Steer artifact → appends v+1…" })
                  .value(model.chatDraft)
                  .on("input", ({ value }) => ArtifactSplitStageMsg.UpdateChatDraft({ value }))
                  .style({ flex: "1", background: DL.surface1, color: DL.inkPrimary, border: `1px solid ${DL.hairline}`, borderRadius: "6px", padding: "5px 8px", fontSize: "12px" }),
                PillButton(h, { label: "Send", compact: true, primary: true, icon: "send", onClick: ArtifactSplitStageMsg.SubmitChatPrompt() })
              )
            )
          : null,
        h.div.style({ display: "flex", minWidth: "0", flex: "1" }).children(
          h.main.style({ flex: "1", minWidth: "0", display: "flex", flexDirection: "column" }).children(
            h.div.style({ padding: "9px 12px", borderBottom: `1px solid ${DL.hairline}`, background: DL.surface1, display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }).children(
              h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
                SegmentedGroup(h, {
                  value: model.stageTab,
                  onSelect: (tab) => ArtifactSplitStageMsg.SetStageTab({ tab }),
                  items: [
                    { value: "preview", label: "Preview", icon: "eye" },
                    { value: "code", label: "Code", icon: "code" },
                    { value: "diff", label: "Diff", icon: "git-diff" }
                  ]
                }),
                h.div.style({ display: "inline-flex", gap: "4px", flexWrap: "wrap" }).children(
                  ...model.versions.map((v, idx) =>
                    PillButton(h, { label: v.version, compact: true, mono: true, active: idx === model.activeVersionIndex, onClick: ArtifactSplitStageMsg.SelectVersion({ index: idx }) })
                  )
                )
              ),
              h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
                ToneBadge(h, { label: ARTIFACT_META[model.artifactKind].uri, mono: true }),
                PillButton(h, { label: model.copiedRecently ? "Copied" : "Copy", compact: true, icon: model.copiedRecently ? "check" : "copy", onClick: ArtifactSplitStageMsg.CopyArtifactSource() }),
                PillButton(h, { label: "Publish / Remix / Pack .app", compact: true, active: model.packagerDrawerOpen, tone: "cyan", icon: "box", onClick: ArtifactSplitStageMsg.TogglePackagerDrawer() })
              )
            ),
            h.div.style({ flex: "1", padding: "12px", display: "flex", flexDirection: "column", gap: "10px", overflowY: "auto" }).children(
              renderSelectionPopover(h, model),
              model.stageTab === "preview" ? renderLivePreview(h, model, activeVer) : renderCodeOrDiff(h, model, activeVer, compareVer)
            ),
            renderRuntimeAndSecretGuard(h, model)
          ),
          renderPackagerDrawer(h, model, activeVer)
        )
      )
    )
  }
})

export type ArtifactSplitStageStoryArgs = ArtifactSplitStageProps

export const makeArtifactSplitStageStoryTarget = (
  fixed?: Partial<ArtifactSplitStageStoryArgs>
): EffectStoryTarget<ArtifactSplitStageStoryArgs> => ({
  kind: "component",
  component: ArtifactSplitStageRunner,
  propsFromArgs: (args) => ({
    artifactKind: fixed?.artifactKind ?? args.artifactKind ?? "svg-dashboard",
    stageTab: fixed?.stageTab ?? args.stageTab ?? "preview",
    splitPreset: fixed?.splitPreset ?? args.splitPreset ?? "balanced",
    activeVersionIndex: fixed?.activeVersionIndex ?? args.activeVersionIndex ?? 3,
    showSelectionPopover: fixed?.showSelectionPopover ?? args.showSelectionPopover ?? true,
    runtimeErrorActive: fixed?.runtimeErrorActive ?? args.runtimeErrorActive ?? false,
    secretFieldMounted: fixed?.secretFieldMounted ?? args.secretFieldMounted ?? false,
    packagerDrawerOpen: fixed?.packagerDrawerOpen ?? args.packagerDrawerOpen ?? false
  })
})
