import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import { describe, expect, it } from "vitest"
import { createCoalesceSiteApp, EFFUSE_EXPORTED_FIELDS } from "../bootstrap/app.ts"
import { findGuideByRawSlug, loadDocsCatalog, SITE_ROOT } from "../bootstrap/docsCatalog.ts"
import {
  buildWorkflowTableDump,
  INITIAL_WORKFLOW_SIM_STATE,
  stepWorkflowSimulation
} from "../src/demos/WorkflowSimulator.ts"
import { resolveDocMarkdownHref } from "../src/docs/markdownRenderer.ts"
import {
  evaluatePrecognitionIsomorphic,
  INITIAL_PRECOGNITION_FORM
} from "../src/shared/demoSchemas.ts"
import { PRERENDERED_DOC_ALIAS_SLUGS } from "../src/shared/pageSchema.ts"
import {
  evaluatePsionicAndCanaryInspection,
  EXPORTED_FIELDS_34,
  PLANTED_CANARIES
} from "../src/shared/telemetryScrubber.ts"

const FORBIDDEN_CLIENT_SERVER_TOKENS = [
  "node:sqlite",
  "pgWire",
  "mysqlWire",
  "redisWire",
  "EffuseBootValidationError",
  "CoalesceBootValidationError",
  "@openagentsinc/effuse/server",
  "@openagentsinc/coalesce/server"
] as const

function walkDistFiles(dir: string): Array<string> {
  const out: Array<string> = []
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkDistFiles(full))
    else if (entry.isFile()) out.push(full)
  }
  return out
}

describe("apps/coalesce-site 2-Layer Coalesce -> Effuse Full-Stack App, 3-Suite Docs & Purity Gate", () => {
  const siteApp = createCoalesceSiteApp()

  it("composes CoalesceApp.define with @openagentsinc/effuse/server primitives and 34-field telemetry parity", () => {
    expect(siteApp.validateBoot()).toEqual([])
    expect(siteApp.options.themes?.defaultTheme).toBe("psionic")
    expect(siteApp.listWorkflows()).toEqual([{ name: "billing.credit-grant" }])
    expect(EFFUSE_EXPORTED_FIELDS.length).toBe(34)
    expect(EXPORTED_FIELDS_34).toEqual(EFFUSE_EXPORTED_FIELDS)
  })

  it("serves GET /up pre-middleware health probe with 200 JSON", async () => {
    const res = await siteApp.handle(
      new Request("https://coalesce.openagents.com/up", { method: "GET" })
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as { readonly ok: boolean; readonly status: string }
    expect(body).toEqual({ ok: true, status: "up" })
  })

  it("renders 2-layer Coalesce + Effuse SSR HTML across /, /docs, /docs/effuse, /docs/effuse-overview, /docs/workflows, and /docs/ui-themes with 0 Protomolecule", async () => {
    const homeRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/", { method: "GET" })
    )
    expect(homeRes.status).toBe(200)
    const homeHtml = await homeRes.text()
    expect(homeHtml).toContain('data-color-theme="psionic"')
    expect(homeHtml).toContain('id="__COALESCE_PAGE__"')
    expect(homeHtml).toContain("Built on Effuse (full-stack Effect v4) + Coax + Psionic")
    expect(homeHtml).toContain("Full-stack and native apps.")
    expect(homeHtml).toContain("npx @openagentsinc/coalesce-cli new my-app --fullstack")
    expect(homeHtml).toContain("npx @openagentsinc/effuse-cli new my-app --fullstack")
    expect(homeHtml).toContain("effect-native-audit.md")
    expect(homeHtml).toContain("Schema Precognition")
    expect(homeHtml).toContain("5-Table Durable Workflows")
    expect(homeHtml).toContain("3-Tier PsionicService")
    expect(homeHtml.toLowerCase()).not.toContain("protomolecule")
    expect(homeHtml).not.toContain("Sign in")

    const docsRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/docs", { method: "GET" })
    )
    expect(docsRes.status).toBe(200)
    const docsHtml = await docsRes.text()
    expect(docsHtml).toContain('data-color-theme="psionic"')
    expect(docsHtml).toContain("npx @openagentsinc/coalesce-cli new my-app --fullstack")
    expect(docsHtml).toContain("effect-native-audit.md")
    // Verify package/layer filter pills on /docs
    expect(docsHtml).toContain('data-testid="docs-filter-all"')
    expect(docsHtml).toContain('data-testid="docs-filter-coalesce"')
    expect(docsHtml).toContain('data-testid="docs-filter-effuse"')
    expect(docsHtml).toContain('data-testid="docs-filter-ui"')
    expect(docsHtml.toLowerCase()).not.toContain("protomolecule")

    for (const effusePath of ["/docs/effuse", "/docs/effuse-overview"]) {
      const effuseRes = await siteApp.handle(
        new Request(`https://coalesce.openagents.com${effusePath}`, { method: "GET" })
      )
      expect(effuseRes.status).toBe(200)
      const effuseHtml = await effuseRes.text()
      expect(effuseHtml).toContain("Effuse Framework Documentation")
      expect(effuseHtml).toContain("npx @openagentsinc/effuse-cli new my-app --fullstack")
      expect(effuseHtml.toLowerCase()).not.toContain("protomolecule")
    }

    const wfRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/docs/workflows", { method: "GET" })
    )
    expect(wfRes.status).toBe(200)
    const wfHtml = await wfRes.text()
    expect(wfHtml).toContain("Durable 5-Table Workflows")
    expect(wfHtml).toContain("workflow_runs")
    expect(wfHtml).toContain("workflow_steps")
    expect(wfHtml.toLowerCase()).not.toContain("protomolecule")

    const uiThemesRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/docs/ui-themes", { method: "GET" })
    )
    expect(uiThemesRes.status).toBe(200)
    const uiThemesHtml = await uiThemesRes.text()
    expect(uiThemesHtml).toContain("Psionic Sans")
    expect(uiThemesHtml.toLowerCase()).not.toContain("protomolecule")

    for (const coalescePath of ["/docs/architecture", "/docs/coax-authority", "/docs/ota-pmu1"]) {
      const cRes = await siteApp.handle(
        new Request(`https://coalesce.openagents.com${coalescePath}`, { method: "GET" })
      )
      expect(cRes.status).toBe(200)
      const cHtml = await cRes.text()
      expect(cHtml).toContain('data-color-theme="psionic"')
      expect(cHtml.toLowerCase()).not.toContain("protomolecule")
    }
  })

  it("supports X-Coalesce: true JSON client visits and 409 X-Coalesce-Location version handoff", async () => {
    const visitRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/docs/workflows", {
        method: "GET",
        headers: {
          "X-Coalesce": "true",
          "X-Coalesce-Version": "coalesce-site-v1"
        }
      })
    )
    expect(visitRes.status).toBe(200)
    expect(visitRes.headers.get("x-coalesce")).toBe("true")
    const envelope = (await visitRes.json()) as {
      readonly component: string
      readonly url: string
      readonly props: { readonly route: string; readonly activeGuideSlug: string }
    }
    expect(envelope.component).toBe("CoalesceSiteApp")
    expect(envelope.url).toBe("/docs/workflows")
    expect(envelope.props.route).toBe("docs")
    expect(envelope.props.activeGuideSlug).toBe("workflows")

    const mismatchRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/docs/workflows", {
        method: "GET",
        headers: {
          "X-Coalesce": "true",
          "X-Coalesce-Version": "stale-version"
        }
      })
    )
    expect(mismatchRes.status).toBe(409)
    expect(mismatchRes.headers.get("x-coalesce-location")).toContain("/docs/workflows")
  })

  it("serves all 3 offline documentation suites (@openagentsinc/coalesce, @openagentsinc/effuse, @openagentsinc/ui) with 0 slug collisions", async () => {
    const catalog = loadDocsCatalog()
    const coalesceGuides = catalog.guides.filter(
      (g) => g.sourcePackage === "@openagentsinc/coalesce"
    )
    const effuseGuides = catalog.guides.filter(
      (g) => g.sourcePackage === "@openagentsinc/effuse"
    )
    const uiGuides = catalog.guides.filter((g) => g.sourcePackage === "@openagentsinc/ui")

    expect(coalesceGuides.length).toBe(9)
    expect(effuseGuides.length).toBe(37)
    expect(uiGuides.length).toBe(5)
    expect(catalog.guides.length).toBe(51)

    // Strictly 0 slug collisions across all 3 suites
    const slugSet = new Set(catalog.guides.map((g) => g.slug))
    expect(slugSet.size).toBe(51)

    // Verify clean slug resolution across both layers & UI
    expect(findGuideByRawSlug("documentation")?.sourcePackage).toBe("@openagentsinc/coalesce")
    expect(findGuideByRawSlug("architecture")?.sourcePackage).toBe("@openagentsinc/coalesce")
    expect(findGuideByRawSlug("coax-authority")?.sourcePackage).toBe("@openagentsinc/coalesce")
    expect(findGuideByRawSlug("ota-pmu1")?.sourcePackage).toBe("@openagentsinc/coalesce")
    expect(findGuideByRawSlug("testing-coalesce")?.sourcePackage).toBe("@openagentsinc/coalesce")
    expect(findGuideByRawSlug("coalesce-upgrade")?.sourcePackage).toBe("@openagentsinc/coalesce")
    expect(findGuideByRawSlug("effuse")?.sourcePackage).toBe("@openagentsinc/effuse")
    expect(findGuideByRawSlug("effuse-overview")?.slug).toBe("effuse")
    expect(findGuideByRawSlug("effuse-documentation")?.slug).toBe("effuse")
    expect(findGuideByRawSlug("workflows")?.sourcePackage).toBe("@openagentsinc/effuse")
    expect(findGuideByRawSlug("routing")?.sourcePackage).toBe("@openagentsinc/effuse")
    expect(findGuideByRawSlug("database")?.sourcePackage).toBe("@openagentsinc/effuse")
    expect(findGuideByRawSlug("models")?.sourcePackage).toBe("@openagentsinc/effuse")
    expect(findGuideByRawSlug("ai")?.sourcePackage).toBe("@openagentsinc/effuse")
    expect(findGuideByRawSlug("upgrade")?.sourcePackage).toBe("@openagentsinc/effuse")
    expect(findGuideByRawSlug("gpu-and-3d")?.sourcePackage).toBe("@openagentsinc/coalesce")
    expect(findGuideByRawSlug("psionic-ai")?.sourcePackage).toBe("@openagentsinc/coalesce")
    expect(findGuideByRawSlug("native-bridge")?.sourcePackage).toBe("@openagentsinc/coalesce")
    expect(findGuideByRawSlug("ui-themes")?.sourcePackage).toBe("@openagentsinc/ui")

    // Verify cross-package Markdown href resolution
    expect(
      resolveDocMarkdownHref("../../effuse/docs/workflows.md#replay", "@openagentsinc/coalesce")
    ).toEqual({
      href: "/docs/workflows#replay",
      internalSlug: "workflows",
      anchor: "replay",
      external: false
    })
    expect(
      resolveDocMarkdownHref("@openagentsinc/effuse/docs/documentation.md", "@openagentsinc/coalesce")
    ).toEqual({
      href: "/docs/effuse",
      internalSlug: "effuse",
      anchor: "",
      external: false
    })

    const idxRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/docs-index.json", { method: "GET" })
    )
    expect(idxRes.status).toBe(200)
    const payload = (await idxRes.json()) as { readonly guides: ReadonlyArray<unknown> }
    expect(payload.guides.length).toBe(catalog.guides.length)
  })

  it("validates POST /api/demo/precognition with 204 No Content and 422 Precognition-Validate-Only parity", async () => {
    // 1. Valid precognitive keystroke -> 204 No Content + Precognition-Success: true
    const okRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/api/demo/precognition", {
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

    // 2. Invalid slug + invalid handle, scoped to Precognition-Validate-Only: projectSlug -> 422 with ONLY projectSlug error
    const badSlugForm = {
      handle: "bad",
      projectSlug: "Bad Slug!",
      tier: "pro" as const
    }
    const scoped422 = await siteApp.handle(
      new Request("https://coalesce.openagents.com/api/demo/precognition", {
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

    // Client isomorphic evaluator matches server Precognition-Validate-Only filtering 1:1
    const clientScoped = evaluatePrecognitionIsomorphic(badSlugForm, {
      validateOnly: "projectSlug",
      isSubmit: false,
      prevHandlerRuns: 0
    })
    expect(clientScoped.status).toBe(422)
    expect(Object.keys(clientScoped.errors)).toEqual(["projectSlug"])

    // 3. Reserved @admin and @effuse handles rejected via refine hook
    for (const reservedHandle of ["@admin", "@effuse"]) {
      const reservedRes = await siteApp.handle(
        new Request("https://coalesce.openagents.com/api/demo/precognition", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Precognition: "true",
            "Precognition-Validate-Only": "handle"
          },
          body: JSON.stringify({
            handle: reservedHandle,
            projectSlug: "voice-orb-v2",
            tier: "starter"
          })
        })
      )
      expect(reservedRes.status).toBe(422)
    }

    // 4. Full non-Precognition submit executes handler -> 201 Created
    const createRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/api/demo/precognition", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(INITIAL_PRECOGNITION_FORM)
      })
    )
    expect(createRes.status).toBe(201)
    const createdBody = (await createRes.json()) as {
      readonly created: boolean
      readonly telemetryAllowlistFields: number
    }
    expect(createdBody.created).toBe(true)
    expect(createdBody.telemetryAllowlistFields).toBe(34)
  })

  it("verifies Demo B 5-table workflow replay (0 duplicate side effects) and Demo C 34-field PII canary scrubber (0 leaks)", () => {
    const afterStart = stepWorkflowSimulation(INITIAL_WORKFLOW_SIM_STATE, "start")
    const afterCrash = stepWorkflowSimulation(afterStart, "replay_crash")
    expect(afterCrash.duplicateSideEffects).toBe(0)
    expect(afterCrash.sideEffectsExecuted).toBe(1)
    expect(afterCrash.stepsReplayedFromSql).toBeGreaterThanOrEqual(1)

    const afterSleep = stepWorkflowSimulation(afterCrash, "sleep_3d")
    expect(afterSleep.phase).toBe("waiting_token")
    expect(afterSleep.simClockHours).toBe(72)

    const afterResume = stepWorkflowSimulation(afterSleep, "resume_token")
    expect(afterResume.phase).toBe("completed")
    expect(afterResume.duplicateSideEffects).toBe(0)
    const dump = buildWorkflowTableDump(afterResume)
    expect(dump.counts.workflow_runs).toBe(1)
    expect(dump.counts.workflow_steps).toBe(3)
    expect(dump.counts.workflow_waits).toBe(1)
    expect(dump.counts.workflow_tokens).toBe(1)
    expect(dump.counts.workflow_inbox).toBe(1)

    expect(EXPORTED_FIELDS_34.length).toBe(34)
    for (const profile of ["device_nominal", "thermal_throttled", "cloud_gateway"] as const) {
      const res = evaluatePsionicAndCanaryInspection({
        profile,
        activeCanaries: PLANTED_CANARIES.map((c) => c.id)
      })
      expect(res.leakedCanaries).toEqual([])
      for (const canary of PLANTED_CANARIES) {
        expect(res.exportedSpanJson).not.toContain(canary.rawMarker)
      }
    }
  })

  it("enforces 0 Protomolecule, 0 Effuse/Coalesce server bytes in dist/assets/*.js, and complete .vercel/output/config.json /docs/<slug> overrides", () => {
    const distDir = path.join(SITE_ROOT, "dist")
    if (!fs.existsSync(path.join(distDir, "docs-index.json"))) {
      // Skip dist assertions only if test runs before `pnpm build`; CI/verification runs `pnpm build` first.
      return
    }
    const catalog = loadDocsCatalog()
    expect(fs.existsSync(path.join(distDir, "index.html"))).toBe(true)
    expect(fs.existsSync(path.join(distDir, "docs", "index.html"))).toBe(true)
    expect(fs.existsSync(path.join(distDir, "docs", "effuse", "index.html"))).toBe(true)
    expect(fs.existsSync(path.join(distDir, "docs", "effuse-overview", "index.html"))).toBe(true)
    expect(fs.existsSync(path.join(distDir, "docs", "workflows", "index.html"))).toBe(true)
    expect(fs.existsSync(path.join(distDir, "docs", "ui-themes", "index.html"))).toBe(true)

    const files = walkDistFiles(distDir)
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

    // Ensure `.vercel/output/config.json` exists and maps every prerendered `/docs/<slug>` HTML file cleanly
    const vercelConfigPath = path.join(SITE_ROOT, ".vercel", "output", "config.json")
    if (!fs.existsSync(vercelConfigPath)) {
      execFileSync(process.execPath, [path.join(SITE_ROOT, "scripts", "build-vercel.mjs")], {
        cwd: SITE_ROOT,
        timeout: 15_000
      })
    }
    expect(fs.existsSync(vercelConfigPath)).toBe(true)
    const vercelConfig = JSON.parse(fs.readFileSync(vercelConfigPath, "utf8")) as {
      readonly overrides: Record<string, { readonly path: string; readonly contentType: string }>
    }
    expect(vercelConfig.overrides["index.html"]).toEqual({
      path: "",
      contentType: "text/html; charset=utf-8"
    })
    expect(vercelConfig.overrides["docs/index.html"]).toEqual({
      path: "docs",
      contentType: "text/html; charset=utf-8"
    })
    for (const guide of catalog.guides) {
      expect(
        vercelConfig.overrides[`docs/${guide.slug}/index.html`],
        `Missing .vercel/output/config.json override for /docs/${guide.slug}`
      ).toEqual({
        path: `docs/${guide.slug}`,
        contentType: "text/html; charset=utf-8"
      })
    }
    for (const alias of PRERENDERED_DOC_ALIAS_SLUGS) {
      expect(vercelConfig.overrides[`docs/${alias.aliasSlug}/index.html`]).toEqual({
        path: `docs/${alias.aliasSlug}`,
        contentType: "text/html; charset=utf-8"
      })
    }
  })
})
