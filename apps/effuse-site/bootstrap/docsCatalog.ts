import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { slugifyMarkdownHeading } from "../src/docs/markdownRenderer.ts"
import {
  normalizeGuideSlug,
  type DocCategoryName,
  type DocGuideEntry,
  type DocGuideMeta,
  type DocHeading,
  type DocsIndexPayload
} from "../src/shared/pageSchema.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const SITE_ROOT = path.resolve(__dirname, "..")
export const REPO_ROOT = path.resolve(SITE_ROOT, "..", "..")
export const EFFUSE_DOCS_DIR = path.join(REPO_ROOT, "packages", "effuse", "docs")

interface GuideOrderSpec {
  readonly fileName: string
  readonly category: DocCategoryName
}

const ORDERED_EFFUSE_GUIDES: ReadonlyArray<GuideOrderSpec> = [
  // 1. Foundation (5)
  { fileName: "documentation.md", category: "Foundation" },
  { fileName: "lifecycle.md", category: "Foundation" },
  { fileName: "structure.md", category: "Foundation" },
  { fileName: "configuration.md", category: "Foundation" },
  { fileName: "services.md", category: "Foundation" },
  // 2. HTTP (7)
  { fileName: "routing.md", category: "HTTP" },
  { fileName: "handlers.md", category: "HTTP" },
  { fileName: "middleware.md", category: "HTTP" },
  { fileName: "requests.md", category: "HTTP" },
  { fileName: "responses.md", category: "HTTP" },
  { fileName: "validation.md", category: "HTTP" },
  { fileName: "errors.md", category: "HTTP" },
  // 3. Data (7)
  { fileName: "database.md", category: "Data" },
  { fileName: "models.md", category: "Data" },
  { fileName: "model-relationships.md", category: "Data" },
  { fileName: "migrations.md", category: "Data" },
  { fileName: "queries.md", category: "Data" },
  { fileName: "pagination.md", category: "Data" },
  { fileName: "factories.md", category: "Data" },
  // 4. Security (3)
  { fileName: "authentication.md", category: "Security" },
  { fileName: "authorization.md", category: "Security" },
  { fileName: "rate-limiting.md", category: "Security" },
  // 5. Async (10)
  { fileName: "queues.md", category: "Async" },
  { fileName: "workflows.md", category: "Async" },
  { fileName: "scheduling.md", category: "Async" },
  { fileName: "events.md", category: "Async" },
  { fileName: "broadcasting.md", category: "Async" },
  { fileName: "mail.md", category: "Async" },
  { fileName: "notifications.md", category: "Async" },
  { fileName: "storage.md", category: "Async" },
  { fileName: "cache.md", category: "Async" },
  { fileName: "localization.md", category: "Async" },
  // 6. AI & Ops (5)
  { fileName: "ai.md", category: "AI & Ops" },
  { fileName: "tracing.md", category: "AI & Ops" },
  { fileName: "testing.md", category: "AI & Ops" },
  { fileName: "deployment.md", category: "AI & Ops" },
  { fileName: "upgrade.md", category: "AI & Ops" }
]

function cleanInlineFormatting(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
}

function parseGuideFile(
  fullPath: string,
  fileName: string,
  category: DocCategoryName
): DocGuideEntry {
  const markdown = fs.readFileSync(fullPath, "utf8")
  const lines = markdown.split(/\r?\n/)
  const seenAnchors = new Map<string, number>()
  const headings: Array<DocHeading> = []

  const defaultStem = fileName.replace(/\.md$/i, "").toLowerCase()
  let title = defaultStem
  let summary = ""
  let inFence = false
  let fenceChar = ""
  let fenceLen = 0

  for (const line of lines) {
    if (!inFence) {
      const openFence = /^(\s*)(`{3,}|~{3,})/.exec(line)
      if (openFence) {
        inFence = true
        fenceChar = openFence[2]![0]!
        fenceLen = openFence[2]!.length
        continue
      }
    } else {
      const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`)
      if (closeRe.test(line)) {
        inFence = false
      }
      continue
    }

    const hMatch = /^(#{1,4})\s+(.+?)(?:\s+#+\s*)?$/.exec(line)
    if (hMatch) {
      const level = hMatch[1]!.length
      const rawText = hMatch[2]!.trim()
      const id = slugifyMarkdownHeading(rawText, seenAnchors)
      const cleanedText = cleanInlineFormatting(rawText)
      if (level === 1 && title === defaultStem) {
        title = cleanedText
      }
      if (level >= 2 && level <= 3) {
        headings.push({ id, text: cleanedText, level })
      }
      continue
    }

    const trimmed = line.trim()
    if (
      summary.length === 0 &&
      trimmed.length > 0 &&
      !trimmed.startsWith("|") &&
      !trimmed.startsWith("-") &&
      !trimmed.startsWith("*") &&
      !trimmed.startsWith(">")
    ) {
      const plain = cleanInlineFormatting(trimmed)
      summary = plain.length > 140 ? `${plain.slice(0, 137)}…` : plain
    }
  }

  return {
    slug: defaultStem,
    fileName,
    category,
    title,
    summary,
    markdown,
    headings
  }
}

export interface LoadedDocsCatalog {
  readonly guides: ReadonlyArray<DocGuideEntry>
  readonly metas: ReadonlyArray<DocGuideMeta>
  readonly bySlug: ReadonlyMap<string, DocGuideEntry>
  readonly payload: DocsIndexPayload
}

let cachedCatalog: LoadedDocsCatalog | null = null

export function resetDocsCatalogCache(): void {
  cachedCatalog = null
}

export function loadDocsCatalog(): LoadedDocsCatalog {
  if (cachedCatalog !== null) {
    return cachedCatalog
  }

  const guides: Array<DocGuideEntry> = []
  const seen = new Set<string>()

  for (const spec of ORDERED_EFFUSE_GUIDES) {
    const full = path.join(EFFUSE_DOCS_DIR, spec.fileName)
    if (fs.existsSync(full)) {
      seen.add(spec.fileName)
      guides.push(parseGuideFile(full, spec.fileName, spec.category))
    }
  }

  if (fs.existsSync(EFFUSE_DOCS_DIR)) {
    const extras = fs
      .readdirSync(EFFUSE_DOCS_DIR)
      .filter((f) => f.endsWith(".md") && !seen.has(f))
      .sort()
    for (const f of extras) {
      guides.push(parseGuideFile(path.join(EFFUSE_DOCS_DIR, f), f, "AI & Ops"))
    }
  }

  const metas: Array<DocGuideMeta> = guides.map((g) => ({
    slug: g.slug,
    fileName: g.fileName,
    category: g.category,
    title: g.title,
    summary: g.summary
  }))

  const bySlug = new Map<string, DocGuideEntry>()
  for (const g of guides) {
    bySlug.set(g.slug, g)
  }

  const payload: DocsIndexPayload = {
    version: "0.1.0",
    generatedAt: "2026-12-26T00:00:00.000Z",
    guides
  }

  cachedCatalog = { guides, metas, bySlug, payload }
  return cachedCatalog
}

export function findGuideByRawSlug(rawSlug: string): DocGuideEntry | undefined {
  const catalog = loadDocsCatalog()
  const normalized = normalizeGuideSlug(rawSlug)
  return catalog.bySlug.get(normalized)
}
