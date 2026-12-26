import "../bootstrap/registerTsHooks.ts"
import * as fs from "node:fs"
import * as path from "node:path"

const { createEffuseSiteApp, enrichEffuseSsrHtml } = await import("../bootstrap/app.ts")
const { loadDocsCatalog, SITE_ROOT } = await import("../bootstrap/docsCatalog.ts")

const DIST_DIR = path.join(SITE_ROOT, "dist")

export const FORBIDDEN_CLIENT_SERVER_TOKENS = [
  "node:sqlite",
  "pgWire",
  "mysqlWire",
  "redisWire",
  "EffuseBootValidationError",
  "@openagentsinc/effuse/server"
] as const

function walkFiles(dir: string): Array<string> {
  const out: Array<string> = []
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkFiles(full))
    } else if (entry.isFile()) {
      out.push(full)
    }
  }
  return out
}

async function main(): Promise<void> {
  if (!fs.existsSync(DIST_DIR)) {
    throw new Error(`Missing dist directory at ${DIST_DIR}; run "vp build" first.`)
  }

  const catalog = loadDocsCatalog()
  if (catalog.guides.length !== 37) {
    throw new Error(`Expected exactly 37 Effuse guides; got ${catalog.guides.length}.`)
  }

  const uniqueSlugs = new Set(catalog.guides.map((g) => g.slug))
  if (uniqueSlugs.size !== catalog.guides.length) {
    throw new Error(
      `Duplicate documentation guide slug detected: ${uniqueSlugs.size} unique vs ${catalog.guides.length} total.`
    )
  }

  const siteApp = createEffuseSiteApp({ distDir: DIST_DIR })
  const bootIssues = siteApp.validateBoot()
  if (bootIssues.length > 0) {
    throw new Error(
      `EffuseSiteApp failed boot validation: ${JSON.stringify(bootIssues, null, 2)}`
    )
  }

  const renderRouteToFile = async (
    routePath: string,
    outFile: string,
    description: string,
    canonicalPathOverride?: string
  ): Promise<void> => {
    const res = await siteApp.handle(
      new Request(`https://effuse.openagents.com${routePath}`, {
        method: "GET",
        headers: {
          Host: "effuse.openagents.com",
          Accept: "text/html"
        }
      })
    )
    if (res.status !== 200) {
      throw new Error(`SSR prerender failed for ${routePath} with HTTP ${res.status}`)
    }
    const rawHtml = await res.text()
    if (!rawHtml.includes('id="__EFFUSE_PAGE__"')) {
      throw new Error(`SSR HTML for ${routePath} is missing #__EFFUSE_PAGE__ payload.`)
    }
    if (!rawHtml.includes('data-color-theme="psionic"')) {
      throw new Error(`SSR HTML for ${routePath} is missing data-color-theme="psionic".`)
    }
    const finalHtml = enrichEffuseSsrHtml(rawHtml, {
      canonicalPath: canonicalPathOverride ?? routePath,
      description
    })
    fs.mkdirSync(path.dirname(outFile), { recursive: true })
    fs.writeFileSync(outFile, finalHtml, "utf8")
  }

  // 1. Prerender `/` -> `dist/index.html` (route #1)
  await renderRouteToFile(
    "/",
    path.join(DIST_DIR, "index.html"),
    "React-free EffusePage SSR, isomorphic Schema Precognition, raw-driver SQL, 5-table durable workflows, and provider-agnostic AI on Effect 4.2.0."
  )

  // 2. Prerender `/docs` (`documentation.md`) -> `dist/docs/index.html` (route #2)
  const overviewGuide = catalog.bySlug.get("documentation")
  await renderRouteToFile(
    "/docs",
    path.join(DIST_DIR, "docs", "index.html"),
    overviewGuide?.summary || "Offline-synced documentation for @openagentsinc/effuse (37 guides).",
    "/docs"
  )

  // 3. Prerender all 36 non-overview guides `/docs/<slug>` -> `dist/docs/<slug>/index.html` (routes #3..#38)
  let nonOverviewCount = 0
  for (const guide of catalog.guides) {
    if (guide.slug === "documentation") continue
    await renderRouteToFile(
      `/docs/${guide.slug}`,
      path.join(DIST_DIR, "docs", guide.slug, "index.html"),
      guide.summary || `${guide.title} — Effuse Documentation`,
      `/docs/${guide.slug}`
    )
    nonOverviewCount += 1
  }

  // 4. Write compact pre-indexed `dist/docs-index.json`
  const docsIndexPath = path.join(DIST_DIR, "docs-index.json")
  fs.writeFileSync(docsIndexPath, JSON.stringify(catalog.payload), "utf8")

  // 5. Verify strict bundle invariants (`0` Protomolecule, `0` Effuse server bytes in client JS)
  const allDistFiles = walkFiles(DIST_DIR)
  const jsAssetFiles = allDistFiles.filter(
    (f) => path.relative(DIST_DIR, f).startsWith(`assets${path.sep}`) && f.endsWith(".js")
  )
  if (jsAssetFiles.length === 0) {
    throw new Error("Expected at least 1 client JS bundle in dist/assets/*.js")
  }

  for (const file of allDistFiles) {
    const rel = path.relative(DIST_DIR, file)
    if (/protomolecule/i.test(path.basename(file))) {
      throw new Error(`Forbidden Protomolecule font binary emitted in dist/: ${rel}`)
    }
    if (/\.(?:html|css|js|json)$/i.test(file)) {
      const content = fs.readFileSync(file, "utf8")
      if (/protomolecule/i.test(content)) {
        throw new Error(`Forbidden "Protomolecule" reference detected in dist/${rel}`)
      }
    }
    if (rel.startsWith(`assets${path.sep}`) && file.endsWith(".js")) {
      const jsText = fs.readFileSync(file, "utf8")
      for (const token of FORBIDDEN_CLIENT_SERVER_TOKENS) {
        if (jsText.includes(token)) {
          throw new Error(
            `Client JS bundle leak: "${token}" found inside dist/${rel} (must be 0 server bytes!)`
          )
        }
      }
    }
  }

  const prerenderedCount = 2 + nonOverviewCount
  process.stdout.write(
    `[prerender] Rendered ${prerenderedCount} EffusePage SSR HTML routes (${catalog.guides.length} Effuse guides) + docs-index.json (0 Protomolecule, 0 server leaks)\n`
  )
}

await main()
