import { Schema } from "effect"

export const DocHeadingSchema = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  level: Schema.Number
})
export type DocHeading = typeof DocHeadingSchema.Type

export const DocSourcePackageSchema = Schema.Literals([
  "@openagentsinc/coalesce",
  "@openagentsinc/effuse",
  "@openagentsinc/ui"
])
export type DocSourcePackage = typeof DocSourcePackageSchema.Type

export const DocLayerFilterSchema = Schema.Literals([
  "all",
  "coalesce",
  "effuse",
  "ui"
])
export type DocLayerFilter = typeof DocLayerFilterSchema.Type

export const DocGuideMetaSchema = Schema.Struct({
  slug: Schema.String,
  fileName: Schema.String,
  sourcePackage: DocSourcePackageSchema,
  category: Schema.String,
  title: Schema.String,
  summary: Schema.String
})
export type DocGuideMeta = typeof DocGuideMetaSchema.Type

export const DocGuideEntrySchema = Schema.Struct({
  slug: Schema.String,
  fileName: Schema.String,
  sourcePackage: DocSourcePackageSchema,
  category: Schema.String,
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

export const CoalesceSitePagePropsSchema = Schema.Struct({
  route: SiteRouteKindSchema,
  activeGuideSlug: Schema.String,
  guides: Schema.Array(DocGuideMetaSchema),
  activeGuide: Schema.NullOr(DocGuideEntrySchema)
})
export type CoalesceSitePageProps = typeof CoalesceSitePagePropsSchema.Type

export const CoalescePageEnvelopeSchema = Schema.Struct({
  component: Schema.String,
  props: CoalesceSitePagePropsSchema,
  url: Schema.String,
  version: Schema.String
})
export type CoalescePageEnvelope = typeof CoalescePageEnvelopeSchema.Type

export const DOC_CATEGORIES: ReadonlyArray<string> = [
  "Coalesce Layer",
  "Effuse Foundation",
  "HTTP & Frontend",
  "Database & Models",
  "Security",
  "Async & Platform",
  "AI & Operations",
  "UI & GPU"
]

/**
 * Canonical 36 non-overview Effuse guide stems (`packages/effuse/docs/*.md`).
 * Any Coalesce guide sharing a filename stem with one of these automatically
 * resolves to `coalesce-<stem>` so every guide across all 3 suites has a
 * deterministic, collision-free `/docs/<slug>` URL.
 */
export const EFFUSE_NON_OVERVIEW_STEMS: ReadonlySet<string> = new Set([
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
])

export const DOC_SLUG_ALIASES: Readonly<Record<string, string>> = {
  "effuse-overview": "effuse",
  "effuse-documentation": "effuse",
  "effuse-docs": "effuse",
  themes: "ui-themes",
  components: "ui-components",
  "gpu-canvas": "ui-gpu-canvas",
  "pure-gpu-3d": "ui-pure-gpu-3d",
  "ui-docs": "ui-documentation",
  "ui-overview": "ui-documentation"
}

export const PRERENDERED_DOC_ALIAS_SLUGS: ReadonlyArray<{
  readonly aliasSlug: string
  readonly canonicalSlug: string
}> = [
  { aliasSlug: "effuse-overview", canonicalSlug: "effuse" },
  { aliasSlug: "effuse-documentation", canonicalSlug: "effuse" }
]

export function resolvePackageDocSlug(
  sourcePackage: DocSourcePackage,
  rawStem: string
): string {
  const stem = rawStem.trim().replace(/\.md$/i, "").toLowerCase()
  if (sourcePackage === "@openagentsinc/ui") {
    return `ui-${stem}`
  }
  if (stem === "documentation") {
    return sourcePackage === "@openagentsinc/effuse" ? "effuse" : "documentation"
  }
  if (
    sourcePackage === "@openagentsinc/coalesce" &&
    EFFUSE_NON_OVERVIEW_STEMS.has(stem)
  ) {
    return `coalesce-${stem}`
  }
  return stem
}

export function matchesDocLayerFilter(
  sourcePackage: DocSourcePackage,
  filter: DocLayerFilter
): boolean {
  if (filter === "all") return true
  if (filter === "coalesce") return sourcePackage === "@openagentsinc/coalesce"
  if (filter === "effuse") return sourcePackage === "@openagentsinc/effuse"
  return sourcePackage === "@openagentsinc/ui"
}

export function normalizeGuideSlug(rawSlug: string): string {
  const clean = rawSlug.trim().replace(/^\/+|\/+$/g, "").replace(/\.md$/i, "").toLowerCase()
  if (clean === "" || clean === "index") return "documentation"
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
      // Keep raw segment on malformed percent encoding
    }
    return { route: "docs", guideSlug: normalizeGuideSlug(decoded) }
  }
  return { route: "overview", guideSlug: "documentation" }
}
