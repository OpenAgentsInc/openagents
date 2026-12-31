import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { OPENAGENTS_CLOUD_API_V1_BASE } from "@openagentsinc/coalesce"
import {
  CoalesceApp,
  CoalescePage,
  type DefinedCoalesceApp
} from "@openagentsinc/coalesce/server"
import {
  ResourceHandler,
  type RequestContext,
  type ViteManifestChunk
} from "@openagentsinc/server-core/server"
import { Result, Schema } from "effect"
import { renderZeratulSiteView, type ZeratulMsg } from "../src/App.ts"
import {
  evaluateZeratulRoutePreview,
  ZeratulPagePropsSchema,
  ZeratulRoutePreviewRequestSchema,
  type ZeratulPageProps
} from "../src/shared/pageSchema.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const SITE_ROOT = path.resolve(HERE, "..")

export const ZeratulSitePage = CoalescePage.define<
  typeof ZeratulPagePropsSchema,
  ZeratulMsg
>({
  component: "ZeratulSiteApp",
  theme: "psionic",
  title: () => "Go Psionic — Sovereign Coding Agent · Coalesce GPU",
  propsSchema: ZeratulPagePropsSchema,
  render: (h, props: ZeratulPageProps) => renderZeratulSiteView(h, props)
})

const sitePagesHandler = {
  index: (ctx: RequestContext) =>
    ctx.page(ZeratulSitePage, {
      releaseTag: "zeratul-unn-v2",
      initialTheme: 3,
      initialFrosted: true,
      initialRuntime: "openagents-cloud"
    })
}

const routePreviewHandler = ResourceHandler.make({
  store: (ctx) => {
    const decoded = Schema.decodeUnknownResult(ZeratulRoutePreviewRequestSchema)(ctx.body)
    if (Result.isFailure(decoded)) {
      return ctx.json({ error: "Invalid route preview payload" }, { status: 422 })
    }
    const receipt = evaluateZeratulRoutePreview(decoded.success)
    return ctx.json(receipt, { status: 200 })
  }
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
        // Ignore
      }
    }
  }
  return undefined
}

function resolveDefaultAppKey(env: Readonly<Record<string, string | undefined>>): string {
  const raw = env["APP_KEY"]?.trim()
  if (raw && raw.length > 0) return raw
  const derived = crypto
    .createHash("sha256")
    .update("zeratul-site-public-stateless-v1", "utf8")
    .digest("base64")
  return `base64:${derived}`
}

export function createZeratulSiteApp(
  env: Readonly<Record<string, string | undefined>> = process.env
): DefinedCoalesceApp {
  const distDir = path.join(SITE_ROOT, "dist")
  const publicDir = fs.existsSync(distDir) ? distDir : path.join(SITE_ROOT, "public")
  const viteManifest = loadViteManifestIfBuilt(distDir)

  return CoalesceApp.define({
    name: env["APP_NAME"] ?? "zeratul-site",
    env,
    config: {
      appUrl: env["APP_URL"] ?? "http://localhost:4188",
      appKey: resolveDefaultAppKey(env),
      assetVersion: env["COALESCE_ASSET_VERSION"] ?? "zeratul-site-v1",
      publicDir,
      viteManifest,
      fontFamily: "Psionic Sans",
      fonts: ["Psionic Sans", "Psionic Mono"]
    },
    middleware: {
      global: ["telemetry", "trustProxies", "trustHosts", "securityHeaders", "trimStrings"],
      api: ["forceJsonErrors", "throttle:api"],
      trustedHosts: ["localhost", "127.0.0.1", "[::1]", "*.openagents.com"]
    },
    routes: (router) => {
      router.health("/up")
      router.get("/", sitePagesHandler.index, { name: "zeratul.home" })
      router.post("/api/zeratul/route-preview", routePreviewHandler.store, {
        name: "api.zeratul.route-preview",
        middleware: ["api"]
      })
    },
    surfaces: [
      {
        component: ZeratulSitePage.component,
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
    shutdownTimeoutMs: 10000
  })
}

export const app = createZeratulSiteApp()
export default app
