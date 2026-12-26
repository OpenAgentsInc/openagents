import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { slugifyMarkdownHeading } from "../src/docs/markdownRenderer.ts"
import {
  normalizeGuideSlug,
  resolvePackageDocSlug,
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
  { fileName: "documentation.md", category: "Coalesce Layer" },
  { fileName: "architecture.md", category: "Coalesce Layer" },
  { fileName: "gpu-and-3d.md", category: "Coalesce Layer" },
  { fileName: "coax-authority.md", category: "Coalesce Layer" },
  { fileName: "psionic-ai.md", category: "Coalesce Layer" },
  { fileName: "native-bridge.md", category: "Coalesce Layer" },
  { fileName: "ota-pmu1.md", category: "Coalesce Layer" },
  { fileName: "testing-coalesce.md", category: "Coalesce Layer" },
  { fileName: "upgrade.md", category: "Coalesce Layer" }
]

const ORDERED_UI_GUIDES: ReadonlyArray<GuideOrderSpec> = [
  { fileName: "documentation.md", category: "UI & GPU" },
  { fileName: "themes.md", category: "UI & GPU" },
  { fileName: "components.md", category: "UI & GPU" },
  { fileName: "gpu-canvas.md", category: "UI & GPU" },
  { fileName: "pure-gpu-3d.md", category: "UI & GPU" }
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
  category: string,
  usedSlugs: Set<string>
): DocGuideEntry {
  const markdown = fs.readFileSync(fullPath, "utf8")
  const lines = markdown.split(/\r?\n/)
  const seenAnchors = new Map<string, number>()
  const headings: Array<DocHeading> = []

  const defaultStem = fileName.replace(/\.md$/i, "")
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
        if (sourcePackage === "@openagentsinc/ui" && fileName === "documentation.md") {
          title = "UI Overview"
        } else {
          title = cleanedText
        }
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

  const baseSlug = resolvePackageDocSlug(sourcePackage, defaultStem)
  let slug = baseSlug
  if (usedSlugs.has(slug)) {
    const pkgPrefix = sourcePackage === "@openagentsinc/coalesce" ? "coalesce" : "ui"
    slug = `${pkgPrefix}-${baseSlug}`
  }
  usedSlugs.add(slug)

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

function appendPackageSuite(params: {
  readonly docsDir: string
  readonly sourcePackage: DocSourcePackage
  readonly orderedSpecs: ReadonlyArray<GuideOrderSpec>
  readonly fallbackCategory: string
  readonly guides: Array<DocGuideEntry>
  readonly usedSlugs: Set<string>
}): void {
  const seen = new Set<string>()
  for (const spec of params.orderedSpecs) {
    const full = path.join(params.docsDir, spec.fileName)
    if (fs.existsSync(full)) {
      seen.add(spec.fileName)
      params.guides.push(
        parseGuideFile(full, spec.fileName, params.sourcePackage, spec.category, params.usedSlugs)
      )
    }
  }
  if (fs.existsSync(params.docsDir)) {
    const extras = fs
      .readdirSync(params.docsDir)
      .filter((f) => f.endsWith(".md") && !seen.has(f))
      .sort()
    for (const f of extras) {
      params.guides.push(
        parseGuideFile(
          path.join(params.docsDir, f),
          f,
          params.sourcePackage,
          params.fallbackCategory,
          params.usedSlugs
        )
      )
    }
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
  const usedSlugs = new Set<string>()

  // 1. @openagentsinc/coalesce (9 guides: GPU Tiers 1-3, #authority Coax, 3-tier PsionicService, Native Bridge, PMU1 OTA)
  appendPackageSuite({
    docsDir: COALESCE_DOCS_DIR,
    sourcePackage: "@openagentsinc/coalesce",
    orderedSpecs: ORDERED_COALESCE_GUIDES,
    fallbackCategory: "Coalesce Layer",
    guides,
    usedSlugs
  })

  // 2. @openagentsinc/ui (5 guides: Themes, Components, GpuCanvas, Pure-GPU 3D)
  appendPackageSuite({
    docsDir: UI_DOCS_DIR,
    sourcePackage: "@openagentsinc/ui",
    orderedSpecs: ORDERED_UI_GUIDES,
    fallbackCategory: "UI & GPU",
    guides,
    usedSlugs
  })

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
    version: "0.2.0",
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
