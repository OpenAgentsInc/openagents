import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import { readEmbeddedEffusePage } from "@openagentsinc/effuse/page"
import { Option } from "effect"
import { describe, expect, it } from "vitest"
import { createEffuseSiteApp, EFFUSE_EXPORTED_FIELDS } from "../bootstrap/app.ts"
import { findGuideByRawSlug, loadDocsCatalog, SITE_ROOT } from "../bootstrap/docsCatalog.ts"
import {
  buildWorkflowTableDump,
  INITIAL_WORKFLOW_SIM_STATE,
  stepWorkflowSimulation
} from "../src/demos/WorkflowSimulator.ts"
import { resolveEffuseDocMarkdownHref } from "../src/docs/markdownRenderer.ts"
import {
  evaluateEffuseAiAndTelemetry,
  EXPORTED_FIELDS_34,
  PLANTED_CANARIES_15
} from "../src/shared/aiTelemetryDemo.ts"
import {
  evaluatePrecognitionIsomorphic,
  INITIAL_PRECOGNITION_FORM
} from "../src/shared/demoSchemas.ts"
import { EFFUSE_GUIDE_STEMS } from "../src/shared/pageSchema.ts"

const FORBIDDEN_CLIENT_SERVER_TOKENS = [
  "node:sqlite",
  "pgWire",
  "mysqlWire",
  "redisWire",
  "EffuseBootValidationError",
  "@openagentsinc/effuse/server"
] as const

const FORBIDDEN_SISTER_PKG = ["@openagentsinc", "coalesce"].join("/")
const FORBIDDEN_COAX_WGSL = [".coax", "wgsl"].join("?")

function walkFiles(dir: string, skipDirs: ReadonlySet<string> = new Set()): Array<string> {
  const out: Array<string> = []
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skipDirs.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(full, skipDirs))
    else if (entry.isFile()) out.push(full)
  }
  return out
}

describe("apps/effuse-site Standalone Effuse Full-Stack App, 37-Guide Docs & Purity Gate", () => {
  const siteApp = createEffuseSiteApp()

  it("1. passes EffuseApp.define boot validation (0 issues), serves GET /up 200, and has 0 sister-package imports anywhere in apps/effuse-site/**", async () => {
    expect(siteApp.validateBoot()).toEqual([])
    expect(siteApp.options.themes?.defaultTheme).toBe("psionic")
    expect(siteApp.listWorkflows()).toEqual([{ name: "billing.credit-grant" }])
    expect(EFFUSE_EXPORTED_FIELDS.length).toBe(34)
    expect(EXPORTED_FIELDS_34).toEqual(EFFUSE_EXPORTED_FIELDS)

    const upRes = await siteApp.handle(
      new Request("https://effuse.openagents.com/up", { method: "GET" })
    )
    expect(upRes.status).toBe(200)
    const upBody = (await upRes.json()) as { readonly ok: boolean; readonly status: string }
    expect(upBody).toEqual({ ok: true, status: "up" })

    const sourceFiles = walkFiles(
      SITE_ROOT,
      new Set(["node_modules", "dist", ".vercel", ".git"])
    )
    expect(sourceFiles.length).toBeGreaterThanOrEqual(15)
    for (const file of sourceFiles) {
      if (!/\.(?:ts|tsx|js|mjs|cjs|json|css|html)$/i.test(file)) continue
      const content = fs.readFileSync(file, "utf8")
      const rel = path.relative(SITE_ROOT, file)
      expect(content, `Forbidden import "${FORBIDDEN_SISTER_PKG}" in ${rel}`).not.toContain(
        FORBIDDEN_SISTER_PKG
      )
      expect(content, `Forbidden shader import in ${rel}`).not.toContain(FORBIDDEN_COAX_WGSL)
    }
  })

  it("2. renders 200 #__EFFUSE_PAGE__ HTML5 SSR on /, /docs, /docs/workflows, /docs/ai, and /docs/models with psionic theme, effuse.openagents.com canonicals, and 0 Protomolecule", async () => {
    const homeRes = await siteApp.handle(
      new Request("https://effuse.openagents.com/", { method: "GET" })
    )
    expect(homeRes.status).toBe(200)
    const homeHtml = await homeRes.text()
    expect(homeHtml).toContain('data-color-theme="psionic"')
    expect(homeHtml).toContain('id="__EFFUSE_PAGE__"')
    expect(homeHtml).toContain('<link rel="canonical" href="https://effuse.openagents.com/">')
    expect(homeHtml).toContain("Batteries-included Effect 4.2.0")
    expect(homeHtml).toContain("Full-stack apps on Effect.")
    expect(homeHtml).toContain("npx @openagentsinc/effuse-cli new my-app --fullstack")
    expect(homeHtml).toContain("https://coalesce.openagents.com")
    expect(homeHtml).toContain("Coalesce ↗")
    // Mandatory disambiguation note appears cleanly once on home (#architecture)
    expect(homeHtml.split("effect-native-audit.md").length - 1).toBe(1)
    expect(homeHtml.toLowerCase()).not.toContain("protomolecule")
    expect(homeHtml).not.toContain("Sign in")

    // Verify client hydration reader from @openagentsinc/effuse/page decodes SSR HTML cleanly
    const embeddedOpt = readEmbeddedEffusePage(homeHtml)
    expect(Option.isSome(embeddedOpt)).toBe(true)
    if (Option.isSome(embeddedOpt)) {
      expect(embeddedOpt.value.component).toBe("EffuseSiteApp")
      expect(embeddedOpt.value.url).toBe("/")
    }

    const docsRes = await siteApp.handle(
      new Request("https://effuse.openagents.com/docs", { method: "GET" })
    )
    expect(docsRes.status).toBe(200)
    const docsHtml = await docsRes.text()
    expect(docsHtml).toContain('data-color-theme="psionic"')
    expect(docsHtml).toContain('id="__EFFUSE_PAGE__"')
    expect(docsHtml).toContain('<link rel="canonical" href="https://effuse.openagents.com/docs">')
    expect(docsHtml).toContain("npx @openagentsinc/effuse-cli new my-app --fullstack")
    expect(docsHtml).toContain('data-testid="docs-filter-all"')
    expect(docsHtml).toContain('data-testid="docs-filter-foundation"')
    expect(docsHtml).toContain('data-testid="docs-filter-http"')
    expect(docsHtml).toContain('data-testid="docs-filter-data"')
    expect(docsHtml).toContain('data-testid="docs-filter-security"')
    expect(docsHtml).toContain('data-testid="docs-filter-async"')
    expect(docsHtml).toContain('data-testid="docs-filter-ai_ops"')
    // Avoid duplicating disambiguation banner in /docs chrome when documentation.md already includes it
    expect(docsHtml).not.toContain('data-testid="docs-disambiguation-note"')
    expect(docsHtml.toLowerCase()).not.toContain("protomolecule")

    const guideChecks: ReadonlyArray<{
      readonly path: string
      readonly expectedText: string
    }> = [
      { path: "/docs/workflows", expectedText: "Durable 5-Table Workflows" },
      { path: "/docs/ai", expectedText: "FinishReason::Length" },
      { path: "/docs/models", expectedText: "english.tsv" }
    ]

    for (const check of guideChecks) {
      const res = await siteApp.handle(
        new Request(`https://effuse.openagents.com${check.path}`, { method: "GET" })
      )
      expect(res.status).toBe(200)
      const html = await res.text()
      expect(html).toContain('data-color-theme="psionic"')
      expect(html).toContain('id="__EFFUSE_PAGE__"')
      expect(html).toContain(
        `<link rel="canonical" href="https://effuse.openagents.com${check.path}">`
      )
      expect(html).toContain(check.expectedText)
      expect(html.toLowerCase()).not.toContain("protomolecule")
    }
  })

  it("3. supports X-Effuse: true JSON client visits and 409 X-Effuse-Location version handoff", async () => {
    const visitRes = await siteApp.handle(
      new Request("https://effuse.openagents.com/docs/workflows", {
        method: "GET",
        headers: {
          "X-Effuse": "true",
          "X-Effuse-Version": "effuse-site-v1"
        }
      })
    )
    expect(visitRes.status).toBe(200)
    expect(visitRes.headers.get("x-effuse")).toBe("true")
    const envelope = (await visitRes.json()) as {
      readonly component: string
      readonly url: string
      readonly props: { readonly route: string; readonly activeGuideSlug: string }
    }
    expect(envelope.component).toBe("EffuseSiteApp")
    expect(envelope.url).toBe("/docs/workflows")
    expect(envelope.props.route).toBe("docs")
    expect(envelope.props.activeGuideSlug).toBe("workflows")

    const mismatchRes = await siteApp.handle(
      new Request("https://effuse.openagents.com/docs/workflows", {
        method: "GET",
        headers: {
          "X-Effuse": "true",
          "X-Effuse-Version": "stale-version"
        }
      })
    )
    expect(mismatchRes.status).toBe(409)
    expect(mismatchRes.headers.get("x-effuse-location")).toContain("/docs/workflows")
  })

  it("4. indexes all 37 @openagentsinc/effuse guides with clean Markdown link resolution", async () => {
    const catalog = loadDocsCatalog()
    expect(catalog.guides.length).toBe(37)
    expect(EFFUSE_GUIDE_STEMS.length).toBe(37)

    const slugSet = new Set(catalog.guides.map((g) => g.slug))
    expect(slugSet.size).toBe(37)
    for (const stem of EFFUSE_GUIDE_STEMS) {
      expect(findGuideByRawSlug(stem)?.slug, `Missing Effuse guide "${stem}"`).toBe(stem)
    }

    expect(resolveEffuseDocMarkdownHref("./workflows.md#replay")).toEqual({
      href: "/docs/workflows#replay",
      internalSlug: "workflows",
      anchor: "replay",
      external: false
    })
    expect(resolveEffuseDocMarkdownHref("./documentation.md")).toEqual({
      href: "/docs",
      internalSlug: "documentation",
      anchor: "",
      external: false
    })

    const idxRes = await siteApp.handle(
      new Request("https://effuse.openagents.com/docs-index.json", { method: "GET" })
    )
    expect(idxRes.status).toBe(200)
    const payload = (await idxRes.json()) as { readonly guides: ReadonlyArray<unknown> }
    expect(payload.guides.length).toBe(37)
  })

  it("5. validates POST /api/demo/precognition (204 & 422 Precognition-Validate-Only) plus Workflow VirtualClock & 15-canary PII scrubber", async () => {
    const okRes = await siteApp.handle(
      new Request("https://effuse.openagents.com/api/demo/precognition", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Precognition: "true",
          "Precognition-Validate-Only": "projectSlug"
        },
        body: JSON.stringify(INITIAL_PRECOGNITION_FORM)
      })
    )
    expect(okRes.status).toBe(204)
    expect(okRes.headers.get("precognition")).toBe("true")
    expect(okRes.headers.get("precognition-success")).toBe("true")

    const badSlugForm = {
      handle: "bad",
      projectSlug: "Bad Slug!",
      tier: "pro" as const
    }
    const scoped422 = await siteApp.handle(
      new Request("https://effuse.openagents.com/api/demo/precognition", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Precognition: "true",
          "Precognition-Validate-Only": "projectSlug"
        },
        body: JSON.stringify(badSlugForm)
      })
    )
    expect(scoped422.status).toBe(422)
    const scopedBody = (await scoped422.json()) as {
      readonly errors: Record<string, ReadonlyArray<string>>
    }
    expect(Object.keys(scopedBody.errors)).toEqual(["projectSlug"])

    const clientScoped = evaluatePrecognitionIsomorphic(badSlugForm, {
      validateOnly: "projectSlug",
      isSubmit: false,
      prevHandlerRuns: 0
    })
    expect(clientScoped.status).toBe(422)
    expect(Object.keys(clientScoped.errors)).toEqual(["projectSlug"])

    for (const reservedHandle of ["@admin", "@effuse"]) {
      const reservedRes = await siteApp.handle(
        new Request("https://effuse.openagents.com/api/demo/precognition", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Precognition: "true",
            "Precognition-Validate-Only": "handle"
          },
          body: JSON.stringify({
            handle: reservedHandle,
            projectSlug: "billing-core",
            tier: "starter"
          })
        })
      )
      expect(reservedRes.status).toBe(422)
    }

    const createRes = await siteApp.handle(
      new Request("https://effuse.openagents.com/api/demo/precognition", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(INITIAL_PRECOGNITION_FORM)
      })
    )
    expect(createRes.status).toBe(201)

    // Durable Workflow simulator: 0 duplicate side effects, 0 idle workers
    const afterStart = stepWorkflowSimulation(INITIAL_WORKFLOW_SIM_STATE, "start")
    const afterCrash = stepWorkflowSimulation(afterStart, "replay_crash")
    expect(afterCrash.duplicateSideEffects).toBe(0)
    expect(afterCrash.idleWorkers).toBe(0)
    const afterSleep = stepWorkflowSimulation(afterCrash, "sleep_3d")
    const afterResume = stepWorkflowSimulation(afterSleep, "resume_token")
    expect(afterResume.phase).toBe("completed")
    expect(afterResume.duplicateSideEffects).toBe(0)
    expect(afterResume.idleWorkers).toBe(0)
    const dump = buildWorkflowTableDump(afterResume)
    expect(dump.counts.workflow_runs).toBe(1)
    expect(dump.counts.workflow_steps).toBe(3)
    expect(dump.counts.workflow_waits).toBe(1)
    expect(dump.counts.workflow_tokens).toBe(1)
    expect(dump.counts.workflow_inbox).toBe(1)

    // effuse/ai & 34-field PII scrubber across all 15 planted canaries
    expect(PLANTED_CANARIES_15.length).toBe(15)
    for (const scenario of ["finish_length", "approval_reauth", "echoing_422"] as const) {
      const res = evaluateEffuseAiAndTelemetry({
        scenario,
        actorRole: "revoked_mid_wait",
        injectAll15Canaries: true
      })
      expect(res.injectedCanaryCount).toBe(15)
      expect(res.leakedCanaries).toEqual([])
      expect(res.toolsExecuted).toBe(0)
      for (const canary of PLANTED_CANARIES_15) {
        expect(res.exportedSpanJson).not.toContain(canary.rawMarker)
      }
    }
  })

  it("6. enforces 38 prerendered HTML routes, 0 server bytes in dist/assets/*.js, 0 Protomolecule, and 38 .vercel/output overrides + Edge function", async () => {
    const distDir = path.join(SITE_ROOT, "dist")
    if (!fs.existsSync(path.join(distDir, "docs-index.json"))) {
      return
    }
    const catalog = loadDocsCatalog()
    const files = walkFiles(distDir)
    const htmlFiles = files.filter((f) => f.endsWith(".html"))
    expect(htmlFiles.length).toBe(38)

    expect(fs.existsSync(path.join(distDir, "index.html"))).toBe(true)
    expect(fs.existsSync(path.join(distDir, "docs", "index.html"))).toBe(true)
    for (const guide of catalog.guides) {
      if (guide.slug === "documentation") continue
      expect(
        fs.existsSync(path.join(distDir, "docs", guide.slug, "index.html")),
        `Missing prerendered dist/docs/${guide.slug}/index.html`
      ).toBe(true)
    }

    const jsAssets = files.filter(
      (f) => f.includes(`${path.sep}assets${path.sep}`) && f.endsWith(".js")
    )
    expect(jsAssets.length).toBeGreaterThan(0)

    for (const file of files) {
      const rel = path.relative(distDir, file)
      expect(path.basename(file).toLowerCase()).not.toContain("protomolecule")
      if (/\.(?:html|css|js|json)$/i.test(file)) {
        const text = fs.readFileSync(file, "utf8")
        expect(text.toLowerCase(), `Unexpected Protomolecule in dist/${rel}`).not.toContain(
          "protomolecule"
        )
      }
    }

    for (const jsFile of jsAssets) {
      const rel = path.relative(distDir, jsFile)
      const code = fs.readFileSync(jsFile, "utf8")
      for (const token of FORBIDDEN_CLIENT_SERVER_TOKENS) {
        expect(code, `Server token "${token}" leaked into client dist/${rel}`).not.toContain(
          token
        )
      }
    }

    const vercelDir = path.join(SITE_ROOT, ".vercel")
    const hadVercelBefore = fs.existsSync(vercelDir)
    try {
      if (!fs.existsSync(path.join(vercelDir, "output", "config.json"))) {
        execFileSync(process.execPath, [path.join(SITE_ROOT, "scripts", "build-vercel.mjs")], {
          cwd: SITE_ROOT,
          timeout: 15_000
        })
      }
      const vercelConfigPath = path.join(vercelDir, "output", "config.json")
      const edgeFuncPath = path.join(
        vercelDir,
        "output",
        "functions",
        "api",
        "demo",
        "precognition.func",
        "index.js"
      )
      expect(fs.existsSync(vercelConfigPath)).toBe(true)
      expect(fs.existsSync(edgeFuncPath)).toBe(true)

      const vercelConfig = JSON.parse(fs.readFileSync(vercelConfigPath, "utf8")) as {
        readonly overrides: Record<string, { readonly path: string; readonly contentType: string }>
      }
      expect(Object.keys(vercelConfig.overrides).length).toBe(38)
      expect(vercelConfig.overrides["index.html"]).toEqual({
        path: "",
        contentType: "text/html; charset=utf-8"
      })
      expect(vercelConfig.overrides["docs/index.html"]).toEqual({
        path: "docs",
        contentType: "text/html; charset=utf-8"
      })
      for (const guide of catalog.guides) {
        if (guide.slug === "documentation") continue
        expect(vercelConfig.overrides[`docs/${guide.slug}/index.html`]).toEqual({
          path: `docs/${guide.slug}`,
          contentType: "text/html; charset=utf-8"
        })
      }
    } finally {
      if (!hadVercelBefore) {
        fs.rmSync(vercelDir, { recursive: true, force: true })
      }
    }
  })
})
