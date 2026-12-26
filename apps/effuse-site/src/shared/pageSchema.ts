import { Schema } from "effect"

export const DocHeadingSchema = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  level: Schema.Number
})
export type DocHeading = typeof DocHeadingSchema.Type

export const DocCategoryNameSchema = Schema.Literals([
  "Foundation",
  "HTTP",
  "Data",
  "Security",
  "Async",
  "AI & Ops"
])
export type DocCategoryName = typeof DocCategoryNameSchema.Type

export const DocCategoryFilterSchema = Schema.Literals([
  "all",
  "foundation",
  "http",
  "data",
  "security",
  "async",
  "ai_ops"
])
export type DocCategoryFilter = typeof DocCategoryFilterSchema.Type

export const EFFUSE_DOC_CATEGORIES: ReadonlyArray<DocCategoryName> = [
  "Foundation",
  "HTTP",
  "Data",
  "Security",
  "Async",
  "AI & Ops"
]

export const DOC_CATEGORY_PILLS: ReadonlyArray<{
  readonly id: DocCategoryFilter
  readonly label: string
  readonly category: DocCategoryName | null
}> = [
  { id: "all", label: "All", category: null },
  { id: "foundation", label: "Foundation", category: "Foundation" },
  { id: "http", label: "HTTP", category: "HTTP" },
  { id: "data", label: "Data", category: "Data" },
  { id: "security", label: "Security", category: "Security" },
  { id: "async", label: "Async", category: "Async" },
  { id: "ai_ops", label: "AI & Ops", category: "AI & Ops" }
]

export const DocGuideMetaSchema = Schema.Struct({
  slug: Schema.String,
  fileName: Schema.String,
  category: DocCategoryNameSchema,
  title: Schema.String,
  summary: Schema.String
})
export type DocGuideMeta = typeof DocGuideMetaSchema.Type

export const DocGuideEntrySchema = Schema.Struct({
  slug: Schema.String,
  fileName: Schema.String,
  category: DocCategoryNameSchema,
  title: Schema.String,
  summary: Schema.String,
  markdown: Schema.String,
  headings: Schema.Array(DocHeadingSchema)
})
export type DocGuideEntry = typeof DocGuideEntrySchema.Type

export const DocsIndexPayloadSchema = Schema.Struct({
  version: Schema.String,
  generatedAt: Schema.String,
  guides: Schema.Array(DocGuideEntrySchema)
})
export type DocsIndexPayload = typeof DocsIndexPayloadSchema.Type

export const SiteRouteKindSchema = Schema.Literals(["overview", "docs"])
export type SiteRouteKind = typeof SiteRouteKindSchema.Type

export const EffuseSitePagePropsSchema = Schema.Struct({
  route: SiteRouteKindSchema,
  activeGuideSlug: Schema.String,
  guides: Schema.Array(DocGuideMetaSchema),
  activeGuide: Schema.NullOr(DocGuideEntrySchema)
})
export type EffuseSitePageProps = typeof EffuseSitePagePropsSchema.Type

export const EffusePageEnvelopeSchema = Schema.Struct({
  component: Schema.String,
  props: EffuseSitePagePropsSchema,
  url: Schema.String,
  version: Schema.String
})
export type EffusePageEnvelope = typeof EffusePageEnvelopeSchema.Type

/**
 * Canonical 37 Effuse guide stems (`packages/effuse/docs/*.md`).
 * `documentation.md` resolves to canonical slug `"documentation"` (served at `/docs`).
 */
export const EFFUSE_GUIDE_STEMS: ReadonlyArray<string> = [
  "documentation",
  "lifecycle",
  "structure",
  "configuration",
  "services",
  "routing",
  "handlers",
  "middleware",
  "requests",
  "responses",
  "validation",
  "errors",
  "database",
  "models",
  "model-relationships",
  "migrations",
  "queries",
  "pagination",
  "factories",
  "authentication",
  "authorization",
  "rate-limiting",
  "queues",
  "workflows",
  "scheduling",
  "events",
  "broadcasting",
  "mail",
  "notifications",
  "storage",
  "cache",
  "localization",
  "ai",
  "tracing",
  "testing",
  "deployment",
  "upgrade"
]

export const DOC_SLUG_ALIASES: Readonly<Record<string, string>> = {
  index: "documentation",
  overview: "documentation",
  effuse: "documentation",
  "effuse-overview": "documentation",
  "effuse-documentation": "documentation"
}

export function matchesDocCategoryFilter(
  category: DocCategoryName,
  filter: DocCategoryFilter
): boolean {
  if (filter === "all") return true
  const pill = DOC_CATEGORY_PILLS.find((p) => p.id === filter)
  return pill?.category === category
}

export function normalizeGuideSlug(rawSlug: string): string {
  const clean = rawSlug.trim().replace(/^\/+|\/+$/g, "").replace(/\.md$/i, "").toLowerCase()
  if (clean === "") return "documentation"
  return DOC_SLUG_ALIASES[clean] ?? clean
}

export function parsePathnameToSiteRoute(pathname: string): {
  readonly route: SiteRouteKind
  readonly guideSlug: string
} {
  const clean = pathname.trim().replace(/\/+$/, "") || "/"
  if (clean === "/docs") {
    return { route: "docs", guideSlug: "documentation" }
  }
  if (clean.startsWith("/docs/")) {
    const rest = clean.slice("/docs/".length).split("/")[0] ?? "documentation"
    let decoded = rest
    try {
      decoded = decodeURIComponent(rest)
    } catch {
      // Preserve raw segment on malformed percent encoding
    }
    return { route: "docs", guideSlug: normalizeGuideSlug(decoded) }
  }
  return { route: "overview", guideSlug: "documentation" }
}
