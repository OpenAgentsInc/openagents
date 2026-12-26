import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { slugifyMarkdownHeading } from "../src/docs/markdownRenderer.ts"
import {
  normalizeGuideSlug,
  type DocGuideEntry,
  type DocGuideMeta,
  type DocHeading,
  type DocSourcePackage,
  type DocsIndexPayload
} from "../src/shared/pageSchema.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const SITE_ROOT = path.resolve(__dirname, "..")
export const REPO_ROOT = path.resolve(SITE_ROOT, "..", "..")
export const COALESCE_DOCS_DIR = path.join(REPO_ROOT, "packages", "coalesce", "docs")
export const UI_DOCS_DIR = path.join(REPO_ROOT, "packages", "ui", "docs")

interface GuideOrderSpec {
  readonly fileName: string
  readonly category: string
}

const ORDERED_COALESCE_GUIDES: ReadonlyArray<GuideOrderSpec> = [
  // 1. Foundation
  { fileName: "documentation.md", category: "Foundation" },
  { fileName: "lifecycle.md", category: "Foundation" },
  { fileName: "structure.md", category: "Foundation" },
  { fileName: "configuration.md", category: "Foundation" },
  { fileName: "services.md", category: "Foundation" },
  // 2. HTTP & Frontend
  { fileName: "routing.md", category: "HTTP & Frontend" },
  { fileName: "handlers.md", category: "HTTP & Frontend" },
  { fileName: "middleware.md", category: "HTTP & Frontend" },
  { fileName: "requests.md", category: "HTTP & Frontend" },
  { fileName: "responses.md", category: "HTTP & Frontend" },
  { fileName: "validation.md", category: "HTTP & Frontend" },
  { fileName: "errors.md", category: "HTTP & Frontend" },
  // 3. Database & Models
  { fileName: "database.md", category: "Database & Models" },
  { fileName: "models.md", category: "Database & Models" },
  { fileName: "model-relationships.md", category: "Database & Models" },
  { fileName: "migrations.md", category: "Database & Models" },
  { fileName: "queries.md", category: "Database & Models" },
  { fileName: "pagination.md", category: "Database & Models" },
  { fileName: "factories.md", category: "Database & Models" },
  // 4. Security
  { fileName: "authentication.md", category: "Security" },
  { fileName: "authorization.md", category: "Security" },
  { fileName: "rate-limiting.md", category: "Security" },
  // 5. Async & Platform
  { fileName: "queues.md", category: "Async & Platform" },
  { fileName: "workflows.md", category: "Async & Platform" },
  { fileName: "scheduling.md", category: "Async & Platform" },
  { fileName: "events.md", category: "Async & Platform" },
  { fileName: "broadcasting.md", category: "Async & Platform" },
  { fileName: "mail.md", category: "Async & Platform" },
  { fileName: "notifications.md", category: "Async & Platform" },
  { fileName: "storage.md", category: "Async & Platform" },
  { fileName: "cache.md", category: "Async & Platform" },
  { fileName: "localization.md", category: "Async & Platform" },
  // 6. AI, GPU & Operations
  { fileName: "psionic-ai.md", category: "AI, GPU & Operations" },
  { fileName: "gpu-and-3d.md", category: "AI, GPU & Operations" },
  { fileName: "native-bridge.md", category: "AI, GPU & Operations" },
  { fileName: "tracing.md", category: "AI, GPU & Operations" },
  { fileName: "testing.md", category: "AI, GPU & Operations" },
  { fileName: "deployment.md", category: "AI, GPU & Operations" },
  { fileName: "upgrade.md", category: "AI, GPU & Operations" }
]

const ORDERED_UI_GUIDES: ReadonlyArray<GuideOrderSpec> = [
  { fileName: "documentation.md", category: "UI & GPU Surfaces" },
  { fileName: "themes.md", category: "UI & GPU Surfaces" },
  { fileName: "components.md", category: "UI & GPU Surfaces" },
  { fileName: "gpu-canvas.md", category: "UI & GPU Surfaces" },
  { fileName: "pure-gpu-3d.md", category: "UI & GPU Surfaces" }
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
  sourcePackage: DocSourcePackage,
  category: string
): DocGuideEntry {
  const markdown = fs.readFileSync(fullPath, "utf8")
  const lines = markdown.split(/\r?\n/)
  const seenAnchors = new Map<string, number>()
  const headings: Array<DocHeading> = []

  let title = fileName.replace(/\.md$/i, "")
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
      if (level === 1 && title === fileName.replace(/\.md$/i, "")) {
        title =
          sourcePackage === "@openagentsinc/ui" && fileName === "documentation.md"
            ? "UI Overview"
            : cleanedText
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

  const stem = fileName.replace(/\.md$/i, "").toLowerCase()
  const slug = sourcePackage === "@openagentsinc/ui" ? `ui-${stem}` : stem

  return {
    slug,
    fileName,
    sourcePackage,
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

export function loadDocsCatalog(): LoadedDocsCatalog {
  if (cachedCatalog !== null) {
    return cachedCatalog
  }

  const guides: Array<DocGuideEntry> = []
  const seenCoalesce = new Set<string>()
  for (const spec of ORDERED_COALESCE_GUIDES) {
    const full = path.join(COALESCE_DOCS_DIR, spec.fileName)
    if (fs.existsSync(full)) {
      seenCoalesce.add(spec.fileName)
      guides.push(parseGuideFile(full, spec.fileName, "@openagentsinc/coalesce", spec.category))
    }
  }
  if (fs.existsSync(COALESCE_DOCS_DIR)) {
    const extras = fs
      .readdirSync(COALESCE_DOCS_DIR)
      .filter((f) => f.endsWith(".md") && !seenCoalesce.has(f))
      .sort()
    for (const f of extras) {
      guides.push(
        parseGuideFile(
          path.join(COALESCE_DOCS_DIR, f),
          f,
          "@openagentsinc/coalesce",
          "AI, GPU & Operations"
        )
      )
    }
  }

  const seenUi = new Set<string>()
  for (const spec of ORDERED_UI_GUIDES) {
    const full = path.join(UI_DOCS_DIR, spec.fileName)
    if (fs.existsSync(full)) {
      seenUi.add(spec.fileName)
      guides.push(parseGuideFile(full, spec.fileName, "@openagentsinc/ui", spec.category))
    }
  }
  if (fs.existsSync(UI_DOCS_DIR)) {
    const extras = fs
      .readdirSync(UI_DOCS_DIR)
      .filter((f) => f.endsWith(".md") && !seenUi.has(f))
      .sort()
    for (const f of extras) {
      guides.push(
        parseGuideFile(path.join(UI_DOCS_DIR, f), f, "@openagentsinc/ui", "UI & GPU Surfaces")
      )
    }
  }

  const metas: Array<DocGuideMeta> = guides.map((g) => ({
    slug: g.slug,
    fileName: g.fileName,
    sourcePackage: g.sourcePackage,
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
    generatedAt: "2026-12-25T00:00:00.000Z",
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
