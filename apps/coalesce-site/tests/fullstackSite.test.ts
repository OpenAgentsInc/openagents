import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect, it } from "vitest"
import { createCoalesceSiteApp } from "../bootstrap/app.ts"
import { findGuideByRawSlug, loadDocsCatalog, SITE_ROOT } from "../bootstrap/docsCatalog.ts"
import {
  INITIAL_OTA_SIM_STATE,
  stepOtaSimulation,
  updateOtaDraftState
} from "../src/demos/OtaPmu1Simulator.ts"
import {
  evaluatePsionicGovernor,
  INITIAL_PSIONIC_GOVERNOR_STATE
} from "../src/demos/PsionicGovernorSimulator.ts"
import { resolveDocMarkdownHref } from "../src/docs/markdownRenderer.ts"
import {
  DEMO_RUNTIME_FINGERPRINT,
  evaluateBridgeAdmit,
  INITIAL_BRIDGE_ADMIT_REQUEST,
  presetToBridgeAdmitRequest,
  type BridgeAdmitReceipt
} from "../src/shared/demoSchemas.ts"

const FORBIDDEN_CLIENT_SERVER_TOKENS = [
  "node:sqlite",
  "pgWire",
  "mysqlWire",
  "redisWire",
  "EffuseBootValidationError",
  "CoalesceBootValidationError",
  "@openagentsinc/server-core/server",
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

describe("apps/coalesce-site Standalone Coalesce Site, 14-Guide Docs & Purity Gate", () => {
  const siteApp = createCoalesceSiteApp()

  it("validates CoalesceApp.define boot with 0 issues and serves GET /up 200 JSON", async () => {
    expect(siteApp.validateBoot()).toEqual([])
    expect(siteApp.options.themes?.defaultTheme).toBe("psionic")

    const res = await siteApp.handle(
      new Request("https://coalesce.openagents.com/up", { method: "GET" })
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as { readonly ok: boolean; readonly status: string }
    expect(body).toEqual({ ok: true, status: "up" })
  })

  it("renders Coalesce SSR HTML across /, /docs, /docs/architecture, /docs/gpu-and-3d, /docs/ota-pmu1, and /docs/ui-themes with 0 Protomolecule", async () => {
    const homeRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/", { method: "GET" })
    )
    expect(homeRes.status).toBe(200)
    const homeHtml = await homeRes.text()
    expect(homeHtml).toContain('data-color-theme="psionic"')
    expect(homeHtml).toContain('id="__COALESCE_PAGE__"')
    expect(homeHtml).toContain("GPU + #authority Coax + 3-Tier Psionic + Native Shells")
    expect(homeHtml).toContain("Native GPU and ML.")
    expect(homeHtml).toContain("npx @openagentsinc/coalesce-cli new my-app --fullstack")
    expect(homeHtml).toContain("https://effuse.openagents.com")
    expect(homeHtml).toContain("https://effuse.openagents.com/docs")
    expect(homeHtml).toContain("Built on Effuse")
    expect(homeHtml).toContain("effect-native-audit.md")
    expect(homeHtml).toContain("Dual-Plane Bridge")
    expect(homeHtml).toContain("3-Tier PsionicService")
    expect(homeHtml).toContain("PMU1 Signed OTA")
    expect(homeHtml.toLowerCase()).not.toContain("protomolecule")
    expect(homeHtml).not.toContain("Sign in")

    const docsRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/docs", { method: "GET" })
    )
    expect(docsRes.status).toBe(200)
    const docsHtml = await docsRes.text()
    expect(docsHtml).toContain('data-color-theme="psionic"')
    expect(docsHtml).toContain("Filter 14 guides")
    expect(docsHtml).toContain('data-testid="docs-filter-all"')
    expect(docsHtml).toContain('data-testid="docs-filter-coalesce"')
    expect(docsHtml).toContain('data-testid="docs-filter-ui"')
    expect(docsHtml).toContain('data-testid="docs-effuse-external-link"')
    expect(docsHtml).toContain("https://effuse.openagents.com/docs")
    expect(docsHtml.toLowerCase()).not.toContain("protomolecule")

    for (const docPath of [
      "/docs/architecture",
      "/docs/gpu-and-3d",
      "/docs/ota-pmu1",
      "/docs/ui-themes"
    ]) {
      const res = await siteApp.handle(
        new Request(`https://coalesce.openagents.com${docPath}`, { method: "GET" })
      )
      expect(res.status, `Expected 200 for ${docPath}`).toBe(200)
      const html = await res.text()
      expect(html).toContain('data-color-theme="psionic"')
      expect(html).toContain('id="__COALESCE_PAGE__"')
      expect(html.toLowerCase()).not.toContain("protomolecule")
    }
  })

  it("supports X-Coalesce: true JSON client visits and 409 X-Coalesce-Location version handoff", async () => {
    const visitRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/docs/ota-pmu1", {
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
    expect(envelope.url).toBe("/docs/ota-pmu1")
    expect(envelope.props.route).toBe("docs")
    expect(envelope.props.activeGuideSlug).toBe("ota-pmu1")

    const mismatchRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/docs/ota-pmu1", {
        method: "GET",
        headers: {
          "X-Coalesce": "true",
          "X-Coalesce-Version": "stale-version"
        }
      })
    )
    expect(mismatchRes.status).toBe(409)
    expect(mismatchRes.headers.get("x-coalesce-location")).toContain("/docs/ota-pmu1")
  })

  it("indexes exact 14 Coalesce + UI guides (0 duplicated Effuse guides) and rewrites ../../effuse/docs/* links to https://effuse.openagents.com/docs/*", async () => {
    const catalog = loadDocsCatalog()
    const coalesceGuides = catalog.guides.filter(
      (g) => g.sourcePackage === "@openagentsinc/coalesce"
    )
    const uiGuides = catalog.guides.filter((g) => g.sourcePackage === "@openagentsinc/ui")
    const effuseGuides = catalog.guides.filter(
      (g) => (g.sourcePackage as string) === "@openagentsinc/server-core"
    )

    expect(coalesceGuides.map((g) => g.slug)).toEqual([
      "documentation",
      "architecture",
      "gpu-and-3d",
      "coax-authority",
      "psionic-ai",
      "native-bridge",
      "ota-pmu1",
      "testing-coalesce",
      "upgrade"
    ])
    expect(uiGuides.map((g) => g.slug)).toEqual([
      "ui-documentation",
      "ui-themes",
      "ui-components",
      "ui-gpu-canvas",
      "ui-pure-gpu-3d"
    ])
    expect(effuseGuides.length).toBe(0)
    expect(catalog.guides.length).toBe(14)

    expect(findGuideByRawSlug("documentation")?.sourcePackage).toBe("@openagentsinc/coalesce")
    expect(findGuideByRawSlug("upgrade")?.sourcePackage).toBe("@openagentsinc/coalesce")
    expect(findGuideByRawSlug("coalesce-upgrade")?.slug).toBe("upgrade")
    expect(findGuideByRawSlug("ui-gpu-canvas")?.sourcePackage).toBe("@openagentsinc/ui")
    expect(findGuideByRawSlug("workflows")).toBeUndefined()

    expect(
      resolveDocMarkdownHref("../../effuse/docs/workflows.md#replay", "@openagentsinc/coalesce")
    ).toEqual({
      href: "https://effuse.openagents.com/docs/workflows#replay",
      internalSlug: null,
      anchor: "replay",
      external: true
    })
    expect(
      resolveDocMarkdownHref("../../effuse/docs/documentation.md", "@openagentsinc/coalesce")
    ).toEqual({
      href: "https://effuse.openagents.com/docs",
      internalSlug: null,
      anchor: "",
      external: true
    })
    expect(
      resolveDocMarkdownHref("../../ui/docs/gpu-canvas.md#tier-1", "@openagentsinc/coalesce")
    ).toEqual({
      href: "/docs/ui-gpu-canvas#tier-1",
      internalSlug: "ui-gpu-canvas",
      anchor: "tier-1",
      external: false
    })

    const idxRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/docs-index.json", { method: "GET" })
    )
    expect(idxRes.status).toBe(200)
    const payload = (await idxRes.json()) as {
      readonly guides: ReadonlyArray<{ readonly sourcePackage: string }>
    }
    expect(payload.guides.length).toBe(14)
    expect(
      payload.guides.some((g) => g.sourcePackage === "@openagentsinc/server-core")
    ).toBe(false)
  })

  it("validates POST /api/demo/bridge-admit (200 admitted with fnv1a32/runtimeFingerprint + 403/409/422 structured rejections)", async () => {
    // 1. Admitted CSHM f32 slot + granted RPC -> 200
    const okRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/api/demo/bridge-admit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(INITIAL_BRIDGE_ADMIT_REQUEST)
      })
    )
    expect(okRes.status).toBe(200)
    const okBody = (await okRes.json()) as BridgeAdmitReceipt
    expect(okBody.ok).toBe(true)
    expect(okBody.admitted).toBe(true)
    expect(okBody.admittedRpcCount).toBe(49)
    expect(okBody.runtimeFingerprint).toBe(DEMO_RUNTIME_FINGERPRINT)
    expect(okBody.cshmHeader?.magic).toBe("CSHM")
    expect(okBody.cshmHeader?.version).toBe(1)
    expect(okBody.cshmHeader?.headerBytes).toBe(32)
    expect(okBody.cshmHeader?.fnv1a32Hex).toMatch(/^0x[0-9a-f]{8}$/)
    expect(okBody.base64ExpansionPct).toBe(0)

    const localOk = evaluateBridgeAdmit(INITIAL_BRIDGE_ADMIT_REQUEST, {
      transport: "server-http"
    })
    expect(okBody).toEqual(localOk)

    // 2. Ungranted capability hop chain -> 403
    const unauthedRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/api/demo/bridge-admit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(presetToBridgeAdmitRequest("unauthed_grant"))
      })
    )
    expect(unauthedRes.status).toBe(403)
    const unauthedBody = (await unauthedRes.json()) as BridgeAdmitReceipt
    expect(unauthedBody.code).toBe("capability_ungranted")

    // 3. Direct non-OpenAgents cloud URL -> 403
    const badCloudRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/api/demo/bridge-admit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...INITIAL_BRIDGE_ADMIT_REQUEST,
          cloudApiBase: "https://generativelanguage.googleapis.com/v1beta"
        })
      })
    )
    expect(badCloudRes.status).toBe(403)
    const badCloudBody = (await badCloudRes.json()) as BridgeAdmitReceipt
    expect(badCloudBody.code).toBe("cloud_url_forbidden")

    // 4. Unaligned f32 byteLength (97 B) or > 64 MiB or generation <= 0 -> 422
    const unalignedRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/api/demo/bridge-admit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(presetToBridgeAdmitRequest("unaligned_f32"))
      })
    )
    expect(unalignedRes.status).toBe(422)
    const unalignedBody = (await unalignedRes.json()) as BridgeAdmitReceipt
    expect(unalignedBody.code).toBe("unaligned_stride")

    const oversizedRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/api/demo/bridge-admit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...INITIAL_BRIDGE_ADMIT_REQUEST,
          byteLength: 67_108_868
        })
      })
    )
    expect(oversizedRes.status).toBe(422)

    const zeroGenRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/api/demo/bridge-admit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...INITIAL_BRIDGE_ADMIT_REQUEST,
          generation: 0
        })
      })
    )
    expect(zeroGenRes.status).toBe(422)

    // 5. Stale CSHM generation fence -> 409
    const staleRes = await siteApp.handle(
      new Request("https://coalesce.openagents.com/api/demo/bridge-admit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(presetToBridgeAdmitRequest("stale_gen_409"))
      })
    )
    expect(staleRes.status).toBe(409)
    const staleBody = (await staleRes.json()) as BridgeAdmitReceipt
    expect(staleBody.code).toBe("stale_generation")
  })

  it("verifies 3-Tier PsionicService Escalation Governor (FinishReason::Length drop) and PMU1 2-strike rollback with PSB1 draft preservation", () => {
    const localTier = evaluatePsionicGovernor(INITIAL_PSIONIC_GOVERNOR_STATE)
    expect(localTier.activeTier).toBe("LocalOnDevice")
    expect(localTier.executedTools).toBe(1)

    const pairedTier = evaluatePsionicGovernor({
      workload: "long_context_code",
      hwCondition: "nominal",
      simulateLengthFinish: false
    })
    expect(pairedTier.activeTier).toBe("PairedHost")

    const cloudTruncated = evaluatePsionicGovernor({
      workload: "long_context_code",
      hwCondition: "jetsam_over_45",
      simulateLengthFinish: true
    })
    expect(cloudTruncated.activeTier).toBe("OpenAgentsCloud")
    expect(cloudTruncated.endpoint).toBe("https://openagents.com/api/v1")
    expect(cloudTruncated.finishReason).toBe("length")
    expect(cloudTruncated.droppedToolCalls).toBe(1)
    expect(cloudTruncated.executedTools).toBe(0)

    const withCustomDraft = updateOtaDraftState(
      INITIAL_OTA_SIM_STATE,
      "Keep shader uniform draft safe"
    )
    const staged = stepOtaSimulation(withCustomDraft, "stage_pmu1")
    expect(staged.stagedBundle).toBe("pmu1-gen-42")
    const swapped = stepOtaSimulation(staged, "swap_psb1")
    expect(swapped.activeBundle).toBe("pmu1-gen-42")
    expect(swapped.composerDraft).toBe("Keep shader uniform draft safe")
    expect(swapped.psb1Restored).toBe(true)

    const strike1 = stepOtaSimulation(swapped, "inject_bad_wgsl")
    expect(strike1.strikes).toBe(1)
    expect(strike1.activeBundle).toBe("pmu1-gen-42")
    expect(strike1.composerDraft).toBe("Keep shader uniform draft safe")

    const strike2 = stepOtaSimulation(strike1, "second_strike")
    expect(strike2.strikes).toBe(2)
    expect(strike2.quarantinedBundle).toBe("pmu1-gen-43")
    expect(strike2.quarantinedShaderDigest).toBe("sha256:bad_wgsl_43")
    expect(strike2.activeBundle).toBe("pmu1-gen-42")
    expect(strike2.composerDraft).toBe("Keep shader uniform draft safe")
  })

  it("enforces 0 Protomolecule, 0 server bytes in dist/assets/*.js, 15 .vercel/output HTML route overrides, and live Edge bridge-admit.func parity", async () => {
    const distDir = path.join(SITE_ROOT, "dist")
    if (!fs.existsSync(path.join(distDir, "docs-index.json"))) {
      return
    }
    const catalog = loadDocsCatalog()
    expect(fs.existsSync(path.join(distDir, "index.html"))).toBe(true)
    expect(fs.existsSync(path.join(distDir, "docs", "index.html"))).toBe(true)
    for (const guide of catalog.guides) {
      if (guide.slug === "documentation") continue
      expect(
        fs.existsSync(path.join(distDir, "docs", guide.slug, "index.html")),
        `Missing prerendered HTML for /docs/${guide.slug}`
      ).toBe(true)
    }

    const files = walkDistFiles(distDir)
    const htmlFiles = files.filter((f) => f.endsWith(".html"))
    expect(htmlFiles.length).toBe(15)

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
    try {
      execFileSync(process.execPath, [path.join(SITE_ROOT, "scripts", "build-vercel.mjs")], {
        cwd: SITE_ROOT,
        timeout: 15_000
      })

      const vercelConfigPath = path.join(vercelDir, "output", "config.json")
      expect(fs.existsSync(vercelConfigPath)).toBe(true)
      const vercelConfig = JSON.parse(fs.readFileSync(vercelConfigPath, "utf8")) as {
        readonly overrides: Record<string, { readonly path: string; readonly contentType: string }>
        readonly routes: ReadonlyArray<{ readonly src?: string; readonly dest?: string }>
      }

      expect(Object.keys(vercelConfig.overrides).length).toBe(15)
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
        expect(
          vercelConfig.overrides[`docs/${guide.slug}/index.html`],
          `Missing .vercel/output/config.json override for /docs/${guide.slug}`
        ).toEqual({
          path: `docs/${guide.slug}`,
          contentType: "text/html; charset=utf-8"
        })
      }
      expect(
        vercelConfig.routes.some(
          (r) => r.src === "^/api/demo/bridge-admit$" && r.dest === "/api/demo/bridge-admit"
        )
      ).toBe(true)

      const edgeEntryPath = path.join(
        vercelDir,
        "output",
        "functions",
        "api",
        "demo",
        "bridge-admit.func",
        "index.js"
      )
      expect(fs.existsSync(edgeEntryPath)).toBe(true)
      const edgeMod = (await import(pathToFileURL(edgeEntryPath).href)) as {
        default: (req: Request) => Promise<Response>
      }

      const edgeOkRes = await edgeMod.default(
        new Request("https://coalesce.openagents.com/api/demo/bridge-admit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(INITIAL_BRIDGE_ADMIT_REQUEST)
        })
      )
      expect(edgeOkRes.status).toBe(200)
      const edgeOkJson = (await edgeOkRes.json()) as BridgeAdmitReceipt
      expect(edgeOkJson).toEqual(
        evaluateBridgeAdmit(INITIAL_BRIDGE_ADMIT_REQUEST, { transport: "server-http" })
      )

      const edge403 = await edgeMod.default(
        new Request("https://coalesce.openagents.com/api/demo/bridge-admit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(presetToBridgeAdmitRequest("unauthed_grant"))
        })
      )
      expect(edge403.status).toBe(403)

      const edge422 = await edgeMod.default(
        new Request("https://coalesce.openagents.com/api/demo/bridge-admit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(presetToBridgeAdmitRequest("unaligned_f32"))
        })
      )
      expect(edge422.status).toBe(422)
    } finally {
      fs.rmSync(vercelDir, { recursive: true, force: true })
    }
  })
})
