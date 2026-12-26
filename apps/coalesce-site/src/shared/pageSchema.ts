import { Schema } from "effect"

export const DocHeadingSchema = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  level: Schema.Number
})
export type DocHeading = typeof DocHeadingSchema.Type

export const DocSourcePackageSchema = Schema.Literals([
  "@openagentsinc/coalesce",
  "@openagentsinc/ui"
])
export type DocSourcePackage = typeof DocSourcePackageSchema.Type

export const DocLayerFilterSchema = Schema.Literals([
  "all",
  "coalesce",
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
  "UI & GPU"
]

export const DOC_SLUG_ALIASES: Readonly<Record<string, string>> = {
  "coalesce-upgrade": "upgrade",
  themes: "ui-themes",
  components: "ui-components",
  "gpu-canvas": "ui-gpu-canvas",
  "pure-gpu-3d": "ui-pure-gpu-3d",
  "ui-docs": "ui-documentation",
  "ui-overview": "ui-documentation"
}

export function resolvePackageDocSlug(
  sourcePackage: DocSourcePackage,
  rawStem: string
): string {
  const stem = rawStem.trim().replace(/\.md$/i, "").toLowerCase()
  if (sourcePackage === "@openagentsinc/ui") {
    return `ui-${stem}`
  }
  return stem
}

export function matchesDocLayerFilter(
  sourcePackage: DocSourcePackage,
  filter: DocLayerFilter
): boolean {
  if (filter === "all") return true
  if (filter === "coalesce") return sourcePackage === "@openagentsinc/coalesce"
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
