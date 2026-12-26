import * as fs from "node:fs"
import * as path from "node:path"
import { describe, expect, it } from "vitest"
import { createCoalesceSiteApp } from "../bootstrap/app.ts"
import { loadDocsCatalog, SITE_ROOT } from "../bootstrap/docsCatalog.ts"
import {
  buildWorkflowTableDump,
  INITIAL_WORKFLOW_SIM_STATE,
  stepWorkflowSimulation
} from "../src/demos/WorkflowSimulator.ts"
import {
  evaluatePrecognitionIsomorphic,
  INITIAL_PRECOGNITION_FORM
} from "../src/shared/demoSchemas.ts"
import {
  evaluatePsionicAndCanaryInspection,
  EXPORTED_FIELDS_34,
  PLANTED_CANARIES
} from "../src/shared/telemetryScrubber.ts"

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

describe("apps/coalesce-site Full-Stack CoalesceApp, SSR, Demos & Bundle Hygiene (#15089)", () => {
  const siteApp = createCoalesceSiteApp()

  it("passes upfront CoalesceApp.define boot validation with psionic default theme and OpenAgents /api/v1 cloud URL", () => {
    expect(siteApp.validateBoot()).toEqual([])
    expect(siteApp.options.themes?.defaultTheme).toBe("psionic")
    expect(siteApp.listWorkflows()).toEqual([{ name: "billing.credit-grant" }])
  })

  it("serves GET /up pre-middleware health probe with 200 JSON", async () => {
    const res = await siteApp.handle(
      new Request("https://coalesce.openagents.com/up", { method: "GET" })
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as { readonly ok: boolean; readonly status: string }
    expect(body).toEqual({ ok: true, status: "up" })
  })

  it("renders CoalescePage HTML5 SSR on GET /, GET /docs, GET /docs/workflows, and GET /docs/ui-themes with 0 Protomolecule", async () => {
    const homeRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/", { method: "GET" })
    )
    expect(homeRes.status).toBe(200)
    const homeHtml = await homeRes.text()
    expect(homeHtml).toContain('data-color-theme="psionic"')
    expect(homeHtml).toContain('id="__COALESCE_PAGE__"')
    expect(homeHtml).toContain("Full-stack and native apps from one codebase.")
    expect(homeHtml).toContain("Schema Precognition")
    expect(homeHtml).toContain("5-Table Durable Workflows")
    expect(homeHtml).toContain("3-Tier PsionicService")
    expect(homeHtml.toLowerCase()).not.toContain("protomolecule")

    const docsRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/docs", { method: "GET" })
    )
    expect(docsRes.status).toBe(200)
    const docsHtml = await docsRes.text()
    expect(docsHtml).toContain('data-color-theme="psionic"')
    expect(docsHtml).toContain("Coalesce Framework Documentation")
    expect(docsHtml).toContain("npx @openagentsinc/coalesce-cli new my-app --fullstack")
    expect(docsHtml.toLowerCase()).not.toContain("protomolecule")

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

  it("indexes all 39 @openagentsinc/coalesce guides and all 5 @openagentsinc/ui guides (44 total)", async () => {
    const catalog = loadDocsCatalog()
    const coalesceGuides = catalog.guides.filter(
      (g) => g.sourcePackage === "@openagentsinc/coalesce"
    )
    const uiGuides = catalog.guides.filter((g) => g.sourcePackage === "@openagentsinc/ui")
    expect(coalesceGuides.length).toBe(39)
    expect(uiGuides.length).toBe(5)
    expect(catalog.guides.length).toBe(44)

    const idxRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/docs-index.json", { method: "GET" })
    )
    expect(idxRes.status).toBe(200)
    const payload = (await idxRes.json()) as { readonly guides: ReadonlyArray<unknown> }
    expect(payload.guides.length).toBe(44)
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

    // 3. Reserved @admin handle rejected via refine hook
    const reservedRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/api/demo/precognition", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Precognition: "true",
          "Precognition-Validate-Only": "handle"
        },
        body: JSON.stringify({
          handle: "@admin",
          projectSlug: "voice-orb-v2",
          tier: "starter"
        })
      })
    )
    expect(reservedRes.status).toBe(422)

    // 4. Full non-Precognition submit executes handler -> 201 Created
    const createRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/api/demo/precognition", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(INITIAL_PRECOGNITION_FORM)
      })
    )
    expect(createRes.status).toBe(201)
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

  it("enforces 0 Protomolecule files/strings and 0 server module bytes in built dist/ output", () => {
    const distDir = path.join(SITE_ROOT, "dist")
    if (!fs.existsSync(path.join(distDir, "docs-index.json"))) {
      // Skip dist assertions only if test runs before `pnpm build`; CI/verification runs `pnpm build` first.
      return
    }
    expect(fs.existsSync(path.join(distDir, "index.html"))).toBe(true)
    expect(fs.existsSync(path.join(distDir, "docs", "index.html"))).toBe(true)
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
      const code = fs.readFileSync(jsFile, "utf8")
      expect(code).not.toContain("node:sqlite")
      expect(code).not.toContain("pgWire")
      expect(code).not.toContain("mysqlWire")
      expect(code).not.toContain("redisWire")
      expect(code).not.toContain("CoalesceBootValidationError")
    }
  })
})
