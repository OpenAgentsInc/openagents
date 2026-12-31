import "../bootstrap/registerTsHooks.ts"
import * as fs from "node:fs"
import * as path from "node:path"

const { createCoalesceSiteApp } = await import("../bootstrap/app.ts")
const { loadDocsCatalog, SITE_ROOT } = await import("../bootstrap/docsCatalog.ts")

const DIST_DIR = path.join(SITE_ROOT, "dist")

export const FORBIDDEN_CLIENT_SERVER_TOKENS = [
  "node:sqlite",
  "pgWire",
  "mysqlWire",
  "redisWire",
  "EffuseBootValidationError",
  "CoalesceBootValidationError",
  "@openagentsinc/server-core/server",
  "@openagentsinc/coalesce/server"
] as const

function escapeAttr(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
}

function enrichPrerenderedHtml(
  rawHtml: string,
  meta: {
    readonly canonicalPath: string
    readonly description: string
  }
): string {
  const canonicalUrl = `https://coalesce.openagents.com${meta.canonicalPath}`
  const extraMeta = [
    '  <meta name="theme-color" content="#000000">',
    '  <meta name="color-scheme" content="dark">',
    `  <meta name="description" content="${escapeAttr(meta.description)}">`,
    `  <link rel="canonical" href="${escapeAttr(canonicalUrl)}">`,
    '  <link rel="icon" type="image/svg+xml" href="/favicon.svg">'
  ].join("\n")

  // Normalize fallback font stacks to strict Psionic Sans / Psionic Mono
  const normalizedFonts = rawHtml
    .replace(/"Psionic Sans",\s*system-ui,\s*sans-serif/g, '"Psionic Sans", sans-serif')
    .replace(/"Psionic Mono",\s*ui-monospace,\s*monospace/g, '"Psionic Mono", monospace')

  return normalizedFonts.replace("</title>", `</title>\n${extraMeta}`)
}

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
  const coalesceCount = catalog.guides.filter(
    (g) => g.sourcePackage === "@openagentsinc/coalesce"
  ).length
  const uiCount = catalog.guides.filter((g) => g.sourcePackage === "@openagentsinc/ui").length

  if (coalesceCount !== 9 || uiCount !== 5 || catalog.guides.length !== 14) {
    throw new Error(
      `Expected exact 9 Coalesce guides + 5 UI guides (14 total); got ${coalesceCount} Coalesce + ${uiCount} UI (${catalog.guides.length} total).`
    )
  }

  const uniqueSlugs = new Set(catalog.guides.map((g) => g.slug))
  if (uniqueSlugs.size !== catalog.guides.length) {
    throw new Error(
      `Duplicate documentation guide slug detected: ${uniqueSlugs.size} unique vs ${catalog.guides.length} total.`
    )
  }

  const siteApp = createCoalesceSiteApp({ distDir: DIST_DIR })
  const bootIssues = siteApp.validateBoot()
  if (bootIssues.length > 0) {
    throw new Error(
      `CoalesceSiteApp failed boot validation: ${JSON.stringify(bootIssues, null, 2)}`
    )
  }

  const renderRouteToFile = async (
    routePath: string,
    outFile: string,
    description: string,
    canonicalPathOverride?: string
  ): Promise<void> => {
    const res = await siteApp.handle(
      new Request(`https://coalesce.openagents.com${routePath}`, {
        method: "GET",
        headers: {
          Host: "coalesce.openagents.com",
          Accept: "text/html"
        }
      })
    )
    if (res.status !== 200) {
      throw new Error(`SSR prerender failed for ${routePath} with HTTP ${res.status}`)
    }
    const rawHtml = await res.text()
    if (!rawHtml.includes('id="__COALESCE_PAGE__"')) {
      throw new Error(`SSR HTML for ${routePath} is missing #__COALESCE_PAGE__ payload.`)
    }
    if (!rawHtml.includes('data-color-theme="psionic"')) {
      throw new Error(`SSR HTML for ${routePath} is missing data-color-theme="psionic".`)
    }
    const finalHtml = enrichPrerenderedHtml(rawHtml, {
      canonicalPath: canonicalPathOverride ?? routePath,
      description
    })
    fs.mkdirSync(path.dirname(outFile), { recursive: true })
    fs.writeFileSync(outFile, finalHtml, "utf8")
  }

  // Clean stale docs routes from prior builds before writing the 15 canonical SSR HTML routes
  fs.rmSync(path.join(DIST_DIR, "docs"), { recursive: true, force: true })

  // 1. Prerender `/` -> `dist/index.html`
  await renderRouteToFile(
    "/",
    path.join(DIST_DIR, "index.html"),
    "120 Hz WebGPU and Pure-GPU 3D surfaces, 0-mutant #authority Coax C11 & shaders, 3-tier on-device Psionic ML, and zero-base64 iOS / Android / Desktop shells—layered atop Effuse."
  )

  // 2. Prerender `/docs` -> `dist/docs/index.html` (`documentation` overview guide)
  await renderRouteToFile(
    "/docs",
    path.join(DIST_DIR, "docs", "index.html"),
    "Offline-synced documentation for @openagentsinc/coalesce and @openagentsinc/ui."
  )

  // 3. Prerender `/docs/<slug>` -> `dist/docs/<slug>/index.html` for the remaining 13 Coalesce + UI guides
  let subGuideCount = 0
  for (const guide of catalog.guides) {
    if (guide.slug === "documentation") continue
    await renderRouteToFile(
      `/docs/${guide.slug}`,
      path.join(DIST_DIR, "docs", guide.slug, "index.html"),
      guide.summary || `${guide.title} — Coalesce Documentation`,
      `/docs/${guide.slug}`
    )
    subGuideCount += 1
  }

  // 4. Write compact pre-indexed `dist/docs-index.json`
  const docsIndexPath = path.join(DIST_DIR, "docs-index.json")
  fs.writeFileSync(docsIndexPath, JSON.stringify(catalog.payload), "utf8")

  // 5. Verify strict bundle invariants (`0` Protomolecule, `0` Effuse/Coalesce server bytes in client JS)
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

  const prerenderedCount = 2 + subGuideCount
  if (prerenderedCount !== 15) {
    throw new Error(`Expected exact 15 prerendered SSR HTML routes, got ${prerenderedCount}.`)
  }
  process.stdout.write(
    `[prerender] Rendered ${prerenderedCount} CoalescePage SSR HTML routes (${coalesceCount} Coalesce + ${uiCount} UI guides) + docs-index.json (0 Protomolecule, 0 server leaks)\n`
  )
}

await main()
