import docsDatesData from "../generated/docs/docs-dates.json" with { type: "json" }
import {
  renderActionBusCatalogMarkdown,
  renderApiEndpointGroupsMarkdown,
  renderCliOverviewMarkdown,
  renderMcpToolCatalogMarkdown,
  renderMeshModelsTableMarkdown,
  renderOaDesktopCliMarkdown,
  renderOaMcpCliMarkdown,
  renderOaProCliMarkdown,
  renderOpenAgentsCliMarkdown
} from "./generatedDocsData.ts"

export interface DocsNavItem {
  readonly label: string
  readonly path: string
}

export interface DocsNavGroup {
  readonly title: string
  readonly items: ReadonlyArray<DocsNavItem>
}

export interface DocsPageEntry {
  readonly path: string
  readonly mdPath: string
  readonly title: string
  readonly navLabel: string
  readonly group: string
  readonly order: number
  readonly description: string
  readonly schemaType: "WebPage" | "TechArticle" | "WebAPI" | "Offer"
  readonly keywords: ReadonlyArray<string>
  readonly layout: "docs"
  readonly sourceFile: string
  readonly lastUpdated: string
  readonly bodyMarkdown: (origin: string, apiVersion: string, docsOrigin: string) => string
}

const DOCS_DATES = docsDatesData as {
  readonly defaultDate: string
  readonly files: Readonly<Record<string, string>>
}

const RAW_DOC_MODULES = import.meta.glob("../../content/docs/**/*.md", {
  query: "?raw",
  import: "default",
  eager: true
}) as Record<string, string>

interface ParsedDocFrontmatter {
  readonly path: string
  readonly mdPath: string
  readonly title: string
  readonly navLabel: string
  readonly group: string
  readonly order: number
  readonly description: string
  readonly schemaType: "WebPage" | "TechArticle" | "WebAPI" | "Offer"
  readonly keywords: ReadonlyArray<string>
}

const VALID_SCHEMA_TYPES = new Set(["WebPage", "TechArticle", "WebAPI", "Offer"])

const parseDocMarkdown = (
  moduleKey: string,
  raw: string
): { readonly meta: ParsedDocFrontmatter; readonly body: string } => {
  const normalized = raw.replace(/\r\n/g, "\n")
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(normalized)
  if (!match) {
    throw new Error(`Docs Markdown file missing YAML frontmatter: ${moduleKey}`)
  }
  const fields: Record<string, string> = {}
  for (const line of match[1]!.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const colon = trimmed.indexOf(":")
    if (colon <= 0) continue
    const key = trimmed.slice(0, colon).trim()
    let val = trimmed.slice(colon + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1)
    }
    fields[key] = val
  }

  const req = (k: string): string => {
    const v = fields[k]
    if (!v) throw new Error(`Docs frontmatter missing required field "${k}" in ${moduleKey}`)
    return v
  }

  const schemaType = req("schemaType")
  if (!VALID_SCHEMA_TYPES.has(schemaType)) {
    throw new Error(`Invalid schemaType "${schemaType}" in ${moduleKey}`)
  }

  const orderNum = Number(fields["order"] ?? "100")
  if (!Number.isFinite(orderNum)) {
    throw new Error(`Invalid numeric order "${fields["order"]}" in ${moduleKey}`)
  }

  const keywords = (fields["keywords"] ?? "")
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean)

  return {
    meta: {
      path: req("path"),
      mdPath: req("mdPath"),
      title: req("title"),
      navLabel: req("navLabel"),
      group: req("group"),
      order: orderNum,
      description: req("description"),
      schemaType: schemaType as DocsPageEntry["schemaType"],
      keywords
    },
    body: match[2]!.trim()
  }
}

const interpolateDocTemplate = (
  template: string,
  origin: string,
  apiVersion: string,
  docsOrigin: string
): string => {
  // Strip `@effect/doctest` info-string markers from rendered public Markdown so
  // copied snippets stay clean standard Markdown fences (` ```ts `).
  const cleaned = template.replace(/```ts\s+import\.meta\.vitest[^\n]*/g, "```ts")
  return cleaned
    .replaceAll("{{origin}}", origin)
    .replaceAll("{{apiVersion}}", apiVersion)
    .replaceAll("{{docsOrigin}}", docsOrigin)
    .replaceAll("{{generated:models_table}}", renderMeshModelsTableMarkdown())
    .replaceAll("{{generated:api_groups}}", renderApiEndpointGroupsMarkdown(origin))
    .replaceAll("{{generated:mcp_tools}}", renderMcpToolCatalogMarkdown())
    .replaceAll("{{generated:cli_overview}}", renderCliOverviewMarkdown(origin))
    .replaceAll("{{generated:cli_openagents}}", renderOpenAgentsCliMarkdown(origin))
    .replaceAll("{{generated:cli_oa_desktop}}", renderOaDesktopCliMarkdown(origin))
    .replaceAll("{{generated:cli_oa_pro}}", renderOaProCliMarkdown(origin))
    .replaceAll("{{generated:cli_oa_mcp}}", renderOaMcpCliMarkdown(origin))
    .replaceAll("{{generated:action_bus}}", renderActionBusCatalogMarkdown(origin))
}

export const DOCS_PAGES: ReadonlyArray<DocsPageEntry> = Object.entries(RAW_DOC_MODULES)
  .map(([moduleKey, raw]): DocsPageEntry => {
    const { meta, body } = parseDocMarkdown(moduleKey, raw)
    const sourceFile = `apps/web/${moduleKey.replace(/^\.\.\/\.\.\//, "")}`
    const lastUpdated = DOCS_DATES.files[sourceFile] ?? DOCS_DATES.defaultDate
    return {
      path: meta.path,
      mdPath: meta.mdPath,
      title: meta.title,
      navLabel: meta.navLabel,
      group: meta.group,
      order: meta.order,
      description: meta.description,
      schemaType: meta.schemaType,
      keywords: meta.keywords,
      layout: "docs",
      sourceFile,
      lastUpdated,
      bodyMarkdown: (origin, apiVersion, docsOrigin) =>
        interpolateDocTemplate(body, origin, apiVersion, docsOrigin)
    }
  })
  .sort((a, b) => (a.order === b.order ? a.path.localeCompare(b.path) : a.order - b.order))

export const DOCS_NAV_GROUPS: ReadonlyArray<DocsNavGroup> = (() => {
  const byGroup = new Map<string, Array<DocsNavItem>>()
  for (const page of DOCS_PAGES) {
    const items = byGroup.get(page.group) ?? []
    items.push({ label: page.navLabel, path: page.path })
    byGroup.set(page.group, items)
  }
  return Array.from(byGroup.entries()).map(([title, items]) => ({ title, items }))
})()
