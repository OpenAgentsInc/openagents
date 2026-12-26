import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"
import { OPENAGENTS_CLOUD_API_V1_BASE } from "@openagentsinc/coalesce"
import {
  CoalesceApp,
  CoalescePage,
  CoalesceResponse,
  precognitive,
  ResourceHandler,
  RouteModelNotFoundError,
  validateInput,
  ValidationError,
  Workflow,
  type DefinedCoalesceApp,
  type ViteManifestChunk
} from "@openagentsinc/coalesce/server"
import { Duration, Effect, Schema } from "effect"
import {
  createInitialSiteModel,
  renderCoalesceSiteView,
  type SiteMsg
} from "../src/App.ts"
import {
  PRECOGNITION_TIERS,
  PrecognitionDemoFormSchema,
  RESERVED_DEMO_HANDLES,
  type PrecognitionDemoForm
} from "../src/shared/demoSchemas.ts"
import {
  CoalesceSitePagePropsSchema,
  type CoalesceSitePageProps
} from "../src/shared/pageSchema.ts"
import { findGuideByRawSlug, loadDocsCatalog, SITE_ROOT } from "./docsCatalog.ts"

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

export const CoalesceSitePage = CoalescePage.define<
  typeof CoalesceSitePagePropsSchema,
  SiteMsg
>({
  component: "CoalesceSiteApp",
  theme: "psionic",
  title: (props: CoalesceSitePageProps) => {
    if (props.route === "docs") {
      return props.activeGuide
        ? `${props.activeGuide.title} — Coalesce Docs`
        : "Coalesce Documentation"
    }
    return "Coalesce — Full-stack and native apps from one codebase"
  },
  propsSchema: CoalesceSitePagePropsSchema,
  render: (h, props) => renderCoalesceSiteView(h, createInitialSiteModel(props))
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

const sitePagesHandler = {
  overview: (ctx: Parameters<typeof CoalesceSitePage.render>[0]) => {
    const catalog = loadDocsCatalog()
    return ctx.page(CoalesceSitePage, {
      route: "overview",
      activeGuideSlug: "documentation",
      guides: [...catalog.metas],
      activeGuide: null
    })
  },
  docsIndex: (ctx: Parameters<typeof CoalesceSitePage.render>[0]) => {
    const catalog = loadDocsCatalog()
    const entry = catalog.bySlug.get("documentation") ?? catalog.guides[0] ?? null
    return ctx.page(CoalesceSitePage, {
      route: "docs",
      activeGuideSlug: entry?.slug ?? "documentation",
      guides: [...catalog.metas],
      activeGuide: entry
    })
  },
  docsShow: (ctx: Parameters<typeof CoalesceSitePage.render>[0]) =>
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
      return yield* ctx.page(CoalesceSitePage, {
        route: "docs",
        activeGuideSlug: entry.slug,
        guides: [...catalog.metas],
        activeGuide: entry
      })
    }),
  docsCatalogJson: () => {
    const catalog = loadDocsCatalog()
    return CoalesceResponse.json(catalog.payload, {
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
    .update("coalesce-site-public-stateless-v1", "utf8")
    .digest("base64")
  return `base64:${derived}`
}

export interface CreateCoalesceSiteAppOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly distDir?: string | undefined
  readonly viteManifest?: Readonly<Record<string, ViteManifestChunk>> | undefined
}

export function createCoalesceSiteApp(
  options: CreateCoalesceSiteAppOptions = {}
): DefinedCoalesceApp {
  const env = options.env ?? process.env
  const distDir = options.distDir ?? path.join(SITE_ROOT, "dist")
  const publicDir = fs.existsSync(distDir) ? distDir : path.join(SITE_ROOT, "public")
  const viteManifest = options.viteManifest ?? loadViteManifestIfBuilt(distDir)

  return CoalesceApp.define({
    name: env["APP_NAME"] ?? "coalesce-site",
    env,
    config: {
      appUrl: env["APP_URL"] ?? "https://coalesce.openagents.com",
      appKey: resolveDefaultStatelessAppKey(env),
      assetVersion: env["COALESCE_ASSET_VERSION"] ?? "coalesce-site-v1",
      publicDir,
      viteManifest,
      fontFamily: '"Psionic Sans", sans-serif'
    },
    middleware: {
      global: ["telemetry", "trustProxies", "trustHosts", "securityHeaders", "trimStrings"],
      api: ["forceJsonErrors", "throttle:api"],
      trustedHosts: [
        "coalesce.openagents.com",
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
    surfaces: [
      {
        component: CoalesceSitePage.component,
        theme: "psionic"
      }
    ],
    psionic: {
      cloudBaseUrl: env["OPENAGENTS_API_BASE"] ?? OPENAGENTS_CLOUD_API_V1_BASE,
      getCloudBearerToken: () => env["OPENAGENTS_API_KEY"] ?? null
    },
    themes: {
      defaultTheme: "psionic",
      allowed: ["psionic", "darklit", "arcade"]
    },
    shutdownTimeoutMs: Number(env["SERVER_SHUTDOWN_TIMEOUT"] ?? "20000")
  })
}

export const app = createCoalesceSiteApp()
export default app
