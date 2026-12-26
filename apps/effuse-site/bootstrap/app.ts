import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"
import {
  type DefinedEffuseApp,
  EffuseApp,
  EffusePage,
  EffuseResponse,
  EXPORTED_FIELDS,
  precognitive,
  ResourceHandler,
  RouteModelNotFoundError,
  validateInput,
  ValidationError,
  Workflow,
  type RequestContext,
  type ViteManifestChunk
} from "@openagentsinc/effuse/server"
import { Duration, Effect, Schema } from "effect"
import {
  createInitialSiteModel,
  renderEffuseSiteView,
  type SiteMsg
} from "../src/App.ts"
import {
  PRECOGNITION_TIERS,
  PrecognitionDemoFormSchema,
  RESERVED_DEMO_HANDLES,
  type PrecognitionDemoForm
} from "../src/shared/demoSchemas.ts"
import {
  EffuseSitePagePropsSchema,
  type EffuseSitePageProps
} from "../src/shared/pageSchema.ts"
import { findGuideByRawSlug, loadDocsCatalog, SITE_ROOT } from "./docsCatalog.ts"

export { EXPORTED_FIELDS as EFFUSE_EXPORTED_FIELDS }

export const CreditGrantDemoWorkflow = Workflow.define({
  name: "billing.credit-grant",
  input: Schema.Struct({
    accountId: Schema.String,
    amountUsdCents: Schema.Number
  }),
  output: Schema.Struct({
    granted: Schema.Boolean,
    creditedUsdCents: Schema.Number
  }),
  run: (run, input) =>
    Effect.gen(function* () {
      const check = yield* run.step("verify-account", () =>
        Effect.succeed({ eligible: input.amountUsdCents <= 100_000 })
      )
      if (!check.eligible) {
        return { granted: false, creditedUsdCents: 0 }
      }
      yield* run.sleep("cooling-off-3d", Duration.days(3))
      const token = yield* run.createToken("finance-approval", {
        schema: Schema.Struct({ approved: Schema.Boolean, reviewer: Schema.String }),
        expiresIn: Duration.days(7)
      })
      const decision = yield* run.waitForToken(token)
      if (!decision.approved) {
        return { granted: false, creditedUsdCents: 0 }
      }
      yield* run.step("credit-usd-ledger", () => Effect.void)
      return { granted: true, creditedUsdCents: input.amountUsdCents }
    })
})

export const EffuseSitePage = EffusePage.define<
  typeof EffuseSitePagePropsSchema,
  SiteMsg
>({
  component: "EffuseSiteApp",
  theme: "psionic",
  title: (props: EffuseSitePageProps) => {
    if (props.route === "docs") {
      if (props.activeGuide && props.activeGuide.slug !== "documentation") {
        return `${props.activeGuide.title} — Effuse Docs`
      }
      return "Effuse Framework Documentation"
    }
    return "Effuse — Full-stack apps on Effect"
  },
  propsSchema: EffuseSitePagePropsSchema,
  render: (h, props) => renderEffuseSiteView(h, createInitialSiteModel(props))
})

const verifyHandleAvailable = (input: PrecognitionDemoForm) =>
  RESERVED_DEMO_HANDLES.has(input.handle.toLowerCase())
    ? Effect.fail(
        new ValidationError({
          message: `Handle ${input.handle} is reserved.`,
          errors: {
            handle: [`Handle ${input.handle} is reserved.`]
          }
        })
      )
    : Effect.void

function escapeAttr(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
}

export function enrichEffuseSsrHtml(
  rawHtml: string,
  meta: {
    readonly canonicalPath: string
    readonly description: string
  }
): string {
  if (rawHtml.includes('rel="canonical"')) {
    return rawHtml
  }
  const canonicalUrl = `https://effuse.openagents.com${meta.canonicalPath}`
  const extraMeta = [
    '  <meta name="theme-color" content="#000000">',
    '  <meta name="color-scheme" content="dark">',
    `  <meta name="description" content="${escapeAttr(meta.description)}">`,
    `  <link rel="canonical" href="${escapeAttr(canonicalUrl)}">`,
    '  <link rel="icon" type="image/svg+xml" href="/favicon.svg">'
  ].join("\n")

  const normalizedFonts = rawHtml
    .replace(/"Psionic Sans",\s*system-ui,\s*sans-serif/g, '"Psionic Sans", sans-serif')
    .replace(/"Psionic Mono",\s*ui-monospace,\s*monospace/g, '"Psionic Mono", monospace')

  return normalizedFonts.replace("</title>", `</title>\n${extraMeta}`)
}

function withCanonicalHtmlMeta(
  resEffect: Effect.Effect<EffuseResponse, unknown>,
  meta: {
    readonly canonicalPath: string
    readonly description: string
  }
) {
  return Effect.map(resEffect, (res) => {
    const contentType = res.headers.get("content-type") ?? ""
    if (
      res.statusCode === 200 &&
      typeof res.bodyPayload === "string" &&
      contentType.includes("text/html")
    ) {
      return new EffuseResponse({
        statusCode: res.statusCode,
        headers: res.headers,
        bodyPayload: enrichEffuseSsrHtml(res.bodyPayload, meta),
        cookiesToSet: res.cookiesToSet,
        deferredBackFallback: res.deferredBackFallback,
        flashData: res.flashData,
        isSseStream: res.isSseStream
      })
    }
    return res
  })
}

const HOME_DESCRIPTION =
  "React-free EffusePage SSR, isomorphic Schema Precognition, raw-driver SQL, 5-table durable workflows, and provider-agnostic AI—with zero globals and zero runtime bloat."
const DOCS_OVERVIEW_DESCRIPTION =
  "Version-matched offline documentation for @openagentsinc/effuse: 37 full-stack Effect 4.2.0 guides."

const sitePagesHandler = {
  overview: (ctx: RequestContext) => {
    const catalog = loadDocsCatalog()
    return withCanonicalHtmlMeta(
      ctx.page(EffuseSitePage, {
        route: "overview",
        activeGuideSlug: "documentation",
        guides: [...catalog.metas],
        activeGuide: null
      }),
      {
        canonicalPath: "/",
        description: HOME_DESCRIPTION
      }
    )
  },
  docsIndex: (ctx: RequestContext) => {
    const catalog = loadDocsCatalog()
    const entry = catalog.bySlug.get("documentation") ?? catalog.guides[0] ?? null
    return withCanonicalHtmlMeta(
      ctx.page(EffuseSitePage, {
        route: "docs",
        activeGuideSlug: entry?.slug ?? "documentation",
        guides: [...catalog.metas],
        activeGuide: entry
      }),
      {
        canonicalPath: "/docs",
        description: entry?.summary || DOCS_OVERVIEW_DESCRIPTION
      }
    )
  },
  docsShow: (ctx: RequestContext) =>
    Effect.gen(function* () {
      const rawGuide = ctx.params["guide"] ?? ""
      const entry = findGuideByRawSlug(rawGuide)
      if (!entry) {
        return yield* new RouteModelNotFoundError({
          param: "guide",
          message: `Documentation guide "${rawGuide}" was not found.`
        })
      }
      const catalog = loadDocsCatalog()
      const canonicalPath = entry.slug === "documentation" ? "/docs" : `/docs/${entry.slug}`
      return yield* withCanonicalHtmlMeta(
        ctx.page(EffuseSitePage, {
          route: "docs",
          activeGuideSlug: entry.slug,
          guides: [...catalog.metas],
          activeGuide: entry
        }),
        {
          canonicalPath,
          description: entry.summary || `${entry.title} — Effuse Documentation`
        }
      )
    }),
  docsCatalogJson: () => {
    const catalog = loadDocsCatalog()
    return EffuseResponse.json(catalog.payload, {
      status: 200,
      headers: {
        "Cache-Control": "public, max-age=300"
      }
    })
  }
}

const precognitionDemoHandler = ResourceHandler.make({
  store: (ctx) =>
    Effect.gen(function* () {
      const input = yield* validateInput(PrecognitionDemoFormSchema, ctx.body)
      yield* verifyHandleAvailable(input)
      const tierInfo =
        PRECOGNITION_TIERS.find((t) => t.id === input.tier) ?? PRECOGNITION_TIERS[0]!
      return yield* ctx.json(
        {
          created: true,
          handle: input.handle,
          projectSlug: input.projectSlug,
          tier: input.tier,
          priceUsd: tierInfo.priceUsd,
          telemetryAllowlistFields: EXPORTED_FIELDS.length,
          message: `Created ${input.handle}/${input.projectSlug} on ${tierInfo.label} (${tierInfo.priceUsd}).`
        },
        { status: 201 }
      )
    })
})

function loadViteManifestIfBuilt(
  distDir: string
): Readonly<Record<string, ViteManifestChunk>> | undefined {
  const candidates = [
    path.join(distDir, ".vite", "manifest.json"),
    path.join(distDir, "manifest.json")
  ]
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      try {
        return JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, ViteManifestChunk>
      } catch {
        // Ignore unreadable manifest during concurrent dev rebuilds
      }
    }
  }
  return undefined
}

function resolveDefaultStatelessAppKey(env: Readonly<Record<string, string | undefined>>): string {
  const raw = env["APP_KEY"]?.trim()
  if (raw && raw.length > 0) return raw
  const derived = crypto
    .createHash("sha256")
    .update("effuse-site-public-stateless-v1", "utf8")
    .digest("base64")
  return `base64:${derived}`
}

export interface CreateEffuseSiteAppOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly distDir?: string | undefined
  readonly viteManifest?: Readonly<Record<string, ViteManifestChunk>> | undefined
}

export function createEffuseSiteApp(
  options: CreateEffuseSiteAppOptions = {}
): DefinedEffuseApp {
  const env = options.env ?? process.env
  const distDir = options.distDir ?? path.join(SITE_ROOT, "dist")
  const publicDir = fs.existsSync(distDir) ? distDir : path.join(SITE_ROOT, "public")
  const viteManifest = options.viteManifest ?? loadViteManifestIfBuilt(distDir)

  return EffuseApp.define({
    name: env["APP_NAME"] ?? "effuse-site",
    env,
    config: {
      appUrl: env["APP_URL"] ?? "https://effuse.openagents.com",
      appKey: resolveDefaultStatelessAppKey(env),
      assetVersion: env["EFFUSE_ASSET_VERSION"] ?? "effuse-site-v1",
      publicDir,
      viteManifest,
      fontFamily: "Psionic Sans",
      fonts: ["Psionic Sans", "Psionic Mono"]
    },
    middleware: {
      global: ["telemetry", "trustProxies", "trustHosts", "securityHeaders", "trimStrings"],
      api: ["forceJsonErrors", "throttle:api"],
      trustedHosts: [
        "effuse.openagents.com",
        "*.openagents.com",
        "*.vercel.app",
        "localhost",
        "127.0.0.1",
        "[::1]"
      ]
    },
    routes: (router) => {
      router.health("/up")
      router.get("/", sitePagesHandler.overview, { name: "site.overview" })
      router.get("/docs", sitePagesHandler.docsIndex, { name: "docs.index" })
      router.get("/docs/{guide}", sitePagesHandler.docsShow, { name: "docs.show" })
      router.get("/docs-index.json", sitePagesHandler.docsCatalogJson, {
        name: "docs.catalog"
      })
      router.post("/api/demo/precognition", precognitionDemoHandler.store, {
        name: "api.demo.precognition",
        middleware: [
          "api",
          precognitive(PrecognitionDemoFormSchema, {
            refine: (input) => verifyHandleAvailable(input)
          })
        ]
      })
    },
    workflows: [CreditGrantDemoWorkflow],
    themes: {
      defaultTheme: "psionic",
      allowed: ["psionic", "darklit", "arcade"]
    },
    shutdownTimeoutMs: Number(env["SERVER_SHUTDOWN_TIMEOUT"] ?? "20000")
  })
}

export const app = createEffuseSiteApp()
export default app
