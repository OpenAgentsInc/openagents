// Darklit v2 live pricing comparison page for OpenAgents Discount Inference Gateway (`/markets`, #14709 GW-05).
import { Effect, Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  computeModelDiscountPercent,
  GATEWAY_BASE_URL,
  GATEWAY_MODEL_CATALOG,
  type GatewayCatalogModel
} from "@openagentsinc/shared/gateway.ts"
import {
  Advanced,
  Button,
  InlinePair,
  InspectorCard,
  RingGlyph,
  SegmentedControl
} from "@openagentsinc/ui"
import { LandingFooter, LandingHeader } from "@openagentsinc/ui/showcase"
import landerContent from "../content/lander.json" with { type: "json" }

const MarketFilterSchema = Schema.Literals(["all", "zdr", "reasoning"])
type MarketFilter = typeof MarketFilterSchema.Type

const MarketRowSchema = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  label: Schema.String,
  providerName: Schema.String,
  inputUsdPerMillion: Schema.String,
  outputUsdPerMillion: Schema.String,
  listInputUsdPerMillion: Schema.String,
  listOutputUsdPerMillion: Schema.String,
  discountPercent: Schema.String,
  zdr: Schema.Boolean,
  reasoning: Schema.Boolean,
  quantizations: Schema.Array(Schema.String),
  merkleRoot: Schema.NullOr(Schema.String),
  endpoint: Schema.String
})
type MarketRow = typeof MarketRowSchema.Type

const formatCompactPerMillion = (micros: number): string => {
  const usd = micros / 1_000_000
  return `$${usd < 1 ? usd.toFixed(2) : usd.toFixed(2)}`
}

const formatWirePrice = (raw: unknown, fallback: string): string => {
  if (typeof raw !== "string") return fallback
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return `$${n.toFixed(2)}`
}

const toSlug = (id: string): string =>
  id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")

const catalogModelToRow = (m: GatewayCatalogModel): MarketRow => ({
  id: m.id,
  slug: toSlug(m.id),
  label: m.label,
  providerName: m.providerName,
  inputUsdPerMillion: formatCompactPerMillion(m.inputPerMillionMicros),
  outputUsdPerMillion: formatCompactPerMillion(m.outputPerMillionMicros),
  listInputUsdPerMillion: formatCompactPerMillion(m.referenceInputPerMillionMicros),
  listOutputUsdPerMillion: formatCompactPerMillion(m.referenceOutputPerMillionMicros),
  discountPercent: `${Math.round(computeModelDiscountPercent(m))}%`,
  zdr: m.zdr,
  reasoning: m.supportsReasoning,
  quantizations: [...m.verifiedQuantizations],
  merkleRoot: m.modelMerkleRoot,
  endpoint: m.endpoint
})

const INITIAL_MARKET_ROWS: ReadonlyArray<MarketRow> = GATEWAY_MODEL_CATALOG.map(catalogModelToRow)

const MarketsPageModel = Schema.Struct({
  filter: MarketFilterSchema,
  rows: Schema.Array(MarketRowSchema),
  pricingVersion: Schema.NullOr(Schema.String),
  liveSynced: Schema.Boolean,
  selectedId: Schema.NullOr(Schema.String),
  advancedOpen: Schema.Boolean
})
type MarketsPageModel = typeof MarketsPageModel.Type

const MarketsPageMessage = UiSchema.TaggedEnum({
  SetFilter: { filter: MarketFilterSchema },
  SelectModel: { id: Schema.NullOr(Schema.String) },
  ToggleAdvanced: {},
  LiveCatalogLoaded: {
    rows: Schema.Array(MarketRowSchema),
    pricingVersion: Schema.NullOr(Schema.String)
  }
})
type MarketsPageMessage = typeof MarketsPageMessage.Type

const parseLiveCatalog = (
  payload: unknown
): { readonly rows: ReadonlyArray<MarketRow>; readonly pricingVersion: string | null } | null => {
  if (typeof payload !== "object" || payload === null) return null
  const rec = payload as Record<string, unknown>
  const rawData = Array.isArray(rec["data"]) ? rec["data"] : null
  if (!rawData || rawData.length === 0) return null
  const pricingVersion =
    typeof rec["pricing_version"] === "string" ? rec["pricing_version"] : null
  const rows: Array<MarketRow> = []
  for (const item of rawData) {
    if (typeof item !== "object" || item === null) continue
    const m = item as Record<string, unknown>
    const id = typeof m["id"] === "string" ? m["id"] : ""
    if (!id) continue
    const pricing = (m["pricing"] ?? {}) as Record<string, unknown>
    const refPricing = (m["reference_pricing"] ?? {}) as Record<string, unknown>
    const caps = (m["capabilities"] ?? {}) as Record<string, unknown>
    const discRaw = Number(m["discount_percent"] ?? 0)
    const quants = Array.isArray(m["verified_quantizations"])
      ? m["verified_quantizations"].filter((q): q is string => typeof q === "string")
      : []
    rows.push({
      id,
      slug: toSlug(id),
      label: typeof m["label"] === "string" ? m["label"] : id,
      providerName: typeof m["provider_name"] === "string" ? m["provider_name"] : "—",
      inputUsdPerMillion: formatWirePrice(pricing["input_per_million"], "$0.00"),
      outputUsdPerMillion: formatWirePrice(pricing["output_per_million"], "$0.00"),
      listInputUsdPerMillion: formatWirePrice(refPricing["input_per_million"], "$0.00"),
      listOutputUsdPerMillion: formatWirePrice(refPricing["output_per_million"], "$0.00"),
      discountPercent: Number.isFinite(discRaw) ? `${Math.round(discRaw)}%` : "0%",
      zdr: m["zero_data_retention"] === true || caps["zdr"] === true,
      reasoning: caps["reasoning"] === true,
      quantizations: quants,
      merkleRoot: typeof m["model_merkle_root"] === "string" ? m["model_merkle_root"] : null,
      endpoint: typeof m["endpoint"] === "string" ? m["endpoint"] : "/api/v1/chat/completions"
    })
  }
  return rows.length > 0 ? { rows, pricingVersion } : null
}

const fetchLiveMarketCatalog = () =>
  Effect.tryPromise({
    try: async (signal) => {
      if (typeof fetch !== "function") return null
      const res = await fetch("/api/v1/models", {
        headers: { accept: "application/json" },
        signal
      })
      if (!res.ok) return null
      const body: unknown = await res.json()
      return parseLiveCatalog(body)
    },
    catch: () => null
  }).pipe(Effect.orElseSucceed(() => null))

const META_LINKS = [
  { key: "catalog", label: "Catalog", href: "/api/v1/models", native: true },
  { key: "openapi", label: "OpenAPI", href: "/api/v1/openapi.json", native: true },
  { key: "claude-code", label: "Guide", href: "/docs/integrations/claude-code.md", native: true }
] as const

export const MarketsPage = Html.component({
  name: "MarketsPage",
  props: Schema.Struct({}),
  model: MarketsPageModel,
  message: MarketsPageMessage
}).make({
  init: () => ({
    filter: "all" as const,
    rows: INITIAL_MARKET_ROWS,
    pricingVersion: null,
    liveSynced: false,
    selectedId: null,
    advancedOpen: false
  }),
  subscriptions: ({ model }) => {
    if (typeof window === "undefined" || model.liveSynced) return []
    return [
      Subscription.make(
        "markets-page/live-catalog",
        Stream.fromEffect(fetchLiveMarketCatalog()).pipe(
          Stream.map((parsed) =>
            MarketsPageMessage.LiveCatalogLoaded({
              rows: parsed !== null ? parsed.rows : model.rows,
              pricingVersion: parsed !== null ? parsed.pricingVersion : model.pricingVersion
            })
          )
        )
      )
    ]
  },
  update: {
    SetFilter: ($, { filter }) => $.evolve({ filter, selectedId: null, advancedOpen: false }),
    SelectModel: ($, { id }) =>
      $.evolve({
        selectedId: $.model.selectedId === id ? null : id,
        advancedOpen: false
      }),
    ToggleAdvanced: ($) => $.evolve({ advancedOpen: !$.model.advancedOpen }),
    LiveCatalogLoaded: ($, { rows, pricingVersion }) =>
      $.evolve({ rows, pricingVersion, liveSynced: true })
  },
  view: (h, model) => {
    const visibleRows = model.rows.filter((r) => {
      if (model.filter === "zdr") return r.zdr
      if (model.filter === "reasoning") return r.reasoning
      return true
    })
    const selected =
      model.selectedId !== null
        ? model.rows.find((r) => r.id === model.selectedId) ?? null
        : null

    return h.div
      .class("oa-landing-page")
      .attrs({ "data-standalone": "true", "data-testid": "markets-page" })
      .children(
        LandingHeader(h, {
          brandName: landerContent.brandName,
          navLinks: landerContent.navLinks,
          navAriaLabel: landerContent.navAriaLabel,
          loginLabel: landerContent.loginLabel,
          loginHref: landerContent.loginHref,
          currentPath: "/markets"
        }),
        h.main.class("oa-dl-main").children(
          h.div.class("oa-landing-container").children(
            h.section.class("oa-dl-hero").children(
              h.h1.class("oa-dl-title").children("Markets"),
              h.nav
                .class("oa-dl-meta-row")
                .attrs({ "aria-label": "Links" })
                .children(
                  ...META_LINKS.map((link) =>
                    h.a
                      .key(link.key)
                      .class("oa-dl-meta-link")
                      .attrs({
                        href: link.href,
                        "data-native-nav": link.native ? "true" : undefined,
                        "data-testid": `markets-link-${link.key}`
                      })
                      .children(link.label)
                  )
                ),
              h.div.class("mt-6 flex flex-wrap items-center justify-between gap-4").children(
                SegmentedControl(h, {
                  key: "markets-filter",
                  value: model.filter,
                  ariaLabel: "Filter",
                  size: "sm",
                  pill: true,
                  testId: "markets-filter",
                  options: [
                    { value: "all", label: "All" },
                    { value: "zdr", label: "Confidential" },
                    { value: "reasoning", label: "Reasoning" }
                  ],
                  onChange: (value) =>
                    MarketsPageMessage.SetFilter({ filter: value as MarketFilter })
                }),
                InlinePair(h, {
                  primary: `${visibleRows.length} models`,
                  muted: "per 1M"
                })
              )
            ),
            selected !== null
              ? h.section
                  .class("mb-6 max-w-[640px]")
                  .attrs({ "data-testid": "markets-inspector" })
                  .children(
                    InspectorCard(h, {
                      name: selected.label,
                      ring: {
                        state: "semantic",
                        tone: selected.zdr ? "ok" : "info",
                        size: 14,
                        decorative: true
                      },
                      bullets: [
                        `In ${selected.inputUsdPerMillion}`,
                        `Out ${selected.outputUsdPerMillion}`,
                        `-${selected.discountPercent}`,
                        selected.zdr ? "ZDR" : "Std"
                      ],
                      summary: `List ${selected.listInputUsdPerMillion} / ${selected.listOutputUsdPerMillion}`,
                      action: {
                        label: "Close",
                        onPress: MarketsPageMessage.SelectModel({ id: null })
                      }
                    }),
                    h.div.class("mt-3").children(
                      Advanced(h, {
                        open: model.advancedOpen,
                        label: "Advanced",
                        onOpenChange: () => MarketsPageMessage.ToggleAdvanced(),
                        children: [
                          h.div.class("flex flex-col gap-2 pt-2").children(
                            InlinePair(h, { primary: "ID", muted: selected.id }),
                            InlinePair(h, { primary: "URL", muted: GATEWAY_BASE_URL }),
                            InlinePair(h, {
                              primary: "Quant",
                              muted:
                                selected.quantizations.length > 0
                                  ? selected.quantizations.join(", ")
                                  : "—"
                            }),
                            selected.merkleRoot !== null
                              ? InlinePair(h, {
                                  primary: "Merkle",
                                  muted: selected.merkleRoot
                                })
                              : null,
                            model.pricingVersion !== null
                              ? InlinePair(h, {
                                  primary: "Hash",
                                  muted: model.pricingVersion.slice(0, 18)
                                })
                              : null
                          )
                        ]
                      })
                    )
                  )
              : null,
            h.div.class("oa-models-list").children(
              ...visibleRows.map((row) =>
                Button(h, {
                  key: row.id,
                  variant: "ghost",
                  className:
                    "oa-models-row !flex !items-center !justify-between !gap-6 w-full !text-left !h-auto !py-5 !px-0 !rounded-none",
                  attrs: {
                    "data-testid": `markets-row-${row.slug}`,
                    "aria-pressed": model.selectedId === row.id ? "true" : "false"
                  },
                  onClick: MarketsPageMessage.SelectModel({ id: row.id }),
                  children: [
                    h.div.class("oa-models-row-lead min-w-0 flex-1").children(
                      h.div.class("oa-models-row-head flex items-center gap-2.5").children(
                        RingGlyph(h, {
                          state: "semantic",
                          tone: row.zdr ? "ok" : "info",
                          size: 10,
                          decorative: true
                        }),
                        h.h2.class("oa-models-row-name").children(row.label),
                        h.span.class("oa-models-row-cat").children(row.providerName)
                      )
                    ),
                    h.div.class("oa-models-row-meta shrink-0").children(
                      h.dl.class("grid grid-cols-4 gap-6 tabular-nums min-w-[300px]").children(
                        h.div.key("input").class("oa-models-stat").children(
                          h.dt.class("oa-models-stat-label").children("In"),
                          h.dd.class("oa-models-stat-value").children(row.inputUsdPerMillion)
                        ),
                        h.div.key("output").class("oa-models-stat").children(
                          h.dt.class("oa-models-stat-label").children("Out"),
                          h.dd.class("oa-models-stat-value").children(row.outputUsdPerMillion)
                        ),
                        h.div.key("list").class("oa-models-stat").children(
                          h.dt.class("oa-models-stat-label").children("List"),
                          h.dd.class("oa-models-stat-value").children(row.listInputUsdPerMillion)
                        ),
                        h.div.key("savings").class("oa-models-stat").children(
                          h.dt.class("oa-models-stat-label").children("Save"),
                          h.dd.class("oa-models-stat-value").children(row.discountPercent)
                        )
                      )
                    )
                  ]
                })
              )
            )
          )
        ),
        LandingFooter(h, {
          brandName: landerContent.brandName,
          footerMission: landerContent.footerMission,
          footerBottomNote: landerContent.footerBottomNote,
          footerColumns: landerContent.footerColumns,
          footerCopy: landerContent.footerCopy,
          footerLinks: landerContent.footerLinks,
          footerAriaLabel: landerContent.footerAriaLabel,
          currentPath: "/markets"
        })
      )
  }
})
